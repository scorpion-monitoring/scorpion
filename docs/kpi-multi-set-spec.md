# Spec: several KPI sets per service, with a main set

Status: **in progress** (2026-12-15; milestone M16d, plan [m16d-plan.md](m16d-plan.md), [ADR-0063](adr/0063-several-kpi-sets-per-service-with-a-main-set.md)).
It changes `kpi.framework` and `denbi.srp`. It replaces §5.1 of the [SRP sync spec](srp-sync-spec.md) and decisions 4 and 5 of
[ADR-0060](adr/0060-denbi-srp-sync.md).

## 1. The problem

A service has exactly one KPI set (`kpif_service_set`, primary key `service_id`) plus extras, and an extra is always `optional`
(`EXTRA_NECESSITY`). The SRP showed that a service can belong to several categories: a database that also runs a web
application. `denbi.srp` works around the one-set model today:

- The mapped category with the **lowest SRP id** gives the KPI set. Which category that is depends on how the SRP numbered its
  categories, not on what the service is.
- The indicators of every other category's set become **extras**, so they become `optional`. A KPI that the database set marks
  `mandatory` is optional for a service whose web-application category has the lower id. The service is not asked for a value it
  should report, and nobody sees why.
- The sync stores which extras it added (`denbi_srp_sync_extra`) so it can take them away again. The model has no notion of where
  a row of the effective set comes from, so `denbi.srp` keeps that bookkeeping itself.

The categories describe facets of one service, but each service still has **one main category**: the one that says what it
mainly is, used for its headline KPI (the set's evaluation). The SRP does not say which category is the main one. de.NBI is
asking for it as SRP metadata (§8), but Scorpion cannot wait for that.

## 2. Goals and non-goals

**Goals**

1. A service can have one **main set** and any number of **additional sets**. Its effective KPI list is the union of all its sets,
   where the **strongest necessity wins**, plus its extras.
2. No necessity is lost silently: a KPI that one of the service's sets marks `mandatory` is `mandatory` for the service.
3. Each row of the effective list says which sets gave it its necessity.
4. The main set is either **proposed** (chosen by a heuristic) or **confirmed** (by a manager of the service's provider or by an
   Admin). Proposed main sets are visible as such.
5. `denbi.srp` maps categories to sets and nothing else: no main-set rule beyond the proposal, no bookkeeping of extras.
6. A service with one set behaves exactly as it does today. Instances without `denbi.srp` notice nothing but the new, optional
   field.

**Non-goals**

| Out of scope                                    | Why                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Raising an extra above `optional`               | Decided: providers cannot change necessities. Extras stay `optional`.                              |
| Sets that include other sets (set composition)  | A different need (a common baseline for every set). It does not solve several categories. Backlog. |
| Versioning a set's rows                         | Already in the backlog: the history names sets, and their rows are read as they are now (§6).      |
| Comparing services by set in `kpi.analytics`    | Analytics groups by thematic category, not by set. Nothing to change.                              |
| Locking SRP-owned fields as read-only in the UI | Still P2 of the SRP sync spec. The sync overwrites the sets of a linked service, as it does today. |
| A public v1 field for the sets of a service     | No v1 endpoint exposes a service's set today. Adding one is a separate, additive change.           |

## 3. The model

### 3.1 Sets of a service

- **Main set:** the row in `kpif_service_set`, unchanged: one per service, `set_id` not null, `on delete restrict`. Every reader
  that asks for "the set of a service" (the evaluation and its headline in `kpi.impact`, the wizard)
  keeps reading this row and gets the main set.
- **Main state:** new columns on `kpif_service_set`:
  - `main_confirmed_at timestamptz null`: null means _proposed_, a time means _confirmed_;
  - `main_confirmed_by uuid null`: the person who confirmed it, kept as written (null for the backfill, §7).
- **Additional sets:** new table `kpif_service_additional_set` (`service_id`, `set_id`, primary key on both,
  `set_id` references `kpif_kpi_set` `on delete restrict`, index on `set_id`). It never holds the main set. At most
  `MAX_ADDITIONAL_SETS` (20) per service.
- A service without a main set has no additional sets. Additional sets need a main set; the service layer refuses them otherwise
  (422 naming `additionalSetIds`).
- Extras are unchanged: `kpif_service_extra_indicator`, `optional`, at most `MAX_EXTRAS`.

### 3.2 The effective list

`mergeEffective` becomes a merge of several sets. It stays pure and without a database, so the wizard can draw the same list
before the service exists.

1. Take the rows of the main set and of every additional set.
2. Group them by indicator. For each indicator, the necessity is the **strongest** of its rows (§3.3).
3. Add the extras that are in none of the sets, with `EXTRA_NECESSITY`.
4. Order as today: set rows first, then extras, each by `compareIndicators`.

Each row carries, in addition to today's `necessity` and `source: 'set' | 'extra'`:

- `sets`: the sets that contain the indicator, each `{ setId, necessity }`, main set first, then by set name without case, name,
  id. The UI uses it to say _"mandatory (Database)"_.

The result does not depend on the order of the input, and a set listed twice counts once (as today).

### 3.3 The strongest necessity

Necessity is a vocabulary (CLAUDE.md rule 8), but its order is not instance data. RIMO fixes it, and `rdf.ts` already uses it
(`relationOf`, `strongerRelation`):

| Rank | Terms                                   | RIMO relation    |
| ---- | --------------------------------------- | ---------------- |
| 2    | `mandatory`                             | `mandatoryFor`   |
| 1    | `recommended`                           | `recommendedFor` |
| 0    | `optional` and every term an Admin adds | `appliedTo`      |

- The rank comes from the existing RIMO mapping, moved from `rdf.ts` into a shared pure function (`necessityRank`) that `rdf.ts`
  and `merge.ts` both use, so the RDF export and the effective list cannot disagree.
- **Equal rank, different terms** (only possible with terms an Admin added): the main set's term wins if the main set contains the
  indicator, otherwise the term of the first set in the order of §3.2. The rule is deterministic and documented in the README.
- `sortOrder` of the vocabulary is **not** used: it orders the display, and reordering the display must not change what a
  service has to report.

### 3.4 Who may change what

| Action                                                       | Who                                                                                    | Route / call                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Set main set, additional sets and extras                     | `kpi.framework.service.kpis.edit` (Admin; approved managers of the service's provider) | `PUT /kpi/services/{id}/kpis`                  |
| Confirm the main set, or confirm another of the current sets | the same permission, scoped to the service                                             | `POST /kpi/services/{id}/kpis/main` (new)      |
| Propose a main set                                           | only callers inside the process (`denbi.srp`), through the public service              | `serviceKpis.set(..., { mainProposed: true })` |

- **No new permission.** Confirming is an edit of the service's KPIs, and the existing scoped permission already has the right
  holders. The service calls `ctx.authz.require(actor, 'kpi.framework.service.kpis.edit', { type: 'service', id })` for both
  routes, in the order 404, 403, 422 that the README documents.
- `PUT` body: `{ setId | null, additionalSetIds?: [id], extras: [id] }`. Leaving out `additionalSetIds` keeps the current ones,
  so existing callers do not change. An unknown set is 422 naming `additionalSetIds[i]`; the main set listed as additional is
  dropped (as an extra the set contains is today); `setId: null` with additional sets is 422.
- **Confirmation through `PUT`:** a person who changes the main set to a different one confirms it (they chose it). A `PUT`
  that keeps the main set keeps its state; editing extras is not a confirmation.
- `POST .../kpis/main` body: `{ setId }`. It must be the main set or one of the additional sets (else 422 naming `setId`). When
  it is an additional set, the two swap: the old main becomes additional. The union does not change, so the KPIs of the service
  do not change; only the main set and its headline do. The result is confirmed.
- The proposal option is not part of any route's schema. A request cannot make a main set proposed.
- Both writes are audited (as `PUT` is today), including `main.confirmed` with the old and new main set.

## 4. History

- `kpif_service_kpi_history` gets a column `additional_sets uuid[] not null default '{}'` (sorted, without the main set, at
  most 20, like `extras`). The writer appends a row when the main set, the additional sets or the extras change, in the same
  transaction, as today.
- **Confirming without a change of set writes no history row:** the KPIs did not change. Swapping main and additional writes
  one, because the main set changed.
- `kpisInPeriod` returns `additionalSetIds` next to `setId` and `extras`, and its `rows` are the union for that month.
- Documentation, not code: the rows of a set are read as they are now, for the past too. With several sets, an Admin who edits
  one set changes the past KPI lists of every service that had it, main or additional. The README of `kpi.framework` says so
  (§6, "History").

## 5. `denbi.srp`

### 5.1 Categories → sets

The mapping setting `categorySets` (category id → set slug) does not change. A run computes, per linked record:

- **mapped sets:** the sets of the record's mapped categories, each once, in the order the SRP lists the categories;
- **main set:**
  1. the service's current main set, if it is among the mapped sets (proposed or confirmed: a run never moves a main set that is
     still valid, so a change of the SRP's array order changes nothing);
  2. else the **first** mapped set, marked as _proposed_.
- **additional sets:** the mapped sets without the main set.

It writes them through `serviceKpis.set` with `{ mainProposed: true }` when it chose the main set in step 2, and leaves the
extras alone. A record without a mapped category keeps its sets and extras, as today.

### 5.2 What goes away

- The lowest-id rule (ADR-0060 decision 4).
- The extras of other categories and their bookkeeping (ADR-0060 decision 5): `denbi_srp_sync_extra` is read by the first run
  after the upgrade (§7) and is no longer written. Dropping the table is a backlog entry for the release after.
- Extras are now only what a person chose.

### 5.3 The notice

`denbi.srp.kpis-changed` is sent, as today, when a run changes the sets of a linked service. It now also names:

- the main set and whether it is proposed, with a link to confirm it;
- _"Your confirmed main category is no longer one of the service's SRP categories; we proposed X"_ when step 2 replaced a
  confirmed main set.

## 6. Documentation

- `modules/kpi-framework/README.md`: the model (§3), the necessity rule and its tie break (§3.3), the routes and the
  confirmation (§3.4), and "History" (§4) with the explicit statement that set edits reach into the past.
- `modules/denbi-srp/README.md`: §5 replaces "Categories → KPI set and extras"; the mappings page explains main and
  additional sets.
- `docs/FEATURES.md` stays as it is: it describes the old app at a fixed commit. Its "each service has exactly one category"
  is the baseline that ADR-0063 departs from, on purpose.
- `docs/srp-sync-spec.md` §5.1: a note that this spec replaces it.
- A changeset for operators: several categories per service; the necessity a service sees for a KPI can rise after the upgrade
  (a KPI that was `optional` as an SRP extra becomes the stronger necessity of its own set). That is the fix, and the changeset
  says so in those words.

## 7. Upgrade of existing data

1. **`kpi.framework` migration:** the new table and columns. Every existing main set becomes **confirmed** with
   `main_confirmed_by` null: `kpi.framework` cannot tell a set that a person chose from one the sync wrote.
2. **The first run of `denbi.srp` after the upgrade**, for each linked service (as built, the first run that visits its record with a mapped category; what is
   stored decides, see the [plan](m16d-plan.md) §5):
   - if its main set was last written by the `srp-sync` account (`kpi.framework` answers who last wrote it, through a new
     trusted read `mainStateAsSystem`), mark it proposed again: it came from the lowest-id rule, not from a person;
   - turn the extras listed in `denbi_srp_sync_extra` into additional sets (§5.1) and remove them from the extras;
   - write all of it as one change per service, with one history row.

   On services where nothing changed, the run writes nothing, as today.

3. Instances without `denbi.srp`: step 1 only. Every service keeps one confirmed main set and no additional sets. Nothing
   visible changes.

## 8. The SRP's own main category (later)

de.NBI is asking the SRP to provide the main category as metadata. When it does:

- the run takes the SRP's main category as the main set, **confirmed**, `main_confirmed_by` the `srp-sync` account;
- **the SRP wins** over a confirmation in Scorpion: the SRP is the source of truth for metadata (ADR-0060 decision 2). A
  different choice in Scorpion is a mistake to fix in the SRP, not a second truth;
- for linked services, `POST .../kpis/main` is then refused (409, _"the SRP sets the main category of this service"_), and the UI
  shows the main set read-only with that reason.

Until then, §5.1 applies. Keep the code shaped for the switch: the choice of the main set is one function in `denbi.srp`.

## 9. UI

- **Service KPIs page and the wizard step:** a main-set picker, a multi-picker for additional sets, extras as today. The
  effective list shows each row's necessity and, when it comes from more than one set, _which_ set made it that strong.
- **Proposed main set:** a badge _"Proposed: Database"_ with **Confirm** and **Choose another** (the other current sets) for
  the people who may edit. Plain members see the badge without the buttons.
- **List of services:** a filter _"main category proposed"_, so the platform team can see how many are still open and
  chase or confirm them. As built, every signed-in user has it (a facet cannot ask for a permission, [plan](m16d-plan.md) §9).
- Everything through the typed client and `url()`, no new filesystem routes.

## 10. Requirements

### P0

- [ ] `kpif_service_additional_set`, the main-state columns and the history column, with a migration (§3.1, §4, §7.1).
- [ ] `necessityRank` shared by `rdf.ts` and `merge.ts` (§3.3), with a table-driven unit test (RIMO terms, admin-added terms,
      ties).
- [ ] `mergeEffective` over several sets with `sets` per row (§3.2); pure and table-driven tested, including order
      independence and a set listed twice.
- [ ] `serviceKpis.set` with `additionalSetIds` and `mainProposed`; `PUT` extended; `POST .../kpis/main` (§3.4).
- [ ] `kpisInPeriod` with additional sets (§4).
- [ ] Set deletion: a set used as an additional set is refused with 409, as a main set is.
- [ ] `denbi.srp`: the run of §5.1, the upgrade of §7.2, the notice of §5.3.
- [ ] Docs of §6, changeset.

### P1

- [ ] The UI of §9 (picker, badge, confirm, admin filter).
- [ ] The "proposed" count in the SRP run report.

### P2

- [ ] The SRP's main category (§8), once the SRP provides it.
- [ ] Drop `denbi_srp_sync_extra` (the release after this one).

### Acceptance criteria

- Given sets _Database_ (`A` mandatory) and _Web_ (`A` optional, `B` recommended) on one service, then the effective list has
  `A` mandatory and `B` recommended, and `A`'s row names _Database_ as the set that made it mandatory.
- Given the same sets in the opposite order (main and additional swapped), then the effective list is the same.
- Given an extra that one of the service's sets contains, then it is not an extra in the effective list.
- Given a plain member of the provider, then `POST .../kpis/main` is 403. Given a manager of another provider, then it is 403.
  Given an unknown service, then 404 before 403.
- Given a `PUT` whose body carries `mainProposed`, then the main set is not proposed (the field is not part of the schema).
- Given a confirm of an additional set, then main and additional swap, the effective list is unchanged, and one history row and
  one audit entry are written.
- Given a confirm of the current main set, then no history row is written and one audit entry is.
- Given an SRP record with categories 7 and 3 seen for the first time, then the set of category 7 (listed first) is the proposed
  main set and the set of category 3 is additional; a second run with the order reversed changes nothing.
- Given a confirmed main set whose category is removed in the SRP, then the run proposes the first remaining mapped set and the
  notice says that the confirmed choice was replaced.
- Given a service last synced with the lowest-id rule, then after the first run of the upgrade its former SRP extras are
  additional sets, its own extras are still extras, its main set is proposed, and it has exactly one new history row.
- Given an instance without `denbi.srp`, then after the migration every service's effective list is the same as before.
- Given a multi-row write that fails halfway (an unknown additional set after a valid main set), then nothing is written
  (rollback test).

## 11. Rules from CLAUDE.md that apply

- `denbi.srp` changes sets only through `kpi.framework`'s public service; it never reads `kpif_*` tables (rule 3, 5).
- Every write that touches more than one row runs in `ctx.db.tx()`, with the history row in the same transaction (rule 6).
- No list of necessities in code beyond the RIMO mapping, which is the standard's, not the instance's (rule 8; §3.3 and the
  ADR say why).
- Every service method gets an integration test with a denied-permission and a rollback case; `mergeEffective` and
  `necessityRank` get table-driven unit tests.
- When the manifest changes (the trusted read, the route), the README changes in the same commit.
- ASVS: neither module is in a scoped path. The new route reuses a scoped permission and its policy; expected PR line _"ASVS
  impact: none because no scoped path changes"_.

## 12. Open questions

1. **Headline of a service with a proposed main set.** _Decided 2026-12-14 (plan D5):_ `kpi.impact` shows it, marked
   _proposed_. Hiding it would make the consortium table incomplete.
2. **Reminder to confirm.** Is the notice of §5.3 enough, or should the reporting reminder (`kpi.ingestion`) also mention an
   unconfirmed main category? Decide after a month of the admin filter's numbers.
3. **The riskiest assumption:** that provider managers will confirm. If after one reporting cycle most main sets are still
   proposed, the platform team confirms them in bulk (an Admin action on the filtered list, P1 candidate) or de.NBI pushes the
   SRP field (§8).

## 13. Phasing

Size M, three sprints:

1. `kpi.framework`: model, `necessityRank`, merge, writer, routes, history, migration, tests.
2. `denbi.srp`: run, upgrade step, notice, report; e2e for the sync of several categories.
3. UI (§9), docs, the upgrade tried on a copy of the dev database (the result checked: no `mandatory` lost, no history row
   for unchanged services).
