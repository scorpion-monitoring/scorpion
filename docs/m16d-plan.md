# Implementation plan: several KPI sets per service, with a main set

Status: **in progress** (sprints 1 to 3 built 2026-12-15, the release is open). Milestone **M16d**, proposed release `0.23.0` (D1). Scope comes from a brainstorm with the
maintainer on 2026-12-14 and the [spec](kpi-multi-set-spec.md); [ADR-0063](adr/0063-several-kpi-sets-per-service-with-a-main-set.md)
records the architecture. The decisions taken in the brainstorm are listed in §2 and are not open again.

Size M: **three sprints, one pull request each**. It changes **two modules** (`kpi.framework`, `denbi.srp`), adds **one table**
(`kpif_service_additional_set`), **no module**, **no runtime dependency**, **no public v1 route**, and **one ADR** (ADR-0063,
moved to Accepted in sprint 1).

## 1. What was found (checked 2026-12-14 on `release/0.22.0` at `53ae311`)

The first day of sprint 1 checks each row again on `dev` and writes what it finds different under this table.

| Topic                          | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The set of a service           | `kpif_service_set`, primary key `service_id`, `set_id` not null `on delete restrict`, `updated_by`. Extras in `kpif_service_extra_indicator` (at most `MAX_EXTRAS` = 200), always `EXTRA_NECESSITY` = `optional`.                                                                                                                                                                                                                             |
| The rule of the effective list | `mergeEffective(setRows, extras)` in `service/merge.ts`: pure, imported by the browser (the wizard draws the list before the service exists). Rows carry `source: 'set' \| 'extra'`. `effectiveOf(db, { setId, extraIds })` is the one query that reads the tables and applies it; `effectiveSet` and `kpisInPeriod` both go through it.                                                                                                      |
| The order of necessities       | Already in code: `relationOf` and `strongerRelation` in `service/rdf.ts` (`mandatory` → `mandatoryFor`, `recommended` → `recommendedFor`, every other term `appliedTo`, strength 2/1/0). The vocabulary `necessity` is seeded with `mandatory`, `recommended`, `optional` (core.settings README). Vocabulary terms have `sortOrder` but no other attribute.                                                                                   |
| The writer                     | `createKpisWriter(ctx).write(tx, serviceId, input, by)` in `service/service-kpis.ts`: advisory lock per service, drops extras the set holds, writes set and extras, appends history, emits `kpi.serviceSet.changed@1` with `fields` (`set`, `extras`). Used by `serviceKpis.set` (the `PUT` route) and by the wizard field `kpiSet` (`service/contributions.ts`) inside registry.services' create transaction.                                |
| `serviceKpis.set`              | Order 404 → 403 → 422; `kpi.framework.service.kpis.edit` scoped to the service (Admin, approved provider managers through `kpiPolicy`). Input `serviceKpisSchema` is a `z.strictObject` `{ setId, extras }`. A foreign-key failure between check and write becomes 409.                                                                                                                                                                       |
| The event and the audit        | `kpi.serviceSet.changed@1` is a strict object `{ serviceId, setId, fields, actorId }`; `fields` is any list of names (≤ 30). core.audit logs it (`decisions.ts`), so **the audit of a KPI change is this event**: a confirmation without a change of set must emit it too, or it goes unaudited.                                                                                                                                              |
| History                        | `kpif_service_kpi_history` (`set_id`, `extras uuid[]`, `valid_from`, `valid_to`, `changed_by`), append-only by trigger (closing `valid_to` is the only update). `kpisInPeriod` returns `{ setId, extras, validFrom, rows }`.                                                                                                                                                                                                                  |
| Readers of the main set        | `kpi.impact` through `evaluationOfServiceAsSystem` (the headline of the service's set). `servicesOfSetAsSystem` has **no caller** outside the module. The service list's **facet** "KPI set" (`kpiSetFacet`, order 50) filters and counts by `kpif_service_set` only.                                                                                                                                                                         |
| Readers of the effective list  | `kpi.analytics` and `kpi.ingestion`'s reminder through `effectiveIndicatorsAsSystem`; `kpi.ingestion`'s period checks through `kpisInPeriod`; v1 `GET /indicators?service=` through `effectiveSet`. All get the union without a change of their own.                                                                                                                                                                                          |
| Deleting a set                 | `sets.ts` refuses (409) a set that a row of `kpif_service_set` names; the key refuses as the last guard.                                                                                                                                                                                                                                                                                                                                      |
| `denbi.srp`'s categories       | `categorySets()` in `service/category.ts` (pure): lowest mapped category id → set, the others → `extraSets`; `extraIndicators()` turns them into extras. `kpiChange()` in `sync.ts` keeps the provider's own extras by subtracting `denbi_srp_sync_extra`; `storeAdded()` rewrites that table.                                                                                                                                                |
| `denbi.srp`'s create           | A created service gets its set through the wizard field: `input.kpiSet = { setId, extras }` in registry.services' `create`, in the record's transaction, because `serviceKpis.set` checks the service outside that transaction. **So a proposed main set on a created service must go through the wizard field.**                                                                                                                             |
| `denbi.srp`'s skip             | A record is `unchanged` when its hash (`outcome`, `serviceId`, fields, provider, consortia, center, **`kpis`**, markdown, EDAM) and `updated_at` match the stored ones. The `kpis` part changes shape in sprint 2, so every linked record's hash changes once and the first run after the upgrade visits every record (§5.3). A person's change of sets is not in the hash: the sync does not see it until the SRP record changes (as today). |
| The notice                     | `deps.notice.notify(tx, { serviceId, serviceName, providerId, kpiSet, previousSet, setChanged, extras, actorId })`, the template `denbi.srp.kpis-changed`, in the record's transaction.                                                                                                                                                                                                                                                       |
| UI                             | `ui/ServiceKpis.svelte` (215 lines, the service section), `ui/KpiEditor.svelte` (303, set picker and extras), `ui/KpiSetWidget.svelte` (the wizard step). e2e `apps/web/e2e/kpi-framework.spec.ts` has the journey "a service with a KPI set and an extra" and **a test that counts the calls** the KPI parts make on the service page and in the wizard step: a new read there breaks it.                                                    |
| Factories                      | `makeIndicator`, `makeKpiSet` in `packages/testing/src/kpi.ts`. No factory for a service's sets: tests call the writer.                                                                                                                                                                                                                                                                                                                       |

**Checked again on 2026-12-15 on `dev` at `d5291e8`** (the merge-back of `0.22.0`: the same tree as `53ae311`). Every row holds, with these
corrections and additions:

- **Factories:** there are some. `makeServiceKpis` (a service's set and extras, inserted directly) and `makeServiceKpiHistory` exist in
  `packages/testing/src/kpi.ts`; both get the additional sets in sprint 1.
- **Public v1 reads the main set too.** The facet entry `kpi-set` carries a `v1` part: the field `category` of `GET /api/v1/services` is the name of
  the service's set, and the `category` filter uses the facet's own condition. So D2 reaches the public filter (see "As built", §7).
- **The history's trigger compares its columns by name** (`0002_service_kpi_history.sql`), so it does not cover a column added later.
- **The response schema of `GET` and `PUT /kpi/services/{id}/kpis` requires `canChangeSet`**, a field the server has never sent and nobody reads
  (left from M9 sprint 3).
- **A new route touches `docs/security/authorization.md`** (its table is generated from the live routes and a test compares them). That file is in the
  ASVS scope (`docs/security/**`), for every chapter: the label of §4 is needed for that reason too.

**Checked again on 2026-12-15 on `dev` at `cea6cce`, for sprint 2.** The rows on `denbi.srp` hold, with these corrections:

- **Not every linked record is visited by the first run.** The hash of a record that `terminate`s holds no KPIs, and that of a record without a mapped
  category holds `kpis: null` before and after, so neither changes. Ignored, broken, held and failing records are not converted either. "The first run
  visits every record" and "`denbi_srp_sync_extra` is empty afterwards" do not hold in general (§5).
- **The hash also held the set's name and its indicators**, so an Admin's edit of a KPI set made every record of it be visited again.
- **`updated_by` of `0.22.0` is who chose the set:** its writer stamped it only when the set changed, never for a change of the extras.
- **A queued mail is stored as rendered text** (`enqueueTemplate` renders when it is called, the inbox item too), so a change of the template's schema
  does not touch mails that are already queued.
- **`withExtras` of the dry run has one reader, the command's report of the same run.** The mappings page reads only the categories, institutes and
  centers of a stored summary.

## 2. Decided in the brainstorm (2026-12-14)

1. **A main category exists** for every service; the categories are facets of one service, and the main one gives the headline.
2. **The effective list is the union** of the service's sets, the strongest necessity winning, plus the extras.
3. **The order is `mandatory` > `recommended` > `optional`**, the semantic one.
4. **Extras stay `optional`**: providers cannot raise a necessity.
5. **The main set is proposed, then confirmed.** The first category that arrives is chosen as a heuristic; the provider's managers
   or an Admin confirm it or pick another.
6. **No fixed order of categories** in the settings (rejected: it is the lowest-id rule with another list).
7. **The SRP will provide the main category** as metadata (pursued by de.NBI); when it does, it replaces the heuristic.
8. **History:** behaviour unchanged, but documented: an edit of a set changes the past lists of every service that had it.

## 3. Before sprint 1

- [x] D1 to D6 decided (§10, 2026-12-14).
- [x] ADR-0063 reviewed; status moves to Accepted with the decisions of §10 (2026-12-15, sprint 1).
- [x] A copy of the dev instance's database for the upgrade check (§8, and §9 item 6), taken after the last SRP run of `0.22.0` (2026-12-15, before any
      M16d code started against it; kept outside the repository).

## 4. Cross-sprint rules

- `denbi.srp` changes sets only through `kpi.framework`'s public service or its wizard field; it never reads `kpif_*`.
- `mergeEffective` stays pure and importable by the browser: no database, no import from `effective.ts`.
- `necessityRank` is the **one** place that orders necessities; `rdf.ts` and `merge.ts` both call it.
- Every write of a service's sets runs inside the writer, under its advisory lock, with the history row and the event in the same
  transaction.
- A service with one set and no additional sets gives exactly today's effective list, event and history row. A test in sprint 1
  holds that (§6, "unchanged for one set").
- Each pull request: manifest and README in step, a changeset, `pnpm check`, the touched modules' tests, **the full unit suite**
  (repo-wide guards live in other packages), and `pnpm openapi:generate` when a route schema changed.
- ASVS: neither module is a scoped path. Each PR carries the label `asvs-no-impact` and _"ASVS impact: none because only
  kpi-framework and denbi-srp change; the new route reuses the scoped permission `kpi.framework.service.kpis.edit` and its
  policy"_.

## 5. The model

### `kpi.framework` (sprint 1)

```text
kpif_service_set                 (unchanged key)  + main_confirmed_at timestamptz null   -- null = proposed
                                                  + main_confirmed_by uuid null
kpif_service_additional_set      service_id uuid, set_id uuid → kpif_kpi_set on delete restrict,
                                 primary key (service_id, set_id), index (set_id)
kpif_service_kpi_history         + additional_sets uuid[] not null default '{}'  check cardinality ≤ 20
```

- `MAX_ADDITIONAL_SETS = 20`, exported from `public.ts` next to `MAX_EXTRAS`.
- `necessityRank(term): 0 | 1 | 2` and `strongerNecessity(a, b, preferA)` in a new pure file `service/necessity.ts`;
  `relationOf`/`strongerRelation` in `rdf.ts` are rewritten on top of it (same outputs; the RDF snapshot tests prove it).
- `mergeEffective({ main, additional }, extras)`: `main` and `additional` are lists of `{ setId, setName, rows }`. Each row of the
  result gets `sets: { setId, necessity }[]` (main first, then by set name). Ties of equal rank: the main set's term, then the first
  set by name. Extras that any set holds are dropped.
- `effectiveOf(db, { setId, additionalSetIds, extraIds })`; `EffectiveSet` gains `additionalSets` and `main: 'proposed' | 'confirmed' | null`.
- `serviceKpisSchema`: `{ setId, additionalSetIds?: uuid[] ≤ 20, extras }`, still strict. Absent `additionalSetIds` keeps the
  stored ones.
- The writer: `write(tx, serviceId, input, by, { mainProposed?: boolean })`.
  - `setId: null` with additional sets → 422 `additionalSetIds`.
  - The main set listed in `additionalSetIds` is dropped; duplicates count once.
  - Main state: `mainProposed` → `main_confirmed_at` null; else a **different** main set → confirmed by `by`; the same main set →
    state kept.
  - `fields` gains `additionalSets` and `main` (main state changed). History row when `set`, `additionalSets` or `extras` changed;
    the event whenever `fields` is not empty.
- `serviceKpis.confirmMain(actor, serviceId, { setId })`: same checks as `set` (404 → 403 → 422). `setId` must be the main set or
  an additional set (422 `setId`). An additional `setId` swaps with the main set. Result confirmed by the actor. Emits the event
  with `fields` `['main']` (plus `set`, `additionalSets` on a swap); history only on a swap.
- Route `POST /kpi/services/{id}/kpis/main`, body `{ setId }`, same permission pattern as `PUT` (plain `set.read` at the route,
  the scoped check in the service, ADR-0034), audited through the event.
- The wizard field `kpiSet` accepts `{ setId, additionalSetIds?, extras, mainProposed? }` (D3).
- Trusted read `mainStateAsSystem(serviceId)`: `{ setId, confirmed, confirmedBy, updatedBy } | null`, for the upgrade (§5.3).
- `kpisInPeriod` returns `additionalSetIds`.
- `sets.ts` delete: 409 also when an additional set names it.
- The facet "KPI set" filters and counts main **and** additional sets (D2).
- `servicesOfSetAsSystem(setId)` returns the services that have the set as main or additional set, each once (D6).

### `denbi.srp` (sprint 2)

- `categorySets()` returns `{ mapped: string[] }`: the set slugs of the record's mapped categories, each once, **in the SRP's
  order**. `extraIndicators()` goes.
- `mainSetOf(mapped, current)`: the current main set if it is in `mapped`, else `mapped[0]` with `proposed: true`, else none.
  One function, so the SRP field of spec §8 replaces only it later.
- `kpiChange()` compares main set, additional sets and proposal with `serviceKpis.get` and writes
  `{ setId, additionalSetIds, extras: <current extras> }` with `mainProposed` when it chose. The extras are a person's now; the
  sync passes them through unchanged.
- Create: the wizard field with `mainProposed: true` and `additionalSetIds`.
- The notice gains `mainProposed` and `confirmedReplaced` (a confirmed main set whose category is gone).

### The upgrade (sprint 2)

Corrected on 2026-12-15: it depends on **what is stored**, not on being the first run (§1). Whenever a run visits a linked record with a mapped category:

1. Read `mainStateAsSystem`. The main set is **the sync's own** when it is confirmed, `updatedBy` is the `srp-sync` account, and `confirmedBy` is null (the
   backfill) or that same account (an instance that ran sprint 1's build). It came from the lowest-id rule: write it as proposed.
2. Read `denbi_srp_sync_extra` for the service. Remove those extras from the extras list; their sets come in as additional sets.
3. One `serviceKpis.set` per service: at most one history row, one event, at most one notice. A service whose main set is only proposed again keeps its
   KPIs, so it gets the event (the audit) and neither a history row nor a notice.
4. Clear the service's rows in `denbi_srp_sync_extra`, in the record's transaction.

No later run meets the state of step 1 again: the sync only ever proposes, and a person's confirmation stamps that person. A record that the first run
does not visit (terminated, without a mapped category, held, failed) keeps its KPIs and its rows, and is converted by the run that first visits it with a
mapped category. The table is dropped only when it is empty (§12).

## 6. Sprint overview

| Sprint | Branch                          | Delivers                                                                                                         | Ends with                                                                               |
| ------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1      | `feature/m16d-kpi-several-sets` | `kpi.framework`: tables, `necessityRank`, merge, writer, confirm route, history, facet, minimal UI, ADR Accepted | A service with two sets shows the union on its page; a one-set service is unchanged     |
| 2      | `feature/m16d-srp-several-sets` | `denbi.srp`: mapped sets, proposed main set, the upgrade run, the notice, the report count                       | Two sync runs on a copy of `0.22.0` data: the first converts, the second writes nothing |
| 3      | `feature/m16d-ui-and-release`   | UI of spec §9 (pickers, badge, confirm, admin filter), e2e journeys, docs, the upgrade check (§8), release       | The release                                                                             |

Sprint 2 needs sprint 1 merged. Sprint 3's UI work can start once sprint 1's client types are generated.

## 7. Sprint 1: several sets in `kpi.framework`

**Work items**

1. ADR-0063 to Accepted with §10's decisions. The spec and this plan move to "in progress".
2. Migration (`pnpm db:generate --filter @scorpion/kpi-framework`): the table, the two columns (backfill: `main_confirmed_at` =
   migration time, `main_confirmed_by` null), the history column with its check. The history trigger is untouched (an added column
   with a default is not an update of a row).
3. `service/necessity.ts` with `necessityRank` and the tie break; `rdf.ts` on top of it.
4. `mergeEffective` over several sets, with `sets` per row; `effectiveOf`, `effectiveSet`, `kpisInPeriod` with additional sets
   and the main state.
5. The writer and `serviceKpis.set` with `additionalSetIds` and `mainProposed`; `serviceKpis.confirmMain`; the route
   `POST /kpi/services/{id}/kpis/main`; the wizard field's schema; `mainStateAsSystem`; `MAX_ADDITIONAL_SETS` in `public.ts`.
6. `sets.ts`: 409 for a set used as an additional set (message names both kinds of use).
7. The facet over main and additional sets (D2); `servicesOfSetAsSystem` over both (D6).
8. Minimal UI so the page is not wrong: `ServiceKpis.svelte` lists the additional sets under the main one and shows each row's
   necessity with the set that gave it. **No new read**: the data comes with the existing `GET /kpi/services/{id}/kpis` (the
   call-counting e2e test stays green). Editing additional sets waits for sprint 3.
9. README of `kpi.framework`: the model, the necessity rule and tie break, the new route and its order of answers, the trusted
   read, "History" with the sentence of spec §4. `pnpm openapi:generate`. Changeset (minor: several KPI sets per service).

**Tests**

- `necessity.test.ts`, table-driven: the three seeded terms, an Admin term, equal ranks with and without the main set.
- `merge.test.ts`, table-driven: union with the strongest necessity, `sets` order, input order does not matter, a set listed
  twice, an extra held by an additional set is dropped, **unchanged for one set** (today's cases give today's output).
- `rdf.test.ts` and its snapshots unchanged (proof that `rdf.ts` kept its outputs).
- `service-kpis.test.ts` against Postgres: additional sets written and read; `null` main with additional sets is 422; an unknown
  additional set is 422 naming `additionalSetIds[i]` **and nothing is written** (rollback: the main set of the same call is not
  stored); the main set listed as additional is dropped; a different main set by a person is confirmed; the same main set keeps a
  proposed state; `mainProposed` through the route's schema is refused by the strict object.
- `confirmMain`: 404 for an unknown service before 403; 403 for a plain member, a manager of another provider and a requested
  membership; 422 for a set that is not one of the service's; a swap writes one history row and one event; a confirm without swap
  writes one event (`fields: ['main']`) and no history row.
- `history.test.ts`: `kpisInPeriod` with additional sets in a past month.
- `sets.test.ts`: deleting a set used only as an additional set is 409.
- `wizard.test.ts`: the field with `additionalSetIds` and `mainProposed` in a create.
- Facet: a service is counted under its main and its additional set.
- `servicesOfSetAsSystem`: a service that has the set as additional set is returned, a service that has it as main and additional
  (impossible by the writer, but checked) once.
- core.audit's `decisions.test.ts`: the event with `fields: ['main']` is logged.
- A contract test for the new route.

**Done when:** on a local `full` instance, a service with _Database_ and _Web_ shows `A` mandatory (from _Database_) and `B`
recommended on its page, and every existing e2e test of `kpi-framework.spec.ts` passes unchanged.

**As built (sprint 1, 2026-12-15, branch `feature/m16d-kpi-several-sets`):** the model of §5 with these differences and additions.

- **`strongerNecessity(first, second)` has no `preferA`.** The first argument wins a tie; `merge.ts` passes the main set first and the others by
  name, so the rule is in the order and not in a flag.
- **`main` is on `effectiveSet`, not on `effectiveOf`.** `effectiveOf` also serves past months, where the main set's state is not stored (the history
  holds the sets, not who confirmed them).
- **`fields` names `main` only when the state proposed/confirmed moved**, and always on `confirmMain`. A person's change from one confirmed set to
  another stays `['set']`, as today. Confirming a set that is confirmed already stamps it again and is audited.
- **422 `additionalSetIds` also covers the stored ones:** `setId: null` without `additionalSetIds` is refused while the service has additional sets. The
  caller clears them with `additionalSetIds: []`.
- **A swap leaves the stored extras alone**, also one that a set holds: `mergeEffective` drops it from the list.
- **The public v1 filter follows D2.** `GET /api/v1/services?category=` finds a service by its additional sets too, while the field `category` stays
  the main set's name. The shape is unchanged; the mismatch is in `docs/backlog.md`.
- **`canChangeSet` left the response schema** of `GET` and `PUT /kpi/services/{id}/kpis` (internal API; never sent, see §1).
- **The 409 of a set's deletion** has a new count `additionalServices`, so `SetEdit.svelte` and `messages.ts` got its words. That is the one UI change
  beyond work item 8.
- **The history's trigger is untouched**, so it does not refuse an update of `additional_sets` (§1); in `docs/backlog.md`.
- **`denbi.srp`:** no production code changed. Three typed stubs in `sync.test.ts` got `confirmMain`.
- **`docs/security/authorization.md`** has the new route, so the pull request needs the label of §4.
- **Until sprint 3** the editor and the wizard step know the main set only: the editor sends no `additionalSetIds`, which keeps the stored ones.

**For sprint 2:** until then `denbi.srp` writes main sets through the writer without `mainProposed`, so on an instance that ran sprint 1's build a
set that the sync chose is **confirmed by the `srp-sync` account** (`confirmedBy` = `updatedBy`), not by the backfill. Step 1 of the upgrade (§5) asks for
`confirmedBy` null and would miss it: it has to accept `confirmedBy` null **or** the `srp-sync` account. An upgrade from `0.22.0` straight to the release
is not affected.

## 8. Sprint 2: `denbi.srp` maps categories to sets

**Work items**

1. `category.ts`: `categorySets()` returns the mapped sets in SRP order; `mainSetOf()`; `extraIndicators()` removed. The file's
   header comment rewritten (the reason given there for avoiding the array order is now handled by "keep the current main set").
2. `sync.ts`: `kpiChange()` per §5; create through the wizard field with `mainProposed`; `storeAdded()` removed; the hash's `kpis`
   part becomes the ids of the mapped sets, in the SRP's order. (Corrected: not `{ mapped, main, proposed }`. The main set and its state depend on what the
   service has now, which is not read before the skip.)
3. The upgrade of §5, as a step of the run, not a separate command: it needs the run's account, its
   transaction per record and its report line.
4. The notice: `mainProposed`, `confirmedReplaced`, and the additional sets by name; the template texts (en, de) updated. Still in
   the record's transaction; still not for a created service.
   The problem kind `too-many-extras` loses its cause. A record mapped to more than `1 + MAX_ADDITIONAL_SETS` (21) sets is reported as the new kind
   `too-many-sets` and none of its KPIs is written; the old kind keeps its label and its filter for stored runs.
5. The run's summary and report: `mainProposed` (count of services whose main set the run proposed) and `converted` (services the
   upgrade step changed). The event `denbi.srp.run.finished@1` is unchanged (counts go in the stored summary only).
6. README of `denbi.srp`: "Categories → KPI set and extras" replaced by spec §5; the mappings page text. ADR-0060 gets a line under
   its status: _"Decisions 4 and 5 superseded by ADR-0063"_. `srp-sync-spec.md` §5.1 gets the same note. Changeset (patch: the SRP
   sync keeps the necessities of all categories).

**Tests**

- `category.test.ts`, table-driven: SRP order kept, a set mapped by two categories counted once, Toolbox ignored, `mainSetOf`
  keeps a valid current main set (proposed or confirmed), proposes `mapped[0]` otherwise.
- `sync.test.ts` against Postgres with the stubbed SRP:
  - categories 7 then 3, seen first: main = set of 7, proposed; additional = set of 3; a second run with the order reversed writes
    nothing (no history row, no event, no notice);
  - a confirmed main set stays when the SRP adds a category; when its category is removed, the first remaining is proposed and
    the notice says `confirmedReplaced`;
  - a provider's own extra stays through runs;
  - **upgrade**: a service in the `0.22.0` shape (main set by the lowest-id rule written by `srp-sync`, SRP extras in
    `denbi_srp_sync_extra`, one extra of the provider) becomes main proposed + additional set + the provider's extra, with one
    history row; `denbi_srp_sync_extra` is empty afterwards; a second run writes nothing;
  - a service whose main set a person changed before the upgrade (`updatedBy` not `srp-sync`) keeps it confirmed;
  - a create gets a proposed main set and its additional sets in the create's transaction; a create whose additional set is
    unknown rolls back the service with it.
- e2e `srp-sync.spec.ts`: a record with two categories creates a service whose page shows both sets, and whose main set is `proposed` in the internal API,
  under `/` and `/a/b`. (Corrected: the _Proposed_ badge on the page is sprint 3's.)

**Done when:** two runs in a row on a copy of the dev database (§3) — the first converts every linked service, the second writes
nothing — and the numbers (services converted, main sets proposed, KPIs whose necessity rose) are written into this plan.

**As built (sprint 2, 2026-12-15, branch `feature/m16d-srp-several-sets`):** the model of §5, with the corrections of §1 and these decisions.

- **The upgrade depends on the stored state** (§5). `converted` counts the services whose main set it proposed again or whose sync extras it removed.
- **No notice for a main set that is only proposed again.** Its KPIs and sets are the same, so "the KPIs of X changed" would be wrong. On the copy that is 84
  of the 126 converted services. Their managers learn of the proposal from sprint 3's badge and filter.
- **`mainSetOf()` works on set ids**, after `categorySets()` gave the slugs: two slugs of the setting that differ only in case are one set.
- **The notice does not say that the categories changed.** In the first run after the upgrade they did not; it says that the sets follow them.
  `confirmedReplaced` is true only for a main set that a person chose or confirmed, never for one that the sync chose.
- **A main set that no account is named for** (`updatedBy` null) counts as a person's: nothing says that the sync wrote it.
- **`too-many-sets` is new** next to `too-many-extras`, so the filter of the internal route `GET /denbi-srp/runs/{id}/problems` and the typed client changed.
- **The dry run's `withExtras` is `severalSets`** in new runs. Nothing reads the old key of a stored summary.
- **The counts `mainProposed` and `converted`** are in the stored summary, the command's output and the job's result, as those of the SRP ids are; the run page
  shows neither.
- **`kpi.framework` needed no change.**

**The upgrade on a copy of the dev database (2026-12-15),** with the SRP's real answer (176 records, read once for both runs), mail off and no logo fetched:

| What                                                        | Count                                                                                              |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Services with a main set, before and after                  | 147 (140 of them linked)                                                                           |
| Services converted by the first run                         | 126: 42 with extras of the sync, 84 with the main set only                                         |
| Main sets proposed                                          | 126; 21 stay confirmed (14 linked ones that another account chose, 7 without a link)               |
| Services with additional sets                               | 43 (36 with one, 5 with two, 2 with three); one of them has a main set that a person chose         |
| Notices written                                             | 42 (few of the dev instance's providers have members)                                              |
| History rows written                                        | 43, one per service whose sets changed                                                             |
| KPIs lost, or with a lower necessity                        | 0                                                                                                  |
| KPIs whose necessity rose                                   | 145 on 43 services: 89 optional → recommended, 37 optional → mandatory, 19 recommended → mandatory |
| Rows left in `denbi_srp_sync_extra`                         | 0 of 227: every service with rows has an approved record with a mapped category                    |
| Second run: services, history rows, events, notices written | 0                                                                                                  |

The 6 linked services without a mapped category have no KPI set and no rows, so nothing was left to convert.

## 9. Sprint 3: UI, journeys, release

**Checked again on `dev` at `858ef42` (2026-12-15), before any code of this sprint.** What differs from the items below as they were written:

| Topic                      | Finding                                                                                                                                                                          | Decided                                                                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item 2 is built in part    | Sprint 1 already lists the additional sets and names the sets that gave a row its necessity.                                                                                     | Left: the badge, **Confirm**, **Choose another**.                                                                                                                                                                           |
| The browser's value        | `KpisValue` and `kpisValue()` know `setId` and `extras` only, and each `onchange` of the editor builds a new object from those two, so additional sets would be lost on the way. | The value has `additionalSetIds`; each change is a pure function over the whole value. The wizard never sends `mainProposed` for a person's choice.                                                                         |
| The editor reads one set   | It calls `GET /kpi/sets/{id}` for the main set and passes `additional: []` to `mergeEffective`.                                                                                  | One read per chosen set, each set once while the editor is open. The counts of the call-counting test stay; a case for an additional set is added.                                                                          |
| A facet for administrators | `facetEntrySchema` has only `public` (for visitors). An entry cannot ask for a permission.                                                                                       | Every signed-in user gets the filter, as they see the badge; `public` stays unset. A permission on facets would change `registry.services`: backlog.                                                                        |
| The sync owns the sets     | A set that a person adds to an SRP-linked service, and that no SRP category gives, is removed by the next run that visits the record. `kpi.framework` does not know the link.    | No special case in the UI; the READMEs say it, and the backlog has the rest.                                                                                                                                                |
| Item 6, the upgrade check  | Done in sprint 2 with the SRP's real answer (§8).                                                                                                                                | Repeated only if this sprint changes the writer, `mergeEffective` or `denbi.srp`.                                                                                                                                           |
| Another main set by `PUT`  | The plan did not say what happens to the old main set.                                                                                                                           | If the new one was an additional set, the two change places, as **Confirm** does, so no KPI is lost. Otherwise the old one is replaced, as before. "No KPI set" clears the additional sets (the server refuses them alone). |

**Work items** (corrected)

1. `KpiEditor.svelte`: the main-set select, checkboxes for the additional sets (at most 20), extras as today. The list in the editor and in the wizard step
   (`KpiSetWidget.svelte`) uses `mergeEffective` in the browser over all chosen sets, so it shows the union before saving.
2. `ServiceKpis.svelte`: the badge _"Proposed: <set>"_ with **Confirm** and **Choose another** (the other current sets) when `canEdit`; the badge only for others.
3. The list of services: a filter for the services whose main KPI set is proposed, a facet contribution of `kpi.framework` (registry `service.facet`).
4. Messages (en, de) in `ui/messages.ts`; the badge is `badge-warning` with text and icon, not colour alone.
5. D5: the table of `kpi.impact` marks a service whose main set is proposed; `evaluationOfServiceAsSystem` returns `mainProposed` (additive).
6. (Done in sprint 2, see the table.)
7. Release `0.23.0` per CONTRIBUTING.md (`release/0.23.0`, `changeset version`, ASVS gate, merge-back), after the pull request of items 1 to 5 is merged.

**Tests**

- e2e `kpi-framework.spec.ts`, new journey: a manager adds an additional set on the service page, sees `A` become mandatory with
  the set's name, then confirms another main set; a plain member sees the badge without buttons. Under `/` and `/a/b`.
- The accessibility tests of the service section and the wizard step in both themes include the badge and the checkboxes.
- The call-counting test keeps its numbers and gets a case for an additional set.
- `kpi-impact`: `rows.test.ts` with a proposed main set.
- The facet: counts and filter.

**Done when:** the release is tagged, and on the dev instance after the upgrade the filter shows how many main sets are
proposed. That number is the baseline for spec open question 3.

**As built (sprint 3, 2026-12-15, branch `feature/m16d-ui-and-release`), items 1 to 5:** the table above, with these details. No new route and no migration;
the writer, `mergeEffective`, `denbi.srp` and `registry.services` have no code change, so the upgrade check was not repeated.

- **The facet is `kpi-main` ("Main KPI set") with the one value `proposed`.** A facet without a value is not drawn, so an instance where nothing proposes a main
  set never sees it. There is no value for confirmed main sets.
- **The additional sets are checkboxes**, shown once a main set is chosen. The select keeps its label "KPI set", so a service with one set looks as before.
- **Saving the editor with the same main set does not confirm it**, as the writer already had it. Only **Confirm**, **Choose another** or a different main set does.
- **The limits `MAX_EXTRAS` and `MAX_ADDITIONAL_SETS` moved to `service/limits.ts`**, which the browser can import; `input.ts` and `public.ts` still export them.
- **`mainProposed` is on every row of the impact table**, also one without a headline; it is `false` for a service without a set and for one that could not be read.
- **Tests that pinned a whole shape** got the new field: `trusted.test.ts` of `kpi.framework` and the list of keys in `table.test.ts` of `kpi.impact`.
- **`docs/security/authorization.md`** names the facet, so the pull request needs the label of §4.

## 10. Decisions for the maintainer

| #   | Question                                                                  | Recommendation                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Milestone and version                                                     | M16d, released as `0.23.0` (minor: a new field in the internal API and a new route).                                                                                                                                                        |
| D2  | The facet "KPI set" on the service list                                   | Main **and** additional sets. Someone who filters for _Database_ expects every service that reports database KPIs. Counts then add up to more than the number of services, and the facet's help text says so.                               |
| D3  | How a created service gets a proposed main set                            | The wizard field `kpiSet` accepts `mainProposed`. The sync creates in one transaction through that field (§1), and a person who marks their own choice as proposed only weakens it. The `PUT` and confirm routes do not accept it.          |
| D4  | Auditing a confirmation                                                   | Through `kpi.serviceSet.changed@1` with `fields: ['main']`, not a new event. `fields` is an open list, so this is additive, and core.audit already logs the event.                                                                          |
| D5  | The headline of a service with a proposed main set (spec open question 1) | Show it, marked _proposed_, in sprint 3. Hiding it would leave the consortium table incomplete.                                                                                                                                             |
| D6  | `servicesOfSetAsSystem`                                                   | Main set only, as the name of the function and its README entry say. It has no caller today. A caller that needs both gets a second function, not a flag. **Decided otherwise:** main and additional sets, the same rule as the facet (D2). |

**Decided on 2026-12-14:** D1 to D5 as recommended. D6: `servicesOfSetAsSystem` returns the services that have the set as main
**or** additional set, the same rule as the facet (D2); its README entry and doc comment say so, and `MAX_SERVICES_OF_SET` still
caps the result.

## 11. Risks

| Risk                                                                           | Effect                                                               | Mitigation                                                                                                                                    |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider managers do not confirm                                               | Headlines and the facet rest on a guess for months                   | The admin filter gives the number (sprint 3); the fallback is bulk confirmation by Admins (§12) or the SRP field (spec §8).                   |
| The upgrade misjudges who chose a main set                                     | A person's choice becomes proposed again, or a guess stays confirmed | Step 1 uses both `confirmedBy` null and `updatedBy` = `srp-sync`; the check on the database copy (sprint 3) counts both cases before release. |
| KPIs become mandatory for many services at once                                | Providers are asked for values they were not asked for before        | That is the fix (ADR-0063). The changeset and the notice say why; the sprint 2 numbers show the scale before release.                         |
| A person's change of sets is not seen by the sync until the SRP record changes | The SRP and Scorpion disagree on a service's sets for a while        | As today (SRP sync spec, P2 "read-only SRP fields"). Not made worse: a confirmed main set is kept as long as it is valid.                     |
| The browser's `mergeEffective` and the server's drift                          | The wizard shows another list than the service gets                  | One pure function imported by both; the table-driven tests run once for both.                                                                 |

## 12. Out of scope (goes to `docs/backlog.md`)

Dropping `denbi_srp_sync_extra` (the release after `0.23.0`, and only where it is empty); bulk confirmation of proposed main sets by Admins; the SRP's main
category (spec §8) once the SRP provides it; a reminder in `kpi.ingestion` to confirm (spec open question 2); sets composed of
other sets (a common baseline); versioning a set's rows for past months; a public v1 field for the sets of a service.
