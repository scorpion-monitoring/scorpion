---
'scorpion': minor
---

**The OSIRIS import has a report, held removals can be decided, and the publications list says what came from OSIRIS.**

- **The report.** Administration → "OSIRIS imports" (`/admin/osiris/runs`, Admin only, permission `osiris.admin`) lists the dry runs and imports with their counts, the failure reason of a stopped run and the held removals that wait. A run's page shows its counts, its problems grouped by kind, and the held removals per service with the publications' DOIs and titles.
- **Releasing and keeping held removals.** On a run's page, "Remove" (after a confirmation) removes a service's held publications as the administrator who clicks it, so the audit trail names that person; "Keep" keeps them and the import never removes them. The page says what happened, including publications removed meanwhile ("gone already") and ones a later import saw again ("left alone"). Only the newest undecided set of a service waits: an import that reads a service completely replaces its older undecided sets.
- **"From OSIRIS" on a service's publications.** A publication the import added shows "From OSIRIS", and to those who may change it the hint "Change this publication in OSIRIS; it comes back at the next import otherwise." A publication a person added that OSIRIS lists too shows "Also in OSIRIS".
- **Internal API.** New routes `GET /api/internal/osiris/runs`, `.../runs/{runId}/problems`, `.../runs/{runId}/held` and `POST .../runs/{runId}/held/{serviceId}/release` and `.../dismiss`, all `osiris.admin`. The internal publications list answers a new field `origins` on each publication (empty without the osiris module). No change to the public API v1 and no migration.
