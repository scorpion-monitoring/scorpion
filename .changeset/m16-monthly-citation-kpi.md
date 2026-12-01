---
'scorpion': minor
---

Citations are now collected on the 1st of each month and written as the KPI value of the month that just ended. 'Check citations now' no longer writes KPI values. The citation history of a publication shows one point per month.

The job `bibliometrics.citations.refresh` now runs at 04:00 UTC on the 1st (`0 4 1 * *`) instead of every Monday. It writes the Bibliographic KPIs for the previous month, so the run on 1 January writes December. The run on 1 January 2027 replaces the partial December value that the last weekly run (1 December 2026) wrote, so no migration is needed. `GET …/publications/{publicationId}/history` returns the latest count per source and month, at most 120 points; the response shape is unchanged and stored snapshots are kept. Public API v1 is unchanged.

**Citation lookups now need the provider's opt-in, per service.** After an administrator turns lookups on, a manager of a service's provider (or an administrator) must also allow them on the service page ("Citation lookups"). Every service starts opted out, including services that already list publications, so after this update no citations are collected until a provider opts in; counts already stored stay visible. Without the opt-in a service's DOIs are not sent to OpenAlex, "Check citations now" is refused (409), and no Bibliographic KPI is written for it. New: the permission `bibliometrics.retrieval.manage` (scoped to the service; managers of the provider hold it), `PUT /api/internal/bibliometrics/services/{serviceId}/retrieval`, a `retrieval` field in the publication list, and the audit entries `bibliometrics.retrieval.opted-in` and `bibliometrics.retrieval.opted-out`.
