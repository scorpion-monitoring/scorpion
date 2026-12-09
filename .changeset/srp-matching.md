---
'scorpion': minor
---

The `denbi` and `full` images gain the **SRP matching**: Administration → **SRP matching** (Admin only) decides, for each record of the de.NBI Service Registration Platform (SRP), whether it is an existing service of this instance, a service the later sync is to create, or a record to ignore. Still no service, organisation or KPI set is written.

- **The matching page** lists the records the last `scorpion srp-dry-run` read (run it first, and again for new records), with the three services whose names are most similar and the buttons **Same as**, **Other service…** (search by name), **New service** and **Ignore**. Filters: open, decided or all, and the SRP status. A decision can be changed or undone at any time; a service can be linked to one SRP record only. Every decision is in the audit log.
- **The reverse list** on the same page shows the services of this instance that no SRP record links to: register each in the SRP, or terminate it here.
- **Runs and reports** (`/admin/srp/runs`) lists the stored runs with their counts; a run opens its report, the problem lines grouped by kind.
- **The dry run follows the decisions:** a linked record counts as an update (or terminated, kept, reported, by its status), a record decided as new counts as created even while "Create new services" is off, an ignored record as nothing. A new report line, "linked service no longer exists", names a link to a deleted service.
- One migration adds the table `denbi_srp_link`. To finish the matching: decide every approved record, check that the dry run reports no record waiting for the matching, then turn on "Create new services".
- **Services in several SRP categories are valid.** The mapped category with the lowest id gives the service's KPI set, and the indicators of its other mapped categories will be added as optional extras by the sync. The dry run no longer reports "several categories"; it counts these records instead.
- **`full` now contains the SRP sync module (`denbi.srp`)**, so that its pages are tested end to end. In `full` it does nothing on its own: it has no schedule and reads the SRP only when an administrator runs `scorpion srp-dry-run` with the secret `denbi.srp.api-key` set; its pages are for Admin only. `scorpion migrate` creates its tables (`denbi_srp_*`) in a `full` database. The `denbi` image is again `full` without bibliometrics; the `nfdi` image leaves out the SRP module as well and is unchanged.
