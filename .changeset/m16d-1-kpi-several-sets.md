---
'scorpion': minor
---

**A service can have several KPI sets**: one main set and up to 20 additional ones.

- **What the service reports is the union of its sets.** An indicator that several sets contain counts once, with the strongest necessity any of them gives it (mandatory, then recommended, then everything else). The indicators a service added for itself stay optional. The service page lists the additional sets under the main one and says which set made an indicator as necessary as it is. Until a later release the page edits the main set and the added indicators only; additional sets are set through the API.
- **The main set is proposed or confirmed.** It gives the service its headline figure. Choosing a different main set confirms it. The upgrade marks every existing KPI set as the confirmed main set.
- **A service with one KPI set sees no change**: the same KPIs, the same history, the same audit entries.
- **Editing a KPI set reaches further.** As before, the rows of a set are read as they are now, for past months too; that now holds for every service that has the set, as its main or an additional one. A set that is an additional set of a service cannot be deleted, like a main one.
- **The filter "KPI set"** of the services list finds and counts a service under each of its sets, so the counts can add up to more than the number of services. The `category` filter of `GET /api/v1/services` follows the same rule; the field `category` still names the main set.
- **Internal API.** `GET` and `PUT /kpi/services/{id}/kpis` answer the new fields `main`, `additionalSets` and, per row, `sets`; `PUT` takes the optional `additionalSetIds` (left out, the stored ones stay). The new `POST /kpi/services/{id}/kpis/main` confirms the main set or makes one of the additional sets the main one, for the same people who may change the KPIs (administrators and the managers of the provider). The event `kpi.serviceSet.changed@1` names `additionalSets` and `main` among its fields, and each confirmation is in the audit trail.
- One migration adds the table `kpif_service_additional_set` and three columns.
