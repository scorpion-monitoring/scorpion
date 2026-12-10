# Implementation plan: `denbi.srp`, sync of de.NBI services from the SRP

Status: **built, 2026-12-10** (milestone M16b, to be released as `0.21.0`; [ADR-0060](adr/0060-denbi-srp-sync.md)). Written as a
draft on 2026-12-08. Scope source: [srp-sync-spec.md](srp-sync-spec.md) (referred to as "the spec").

Size M: **four sprints, one pull request each**. It adds **one module** (`modules/denbi-srp`, package `@scorpion/denbi-srp`,
`denbi` and `full` profiles (ADR-0058, amended 2026-12-09), table prefix `denbi_srp_`), **one adapter** in `packages/integrations` (the SRP API), **no runtime
dependency**, **no public v1 route**, and **one ADR (ADR-0060)**. Sprints 1 to 3 build the spec's P0, sprint 4 its P1.

## 1. What was found in the source (checked 2026-12-08 on `hotfix/0.20.1` at `41e1355`)

The first day of sprint 1 re-checks each line on `dev` and writes what it found differently under this table.

| Topic                          | Finding                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writing without a user         | **There is no system actor.** Trusted code writes through the services as a named account: the demo seed as `admin`/`user` (ADR-0046), the legacy migration as `legacy-migration` with the Admin role (ADR-0052, decision 5). The job does the same (decision D2).                                                   |
| Creating and updating services | `ServicesPublic` exposes `create` and `update`, which check the caller's permission like a request (`modules/registry-services/public.ts`, ADR-0052 decision 4). No new writer is needed.                                                                                                                            |
| Setting a service's KPI set    | `KpiFrameworkPublic` is the whole service, including `serviceKpis.set(actor, serviceId, input)`. It writes `kpif_service_kpi_history` in the same transaction (ADR-0041), so past months keep their set. No new writer is needed.                                                                                    |
| One KPI set per service        | `kpif_service_set` has `service_id` as its primary key (M9 Decision 6). The spec's first category as the set fits it; the other categories become extras (spec §5.1, decided 2026-12-09).                                                                                                                            |
| schema.org contributions       | The registry `service.profileContributor` (`registry-services/service/registries.ts`); the builder accepts only the allow-list in `service/schema-org.ts` (`serviceType`, `category`, `audience`, `areaServed`, `termsOfService`, `slogan`, `serviceOutput`). No module contributes today; no field sets `category`. |
| Description                    | `svc_service.description` is plain text everywhere. Markdown is rendered and sanitised only for the legal texts (`packages/sanitize/src/html.ts`).                                                                                                                                                                   |
| Provider and consortium        | Organisation roles `provider` (required field) and `consortium` (optional) in `svc_service_organisation`.                                                                                                                                                                                                            |
| External adapters              | `packages/integrations` holds DOI, OpenAlex, SPDX, Pwned Passwords, each with a timeout, a capped retry, a shape check and a stub (ADR-0056 decision 6). The SRP client follows that pattern.                                                                                                                        |
| The `denbi` profile            | Exists (ADR-0058).                                                                                                                                                                                                                                                                                                   |

**Re-checked on 2026-12-08 on `feature/srp-dry-run` at `4134a37` (`dev` plus this plan).** Every row holds. What was found
differently or in addition:

- **Writing without a user:** a module also cannot _contribute_ a role. core.authz seeds three fixed roles (`admin`,
  `reviewer`, `user`) and nothing creates another; `authz.defaultRole` only adds permissions to those three (an entry naming
  another role is logged and skipped). So D2's narrow role needs a change to core.authz; the maintainer chose Admin (§10).
- **Setting a service's KPI set:** `serviceKpis.set` takes `{ setId, extras }` with the set's **id**, not its slug, and
  **replaces** the extras (one left out is removed). The setting `categorySets` names slugs, so sprint 3 resolves a slug with
  `sets.list(actor, …)` as the sync's account (there is no trusted read of a set by slug) and passes the service's current
  extras along.
- **Reading every service:** `listForPickerAsSystem` returns at most 200 rows (`Math.min(limit, 200)`), which does not cover the
  reverse list of sprint 2. The dry run reads every service through `listProviderIdsAsSystem` and
  `listByOrganisationAsSystem(id, PROVIDER_ROLE)` (a provider is required, so that is every service); sprint 2 can do the same.
- **Description:** the Markdown renderer is `renderMarkdown` in `packages/sanitize/src/markdown.ts` (`html.ts` holds
  `sanitizeHtml`). Sprint 1 added `markdownToText` next to it (D5).
- **External adapters:** each adapter keeps its own copy of the body cap and `Retry-After` helpers, so there was nothing shared
  to reuse (D4's reason). Sprint 1 put them in `packages/integrations/src/http.ts` for the SRP adapter (moving the DOI and
  OpenAlex adapters onto them is in the backlog), and added `zod`, already a workspace dependency, to `packages/integrations`
  for the per-record shape check.
- **The secret's name:** `set-secret` accepts lower case only (`^[a-z][a-z0-9._-]*$`), so `srp.apiKey` (§3) is refused; and a
  module's secrets start with its id. The secret is `denbi.srp.api-key`.
- **The `denbi` profile:** `profiles/profiles.test.ts` held `denbi` and `nfdi` to "`full` without `bibliometrics`". With
  `denbi.srp` the two diverge on purpose, as ADR-0058 foresees; the test now says so. Since 2026-12-09 `denbi.srp` is in `full`
  too, so that the e2e stack covers its pages: `denbi` is again "`full` without `bibliometrics`", and `nfdi` leaves out
  `denbi.srp` as well (ADR-0058, "Amended").
- **Settings form:** a Zod record (a map) is drawn as an opaque field that is kept but never edited. The mappings are
  therefore lists of pairs (`{ label, organisationId }`, …), which the form edits today; sprint 2's JSON entries are not needed.
- **Branding guard:** `no-hardcoded-branding.test.ts` forbids "de.NBI" in code strings of modules (comments are fine): the
  module's display name is "Service Registration Platform sync".

**The dry run against the real SRP (2026-12-08, sprint 1's "done when").** `scorpion srp-dry-run` with a read-only admin key
and the header `Authorization: AdminKey <key>` (spec Q1: this scheme works), all mappings empty:

| Count                                        | Value                                                                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Submissions                                  | 175 on 9 pages; none of a wrong shape                                                                                                                             |
| By status                                    | approved 147, under_review 22, submitted 4, deprecated 1, rejected 1. No status outside the defaults of `statusActions`                                           |
| Categories                                   | 8 (ids 1 to 8); Toolbox is id 6 and gets no KPI set                                                                                                               |
| Approved records with more than one category | 54: since 2026-12-09 valid, the first category's set plus the others' indicators as extras (spec §5.1)                                                            |
| Approved records with several licences       | 3                                                                                                                                                                 |
| Host institute labels                        | 36 distinct labels on the 147 approved records. Several name one institution (spelling variants, typos, units of one university), one names two institutions      |
| Service centers                              | 10                                                                                                                                                                |
| Values this instance refuses                 | 19 contact addresses ("not a valid address") and 1 description longer than 4,000 characters as plain text                                                         |
| Exact / close / no name matches              | **Not final.** The run was against a development database with 27 services (11 / 2 / 134); repeat it on a copy of the production data to size sprint 2's matching |

The labels are a decision per label for whoever fills `institutes` (spec §5.2); the typos and the label naming two
institutions are better fixed in the SRP (spec Q7). The 19 refused contact addresses are worth a look in the SRP before
sprint 3: the report does not show the values, and those services would keep their current contact point.

## 2. Before sprint 1

- [x] D1 decided: milestone name and version (M16b, `0.21.0`, 2026-12-10).
- [ ] A **read-only SRP admin key** from the SRP admins (spec Q1), with the working header format confirmed by one `curl`.
- [ ] Spec Q6 answered: the stage of a created service, and public or private.
- [ ] A fixed **snapshot of real SRP responses** (a few pages) for the adapter's fixtures, with personal data removed
      (`submitter_*`, `responsible_pis[]`). It lives under `packages/integrations/src/fixtures/srp/`.

## 3. Cross-sprint rules

- The module reads and writes only `denbi_srp_*`. Services, organisations and KPI sets change only through the public
  services of `registry.services`, `registry.organisations` and `kpi.framework`, declared in `package.json`.
- Every write of one SRP record runs in **one `ctx.db.tx()`**; one failed record never stops a run.
- Mappings and `autoCreate` are settings of `core.settings`; the SRP key is a secret (`pnpm scorpion set-secret srp.apiKey`).
  Never in a log line, a report, an error message or an API response.
- Tests use the stubbed adapter, never the network.
- A new module in a profile trips repo-wide tests: the module lists of the profiles, the authorization document
  (`UPDATE_AUTHZ_DOC=1`, a `docs/security/**` change with its ASVS note), the ESLint boundary exceptions for `test/harness.ts`.
  Sprint 1 handles them; every sprint runs the **full unit suite** before its pull request.
- Each pull request: manifest and README in step, a changeset, `pnpm check`, the module's tests, the full unit suite.

## 4. The model

| Table                   | Holds                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `denbi_srp_record`      | One row per SRP submission seen: `srp_id` (unique), `service_name`, `status`, `updated_at` (SRP), `hash` of the mapped fields, `last_seen_run`.                                            |
| `denbi_srp_link`        | `srp_id` (unique), `decision` (`linked`, `new`, `ignored`), `service_id` (unique, null unless linked), `decided_by`, `decided_at`. Set once; never recomputed by name.                     |
| `denbi_srp_description` | `service_id` (primary key), the SRP Markdown. `svc_service.description` gets the plain text.                                                                                               |
| `denbi_srp_edam_term`   | `(service_id, kind, uri)` primary key, `kind` `topic` or `operation`, `accession`, `label`.                                                                                                |
| `denbi_srp_run`         | `id`, `started_at`, `finished_at`, `mode` (`dry` or `sync`), counts (seen, created, updated, kept, terminated, problems).                                                                  |
| `denbi_srp_problem`     | `run_id` (cascade), `srp_id`, `service_name`, `kind` (the spec's §6 list, as text), `detail`, `action`. A run keeps its problems; runs older than a setting (default 90 days) are deleted. |

`service_id` columns are plain `uuid`s checked through `registry.services`, never foreign keys into `svc_*` (as
`bibliometrics` does).

**Settings** (`core.settings`, validated by the manifest's schema): `baseUrl`, `autoCreate` (default `false`),
`statusActions` (SRP status → `update`, `hold`, `terminate`; defaults as in spec §3), `categorySets` (SRP category id →
KPI set slug), `institutes` (SRP label → provider organisation id, several labels per organisation), `serviceCenters`
(SRP UUID → consortium organisation id), `contactType`, `newServiceStage`, `newServicePublic`, `runRetentionDays`.

**Permissions:** `denbi.srp.admin` (the matching page, the mappings, the report, "run now" through the command). Held by
Admin only.

**Events:** `denbi.srp.run.finished` (counts, no personal data).

## 5. Sprint overview

| Sprint | Branch                         | Delivers                                                                                        | Ends with                                                   |
| ------ | ------------------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1      | `feature/srp-dry-run`          | Module, SRP adapter, settings, the sync account, `srp-dry-run`: read, match, map, write nothing | A dry run against the real SRP and its numbers in this plan |
| 2      | `feature/srp-matching`         | Link table, matching page, reverse list, stored runs and problems                               | Every real SRP record decided on a test instance            |
| 3      | `feature/srp-sync`             | The scheduled job: status mapping, field mapping, provider, consortium, KPI set, logo           | Two runs in a row; the second writes nothing                |
| 4      | `feature/srp-mapping-and-edam` | Unmapped-label pickers, EDAM in schema.org, provider notice, e2e, ADR, release                  | The release                                                 |

Sprints 2 and 3 both need sprint 1; sprint 3 needs sprint 2's link table. A hackathon team of three can run the matching page
(sprint 2) and the field mapping of sprint 3 side by side once sprint 1 is merged.

## 6. Sprint 1: the module, the adapter and the dry run

**Work items**

1. **Adapter** `packages/integrations/src/srp.ts`: `listSubmissions()` walks the `page` links, Zod shape check per record
   (the real response, not the outdated OpenAPI shapes), timeout 10 s per page, capped retry on 429 and 5xx with
   `Retry-After`, a maximum body size, the key passed in by the caller. A stub reading the fixture snapshot.
2. **Module skeleton** `modules/denbi-srp`: manifest (id, version, `tablePrefix`, permissions, settings schema, `env`
   none), `public.ts`, README, the migration for `denbi_srp_record`, `denbi_srp_run`, `denbi_srp_problem`. Added to the
   `denbi` profile; the repo-wide guards (§3) updated.
3. **The sync account.** Command `srp-account`: finds or creates the account `srp-sync` as `create-admin` does, and never
   gives a role to an account it found (ADR-0052 decision 5). The services refuse a write by an account without the needed
   permissions, so a misconfigured account fails at the first write with nothing written. Role: decision D2.
4. **Pure functions**, table-driven: the status action, the first category (lowest mapped id, Toolbox never mapped), the
   name normalisation and similarity, the field mapping (spec §5) from an SRP record to a `create`/`update` input,
   Markdown to plain text for `description`.
5. **Command `srp-dry-run`:** reads the SRP, maps every record, suggests links by name, stores a run with mode `dry` and its
   problems, prints the counts and the problems. Writes no service.

**Tests:** the adapter against the stub (paging, a 429, an HTML error page, a record of a wrong shape); the pure functions;
the command against a Testcontainers database with the stub; the account command (found, created, found without a role).

**Done when:** the dry run has run against the real SRP with the key, and its counts are written under §1: approved records,
exact / close / no name matches, records with several categories, the host institute labels seen. Those numbers size
sprint 2's manual work and fill the first mappings.

**As built (2026-12-08), where it differs from §4 and the items above:**

- `denbi_srp_record` has `srp_updated_at` (seen by the last run) and `synced_hash` and `synced_srp_updated_at` (set only by the
  sync, sprint 3), instead of one `updated_at` and `hash`. Every run, dry or not, writes the records it saw, so the matching
  page of sprint 2 can list them; a dry run never sets the sync's columns, so it never makes the sync skip a record.
- `denbi_srp_run` also has `error` (the adapter's reason code when the SRP could not be read) and `summary` (statuses, name
  matches, the categories, labels and centres seen). `denbi_srp_problem.srp_id` is null for a problem of the settings
  (`mapping-invalid`: a mapping names an organisation that does not exist or has the wrong type).
- The status actions are `update`, `hold`, `report` (keep and report: the default of `rejected`, spec Q4) and `terminate`.
- Two settings more than §4 lists: `authScheme` (`AdminKey` or `ApiKey`, spec Q1) and the mappings as lists of pairs (§1).
- `denbi.srp.run.finished@1` is emitted by the dry run too, with `mode: 'dry'`.
- The dry run maps only the records the sync would write (now or after the matching); a draft or a submitted record is counted,
  not checked.

## 7. Sprint 2: matching

**Work items**

1. Migration for `denbi_srp_link`. Service methods `decide(actor, srpId, decision, serviceId?)` and `undo(actor, srpId)`,
   both behind `denbi.srp.admin`; `linked` refuses a service that another SRP record links to (409).
2. **Matching page** through `ui.routes` (never a SvelteKit file route): unlinked SRP records with the best name
   suggestions, the three decisions, a filter for "decided" and "open".
3. **Reverse list** on the same page: Scorpion services that no SRP record links to, read through
   `registry.services.listForPickerAsSystem` (without `memberOf` it lists every service, but it takes a `limit`: check that
   it covers all services, or add a paged read), never `svc_*`.
4. **Run report page:** the last runs with counts, the problems of one run, grouped by kind.
5. Settings page entries for the mappings as JSON (the pickers come in sprint 4).

**Tests:** `decide` and `undo` with a denied-permission case and the 409; the page's loaders throw, never return an error
(defect list); Playwright: an admin links one record, decides "new" for another, and sees the reverse list shrink; a plain user
gets 403.

**Done when:** on a test instance with a copy of the production data, every approved SRP record has a decision.

**As built (2026-12-09), where it differs from the items above:**

- **Item 5 is not needed.** The mappings are lists of pairs since sprint 1, and the settings form draws each of the four
  (`statusActions`, `categorySets`, `institutes`, `serviceCenters`) as a list of editable rows (checked on this branch: the
  form's field kind of each is `objectArray`, not an opaque value). The pickers stay in sprint 4.
- **`denbi_srp_link`** as in §4, plus a foreign key from `srp_id` to `denbi_srp_record` (the module's own table) and a check
  that `service_id` is set exactly for `linked`. `decided_by` is a plain user id. No domain event: every decision and undo is
  one transaction with an audit entry (`denbi.srp.link.decided`, `denbi.srp.link.undone`, ADR-0021); nothing listens yet.
- **Deciding again replaces** the decision without an undo; the same decision twice writes nothing. Undo of an open record is a
  no-op (204), of an SRP id no run has seen a 404.
- **Reading every service:** the suggestions and the reverse list read every service through `listProviderIdsAsSystem` and
  `listByOrganisationAsSystem`, as the dry run does (now shared in `service/catalogue.ts`), and page in memory: one query per
  provider and page load, small at a few hundred services. No new read in registry.services; the paged trusted read stays in
  the backlog. Suggestions leave out services another record links to, in the dry run too.
- **The dry run honours the links:** a `linked` record gets the linked outcomes, `new` creates whatever `autoCreate` says,
  `ignored` is nothing without a problem line. A new problem kind, `link-broken`, names a link whose service is gone.
- **Routes** (all `denbi.srp.admin`): `GET /denbi-srp/records` (filters `state`, `status`, `decision`; plus the counts per
  status), `PUT` and `DELETE /denbi-srp/records/{srpId}/decision`, `GET /denbi-srp/services/unlinked` (with `q`, which the
  page's "Other service…" dialog uses too), `GET /denbi-srp/runs`, `GET /denbi-srp/runs/{runId}/problems` (with `kind`, and the
  run and its kinds). **Pages:** `/admin/srp` (matching and reverse list), `/admin/srp/runs`, `/admin/srp/runs/:id`.
- **The typed client:** `pnpm openapi:generate` typed the client against `full` only, which stopped being the superset when
  `denbi.srp` joined `denbi` alone. It now adds the routes of the modules that only another profile has, so these pages
  type-check; their Svelte files are checked by `svelte-check` only when the web app is generated for `denbi`.
- **The contract test** (`apps/server/src/srp.contract.test.ts`) takes each route's schema from the kernel's route table:
  `apps/server` may not import `denbi-srp` (not a dependency of the `full` profile it is generated for).
- **Several categories (decided 2026-12-09, after the sprint was built):** the first mapped category gives the KPI set and
  the others add their indicators as extras (spec §5.1). Sprint 2 changed the pure part: `categorySets` (set and extra sets)
  and `extraIndicators` (the extras, without the set's own, sorted) in `service/category.ts`; the mapping carries
  `extraSets`; the problem kind `several-categories` is gone and the dry run counts `withExtras`. Reading the sets' indicators
  and writing them is sprint 3 (D6 decides what happens to extras a person added).
- **Playwright journey (decided 2026-12-09: `denbi.srp` in `full`, ADR-0058 amended):** `apps/web/e2e/srp-matching.spec.ts`
  writes two records into the stack's database (the stack has no SRP key, so nothing reads the SRP), links one to a service
  through its suggestion and decides "new" for the other, sees the reverse list shrink and grow again on undo, and proves that a
  person without the permission gets the 403 page and no navigation entry; under `/` and `/a/b`.

## 8. Sprint 3: the sync job

**Work items**

1. Migrations for `denbi_srp_description` and `denbi_srp_edam_term`.
2. **Job** `denbi.srp.sync` (pg-boss, daily, retry 3 with backoff, timeout 30 min) and command `srp-sync` to run it at once.
   Per record, in one transaction as the `srp-sync` account:
   - skip when `updated_at` and the hash are unchanged;
   - status action from the settings; unknown status: hold and report;
   - linked + `update`: `registry.services.update` with the mapped fields, provider kept when the label is unmapped;
   - not linked + approved: create only while `autoCreate` is on and the provider label is mapped, then store the link
     with decision `new`;
   - `terminate`: stage `terminated` through `update`, nothing deleted;
   - the KPI set and the extras through `kpi.framework.serviceKpis.set` (spec §5.1, decided 2026-12-09): the set of the
     first mapped category, and as extras the indicators of the other mapped categories' sets that the first set lacks
     (`categorySets` and `extraIndicators` in `service/category.ts`, built in sprint 2), merged with the extras a person
     added as decision D6 says; written only when the set or the extras differ from the current ones. The sets are read as the
     sync's account (`sets.list` and `sets.get`, the slug resolved to an id); `kpi.framework` takes at most 200 extras
     (`MAX_EXTRAS`), more is reported and nothing of the KPIs is written for that record;
   - description Markdown and EDAM terms into the module's tables.
3. **Logo:** fetched only when `logo_url` changed, `https` only, no private addresses, size limit, then core.blob's image
   upload (re-encoding, SVG sanitising). A failure keeps the old icon and is reported.
4. The run report as in spec §6; event `denbi.srp.run.finished`.

**Tests:** every row of the spec's §3 status table; the spec's acceptance criteria (§7 P0) as integration tests, including
categories 7 and 3 (set of 3, extras of 7) in both orders with no second write, a category removed in the SRP (its extras go,
D6), and an extra a provider added by hand; a rollback
case (a record whose KPI set write fails leaves no service change); a second run over the same stub writes nothing and emits
nothing; one failing record does not stop the others; the logo with a private address, an oversized file, an SVG with a
script.

**Done when:** on the test instance, with `autoCreate` on, a full run creates, updates and terminates as the SRP says, and a
second run reports everything as kept.

**As built (2026-12-09), where it differs from the items above:**

- **"Done when" over the stub.** No test instance with the real SRP was at hand: `service/sync.test.ts` ("the sprint's done
  when") proves it with the stubbed SRP: the first run creates, updates and terminates, the second reports every record as
  kept, writes nothing and emits no event but its own `denbi.srp.run.finished`. The run against the real SRP is still to do.
- **Tables.** `denbi_srp_description` and `denbi_srp_edam_term` as in §4; `denbi_srp_sync_extra` (`service_id`,
  `indicator_id`) for D6; `denbi_srp_record.synced_logo_url`. The check of `denbi_srp_link` now lets `new` hold a service: the
  sync stores the service it created there (decision `new`, by the account, with an audit entry), so `new` with a service
  counts as linked in the sync and the dry run, and deciding `new` again keeps it.
- **D6 in detail.** The sync stores as its own only the category extras the service did not already have, so an extra a
  provider chose that is also a category extra stays when the category goes. A record without a mapped category keeps its
  KPI set **and** its extras. Extras are compared after removing the set's own indicators, as `kpi.framework` drops them.
- **Writers.** `ServicesPublic` widens by `get` (to send only what differs, the contact point included), `setIcon` and
  `setPublication`; each checks the caller's permission as a request does (ADR-0052 decision 4's argument). `kpi.framework`
  exports `MAX_EXTRAS`.
- **A create carries its KPI set** through kpi.framework's field of the create wizard (`kpiSet`), in the record's
  transaction: `serviceKpis.set` checks the service outside the caller's transaction and would not find a service created in
  it. For the same reason the publication of a created service and every logo are written after the record's transaction
  (`setIcon` reads the service the same way); a logo that fails is tried again at the next run.
- **Stage of a terminated service** is a setting, `terminatedStage`, default `TERM` (the stage vocabulary's key; rule 8),
  not the literal `terminated` of §8.
- **The account** is checked before the SRP is read: missing, deactivated or without Admin stops the run with that reason
  (`no-account`, `account-inactive`, `account-without-admin`), stored and shown on the run report. A run that cannot read the
  SRP is stored with the adapter's reason. In both cases the job attempt fails, so pg-boss retries. Without the key: no
  request, no run row, one log line at info.
- **The logo fetch** is `fetchPublicFile` in `packages/integrations` (a pinned https GET, at most three redirects, each
  checked again; 10 s; capped at core.blob's `MAX_UPLOAD_BYTES`). core.notifications' address-range table moved to
  `packages/integrations/src/address-range.ts`, and the webhook reads it from there.
- **Problem kinds** added: `logo-failed`, `too-many-extras`, `write-failed`; a KPI set slug that names no set is a
  `mapping-invalid` line, and its category counts as unmapped.
- **No retry without a refused field.** The mapping already leaves out what registry.services' own parsers refuse (spec §6,
  "that field kept"); what `update` still refuses fails the record as `write-failed`.
- **Two runs at once** create one service: the link is written only into an open record (or a `new` one without a service),
  else the record's transaction rolls back with its service.

## 9. Sprint 4: mapping pickers, EDAM, release

**Work items**

1. **Unmapped labels:** the admin page lists the host institute labels and service centers of the last run without a
   mapping, each with an organisation picker that writes the setting.
2. **EDAM topics in schema.org:** one `service.profileContributor` entry that builds `category` from the topics as
   `DefinedTerm`s (EDAM URI, label). Operations stay stored, not exposed.
3. **Notice to the provider** when the sync changed a service's KPI set: a `notify.template` of the module.
4. **ADR-0060** (the module, the sync account, the ownership split, the first category as the set and the others as extras) and the entry in
   `implementation.md`; spec and plan marked as built.
5. Playwright: the journey "admin maps an institute, runs the sync, the service appears with its KPI set", on the `full` stack
   (`denbi.srp` is in `full`). The stack unsets `NODE_ENV`, so the module would build the real adapter: the journey needs the
   e2e stack to serve the fixtures of `packages/integrations/src/fixtures/srp/` (a local fixture server as `baseUrl`, or the stub
   chosen by an environment variable of the stack), and never the real SRP.
6. Release as decided in D1.

**Tests:** the contributor's output against the schema.org builder (allowed property, not rejected); the picker writes a
valid setting and a plain user gets 403; the notice is sent once per change.

**As built (2026-12-10), where it differs from the items above:**

- **No write route of the module.** The mappings page (`/admin/srp/mappings`) saves through core.settings' own
  `PUT /settings/denbi.srp` with the version it read (409 on a stale version, then the page reloads). A `settings.check` of
  the module (ADR-0057) refuses, with 422 at `values.<list>.<n>.organisationId`, a host-institute mapping to an
  organisation that is not a provider, a service-center mapping to one that is not a consortium, and one that names no
  organisation; it checks only the rows that changed, so an old row whose organisation went away does not block other
  saves. The only new route is the read `GET /denbi-srp/mappings/unmapped` (`denbi.srp.admin`).
- **What the page lists.** The newest stored run that finished (dry run or sync) is the source; each label, centre and
  category is shown with its number of records when it has no mapping, or a mapping that no longer names an organisation
  of the right type or a KPI set ("invalid"). Creating an organisation is a link to the organisation form.
- **A KPI set slug is not checked on save:** kpi.framework has no trusted read of a set by slug. A slug that names no set
  is still reported by each run (`mapping-invalid`) and shown as invalid on the page.
- **The warnings** count the records of that run that a sync would create (no decision and `autoCreate` on, or decided
  `new` without a service) and write (those plus the linked ones), and are shown when "Stage of a new service" is empty
  while some would be created, or "Contact type" is empty while some would be written.
- **EDAM topics as URIs** (decided 2026-12-10): `category` is a list of EDAM topic URIs (http or https, sorted, at most 50),
  not `DefinedTerm`s. The builder's values and public v1's response type are strings; widening the type is a breaking v1
  change. Nothing in registry.services was widened. A service without topics gets no `category`.
- **The notice** (`denbi.srp.kpis-changed`) is sent when a run changes the KPI set **or** the extras of a linked service, to
  the provider's approved members (`listApprovedMemberIdsAsSystem`), active accounts only, never to the sync's account. A
  service the run creates gets none: its KPI set is part of the create.
- **The e2e journey runs the sync in a second node** (`apps/server/src/testing/run-srp-sync.ts`, like the reminder run;
  decided 2026-12-10) over the fixtures of `packages/integrations`, tagged per base path, with no logo fetch. The stack's own
  server stores `baseUrl` `https://srp.invalid`, so its daily job can never reach the real SRP; the dummy key is stored with
  `set-secret` on the stack only. No "run now" route.
- **Release:** D1 decided (M16b, `0.21.0`). No `release/*` branch was made in this sprint.

## 10. Decisions for the maintainer

| #   | Question                                        | Recommendation                                                                                                                                                                                                                                                                                                   |
| --- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Milestone and version                           | A milestone of its own, like M13b, released as the next minor version after the work in progress.                                                                                                                                                                                                                |
| D2  | Which role the `srp-sync` account holds         | A role the module contributes with only the permissions it needs (create and edit services, set KPI sets, read organisations), not Admin: a leaked session of this account should not be an administrator's. Admin as ADR-0052 did is the fallback if the scoped permissions cannot be granted through a role.   |
| D3  | Module id                                       | `denbi.srp`; the `denbi.` prefix groups de.NBI-only modules (OSIRIS next).                                                                                                                                                                                                                                       |
| D4  | Where the SRP adapter lives                     | `packages/integrations`, as the other external adapters, so an OSIRIS module can reuse its retry and shape-check helpers.                                                                                                                                                                                        |
| D5  | Markdown to plain text without a new dependency | Render with the existing Markdown pipeline and take the text content; no new runtime dependency.                                                                                                                                                                                                                 |
| D6  | Extras a person added to a synced service       | The sync owns only the extras it put there: it stores them per service (sprint 3, in the module's tables), and each run sets the extras to (current extras minus those it put there before) plus the extras of today's categories. A provider's own extra stays; the extras of a category removed in the SRP go. |

**Decided on 2026-12-08:** D2 Admin for now, as ADR-0052 did, because a module cannot contribute a role yet (§1); the narrow
role, which needs a role registry in core.authz (an ADR and a V8 change), is in the backlog. D3, D4 and D5 as recommended.
D1 decided on 2026-12-10: milestone M16b, released as `0.21.0`.

**Decided on 2026-12-09:** a service in several SRP categories is valid and needed. The mapped category with the lowest id gives
the KPI set; the indicators of the other mapped categories' sets join the service as extras (spec §5.1). The problem kind
`several-categories` is gone; the dry run counts such records instead (`withExtras`). D6 as recommended: the sync owns only
the extras it put there (sprint 3). `denbi.srp` is in `full` as well, so that the e2e stack covers it (ADR-0058, amended).

## 11. Risks

| Risk                                                              | Effect                                                    | Mitigation                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Name matching takes longer than planned                           | `autoCreate` stays off; new SRP services are not imported | The dry run in sprint 1 sizes it; the person who matches knows the de.NBI services.                |
| The SRP response changes shape (the OpenAPI is already outdated)  | Records fail the shape check                              | The check reports per record; the run goes on. Fixtures from real responses, not from the OpenAPI. |
| The sync account's permissions are not enough or too broad        | First write fails, or a broad account                     | D2; the account command checks its role before the first run.                                      |
| A secondary category's required indicators become optional extras | Providers skip indicators another category requires       | Spec §5.1 says so; per-service necessity of extras is not modelled (backlog, kpi-framework).       |
| A free-typed host institute lands before the SRP closes the list  | New services wait                                         | Sprint 4's picker; the report names every unknown label.                                           |

## 12. Out of scope (goes to `docs/backlog.md`)

Read-only SRP fields in Scorpion's forms; Markdown descriptions in `registry.services` (needs an ADR); EDAM operations in
schema.org (widen the allow-list); EDAM topic labels as `DefinedTerm`s (a v2 response type); closing "create service" in the `denbi` profile (a setting now, not a profile check, since `full` has the module too); publications from `publication_pmids`;
OSIRIS. See the spec, §7 P2.
