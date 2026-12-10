---
'scorpion': minor
---

**Publications from OSIRIS are imported every week** in the `denbi` and `full` images.

- **The weekly import.** The new job `osiris.import` runs on Mondays at 02:00 UTC (and once when its schedule is created). It adds each publication with a DOI that OSIRIS lists for an infrastructure to the service whose SRP id is that infrastructure's id, and removes a publication the import added once OSIRIS stops listing it for that infrastructure (or changes its DOI: the new one is added). **A publication a person added is never removed**, also when OSIRIS lists the same DOI. A publication the import added and a person removed comes back at the next import: change it in OSIRIS instead. Publications without a DOI are counted and skipped.
- **Without the OSIRIS address and key it does nothing**: no request, no run, one line in the log. Set the address in the settings of osiris and store the key with `scorpion set-secret osiris.api-key`.
- **Before the first import, run `scorpion osiris-account`**: it creates the account `osiris-sync` (Admin) that the import writes as, so the audit trail names it. Without the account the import stores a run with the reason and writes nothing. `scorpion osiris-import` runs the import at once and prints its counts; `scorpion osiris-dry-run` still reads without writing.
- **Large removals are held.** When OSIRIS stops listing more than 2 of a service's imported publications and more than half of them (settings "Hold removals above this number" and "… share"), nothing is removed for that service: the removals wait for an administrator with the new permission `osiris.admin` (Admin only). The page to release or keep them comes with the next release. Nothing is removed for a service either when its list could not be read completely or holds a row OSIRIS sent without an id.
- **doi.org lookups.** While bibliometrics' setting "Look up publications" is on (the default), each DOI the import adds is looked up at doi.org, as when a person adds one; the first import costs one lookup per DOI it adds.
- A publication's details are now read again from OSIRIS after "Read a publication again after (days)" (30), also one that had a DOI, so a changed DOI is seen.
- The event `osiris.run.finished@1` (ids and counts only) is emitted for each dry run and import. One migration adds the tables `osiris_import` and `osiris_held_removal`.
