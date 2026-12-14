# ADR-0062: The OSIRIS import of a service's publications

- Status: Accepted
- Date: 2026-12-10
- Relates to: [ADR-0056](0056-bibliometrics-publications-citations-and-the-trusted-kpi-write.md),
  [ADR-0058](0058-denbi-and-nfdi-profiles.md) (amended), [ADR-0060](0060-denbi-srp-sync.md),
  [ADR-0061](0061-service-identifiers.md)
- Plan: [osiris-publications-plan.md](../osiris-publications-plan.md) (§2, §4, §5, the "As built" notes of §8 to §10).
  Milestone: M16c (`0.22.0`).

## Context

de.NBI records the publications of its services in OSIRIS. Providers typed them into Scorpion a second time, by DOI, and the
two lists drifted. OSIRIS offers a read-only Portfolio API: the infrastructures, each one's activities, and each activity's
detail with its DOI. An OSIRIS infrastructure is one service, and its id is the service's id in the SRP, which `denbi.srp`
writes as the identifier scheme `denbi` (ADR-0061). The publications live in `bibliometrics` (ADR-0056), which the `denbi`
profile did not carry (ADR-0058).

The real API (checked on 2026-12-10) answers errors in the body (`status: 404` with HTTP 200), may accept any key, and sends
an activity's id as `_id.$oid` in the current release and as `id` in the next one. A run that misreads "nothing" would remove
every imported publication of a service.

## Decision

1. **A module `osiris`** (decision D3, not `denbi.osiris`): it reads the services of the identifier scheme its setting
   `identifierScheme` names (`denbi` by default) through `registry.services`, never imports `denbi.srp`, and reads and writes
   only `osiris_*`. Profiles `denbi` and `full`. The adapter is `packages/integrations/src/osiris.ts`; the address is a setting,
   the key the secret `osiris.api-key`, sent only as `X-API-Key`. Without either, nothing is read and no run is stored.
2. **OSIRIS owns what it imported (a mirror, §2 item 4).** `osiris_import` maps `(service, activity)` to a publication and says
   whether the import added it (`owned`). The import adds a listed publication with a DOI through `bibliometrics.add`, links a DOI
   the service lists already without owning it, and removes an owned publication that OSIRIS no longer lists for the service, no
   longer lists as a publication, or lists with another DOI or none. A publication a person added is never removed. A person who
   removes an owned one sees it again at the next run (D4); the list says so (decision 9).
3. **The guards: a failure always errs towards keeping.** A service's publications change only after its activity list was read
   completely (every page, body `status` 200, `count` reached). A row without a readable id (`bad-id`) or a failed add blocks the
   service's removals for the run. Removals of more than `holdMinimum` and more than `holdShare` of the service's owned imports
   are **held** for an admin (`osiris_held_removal`, with a `decision`): released, they are removed through bibliometrics as that
   admin, so the audit names a person; dismissed, the publications stay and their rows lose ownership. A held removal that a
   later run saw again counts as `stale`, one a person removed as `gone`.
4. **The id fallback (§2 item 5):** the adapter reads `id`, falls back to `_id.$oid`, and counts each use (`idFallbacks` in a
   run's summary), so the fallback can be removed once OSIRIS sends `id`. The rule lives in the adapter only.
5. **The account `osiris-sync` with Admin** (D5), created by the command `osiris-account`, as `srp-sync` is for the SRP sync, so
   the audit tells the two apart. The import checks it before it reads OSIRIS and stops with a reason when it is missing,
   deactivated or not Admin. A narrower role waits for the role registry.
6. **`bibliometrics` in the `denbi` profile** (D2), amending ADR-0058 decision 1 (the amendment is recorded there). With its
   lookups off and every provider opted out by default, de.NBI gets publications and the publications KPI, and no DOI goes to a
   citation source until a provider opts in.
7. **How the import writes (sprint 3, "As built" of §9):**
   - **The unit is one publication**, not one service: its write through bibliometrics and its `osiris_import` row are one
     transaction (bibliometrics' joins it as a savepoint). A service-wide transaction would hold a connection across every
     doi.org lookup and hide the service's own uncommitted publications from `add`'s duplicate check. Every write of a service is
     still planned after its complete read; adds go first, and a failed add stops its removals.
   - **The id behind a 409** comes from the trusted read `bibliometrics.publications.findByDoisAsSystem(serviceId, dois)`, never
     from an error message (a race of two adds carries no id at all).
   - **Every detail is read again** after `refetchAfterDays` (default 30), one with a DOI too, so a changed DOI is seen; the row
     keeps the DOI it stands for (`osiris_import.doi`). A changed DOI adds the new one first, then removes the old.
   - **Two activities of one DOI:** the second gets a row that is not owned; when the owning one goes and the other stays, the
     other takes the ownership over and nothing is removed.
   - **Problem kinds** `not-in-osiris`, `fetch-failed`, `bad-id`, `bad-row`, `no-doi`, `write-failed`, `removals-held`,
     `removals-blocked`; the event `osiris.run.finished@1` carries ids and counts only.
8. **Only the newest undecided held set of a service waits** (sprint 4). An import that reads a service completely and decides its
   removals afresh (does them, holds them again, or finds none due) deletes the service's undecided held sets of earlier runs in
   the transaction that stores the run. A run that a bad id or a failed add stopped decided nothing and leaves them. Decided sets
   stay until their run passes `runRetentionDays`; deciding a replaced set is a 404.
9. **Where a publication came from: a registry of `bibliometrics`, `biblio.publicationOrigin`** (rule 7, sprint 4). An entry is
   `{ id, origins(serviceId, publicationIds) }` and answers `{ publicationId, label: {en, de?}, hint: {en, de?} }[]` for one page
   of the service's list. It is a trusted call with ids only: bibliometrics passes no actor and learns nothing about the source.
   bibliometrics drops an answer for an id it did not ask about, of a wrong shape, or a second one of the same entry, logs an entry
   that throws and goes on, and shows every entry's label in registry order. `osiris` contributes `osiris`: **"From OSIRIS"** for an
   owned publication, with the hint "Change this publication in OSIRIS; it comes back at the next import otherwise" (D4), and
   **"Also in OSIRIS"** for a linked one (a person's that OSIRIS lists too), whose hint says it comes back while OSIRIS lists it,
   because "change it in OSIRIS" is not true for it. A kept (dismissed) one gets no label. The list shows the label to everyone and
   the hint to those who may change the publication.
10. **The report** is internal and Admin only (`osiris.admin`, checked by the route and the service): `GET /osiris/runs`,
    `GET /osiris/runs/{runId}/problems` (with the run and its kinds, as `denbi.srp`'s report), `GET /osiris/runs/{runId}/held`
    (one item per service, by name, with the publications' DOIs and titles from the trusted
    `bibliometrics.publications.findByIdsAsSystem`) and `POST .../held/{serviceId}/release` and `.../dismiss`. The pages
    `/admin/osiris/runs` and `/admin/osiris/runs/:id` come through `ui.routes`. No public v1 route.

## Consequences

- The import works for any instance that runs OSIRIS and carries the infrastructure id as an identifier scheme; an NFDI
  instance needs only its settings.
- Removing an owned publication in Scorpion is undone weekly. If providers want to suppress one, a per-service suppression list
  is the backlog's answer (plan §13).
- Every detail is read monthly: about one OSIRIS request per publication per month (backlog: a longer refetch for `ok`
  details if that grows).
- `bibliometrics` gained a registry and two trusted reads (`findByDoisAsSystem`, `findByIdsAsSystem`), all scoped to one
  service; its list answers `origins` (additive, `[]` without a contribution).
- Held decisions have no command; the report pages and routes are the only way (backlog).
