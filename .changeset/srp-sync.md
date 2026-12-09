---
'scorpion': minor
---

The `denbi` and `full` images gain the **SRP sync**: a daily job, `denbi.srp.sync` (03:00 UTC), keeps the services of this instance in step with the de.NBI Service Registration Platform (SRP). The SRP owns a service's metadata, this instance its KPIs.

- **Nothing happens without the SRP key.** Without the secret `denbi.srp.api-key` the job sends no request and stores no run; it logs one line at info. This is how `full` images run unless you store the key.
- **Before the first sync:** store the key (`scorpion set-secret denbi.srp.api-key`), create the sync's account (`scorpion srp-account`, the account `srp-sync` with the Admin role), fill the mappings and finish the matching. `scorpion srp-sync` runs a sync at once and prints its report.
- **What a sync writes**, as the account `srp-sync`, one record at a time (a record that fails is reported, and the others are still written): an approved, linked record updates its service (name, plain-text description, website, links, licence, contact point, provider, consortium); an approved record without a link creates a service only while **Create new services** is on or the record was decided as new; a deprecated record sets the service's stage to the new setting **Stage of a terminated service** (default `TERM`) and deletes nothing; submitted, under-review and draft records change nothing. A record that did not change since the last sync is skipped.
- **KPI sets:** the first mapped SRP category gives the KPI set, and the other mapped categories add their indicators as optional extras. Extras that a provider added by hand stay, and the extras of a category removed in the SRP go. The KPI history gets a new row only when the set or the extras really change.
- **Logos** are fetched only when the SRP's logo address changes: https only, never from a private or local address (also after a redirect), at most 8 MB, then re-encoded (images) or sanitised (SVG) like any upload. A logo that fails keeps the old icon and is reported.
- **New report lines** on the run report: "Logo not fetched or refused", "Too many extra indicators" (more than 200: none of that record's KPIs is written) and "Record not written". A KPI set named in the category mapping that does not exist is reported as an invalid mapping. A run that stops because the account is missing, deactivated or not an Admin says so on its report.
- One migration adds the tables `denbi_srp_description` (the SRP's Markdown descriptions), `denbi_srp_edam_term` (EDAM topics and operations) and `denbi_srp_sync_extra` (the extras the sync added), and a column for the last logo address.
- The webhook of the notifications keeps its address check unchanged; the check is now shared with the logo fetch.
