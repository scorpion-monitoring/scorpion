---
'scorpion': minor
---

**Several KPI sets per service can be edited on the pages.**

- **On the service page and in the wizard** a person chooses the main KPI set and ticks the additional ones. The list shows at once which indicators the service will have, how binding each is, and which set made it so. Choosing an additional set as the main one makes the two change places; choosing "No KPI set" removes the additional sets too.
- **A main set that was only proposed** (by the SRP sync) has the badge "Proposed" on the service page. Administrators and the managers of the provider confirm it there or make another of the service's sets the main one. The indicators stay the same; the headline figure follows the main set.
- **The services list has the filter "Main KPI set: Proposed"** for signed-in users. It shows how many services still wait for a confirmation, and it is not drawn when there is none.
- **The impact table marks a service whose main set is only proposed**: its headline figure is shown and says that nobody confirmed the set.
- **For services that the SRP sync looks after**: the sync owns their KPI sets. A set added by hand that no SRP category of the service gives is removed by a later run. Add a single indicator instead, or change the categories in the SRP.
- Internal API: the rows of `GET /kpi/impact/table` have the new field `mainProposed`. No migration.
