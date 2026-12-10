---
'scorpion': minor
---

Services gain **identifiers in other systems**, and the SRP sync puts each service's **SRP id** on it.

- **The SRP id on a service.** In the `denbi` and `full` images, the service page now shows the service's id in the de.NBI Service Registration Platform under "SRP id", and the edit form shows it read-only under "Identifiers in other systems". Nobody types it: the SRP sync keeps it. A sync sets it on the service of a linked (or newly created) record whose SRP status is updated (`approved` by default), and removes it when the record is terminated (`deprecated`); held and reported statuses keep it. On the SRP matching page, linking a record to another service moves the id there, and undoing a link (or deciding "ignore" or "new" instead) removes it. A service holds one SRP id, and an SRP id is on one service at most.
- **After the upgrade, run the sync once** (or wait for the daily job): the first sync sets the SRP id on every linked, approved service, also those whose SRP data did not change; the next one writes nothing. `scorpion srp-sync` prints how many SRP ids it set and removed, and so does the job's result. A record whose SRP id is not in the SRP's usual form (a UUID) keeps its link and its other writes and is reported as "SRP id not set or removed".
- Each SRP id that is set or removed is an entry in the audit trail (`registry.services.identifier.set` or `.removed`), naming the sync's account or the administrator who decided the link.
- `GET /api/internal/services/{id}` and the other routes that return a service answer a new field `identifiers` (scheme, label, value, link, whether it can be edited). The public API v1 does not change.
- One migration adds the table `svc_service_identifier`.
