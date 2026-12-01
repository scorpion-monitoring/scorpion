---
'scorpion': minor
---

Managers of a service provider can now delete one month of a service's KPI values on the Data Submission page (profile `full`), for
example values that were entered for the wrong month. **Delete this month** appears only for administrators and the approved managers
of the service's provider, and only when the month has values; a dialog names the service, the month and the number of values before
anything is deleted, and the delete cannot be undone. Plain members of the provider can still report but not delete.

Every value of the deleted month is kept in the audit log (action `kpi.ingestion.measurement.month-deleted`, one or more entries per
delete), so an operator can restore a month by hand. A deleted month is not mailed again by the reporting reminder.

For API users: the new internal route `DELETE /api/internal/kpi/ingestion/services/{serviceId}/months/{period}` needs the new permission
`kpi.ingestion.measurement.delete-month` on the service and a signed-in session; access tokens are refused. The internal grid read
`GET /kpi/measurements` adds `storedCount` and `canDeleteMonth`. The public API v1 is unchanged: there is no `DELETE /api/v1/measurements`.
