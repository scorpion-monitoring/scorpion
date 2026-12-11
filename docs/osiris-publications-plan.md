# Implementation plan: publications of services from OSIRIS

Status: **built: sprints 1 to 4, 2026-12-10** (D1 to D5 decided; ADR-0061, ADR-0062). The first run on the de.NBI instance is still owed (§3). Milestone **M16c**, released as `0.22.0` (D1). Scope comes from a
brainstorm with the maintainer on 2026-12-10; the decisions taken there are listed in §2 and are not open again.

Size M: **four sprints, one pull request each**. It adds **one module** (`modules/osiris`, package `@scorpion/osiris`, id
`osiris` (D3), `denbi` and `full` profiles, table prefix `osiris_`), **one concept in `registry.services`** (external
identifiers of a service, with a registry of identifier schemes), **one adapter** in `packages/integrations` (the OSIRIS
Portfolio API), **no runtime dependency**, **no public v1 route**, and **two ADRs** (ADR-0061 the service identifiers,
ADR-0062 the import).

## 1. What was found (checked 2026-12-10 on `dev` at `ffee7eb` and in the OSIRIS docs)

The first day of sprint 1 checks each row again on `dev` and writes what it finds different under this table.

### In the source

| Topic                              | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where publications live            | `bibliometrics`: `biblio_publication` holds `(service_id, doi)` unique, `added_by`, `issued`. **No column says where a row came from.** `PublicationsService.add(actor, serviceId, rawDoi)` checks the scoped `bibliometrics.publication.write`, answers 409 with the existing publication's id for a DOI the service lists already, and looks the DOI up at doi.org after its transaction (only while `enabled` is on). `remove(actor, serviceId, publicationId)` removes by id, scoped to the service. |
| `bibliometrics` in `denbi`         | **Not there.** ADR-0058: "de.NBI does not want the publications and citations of `bibliometrics` in its deployment yet"; `profiles/profiles.test.ts` holds `denbi` to "`full` without `bibliometrics`". This milestone needs it (decision D2).                                                                                                                                                                                                                                                           |
| Citations                          | Sent to a source only for a service whose provider opted in (ADR-0056, amended). Imported publications follow the same rule; the import adds no opt-in of its own (§2).                                                                                                                                                                                                                                                                                                                                  |
| Which service an infrastructure is | `denbi_srp_link` maps `srp_id` to `service_id` (unique both ways). `denbi.srp`'s `public.ts` exports a permission, a secret name and an event; **no read of a link**.                                                                                                                                                                                                                                                                                                                                    |
| Identifiers of a service           | **None.** `registry.services` has no table or field for an id in another system.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Writing without a user             | No system actor. `denbi.srp` writes as the account `srp-sync` with Admin (ADR-0060, its plan's D2).                                                                                                                                                                                                                                                                                                                                                                                                      |
| Adapters                           | `packages/integrations/src/http.ts` holds the body cap and `Retry-After` helpers that `srp.ts` uses; Zod is a dependency of the package.                                                                                                                                                                                                                                                                                                                                                                 |
| Branding guard                     | `no-hardcoded-branding.test.ts` forbids "de.NBI" in code strings of modules. A scheme's label cannot say it (§4).                                                                                                                                                                                                                                                                                                                                                                                        |
| Job pages                          | The admin job page lists runs; there is no "run now" button. Commands run a job at once.                                                                                                                                                                                                                                                                                                                                                                                                                 |

**Re-checked on 2026-12-10 on `feature/m16c-service-identifiers` at `f2cd1b7` (`dev` at `74aab27` plus this plan).** Every row
holds. What was found differently or in addition:

- **A writer of `ServicesPublic` can join the caller's transaction.** `ctx.db.tx()` nests through the kernel's AsyncLocalStorage:
  inside another `tx()` it opens a savepoint of it (`packages/kernel/src/db.ts`). A writer sees the caller's writes, and commits or
  rolls back with the caller, when it does its reads through its own `tx` and not through `db`. The SRP plan's "registry.services
  reads the service outside the caller's transaction" is about `update`, `setIcon` and `serviceKpis.set`, which read through `db`.
  `setIdentifier` reads through its `tx`, so §5's move holds as written (`null` on the old holder, then the value on the new one, in
  the caller's transaction); no `move` option was needed (ADR-0061 decision 5).
- **The form of an SRP id.** The adapter's schema takes any string of 1 to 64 characters or a non-negative integer
  (`srpSubmissionSchema.id`), and the matching routes `^[A-Za-z0-9._:-]{1,64}$`. Every submission id of the fixtures and all 146
  ids of the dev instance's copy (`docs/srp-settings/service-srp-ids.tsv`, not committed) are lower-case UUIDs. The scheme's pattern is
  a UUID in either case; a record with another id keeps its link and its writes and is reported (`identifier-failed`).
- **The response that carries a service** to the service page and the edit form is `serviceSchema` in
  `modules/registry-services/routes.ts`, written field by field by `serviceOut` (`GET /services/by-slug/{slug}`, which the page
  loads, `GET /services/{id}`, and the writers `POST`, `PATCH`, the icon and the publication routes). `identifiers` was added to the
  schema, to `serviceOut` and to `ServiceView` (additive).
- **The audit sink hides a payload key named `value`** (core.audit's redaction list), so the identifier's audit payload says
  `identifier`.
- **The sync skips an unchanged record** (same `updated_at` and hash): the identifier step runs outside that skip, else the first run
  after the upgrade would set nothing on records that did not change.
- **The SRP e2e journey tagged SRP ids as `<tag>-<uuid>`**, which the pattern refuses; the second-node sync now puts a hash of the
  tag into the UUID's first group.

**Re-checked on 2026-12-10 for sprint 2 on `feature/m16c-osiris-dry-run` (`dev` at `2da9bd7`, sprint 1 merged).** The rows sprint 2
depends on:

- **`bibliometrics` in `denbi`:** held as the table says (`profiles/denbi.ts`; `profiles/profiles.test.ts` held `denbi` to "`full`
  without `bibliometrics`"). Sprint 2 changed both on purpose (D2, ADR-0058 amended 2026-12-10): `denbi` now equals `full`.
- **`ServicesPublic` reads:** `listIdentifiersAsSystem(scheme)` (by value; `[]` for a scheme no module contributes) and
  `existsAsSystem(id)` are both in `ServicesPublic`. The dry run needs only the first: identifiers cascade with their service, so
  every `serviceId` it returns exists.
- **`normaliseDoi`** lives in `packages/integrations/src/doi.ts` and is exported from the package, which `bibliometrics` imports it
  from too. `osiris` imports it from `@scorpion/integrations`; no `public.ts` is involved.
- **Different from D2's wording:** `bibliometrics`' setting `enabled` is **on** by default (`settings-schema.ts`), not off. What D2
  relies on still holds: citation retrieval is opt-in per provider and everyone starts opted out (ADR-0056, amended), so no DOI goes
  to a citation source, and the Bibliographic KPIs (citations and publications) are written only for opted-in services. With
  `enabled` on, a DOI that is added (by a person, or by the import in sprint 3) is looked up at doi.org for its metadata. ADR-0058's
  amendment says so; the backlog asks whether to keep it on for `denbi`.

### In the OSIRIS Portfolio API ([docs](https://wiki.osiris-app.de/api/portfolio/))

| Topic                            | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instance                         | One OSIRIS instance for the whole installation (decided). The docs name no host: `baseUrl` is a setting. Paths start with `/portfolio/`.                                                                                                                                                                                                                                                                                                                                                         |
| Key                              | Header `X-API-Key` or query `apikey`. **An instance without a Portfolio key configured accepts every request,** so a wrong key is not an error. The adapter sends the header, never the query (keeps the key out of URLs and logs).                                                                                                                                                                                                                                                              |
| Envelope                         | `{ status, count, data }`, `msg` on errors. **`status` is in the body: a missing record can be HTTP 200 with `status: 404`.** Lists page with `limit` and `offset`; `count` is the total before paging.                                                                                                                                                                                                                                                                                          |
| Infrastructures                  | `GET /portfolio/infrastructures`: public ones, `id` is the stored infrastructure id (not the Mongo id).                                                                                                                                                                                                                                                                                                                                                                                          |
| Activities of one infrastructure | `GET /portfolio/infrastructure/{id}/activities` (singular `infrastructure`): every non-hidden activity whose `infrastructures` holds the id, **all types mixed** (publications, lectures, events…), newest first. Fields: `_id`, `type`, `subtype`, `year`, `month`, `day`, `affiliated`, rendered `html`/`print`/`search`. **No DOI, title or authors. No `id` today: only `_id.$oid`** (a known OSIRIS bug, fixed in a future release). No error for an unknown infrastructure: an empty list. |
| Activity detail                  | `GET /portfolio/activity/{id}` (singular), `{id}` the 24-character hex ObjectID. Has `id`, `type`, `subtype`, `year`, `month`, `doi`, `pubmed`, `title`, `authors`, `affiliated`, … `404` (`Activity not found`) for a hidden activity or a subtype not enabled for the portfolio.                                                                                                                                                                                                               |
| Limits                           | No rate limit and no version scheme documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Checked against the docs on 2026-12-10 (sprint 2), not against a real response:** no OSIRIS instance, key or snapshot was at hand
(§3). Read: the Portfolio API's basics, `infrastructures/`, `infrastructures/activities/`, `activities/` and `activities/profile/`
pages of the wiki. Every row holds; what the docs say beyond it or differently:

- **Envelope and errors.** Errors carry `error` (`WrongCall` 400, `PermissionDenied` 403, `DataNotFound` 404) and `msg`. "The helpers
  do not set HTTP status codes": a missing record was HTTP 200 with body `status: 404`. Invalid ObjectIDs or unresolved references
  "can also give non-JSON errors" (the adapter's `not-json`).
- **Paging.** `limit` and `offset`; `count` "keeps the pre-pagination value"; a sliced answer adds `limit` and `offset` fields; an
  offset past the end answers an empty list. No default and no maximum `limit` documented (the adapter asks for 100). The detail
  "should not be paginated" (the adapter sends no `limit` there).
- **Infrastructures** are paged too, sorted by `name`, only `public` ones. Their `id` is a free stored identifier: the docs'
  example is `example-lab`, not a UUID. Whether de.NBI's infrastructures carry the SRP id is still §3's hand check (§2 item 2's
  assumption); the adapter accepts any id of letters, digits and `._:~-` (never `.` or `..`, which would change the path).
- **Activities of one infrastructure:** sorted by year then month, descending; no infrastructure lookup ("the local sample returned
  an empty list"), so an unknown id is an empty list as the table says. **The docs present `_id` without `id` as this list's
  convention**, not as a bug: "context/infrastructure lists retain `_id`", while the global activity list and the detail answer a
  string `id`. If OSIRIS keeps it, `idFallbacks` never reaches 0 and the fallback stays (§13's removal waits for an OSIRIS release
  that sends `id`).
- **Detail:** the docs' example answers `count: 20` next to an object in `data`; the adapter reads the object (or an array of one)
  and ignores `count`. `authors` are `{ id, name, orcid }`, dropped by the parse. 404 `DataNotFound` "Activity not found" for a
  missing, hidden, disabled-subtype or workflow-excluded activity. `year` and `month` are numbers (`JSON_NUMERIC_CHECK`).
- **Key.** OSIRIS' setting is `portfolio_apikey` (not the main API's `apikey`); the local check of the docs' authors passed with a
  wrong key, "indicating that Portfolio authentication was not active in that installation". CORS does not list `X-API-Key`, which
  matters only for browsers.
- **Rendered fields** (`html`, `print`, `icon`) carry HTML and `**PORTAL**` placeholders; the adapter drops them (they name authors).

**Counts of the dry run against the real OSIRIS** (§8's "done when"), 2026-12-10, `https://osiris.denbi.de` with a Portfolio key:
the module's adapter (`createOsirisClient`) and the dry run's counting rules over the 146 SRP ids of the dev instance's copy
(`docs/srp-settings/service-srp-ids.tsv`), not the command on a deployed instance (no test instance with the services was at hand).

| Services with an id | Found in OSIRIS | Not in OSIRIS | Activities | Publications | With a DOI | Without a DOI | Affiliated | `idFallbacks` |
| ------------------- | --------------- | ------------- | ---------- | ------------ | ---------- | ------------- | ---------- | ------------- |
| 146                 | 5               | 141           | 19         | 19           | 18         | 1             | 9          | 19            |

OSIRIS lists five public infrastructures, no unclaimed one, no row of a wrong shape and no bad id; 18 distinct DOIs. Four of the
five infrastructures have no activity yet; CATS has 19 publications.

**Checked against the real responses on 2026-12-10 (sprint 3).** Every row of the tables above holds; what the real answers show
beyond them:

- **The infrastructure ids are SRP ids** (lower-case UUIDs): all five, ACEseq, Alfred, AlignmentAndQCWorkflows, BacDive and CATS,
  are the SRP ids of approved services of the dev instance. §2 item 2 holds (§3's hand check).
- **The activity list** answers exactly the docs' shape: `_id.$oid` and no `id` on every row (so `idFallbacks` is every row), with
  `limit` and `offset` on a page that has rows. **An empty list answers `{ status: 200, count: 0, data: [] }` without `limit` and
  `offset`**; the adapter takes it as complete.
- **The detail** answers an object (`count` 22 to 24, the number of its fields), with `month: null` for one publication (and
  `doi: null` for the same), and fields the docs do not name: `journal`, `fields`, `bibtex`, `ris`, `infrastructures`, `topics`,
  `depts`, `connected_activities`, `news`. The parse drops them; `bibtex`, `ris`, `fields` and `print` name the authors.
- **The infrastructure list is heavy:** each row carries its `description`, and one an `image` object with about 70 KB of base64
  and its uploader's name (135 KB for five rows). Backlog: the body cap.
- The adapter read every real answer without a change. A sanitised copy is the fixture `OSIRIS_REAL_SNAPSHOT`
  (`packages/integrations/src/fixtures/osiris/real/`), next to the invented one, which keeps the cases the real data lacks.

## 2. Decided in the brainstorm (2026-12-10)

1. **One OSIRIS instance**, configured once (base URL setting, key in the secrets store).
2. **An OSIRIS infrastructure is one service (1:1)**, and its id is the service's id in the SRP. Only services approved in the
   SRP count. An infrastructure that no service carries is ignored, without a problem line.
3. **The id lives on the service, not in either module (option C):** `registry.services` stores external identifiers per
   scheme. `denbi.srp` writes the scheme `denbi`; `osiris` reads it. Neither module imports the other. bio.tools ids are the
   expected second scheme.
4. **OSIRIS owns what it imported (mirror):** a publication the import added is removed when OSIRIS stops listing it for
   that infrastructure. A publication a person added is never removed, even when OSIRIS lists the same DOI too.
5. **The id fallback:** read `id`, fall back to `_id.$oid`, so the import works with the current OSIRIS release and the next
   one. Count each use of the fallback so its removal can be planned.
6. **Defaults agreed:** publications without a DOI are skipped and counted; `affiliated` is stored but not filtered on; no
   per-provider opt-in for the import (the citation opt-in still applies).

## 3. Before sprint 1

- [x] D1 to D5 decided (§11, 2026-12-10).
- [ ] The OSIRIS **base URL** and a **Portfolio API key**, with one `curl` of `/portfolio/infrastructures` that answers `200`.
- [ ] Five SRP ids of approved services looked up in OSIRIS by hand: each one is an infrastructure `id`. This tests the
      assumption behind §2 item 2 before anything is built on it.
- [ ] A **snapshot of real responses** for the fixtures: the infrastructure list, the activities of two infrastructures (one
      with a publication without a DOI, one with a non-publication activity) and the details of their publications, with
      the personal data removed (`authors[].name`, `orcid`). It goes under `packages/integrations/src/fixtures/osiris/`.

**At sprint 3 (2026-12-10):** the base URL (`https://osiris.denbi.de`) and a Portfolio key came from the maintainer; the
infrastructure list answered 200. The hand check holds for every infrastructure OSIRIS lists (five, all SRP ids of approved
services, §1). A snapshot was taken and sanitised into `OSIRIS_REAL_SNAPSHOT`; the invented fixtures stay for the edge cases the
real data lacks (only one infrastructure has activities, none of them is no publication, none is hidden). The run on a test
instance (§9's "done when") is still to do.

**Still open after sprint 2 (2026-12-10):** none of the three was at hand. Sprint 2 built the adapter on the shapes of the docs and
wrote **invented** fixtures (`packages/integrations/src/fixtures/osiris/`, said so in their header); the real snapshot is still
owed, and when it comes the fixtures are replaced and the adapter's tests run against it. Sprint 3 needs all three before its
"done when".

## 4. Cross-sprint rules

- `osiris` reads and writes only `osiris_*`. Publications change only through `bibliometrics`' public service; the
  identifiers only through `registry.services`' public service. Both are declared in `package.json`.
- **A failure always errs towards keeping.** A run removes a publication only when the infrastructure's activity list was
  read completely and well-formed in this run (every page, body `status` 200, `count` reached). Anything else marks the
  service as skipped in the report and removes nothing for it.
- One service's import runs as one unit. One failing service never stops a run.
- The key is the secret `osiris.api-key` (`pnpm scorpion set-secret osiris.api-key`). Never in a log line, a report, an
  error message or an API response.
- Tests use the stubbed adapter, never the network.
- A new module in a profile trips repo-wide tests (the profile lists, defect-01, the authorization document with
  `UPDATE_AUTHZ_DOC=1` and its ASVS note, the ESLint boundary exceptions). Sprint 2 handles them. Every sprint runs the
  **full unit suite** before its pull request.
- Each pull request: manifest and README in step, a changeset, `pnpm check`, the touched modules' tests, the full unit suite.

## 5. The model

### `registry.services` (sprint 1, ADR-0061)

| Table                    | Holds                                                                                                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `svc_service_identifier` | `service_id` (foreign key to `svc_service`, cascade), `scheme`, `value`, `set_at`, `set_by`. Primary key `(service_id, scheme)`: one value per scheme per service. **Unique `(scheme, value)`**: one service per id, which also enforces the 1:1 of §2 item 2. |

**Registry `service.identifierScheme`** (rule 7): `{ id, label, pattern, url?, editable }`. `id` matches
`^[a-z][a-z0-9-]{0,31}$`; `pattern` checks a value; `url` is a template (`https://bio.tools/{value}`) for a link on the
service page; `editable: false` means only trusted code writes it and the service form shows it read-only. A value for a
scheme that no module contributes is a 422.

**Service methods** (`ServicesPublic`): `setIdentifier(actor, serviceId, scheme, value | null)`, which needs
`registry.services.service.manage` (Admin) and writes an audit entry; `listIdentifiersAsSystem(scheme)` returning
`{ serviceId, value }[]`; `findByIdentifierAsSystem(scheme, value)`. Setting a value that another service holds is a 409,
unless the call moves it in one transaction (`setIdentifier` on the new service after `null` on the old, inside the
caller's `tx`).

### `denbi.srp` (sprint 1)

Contributes the scheme `denbi` (label "SRP id", because of the branding guard; `editable: false`; pattern the SRP id's form,
checked against the fixtures). The sync **owns the scheme's whole lifecycle**:

- set when a record is linked (or created) and its status action is `update`;
- removed when the status action is `terminate`, when the link is undone, or when the link moves to another service (moved
  in the same transaction);
- kept for `hold` and `report`.

The first sync after the release sets it on every linked, approved service (the writes are idempotent; the run's report
counts them).

### `osiris` (sprints 2 and 3)

| Table                 | Holds                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `osiris_activity`     | One row per OSIRIS publication whose detail was read: `activity_id` (primary key, 24 hex), `doi` (normalised, nullable), `pubmed`, `title`, `subtype`, `year`, `month`, `affiliated`, `fetched_at`, `state` (`ok`, `no-doi`, `not-found`, `failed`). A cache: the detail of a known `ok` activity is never read again. |
| `osiris_import`       | `(service_id, activity_id)` primary key, `publication_id` (nullable), `owned` (the import added the publication), `first_seen_run`, `last_seen_run`. Only `owned` rows are ever removed.                                                                                                                               |
| `osiris_run`          | `id`, `started_at`, `finished_at`, `mode` (`dry` or `import`), `error`, counts and `summary` (services visited, found, skipped; activities, publications, without DOI; added, removed, held; **`idFallbacks`**).                                                                                                       |
| `osiris_problem`      | `run_id` (cascade), `service_id`, `infrastructure_id`, `activity_id`, `kind`, `detail`. Runs older than `runRetentionDays` are deleted.                                                                                                                                                                                |
| `osiris_held_removal` | Removals the circuit breaker held: `run_id`, `service_id`, `publication_id`, `activity_id`, `decided_at`, `decided_by`.                                                                                                                                                                                                |

`service_id` columns are plain `uuid`s checked through `registry.services`, never foreign keys into `svc_*`.

**Settings** (`core.settings`): `baseUrl`, `identifierScheme` (default `denbi`; D3), `holdShare` (default `0.5`) and
`holdMinimum` (default `2`): a run holds a service's removals when they are more than `holdMinimum` **and** more than
`holdShare` of the service's owned imports; `refetchAfterDays` (default `30`, the age after which a `no-doi`, `not-found`
or `failed` activity is read again: OSIRIS may gain the DOI later); `runRetentionDays` (default `90`).

**Permissions:** `osiris.admin` (run report, the held removals). Admin only.

**Events:** `osiris.run.finished` (counts, no personal data).

**Job:** `osiris.import`, weekly (Mondays 02:00 UTC, before the monthly citation refresh of days 1 to 7 at 04:00), retry 3
with backoff, timeout 60 min. Commands `osiris-dry-run`, `osiris-import` and `osiris-account`.

### One service in one run

1. Read every page of `/portfolio/infrastructure/{value}/activities`. Incomplete or malformed: skip the service (§4).
2. For each row: its id is `id`, else `_id.$oid` (count `idFallbacks`); neither, or not 24 hex: a problem line `bad-id`, and
   the row is treated as unseen **and** the service's removals are skipped (an unreadable row may be one that is still there).
   Keep rows with `type === "publication"`.
3. For an activity with no `ok` cache row (or one older than `refetchAfterDays`): read `/portfolio/activity/{id}`, normalise
   the DOI (`normaliseDoi`), store the cache row.
4. For each `ok` activity with no import row: `bibliometrics.add` as `osiris-sync`. 201: import row with `owned: true`. 409
   (the service lists the DOI already, a person's or another activity's): import row with `owned: false` and the existing
   publication's id. Nothing that a 409 points to is ever owned, so nothing a person added is ever removed (§2 item 4).
5. **Removals:** owned import rows whose activity is no longer listed, is no longer a publication, or whose DOI changed. Over
   the hold limit: store them as held and report. Otherwise `bibliometrics.remove` by id, then delete the import row.
6. Mark the rows seen in this run (`last_seen_run`).

A service whose `denbi` id was removed (terminated, unlinked) is not visited. Its imports stay frozen as they are, and its
publications stay.

## 6. Sprint overview

| Sprint | Branch                             | Delivers                                                                                                          | Ends with                                                                  |
| ------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1      | `feature/m16c-service-identifiers` | Identifiers in `registry.services` (table, registry, methods, service page), ADR-0061; `denbi.srp` writes `denbi` | A sync on the test instance sets `denbi` on every linked, approved service |
| 2      | `feature/m16c-osiris-dry-run`      | Adapter, module skeleton, `osiris-sync` account, the dry run, `bibliometrics` in `denbi` (D2)                     | A dry run against the real OSIRIS and its numbers in this plan             |
| 3      | `feature/m16c-osiris-import`       | The import job with the mirror, the guards and the held removals                                                  | Two runs in a row; the second writes nothing                               |
| 4      | `feature/m16c-osiris-report`       | Run report pages, "from OSIRIS" on the publications list, e2e journey, ADR-0062, release                          | The release                                                                |

Sprint 2 needs nothing of sprint 1 except the scheme's value, so they can run side by side; sprint 3 needs both.

## 7. Sprint 1: identifiers of a service

**Work items**

1. ADR-0061: external identifiers as a `registry.services` concept, the scheme registry, who writes a scheme, why not a
   vocabulary (a scheme has behaviour: pattern, URL, editability).
2. Migration for `svc_service_identifier`; the registry `service.identifierScheme`; `setIdentifier`,
   `listIdentifiersAsSystem` and `findByIdentifierAsSystem` (§5).
3. Service page: the identifiers, each linked through its scheme's `url` when it has one. The service form shows the
   `editable: false` ones read-only (no editable scheme exists yet).
4. `denbi.srp`: contributes the scheme `denbi`; the sync and the link routes set, move and remove it as §5 says; the run's
   summary counts the identifiers set and removed. README of both modules.

**Tests:** `setIdentifier` with a denied-permission case, the 409 for a value another service holds, the move in one
transaction and its rollback, a 422 for an unknown scheme and for a value that fails the pattern; the SRP sync: a linked
approved record gets the id, a terminated one loses it, an undone link loses it, a moved link moves it, a second run writes
nothing.

**Done when:** a sync on the test instance sets `denbi` on every linked, approved service, and the service page shows it.

**As built (2026-12-10), where it differs from the items above:**

- **"Done when" over the stub.** No test instance with the real SRP was at hand. `denbi-srp/service/sync.test.ts` proves it with the
  stubbed SRP: the sprint's done-when test of SRP sprint 3 now also checks that the created and the updated service get their SRP id and
  the terminated and held ones do not, and that the second run writes no identifier and no audit entry; "is set by the first run after
  the upgrade" removes the identifiers of a synced instance and shows the next run setting them on unchanged records. The e2e journey
  `apps/web/e2e/srp-sync.spec.ts` sees "SRP id" with the value on the created service's page under `/` and `/a/b`. The run on the
  test instance is still to do.
- **The move** is the caller's transaction (§1 above): `setIdentifier` has no `move` option. Its rollback is tested in
  registry.services (a failing second half, and a caller that fails after both) and in denbi.srp (a refused insert rolls the decision
  back with it).
- **`setIdentifier` answers `{ changed }`**; the value the service holds already writes nothing and no audit entry. The audit actions
  are `registry.services.identifier.set` and `.removed`, subject the service, payload `{ scheme, identifier, previous }`. 422s name
  `scheme` or `value`; an id that is no UUID is 422, an unknown service 404. A value is at most 200 characters.
- **The registry entry** is `{ id, label, pattern, url?, editable }` as §5 says: `label` is one string, not the `labels` of the other
  registries; `pattern` must be an anchored `RegExp` without the flags `g` and `y`; `url` an https template with one `{value}`, the value
  URL-encoded. A scheme contributed twice stops the start. The service view shows only identifiers of contributed schemes, and the
  trusted reads answer nothing for another.
- **Decisions on the matching page.** §5 names undo and a move; "ignore" and "new" after a link also take the record's service away,
  so they remove the id too. A first link sets nothing: the next sync does, knowing the status. The decision's identifier writes are
  done as the deciding admin (Admin holds `…service.manage`), so the audit names a person.
- **`terminate`** removes the id from whichever service holds it. A sync that finds the id on another service than the linked one
  moves it.
- **Counting.** `identifiersSet` and `identifiersRemoved` in the run's summary, `identifiers: { set, removed }` in the sync's report,
  the job's result and the command's output. The event `denbi.srp.run.finished@1` is unchanged. New problem kind `identifier-failed`
  ("SRP id not set or removed").
- **The scheme `denbi`** has no link: the SRP has no public page per record (backlog). `denbi.srp`'s `public.ts` exports nothing new:
  the OSIRIS module reads the scheme through registry.services and its own setting.

## 8. Sprint 2: the module, the adapter and the dry run

**Work items**

1. **Adapter** `packages/integrations/src/osiris.ts`: `listInfrastructures()`, `listActivities(infrastructureId)` (all pages
   with `limit`/`offset` until `count`), `getActivity(id)`. Header `X-API-Key`; body `status` checked, not only the HTTP
   status; timeout 10 s per request; capped retry on 429 and 5xx with `Retry-After`; a maximum body size; a Zod shape check
   per row. **The id rule lives here only:** the row schema accepts `id` or `_id.$oid` and returns `{ id, idSource: 'id' |
'oid' }`. A stub reading the fixtures.
2. **Module skeleton** `modules/osiris`: manifest, `public.ts`, README, the migrations of `osiris_activity`, `osiris_run`,
   `osiris_problem`. Added to `denbi` and `full`; `nfdi` leaves it out. `bibliometrics` added to `denbi` (D2), with
   ADR-0058 amended and `profiles/profiles.test.ts` changed on purpose. The repo-wide guards (§4).
3. **The account:** command `osiris-account` finds or creates `osiris-sync` as `srp-account` does (Admin, as ADR-0060's D2;
   never gives a role to an account it found).
4. **Command `osiris-dry-run`:** reads the services with an identifier of `identifierScheme`, reads the infrastructure list,
   and for each service the activities and the details of new publications (filling the cache is allowed in a dry run; it
   is not a write to any service). Stores a run with mode `dry` and its problems: `not-in-osiris` (a service whose id OSIRIS
   does not list; a notice, not an error), `no-doi`, `bad-id`, `fetch-failed`. Prints the counts. Writes no publication.

**Tests:** the adapter against the stub: both id shapes, a row with both (the `id` wins), a row with neither, paging, a 429,
an HTML error page, HTTP 200 with body `status: 404`, a key that never appears in an error or a log line; the dry run against
a Testcontainers database with the stub; the account command.

**Done when:** the dry run has run against the real OSIRIS, and its counts are written under §1: services with an id, found
in OSIRIS, activities, publications, with and without a DOI, affiliated, and `idFallbacks` (expected: every row, on the
current OSIRIS release).

**As built (2026-12-10), where it differs from the items above:**

- **"Done when" over the stub.** No OSIRIS address or key was at hand (§3), so the dry run has not run against the real OSIRIS and
  §1's table of real counts is empty. `osiris/service/dry-run.test.ts` proves it over the stubbed adapter and the invented
  fixtures (Testcontainers): the counts, each problem kind, a service whose id OSIRIS does not list, no publication written
  (`biblio_publication` unchanged, with a publication a person added), the cache filled and an `ok` activity not read again (and the
  others read again after `refetchAfterDays`), a failed list or detail, nothing without the key or the address, the rollback of the
  run's store, and the key in no report, row, printed line or log line.
- **The adapter** (`packages/integrations/src/osiris.ts`) returns `{ status: 'complete', count, pages, rows, invalid }` or
  `{ status: 'failed', reason }` for the lists (sprint 3's complete-read rule): `complete` only when every page answered body
  `status` 200 and the rows reached the first page's `count` without it changing; a page that ends early, a changed `count` or more
  rows than `count` is `incomplete`. A row of a wrong shape is listed in `invalid` with `kind` `bad-id` or `bad-row` and does not
  make the read incomplete (sprint 3 blocks the service's removals on a `bad-id`). The detail is `ok`, `not-found` (body or HTTP 404) or `failed`. The id rule: `id` when the row has one (a present but malformed `id` is a bad id even next to a good `_id`),
  else `_id.$oid`; stored lower case. Rows keep `type`, `subtype`, `year`, `month`, `day` and `affiliated`; the rendered `html`,
  `print` and `search` and the detail's `authors` are dropped (they name people). The **stub** is the real client over a `fetch`
  that serves the fixture's envelopes, paged by `limit` and `offset`, so it runs the same envelope check, paging and parse; it
  counts its calls. Infrastructure ids are checked before they go into the path.
- **Base address.** Empty by default (the docs name no host): without it, as without the key, the dry run makes no request and
  stores no run, and the command prints one line. A path prefix is kept (`https://host/api` → `https://host/api/portfolio/…`).
- **Problem kinds:** the four of the item and **`bad-row`** (a row with an id whose other fields are of a wrong shape, also a row of the infrastructure list), which the
  item did not name. A detail that OSIRIS does not show (`not-found`) is reported as `fetch-failed` with detail `not-found`.
- **`osiris_run`** has columns for every count of §5 (`services`, `found`, `skipped`, `activities`, `publications`,
  `without_doi`, `added`, `removed`, `held`, `id_fallbacks`, `problems`) and `summary` for the rest, so sprint 3 adds no column; a
  dry run leaves `added`, `removed` and `held` at 0. `idFallbacks` counts the list rows read through `_id.$oid` (per service, as the
  other row counts); the detail's own id is not counted. `osiris_problem` has no `action` column (the SRP's has): the kind says it.
- **The cache** (`osiris_activity`) stores the normalised DOI (`state` `ok` exactly when there is one, a table check), `pubmed` as
  text, `title`, `subtype`, `year`, `month`, `affiliated`. A failed read never replaces a row an earlier read stored. A detail is
  read at most once per run, also when two services list it.
- **No permission yet.** `osiris.admin` is left to sprint 3, the first code that checks it (`releaseHeld`): nothing of sprint 2
  checks a permission (both commands are an operator's with a shell), and a permission no code checks would only show up in the
  role editor. No route, so `docs/security/authorization.md` is unchanged and there is no ASVS note.
- **No event yet.** `osiris.run.finished` is left to sprint 3: its payload carries the import's `added`, `removed` and `held`, and
  a schema published now with them always 0 would fix a contract before the run that fills it exists.
- **`bibliometrics` is not a declared dependency yet** (only a dev dependency, so the tests prove that no publication is written):
  nothing of sprint 2 calls it. Sprint 3 declares it with its first call. `registry.services` provides the scheme's services; the
  tests contribute the scheme `denbi` through a fixture module, as `denbi.srp` does in a profile.
- **`makeService`** of `packages/testing` takes `identifiers` (by scheme), so tests set an identifier without SQL.
- **The account** is a copy of `denbi.srp`'s with the username `osiris-sync` (neither module may import the other; backlog: one
  helper once a role registry exists).
- **Profiles (D2):** `denbi` gained `bibliometrics` and `osiris` and now **equals `full`**; `profiles/profiles.test.ts` holds
  `denbi` to "every module of `full`, in the same order", `nfdi` to "`full` without `bibliometrics`, `denbi.srp` and `osiris`", and
  `osiris` after the modules it reads. `useIdentityApp` has an `osiris` option, which `authorization-doc.test.ts` turns on, so
  sprint 4's routes land in the document without another change. The branding guard is content with the scheme id `denbi` (an id
  in a code string, not the network's name).

## 9. Sprint 3: the import

**Work items**

1. Migrations for `osiris_import` and `osiris_held_removal`.
2. **Job** `osiris.import` and command `osiris-import`, following §5 "One service in one run" as the `osiris-sync` account.
   The account is checked before OSIRIS is read (missing, deactivated, without Admin: the run stops with that reason, as in
   `denbi.srp`). Without the key: no request, no run row, one log line.
3. **The guards:** removals only after a complete read (§4); the hold limit (`holdShare`, `holdMinimum`); a `bad-id` row
   blocks the service's removals.
4. **Held removals:** service method `releaseHeld(actor, runId, serviceId)` (needs `osiris.admin`) removes them through
   `bibliometrics.remove` **as the admin who released them**, so the audit names a person; `dismissHeld` keeps the
   publications and turns their import rows into `owned: false`.
5. Event `osiris.run.finished`.

**Tests:** the integration tests of §2 items 4 and 5: a new publication is added and owned; a DOI a person added earlier is not
owned and survives when OSIRIS drops it; an owned one OSIRIS drops is removed; a changed DOI removes the old and adds the new; a
non-publication activity is ignored; a publication without a DOI is counted and never added. The guards: a page that fails
halfway, body `status: 404`, an empty list where there were five (held), one `bad-id` row: nothing is removed in each. A
second run over the same stub writes nothing and emits only its own event. One failing service does not stop the others.
`releaseHeld` with a denied-permission case and a rollback case. A person removes an owned publication by hand: the next run
adds it again (D4).

**Done when:** on the test instance, a run adds the publications OSIRIS lists for the services with an id, a second run
writes nothing, and removing a test activity's infrastructure tag in OSIRIS removes its publication at the next run.

**As built (2026-12-10), where it differs from the items above:**

- **"Done when" over the real snapshot, not on the test instance.** No test instance with the services was at hand.
  `osiris/service/import.test.ts` ("§9's done when") runs the import over the sanitised real snapshot (Testcontainers, two services
  carrying the CATS and ACEseq ids): the first run adds 18 publications (one without a DOI skipped), the second writes nothing (no
  publication, no audit entry, only its own event), and dropping one activity from CATS' list (its tag removed) removes its
  publication at the next run. The run on the test instance stays to do.
- **The id a 409 points to (step 0.2).** `bibliometrics`' `Conflict` carries the id only in its message, and none after a race of
  two adds (unique violation). The import never parses the message: `bibliometrics` gained the trusted read
  `publications.findByDoisAsSystem(serviceId, dois)` (ids by normalised DOI, through the caller's transaction when there is one),
  documented in its README and tested (another service's never answered, the race, inside a transaction). The import also uses it
  before any add, to link a DOI the service lists already without calling `add`, and to see that a person removed an owned
  publication (D4: added again) or added it again (theirs: not owned).
- **The unit of one service (step 0.3).** `add` and `remove` join a caller's transaction: their `db.tx()` becomes a savepoint
  of it (the kernel's AsyncLocalStorage, as ADR-0061 decision 5), tested in `bibliometrics`. But `add` reads through `db`, and looks
  the DOI up at doi.org before it returns, so one transaction per service would hold a connection across every lookup and hide
  the service's own uncommitted publications from `add`'s duplicate check. **The unit is one publication:** its write through
  bibliometrics and its `osiris_import` row in one transaction of `osiris`, so neither is ever left without the other. §4 still
  holds: every write of a service is planned after its complete read and before any write; the adds go first and a failed add
  stops the service's removals for the run; a failing service is caught, reported (`write-failed`) and the run goes on; a crash
  mid-service leaves whole units only, and the next run continues from them.
- **A changed DOI (decided with the maintainer).** §5's table said an `ok` detail is never read again, which made step 5's "DOI
  changed" unreachable. Every detail, one with a DOI too, is now read again after `refetchAfterDays` (dry run and import alike;
  sprint 2's test changed). `osiris_import` has a column **`doi`**, the DOI the row stands for, which the plan's list did not name.
  A changed DOI adds the new one first, then removes the old (one unit); a detail now without a DOI removes an owned publication; a
  detail not shown or failed keeps the row as it is.
- **Two activities, one DOI.** The second gets a row from the 409, not owned. When the owning activity goes while the other stays,
  the other row takes the ownership over and nothing is removed; the publication goes when the last one goes.
- **The hold limit** counts the owned rows whose publication would be removed, against the service's owned rows. Held and blocked
  removals leave their rows as they were (not marked seen), so `releaseHeld` can tell a removal still due from one a later run saw
  again (`stale`, by the UUIDv7 order of the runs). Non-owned rows of activities that are gone are deleted with the removals (under
  the same guards); they never remove anything.
- **Held removals.** `osiris_held_removal` has a `decision` (`released`, `dismissed`) next to `decided_at` and `decided_by` (a
  check: all three or none). `releaseHeld` and `dismissHeld` answer `{ removed, kept, gone, stale }`: 403 without `osiris.admin`,
  422 for an id that is no UUID, 404 when the run held nothing of the service, 409 when it was decided. Each is one transaction
  with the audit entry `osiris.held.released` or `.dismissed` (subject the run); the removals are bibliometrics' as the admin. No
  command (backlog).
- **New problem kinds** `write-failed`, `removals-held` and `removals-blocked`; the import's summary adds `linked`, `writeFailed`
  and `blocked`. The event's payload is the one the sprint named; the dry run emits it too.
- **The doi.org lookup (step 0.4).** `bibliometrics`' default is unchanged. One lookup per DOI added, none when its metadata is
  stored `ok` already (another service's add of the same DOI): 2 for 3 adds in the stub test, **18** for the real snapshot's first
  run, so the de.NBI instance's first import costs 18 lookups.
- **The account and permissions (step 0.5).** Admin holds every permission, so `osiris-sync` holds the scoped
  `bibliometrics.publication.write` on any service; `remove` deletes by id and service and answers 404 for another service's
  publication (bibliometrics' tests). `osiris.admin` is Admin only: no role grant, no route, so the token tree and
  `docs/security/authorization.md` are unchanged (`authorization-doc.test.ts` passes).
- **The job** has the plan's schedule, retry and timeout. In the e2e stack (no address, no key) it logs one line at info and stores
  nothing. **`makeOsirisImport`** joined `packages/testing`.

## 10. Sprint 4: report, origin on the list, release

**Work items**

1. **Pages** through `ui.routes`: `/admin/osiris/runs` and `/admin/osiris/runs/:id` (counts, problems by kind, the held
   removals with "Remove" and "Keep"). Routes `GET /osiris/runs`, `GET /osiris/runs/{runId}/problems`,
   `POST /osiris/runs/{runId}/held/{serviceId}/release` and `.../dismiss`, all `osiris.admin`.
2. **"From OSIRIS" on the publications list:** a registry of `bibliometrics`, `biblio.publicationOrigin`
   (`(serviceId, publicationIds) → { publicationId, label, hint }[]`), that `osiris` contributes. The list shows the label
   with the hint "Change this publication in OSIRIS; it comes back at the next import otherwise" (D4). `bibliometrics`
   learns nothing about OSIRIS.
3. **ADR-0062:** the import, the mirror and its guards, the id fallback, the account, `bibliometrics` in `denbi`
   (amending ADR-0058). `implementation.md` entry; this plan marked as built.
4. Playwright: an admin sees a run's report, releases a held removal, and a provider member sees "From OSIRIS" on a service's
   publications; a plain user gets 403 on the report. Run as the SRP journey does: the import in a second node over the
   fixtures, `baseUrl` `https://osiris.invalid` on the stack, under `/` and `/a/b`.
5. Release (D1).

**Tests:** the contract tests of the new routes; the registry contribution through the list route; loaders throw, never
return errors.

**As built (2026-12-10), where it differs from the items above:**

- **The routes (step 0.1).** Five, all `osiris.admin`, internal, `no-store`, page size at most 100: `GET /osiris/runs` (with
  `heldOpen`, the undecided held sets of each run), `GET /osiris/runs/{runId}/problems` (with `run` and `kinds`, as `denbi.srp`'s
  report; `kind` filters), a separate **`GET /osiris/runs/{runId}/held`** (one item per service, by name then id, with the
  publications' DOIs and titles and the decision) and the two `POST`s, which answer `{ removed, kept, gone, stale }`, 404 or 409
  and are audited by the pipeline too. The service (`service/runs.ts`) checks `osiris.admin` again. Names come from
  `registry.services`' `findByIdsAsSystem`; DOIs and titles from a new trusted read of `bibliometrics`,
  `publications.findByIdsAsSystem(serviceId, ids)` (scoped to the service, tested, in its README).
- **The registry's contract (step 0.3).** The label and the hint are `{ en, de? }` texts, not strings: bibliometrics has no
  catalogue of a contributor's words, and the page picks the locale. A contribution gets the service's id and one page of
  publication ids (a trusted call, no actor) and answers only for those; bibliometrics drops anything else, logs an entry that
  throws, and shows every entry's label in registry order (two contributions, two labels). The list route answers `origins`
  (`[]` without a contribution; tested through the route with and without `osiris` in the app).
- **The label on linked publications.** A publication a person added that OSIRIS lists too is **"Also in OSIRIS"**, with a hint
  of its own (removed here, it comes back at the next import while OSIRIS lists it): the D4 hint would be wrong for it, since the
  import never removes it. A kept (dismissed) one gets no label. The hint shows only to those who may change the publication.
- **Old held sets (step 0.4).** `import.ts` changed: an import that reads a service completely and is not stopped by a bad id or
  a failed add deletes the service's undecided held sets of earlier runs, in the transaction that stores the run (tested both
  ways); the page shows a note on it. ADR-0062 decision 8.
- **The journey** (`apps/web/e2e/osiris-report.spec.ts`) runs the import in a second node (`apps/server/src/testing/run-osiris-import.ts`)
  over the invented fixtures, with the stub adapter and a stub DOI resolver, under `/` and `/a/b`. Each run tags the aligner's
  infrastructure id so the two base paths do not share it; the admin sets `holdMinimum` to 1 so an empty list holds the two
  removals. The stack stores `baseUrl` `https://osiris.invalid` and no key, so the job keeps doing nothing there.
- `makeOsirisRun` and `makeOsirisHeldRemoval` joined `packages/testing`. The navigation entry is "OSIRIS imports" (order 46,
  after the SRP's).

## 11. Decisions for the maintainer

| #   | Question                                            | Recommendation                                                                                                                                                                                                                                                   |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Milestone and version                               | M16c, released as `0.22.0`.                                                                                                                                                                                                                                      |
| D2  | `bibliometrics` in the `denbi` profile              | Add it, which reverses ADR-0058's reason. With `enabled` off and every provider opted out (the default), de.NBI gets publications and the publications KPI only; no DOI goes to a citation source until a provider opts in.                                      |
| D3  | Module id                                           | `osiris`, not `denbi.osiris`. With the infrastructure id read from a configurable identifier scheme, nothing in the module is specific to de.NBI, and an NFDI instance that runs OSIRIS could use it. This revises the SRP plan's D3 ("`denbi.` … OSIRIS next"). |
| D4  | A person removes a publication that the import owns | It comes back at the next run: OSIRIS is the record (§2 item 4), and the list says so (sprint 4). The alternative, a per-service suppression list, is in §13 if this turns out to annoy providers.                                                               |
| D5  | The account                                         | Its own account `osiris-sync` with Admin, as `srp-sync`, so the audit tells the two apart. The narrow role waits for the role registry (backlog).                                                                                                                |

**Decided on 2026-12-10:** D1 to D5 as recommended. D2 amends ADR-0058 (in sprint 2, with the profile change); D3 revises
the SRP plan's D3.

## 12. Risks

| Risk                                                                                   | Effect                                                          | Mitigation                                                                                                           |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| An OSIRIS infrastructure id is not the SRP id for some services                        | Those services get nothing, or (worse) another service's papers | The check in §3; the dry run's `not-in-osiris` count; unique `(scheme, value)` keeps one id on one service.          |
| OSIRIS answers "nothing" when something went wrong (no key enforced, body-only errors) | Every imported publication removed                              | §4's complete-read rule, the body `status` check, the hold limit, `bad-id` blocking removals.                        |
| The next OSIRIS release changes more than the id                                       | Rows fail the shape check                                       | Per-row check, reported; the run goes on. Fixtures from real responses.                                              |
| The first run adds hundreds of publications, each with a doi.org lookup                | A slow first run                                                | One lookup per DOI is cached across services; the job's timeout is 60 min; the dry run in sprint 2 gives the number. |
| Providers remove imported papers by hand and see them come back                        | Confusion, support requests                                     | The "From OSIRIS" hint; D4's alternative is ready.                                                                   |

## 13. Out of scope (goes to `docs/backlog.md`)

Removing the `_id.$oid` fallback once `idFallbacks` is 0 for a month after the OSIRIS release that fixes the id;
PubMed-only publications (a DOI through NCBI's ID converter); a suppression list for removed imports (D4's alternative);
the scheme `biotools` and editable identifiers in the service form; identifiers in public API v1 (additive) and as Schema.org
`identifier`; filtering by `affiliated`; sending KPIs or metrics to OSIRIS; other OSIRIS activity types (lectures,
software, events) as KPIs.
