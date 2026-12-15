# Spec: sync of de.NBI services from the SRP into Scorpion

Status: **built, 2026-12-10** (milestone M16b, [ADR-0060](adr/0060-denbi-srp-sync.md); written as the draft for the hackathon,
2026-12-08). Where the build differs, the plan's "As built" notes say so ([srp-sync-plan.md](srp-sync-plan.md)); §5.4 was built
with EDAM URIs as strings, not `DefinedTerm`s. The OSIRIS integration (publications, metric export) is a separate effort and not part of
this spec.

A new module, proposed id `denbi.srp` (package `@scorpion/denbi-srp`, table prefix `denbi_srp_`, profile `denbi`), keeps
Scorpion's services in step with the de.NBI **Service Registration Platform (SRP)**. Registering a service in the SRP is
mandatory in de.NBI; today the same services are kept a second time in Scorpion by hand, and the two drift apart.

The ownership is fixed:

- **The SRP is the source of truth for service metadata**: name, description, links, logo, category, host institute,
  service center, status.
- **Scorpion is the source of truth for metrics**: KPI values, their history, analytics.

The module pulls from the SRP API on a schedule and writes only through Scorpion's service layers. It never writes to the SRP.

## 1. Goals and non-goals

**Goals**

1. Every approved SRP service has exactly one Scorpion service, linked by its SRP id. No duplicates.
2. A change in the SRP reaches Scorpion by the next scheduled run, without manual entry in Scorpion.
3. A service's KPI set follows its SRP category; past months keep the KPI set they had.
4. Every record the sync cannot handle is named in a report with its reason, so Scorpion admins and SRP coordinators can
   fix the data.

**Non-goals**

| Out of scope                                                   | Why                                                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Writing to the SRP                                             | The SRP owns the metadata; a one-way sync has no conflicts to resolve.                                   |
| Locking SRP-owned fields as read-only in Scorpion              | Needs changes in `registry-services` and `kpi-framework` (§9). Until then the next run overwrites edits. |
| Toolboxes (`is_toolbox`, `toolbox_name`, the category Toolbox) | de.NBI has no consistent model for them yet.                                                             |
| Matching people (PIs, ORCID) to Scorpion accounts              | Scorpion does not know ORCIDs; the provider's members submit the KPIs.                                   |
| Publications (`publication_pmids`) and OSIRIS                  | Who owns a service's publications is not decided.                                                        |
| Rendering Markdown descriptions on the service page            | An architecture change to `registry-services` that needs an ADR (§9).                                    |

## 2. The SRP API (read 2026-12-08)

Source: the OpenAPI document at `https://service-registry.bi.denbi.de/api/schema/` (the page `/api/docs/` loads it). The
document is partly outdated (for example the shape of `edam_topics`); the field list in §5 follows real responses.

| Topic          | Finding                                                                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint       | `GET /api/v1/submissions/` lists all submissions. `GET /api/v1/service-centers/` and `GET /api/v1/categories/` list the reference data.                                                                                          |
| Authentication | An admin key, header `Authorization: AdminKey <key>`, scope read-only or full, created in the SRP's Django admin. The docs also say `ApiKey <admin-key>` in one place: **test which one works**.                                 |
| Paging         | `page` only; the response has `count`, `next`, `previous`, `results`. No page size parameter.                                                                                                                                    |
| Filters        | `status`, `service_center`, `ordering` (incl. `updated_at`). **No "changed since" filter**: every run reads the whole list.                                                                                                      |
| Status         | `draft`, `submitted`, `under_review`, `approved`, `rejected`, `deprecated`. **Editing an approved submission resets it to `submitted`** for re-review (unless every changed field is in the SRP's `SUBMISSION_NO_RESET_FIELDS`). |
| Categories     | `service_categories[]` with `id` and `name`; the form says "select all that apply", although one category is intended.                                                                                                           |
| Host institute | A plain string. The form's dropdown has `value` = label, 28 options on 2026-12-08, and currently lets people type new values (a change to a closed list is proposed).                                                            |
| Service center | `service_center` with `id` (UUID), `short_name`, `full_name`, `website`.                                                                                                                                                         |
| Licences       | `licenses[]`: SPDX ids, several allowed; `license_note` for others.                                                                                                                                                              |
| Rate limits    | Not documented.                                                                                                                                                                                                                  |

## 3. How a run handles one SRP record

The scheduled job reads every page of `/api/v1/submissions/` and handles each record on its own, in its own transaction, so one
bad record never stops the run.

1. **Look up the link.** The module's link table maps the SRP id to a Scorpion service. A link is set once (by the matching,
   §4, or by a creation) and never recomputed by name.
2. **Apply the status mapping** (a setting; defaults below).
3. **Skip what did not change.** The run stores each record's `updated_at` and a hash of the mapped fields; equal means
   nothing is written and no event is emitted.
4. **Map the fields** (§5) and write them through `registry-services`' service layer, the KPI set through `kpi-framework`'s.
5. **Report** every problem with the SRP id, the service name and the reason (§6).

| SRP status                  | Linked service                                             | Not linked                                                                 |
| --------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `approved`                  | update                                                     | create, **only while `autoCreate` is on**; otherwise wait for the matching |
| `submitted`, `under_review` | keep as is (the SRP holds unreviewed edits; do not import) | nothing                                                                    |
| `draft`                     | keep as is                                                 | nothing                                                                    |
| `rejected`                  | keep as is, report (open question Q4)                      | nothing                                                                    |
| `deprecated`                | set the stage to `terminated` (never delete)               | nothing                                                                    |
| anything else               | keep as is, report                                         | nothing, report                                                            |

An unknown status must never create or terminate a service: a renamed status in the SRP would otherwise do it to every record.

## 4. Initial matching of existing services

The services already in Scorpion came from the legacy import without SRP ids. bio.tools ids were not recorded and website URLs
are rarely set, so **name is the only key**, and an admin confirms every link.

- **`autoCreate` starts off.** Until the matching is done, an approved SRP record without a link waits. Without this switch
  the first run would create a duplicate of every service whose name differs, and split its metric history.
- **The matching page** lists every unlinked SRP record with the Scorpion services whose names are most similar (normalised:
  lower case, no punctuation, a simple similarity score, best first). The admin picks one of: _same as service X_,
  _new service_, _ignore_.
- **The reverse list** shows Scorpion services that no SRP record links to. The SRP is mandatory in de.NBI, so each one is a
  case: register it in the SRP, or terminate it in Scorpion.
- When both lists are worked through, the admin turns `autoCreate` on. From then on only new SRP services are created.

The person who matches needs to know the de.NBI services, not only hold Scorpion admin rights: names like "BLAST" and
"de.NBI Sequence Search" are not decidable by similarity.

## 5. Field mapping

| SRP                                                                   | Scorpion                                                   | Rule                                                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                  | the module's link table                                    | Scorpion keeps its own UUIDs. The SRP id may serve as the de.NBI-wide identifier without becoming Scorpion's key.                                                                                                                |
| `service_name`                                                        | `name`; `slug` at creation only                            | The slug never changes after creation (Scorpion keeps a slug history).                                                                                                                                                           |
| `service_description` (Markdown)                                      | the module's table (Markdown) + `description` (plain text) | `description` is plain text everywhere (page, public v1, schema.org). Derive it from the Markdown; keep the original for a later Markdown description (§9).                                                                      |
| `website_url`                                                         | `url`                                                      |                                                                                                                                                                                                                                  |
| `public_contact_email`                                                | `contactEmail`                                             | `contactType` is a fixed value from the settings.                                                                                                                                                                                |
| `logo_url`                                                            | the icon (core.blob)                                       | Download and re-encode under core.blob's rules (size limit, rasters re-encoded, SVG sanitised). Fetch again only when the URL changes. Only `https` URLs, a timeout, no private addresses (the URL is data from another system). |
| `biotools_url`, `github_url`, `fairsharing_url`, `other_registry_url` | `sameAs`                                                   | Empty ones are left out; `sameAs` holds at most 20.                                                                                                                                                                              |
| `licenses[]`                                                          | `license`                                                  | Scorpion holds one licence. Take the first SPDX id and report services with more (open question Q3).                                                                                                                             |
| `service_categories[]`                                                | the service's KPI set                                      | §5.1.                                                                                                                                                                                                                            |
| `host_institute`                                                      | the provider (required)                                    | §5.2.                                                                                                                                                                                                                            |
| `service_center.id`                                                   | a consortium                                               | §5.3.                                                                                                                                                                                                                            |
| `edam_topics[]`, `edam_operations[]`                                  | the module's table                                         | `uri`, `accession`, `label` per term and kind. Topics reach schema.org (§5.4).                                                                                                                                                   |
| `status`                                                              | the status mapping                                         | §3.                                                                                                                                                                                                                              |
| `updated_at`                                                          | the module's table                                         | Change detection only.                                                                                                                                                                                                           |

**Not imported, on purpose:** `submitter_first_name`, `submitter_last_name` (personal data Scorpion does not need),
`responsible_pis[]`, `comments`, `survey_participation`, `register_as_elixir`, `is_toolbox`, `toolbox_name`,
`user_knowledge_required`, `year_established`, `terms_of_use_url`, `license_note`, `keywords_uncited`, `keywords_seo`,
`publication_pmids`, `kpi_monitoring`, `kpi_start_year`, `primary_maturity_tag`, `secondary_maturity_tags[]` (set by SRP
admins on approved services), `associated_partner_note`, `biotoolsrecord.*`, `links.*`, `submitted_at`, `date_of_entry`.

### 5.1 Categories → KPI set and extras

> **Replaced (2026-12-15, M16d):** a service has several KPI sets, one of them its main set, and every mapped category gives its
> set. See [kpi-multi-set-spec.md](kpi-multi-set-spec.md) §5 and
> [ADR-0063](adr/0063-several-kpi-sets-per-service-with-a-main-set.md). The text below is what `0.21.0` and `0.22.0` did.

In Scorpion the SRP categories are the KPI sets ("categories" in the UI); a service has **exactly one** KPI set
(`kpif_service_set`, primary key `service_id`) plus optional **extras** (single indicators, `kpif_service_extra_indicator`).

**Decided on 2026-12-09:** a service in several SRP categories is valid and needed, not a data error. Its first category gives
the KPI set; every other mapped category adds its indicators as extras.

- A setting maps each SRP category id to a KPI set. The category Toolbox has no entry.
- The **first category** is the mapped category with the **lowest SRP category id**. The array order of the API is not
  relied on: if it changed between runs, the KPI set would flip and every flip would write a history row.
- The **other mapped categories** add the indicators of their KPI sets to the service as **extras**: each indicator once,
  none that the first set already holds, sorted, so the same categories always give the same list. A category whose set is
  the first one's adds nothing. No problem line is reported for several categories.
- Extras are `optional` in `kpi-framework` (`EXTRA_NECESSITY`): an indicator that another category's set marks as required or
  recommended is optional for the service, since a service has one set's necessities.
- No mapped category: the KPI set stays as it is, and the service is reported.
- A changed KPI set or a changed list of extras is a normal change in `kpi-framework`: `kpif_service_kpi_history` closes the old state and opens a new
  one, and `kpisInPeriod` keeps answering past months with the set they had (ADR-0041). Two changes in one month leave the
  later one for that month.
- Scorpion has no system actor. The job writes as a dedicated account, as the legacy migration does (ADR-0052), through
  `kpi.framework`'s `serviceKpis.set` and `registry.services`' `create` and `update`, which are already public. See the
  implementation plan, [srp-sync-plan.md](srp-sync-plan.md).

### 5.2 Host institute → provider

- A setting maps each SRP label to a provider organisation. **Several labels may name one provider** (`Forschungszentrum
Jülich` and `FZJ` are the same institution).
- Units of one university (`Heidelberg University` and `BioQUANT / Heidelberg University`, the two Ruhr University Bochum
  units) are one provider or several: decided once per label by whoever builds the mapping, not by the code.
- The label is the key, so a renamed option in the SRP becomes an unknown label. An unknown label is never guessed:
  - a new service is not created and is reported (the provider is required);
  - a linked service keeps its provider and is reported.
- No organisation is created automatically: an organisation without members means nobody can submit the service's KPIs.
- The approved members of the provider submit the KPIs, as for every service. No membership is created.

### 5.3 Service center → consortium

- A setting maps each service center UUID to a consortium organisation (`/api/v1/service-centers/` lists them).
- An unknown service center does not block: the service is created or updated without that consortium, and reported.

### 5.4 EDAM topics in the schema.org profile

- One contributor of the module to `service.profileContributor` adds the service's EDAM topics as `category`, each a
  `DefinedTerm` with the EDAM URI and label.
- `category` is free today: no configured field and no other module sets it. A configured field would beat a contributor,
  and between contributors the one whose id sorts first wins without a warning, so this one contributor builds the whole
  `category` value.
- EDAM operations are stored but not exposed: no property on the allow-list (`service/schema-org.ts`) fits them (§9).

## 6. The report

Every run stores a report (counts + one line per problem) that the admin page shows and the job result summarises. Each
line has the SRP id, the service name, the problem and what the sync did.

| Problem                                 | What the sync did                   | Who fixes it                    |
| --------------------------------------- | ----------------------------------- | ------------------------------- |
| Waiting for the matching                | nothing                             | Scorpion admin (§4)             |
| Unknown status                          | nothing                             | Scorpion admin (status mapping) |
| Unknown host institute label            | not created / provider kept         | Scorpion admin (mapping)        |
| Unknown service center                  | no consortium                       | Scorpion admin (mapping)        |
| No mapped category                      | KPI set kept / none                 | Scorpion admin or SRP           |
| Several licences                        | first one used                      | SRP coordinators                |
| Logo could not be fetched or re-encoded | icon kept                           | SRP submitter                   |
| Field rejected by Scorpion's validation | that field kept, the others written | SRP submitter                   |

The lines for "several licences" are the cleanup list for the SRP coordinators. Several categories are not a problem (§5.1).

## 7. Requirements

### P0: the hackathon result

- [x] **Module skeleton** `denbi.srp` in the `denbi` profile (and in `full`, for the e2e tests; ADR-0058 amended 2026-12-09): manifest, `public.ts`, README, migrations for its tables.
- [x] **SRP client** with paging, timeout and the admin key from the secrets store (`pnpm scorpion set-secret`). The key is
      never logged.
- [x] **Dry run command** (`pnpm scorpion srp-dry-run`): reads the SRP, matches and maps, writes nothing, prints the report.
- [x] **Link table and matching page** (§4) with name suggestions, the three decisions and the reverse list.
- [x] **Sync job** (pg-boss, daily) with the status mapping (§3), change detection, one transaction per record.
- [x] **Field mapping** (§5) through `registry-services`' service layer.
- [x] **Category → KPI set** (§5.1).
- [x] **Host institute → provider** and **service center → consortium** as settings (§5.2, §5.3).
- [x] **Report** stored per run and shown to admins (§6).

Acceptance criteria:

- Given `autoCreate` is off, when an approved SRP record has no link, then no service is created and the record is reported
  as waiting.
- Given a linked service, when its SRP record goes from `approved` to `submitted`, then nothing in Scorpion changes.
- Given a linked service, when its SRP record becomes `deprecated`, then its stage is `terminated` and its KPI history is
  untouched.
- Given an SRP record with an unknown status, then no service is created, updated or terminated.
- Given a host institute label without a mapping, then no service is created for it and the report names the label.
- Given categories 7 and 3, both mapped, then the KPI set of category 3 is used and the indicators of category 7's set that
  it lacks are the extras, and a second run with the order reversed
  changes nothing.
- Given a run in which no SRP record changed, then nothing is written and no event is emitted.
- Given one record that fails, then the other records of the run are still written and the failed one is reported.
- Given a user without the module's admin permission, then the matching page, the mappings and the report are refused (403).

### P1: if time permits

- [x] **Unmapped labels on the admin page**: the host institute labels and service centers seen in the last run without a
      mapping, each with a provider or consortium picker. Necessary rather than nice while the SRP lets people type new
      institutes.
- [x] **EDAM topics in the schema.org profile** (§5.4).
- [x] **Notice to the provider** when the sync changed a service's KPI set.

### P2: later, keep the design open for it

- Read-only SRP fields in Scorpion's service form and KPI set step, through a registry contribution (never an `if` on the
  SRP in `registry-services`).
- Markdown descriptions in `registry-services` (§9).
- EDAM operations in the schema.org profile (a property added to the allow-list).
- Closing "create service" in Scorpion for the `denbi` profile, since the SRP is mandatory.
- Publications from `publication_pmids` (PMID → DOI) into `bibliometrics`, once the owner of publications is decided.

## 8. Rules from CLAUDE.md that apply here

- The module reads and writes **only its own tables** (`denbi_srp_*`). Services, organisations and KPI sets change only
  through the public services of `registry-services`, `registry-organisations` and `kpi-framework`, declared as
  dependencies in `package.json`.
- Each record's writes run in **one `ctx.db.tx()`**, events through the outbox in the same transaction.
- The three mappings and `autoCreate` are **settings** of `core.settings`; the admin key is a **secret**. No hard-coded
  institute, category or status list.
- **Tests:** an integration test per service method (Testcontainers) with a denied-permission case and a rollback case;
  table-driven unit tests for the status mapping, the first category and the extras, the name normalisation and the field mapping; a
  stubbed SRP client (no network in tests).
- A new module in a profile trips repo-wide tests (profile module lists, the authorization document, the ESLint boundary
  exceptions for a test harness). Run the full unit suite before the pull request.
- Manifest, README and changeset in the same pull request.

## 9. Open questions

| #   | Question                                                                                                                              | Who                         | Blocks |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------ |
| Q1  | Read-only admin key for the hackathon, and which header format works (`AdminKey` or `ApiKey`)?                                        | SRP admins                  | yes    |
| Q2  | Does a run that reads all submissions every day need a rate limit or a time window on the SRP side?                                   | SRP admins                  | no     |
| Q3  | Scorpion has one licence, the SRP several: is "first one + report" right, or does Scorpion need several licences?                     | de.NBI service coordination | no     |
| Q4  | A linked service whose SRP record becomes `rejected` after re-review: keep it, or terminate it?                                       | de.NBI service coordination | no     |
| Q5  | A terminated service that is approved again in the SRP: reopen it in Scorpion, with which stage?                                      | de.NBI service coordination | no     |
| Q6  | Which stage does a newly created service get, and is it created public or private?                                                    | Scorpion maintainers        | yes    |
| Q7  | Is the host institute list closed in the SRP (the proposed change)?                                                                   | SRP admins                  | no     |
| Q8  | Which role does the sync's own account hold: a narrow role of the module, or Admin as the legacy migration's account does (ADR-0052)? | Scorpion maintainers        | no     |
| Q9  | Markdown descriptions in `registry-services`: wanted? Then an ADR.                                                                    | Scorpion maintainers        | no     |
| Q10 | Milestone and ADR for the module if it is to be merged.                                                                               | Scorpion maintainers        | no     |

## 10. Phasing and success

**Before the hackathon**

1. Get the read-only admin key (Q1).
2. Run the dry run, or a short script that does the same: how many approved SRP services there are, how many names match a
   Scorpion service exactly, closely or not at all, how many have several categories, which host institute labels occur.
   This sizes the matching work and fills the first mappings.

**Hackathon**

1. Skeleton, SRP client, dry run command.
2. Link table and matching page.
3. Sync job with the status mapping, field mapping, KPI set, provider and consortium.
4. Report. Then P1.

**After it:** the matching done by someone who knows the de.NBI services, then `autoCreate` on.

**Success looks like**

- After the matching: every approved SRP service linked to exactly one Scorpion service, no duplicates.
- A change approved in the SRP is in Scorpion the next day.
- The report's problem lines go down from run to run as the mappings fill and the SRP is cleaned up.
