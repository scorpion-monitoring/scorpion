# ADR-0056: Bibliometrics: publications, citation snapshots and the trusted KPI write

- Status: Accepted (M16)
- Date: 2026-11-25
- Plan: [M16 sprint plan](../m16-sprint-plan.md)
- Relates to: [ADR-0004](0004-migration-journal-and-locking.md), [ADR-0034](0034-scoped-permissions-at-the-route-and-delegation.md), [ADR-0041](0041-measurement-model.md)

## Context

Services cite publications: the paper that describes a tool, the Zenodo record of a release. FEATURES §3.12 asks for a list
of publications per service, added by DOI with duplicate detection and removable, and for their citation counts over time;
the architecture names the module `bibliometrics` with the tables `publication` and `citation_snapshot`, a weekly refresh, the
registry `biblio.citationSource` with OpenAlex first, and an optional Bibliographic KPI written through the ingestion API.
The legacy application stores no publications, so the module starts empty.

Three things need deciding before the code: how the data is shaped so that a DOI that two services list is looked up once,
who may change a service's publications, and how a weekly job with no person behind it can write a KPI value when the only
write path of measurements, `upsertBatch()`, checks the caller's scoped permission.

## Decision

1. **Tables and prefix.** The manifest sets `tablePrefix: 'biblio_'` (ADR-0004, as `svc_` and `kpii_` do), matching the
   registry name `biblio.citationSource`. `biblio_publication` holds one row per (service, DOI) with a **unique
   `(service_id, doi)`**; the DOI is stored normalised (lower case, no `https://doi.org/`, `doi.org/` or `doi:` prefix).
   `service_id` is a plain `uuid`, checked by asking `registry.services`, never a foreign key into its tables. Removal is by
   id, scoped to the service (defect 7's lesson). `biblio_citation_run` and `biblio_citation_snapshot` follow in sprint 2.
2. **The metadata is a cache of the DOI, shared across services.** `biblio_doi_metadata` has the DOI as its key: title,
   authors (at most 100), the issued date with its precision, the container, the CSL type, and a status `ok`, `not-found`
   or `failed`. It is kept permanently (the architecture's "permanent per DOI"); a `failed` row is retried by the weekly job,
   a `not-found` row is not. Citation snapshots belong to the DOI too, so a DOI that two services list is fetched once. The
   metadata row is written **outside** the transaction of the publication: it is a cache, not domain data, and a slow or
   failing resolver must not undo the add.
3. **The metadata is resolved in the request** that adds the publication (decision 6 of the plan), with the resolver's
   5 second deadline. If it fails, the publication is kept and its metadata is `failed` ("title not yet known").
4. **Permissions.** `bibliometrics.publication.read` is plain and held by the role `user` (services are readable by every
   signed-in person; publications are not public, decision 3). `bibliometrics.publication.write` is **scoped to `service`**:
   Admin holds it everywhere, and the approved members and managers of the service's provider hold it through an
   `authz.resourcePolicy` that asks `registry.services.isProviderMemberAsSystem` at every call, as `kpi.ingestion`'s `submit`
   does. It is not `registry.services.service.edit`, so an instance can give publication upkeep to a role without full service
   editing, and the modules stay independent. Because the pipeline checks a route's permission without a resource, the write
   routes carry the plain read and are **delegated** (ADR-0034): the service checks the scoped write with the service as the
   resource, so a signed-in non-member is 403 and an anonymous caller 401.
5. **Unknown is not zero.** A DOI that a citation source does not know, a failed batch and a source that is turned off are
   `null` (unknown), never `0`. A service's total says over how many publications it is taken. The KPI write (sprint 3) takes
   the total only when every publication of the service was found in the run, so a monthly value never drops because a
   source failed.
6. **Outbound requests are bounded.** Every adapter in `packages/integrations` has a timeout (5 s), a capped retry with
   backoff on 429 and 5xx honouring `Retry-After`, a maximum body size, and a shape check (an HTML page is a failure, not
   data). The DOI adapter validates the DOI (`10.<registrant>/<suffix>`, at most 256 characters, no whitespace) before any
   request, encodes it segment by segment into the path of `https://doi.org/`, and follows at most five redirects, to
   `https:` addresses only. No adapter logs a URL with a query string or a key; a failure is a fixed reason code.
7. **The trusted KPI write** (decided now, built in sprint 3). `kpi.ingestion` gains `upsertBatchAsSystem(serviceId, rows,
{ source })`, the sibling of `upsertBatch()`: the same validation against the service's effective KPI set, the same
   `ON CONFLICT (service, indicator, period)` upsert (defect 6) and the same `measurement.recorded@1` event with
   `actorId: null`. It skips only the scoped permission check. It is exported through `public.ts` with a comment that it is
   for trusted module code only (like `SettingsService.getSecret`), it has no route, and `bibliometrics` writes with source
   `bibliometrics`. The indicator is chosen by id in a setting (empty by default, so off), never by name.

   A trusted write is preferred to a service account, as the migration tool uses one (ADR-0052): the account model of the
   push-agent brainstorm in the backlog is not built yet, a service account would need provider membership of every service
   or a grant of Admin, and this write never leaves the server process.

8. **No listener of `service.updated`.** The architecture's table says the module listens to `service.updated`. Nothing in
   the module depends on a service's fields (it stores the id only), and a service is never deleted, so there is nothing to
   clean up. The module listens to no event; if services become deletable, a listener that removes the publications of a
   deleted service is added then.

## Amended in sprint 3 (2026-11-26, the maintainer)

Decisions 5 and 7 and plan §4 said the KPI is the service's citation **total**, for the current month only, with no
earlier month written. The maintainer changed this before the release, because the Trend widget **adds the months up**:

- **Two indicators**, each chosen by id in a setting: `kpi.citationsIndicatorId` and `kpi.publicationsIndicatorId` (both
  numeric and in `Bibliographic`, not the same one; checked through `settings.check`, ADR-0057).
- **Citations: the month's new citations** = the total now minus the sum of the indicator's values in the service's
  earlier months, read through a new trusted aggregate of kpi.ingestion (`reads.totalsAsSystem`, no route). With
  nothing there, the whole total is the start. A negative month is written as it is, so the months always add up to
  the total. Decision 5 stands: the total is used only when every publication was found in this refresh.
- **Publications: the number issued per month**, every month from the first publication (or the first month the
  indicator holds) to the current one, 0 where none was issued; earlier months **are** written now. The month comes from
  the date a provider member gave, else the agency's at month or day precision. Nothing is guessed: a service with a
  publication of no known month is skipped until a member gives it on the page, through a new delegated route
  `PATCH …/publications/{publicationId}` with the scoped write (stored on `biblio_publication`, audited).

## Amended: monthly refresh, the KPI written for the past month

(2026-12-01, the maintainer.) The refresh ran every Monday at 04:00 UTC and wrote the citations KPI into the month the run
happened in. A month's value was therefore final only after its last Monday: citations gained between that Monday and the
end of the month were counted in the next month, so the split between months followed the weekday, not the calendar. And
"check now" also wrote the KPI, so a manual check in the middle of a month overwrote the month with a partial value.

1. **The refresh runs once a month, on the 1st at 04:00 UTC (`0 4 1 * *`), and writes the month that just ended.** There
   is no weekly run any more. The job keeps its name, its slices of 2,000 DOIs, its retry and its timeout. A scheduled run
   writes the month **before `since`**, the start of the refresh's first slice, which every later slice already carries in
   its job data; it never reads the clock per slice, so a slice that runs late or a retry writes the same month, and the run
   of 1 January writes December of the year before. Citations: the total now minus the sum of the months **before** the
   written one. Publications: every month from the first publication to the written month; a publication dated after it is
   left out, and the run of its own month counts it. The rest of the sprint 3 amendment stands (the whole total on the
   first run, a negative month written as it is, a service skipped while incomplete or undated, the 1900 clamp).
2. **"Check now" refreshes the counts but writes no KPI value.** `refresh` calls the KPI write only for `trigger ===
'schedule'`; it stays the only caller of the trusted write.
3. **The citation history of a publication is month-wise:** at most one point per source and month (the latest count of
   that month), at most 120 (ten years of months). The answer keeps its shape, so `day` is the UTC day of the count shown.
   Snapshots are not changed or deleted. A citation series of a whole service comes from the measurements, which the Trend
   widget already reads; nothing new is needed for it.

**Changeover (no migration).** The Monday run of 1 December 2026 wrote a partial December under the old logic. The run of
1 January 2027 overwrites December with the full value (the total minus everything before December), so no data migration
is needed. Citations gained from 24 to 30 November stay in December. A month in which a service was incomplete stays empty,
and the next month's value includes those citations: the months always add up to the total.

## Amended: the provider opts in

(2026-12-01, the maintainer.) An administrator turning citation lookups on for the instance does not mean that every
provider wants the citations of its services retrieved and turned into KPIs. So retrieval is **per service and opt-in**,
decided by the service's provider:

1. **What it decides.** Only the DOIs of services whose provider opted in are sent to a citation source, by the monthly
   refresh and by "check now" (a 409 otherwise), and only for those services are the Bibliographic KPIs written. The
   publications, the doi.org lookup of a publication's title when it is added, and the counts already stored stay as they
   are. A DOI that an opted-in and an opted-out service both list is asked once, for the opted-in one; its count is the
   DOI's and shows on both pages, as stored counts always do. The metadata retry of the job covers the DOIs of its slice,
   so only of opted-in services.
2. **Everyone starts opted out**, including services that listed publications before: no migration opts anyone in, since no
   provider was asked. A service that opts in again gets in its next month the citations of the months it missed (the
   months always add up to the total, as for an incomplete month).
3. **Who decides.** A new permission `bibliometrics.retrieval.manage`, scoped to `service`, which Admin holds and the module's
   resource policy grants to the approved **managers** of the service's provider (`registry.services.isProviderManagerAsSystem`,
   asked at every call), not to every member: it is a decision of the provider, not upkeep of the list. No role holds it.
4. **Where it lives.** A table `biblio_service_retrieval` (one row per service: `opted_in`, `changed_by`, `changed_at`; a plain
   `service_id`, no foreign key), written only by `RetrievalService.set` with an audit entry
   (`bibliometrics.retrieval.opted-in` / `opted-out`) in the same transaction. The delegated route
   `PUT /bibliometrics/services/{serviceId}/retrieval` (internal) changes it; the publication list answers it as `retrieval`
   with `canChange`. Public API v1 is unchanged.

## Amended: locked against manual submissions

(2026-12-01, the maintainer.) A value a person enters for a Bibliographic KPI of an opted-in service would compete with the
refresh, which writes the month that just ended and subtracts every earlier month. So while a service is opted in and
lookups are on, its two Bibliographic indicators are **locked**: no person may enter them, in any way.

- **The mechanism is a registry of kpi.ingestion**, `kpi.indicatorLock` (rule 7 of CLAUDE.md: kpi.ingestion does not depend on
  bibliometrics and never names it). An entry answers, for one service, the ids of the indicators its module fills in; the
  lock is the union, asked at every write. `bibliometrics` contributes the two indicators of its settings for an opted-in
  service.
- **What it locks.** `upsertBatch` (the form, the files, the internal routes, API v1 and the migration tool) refuses a row of a
  locked indicator with a 422 naming it; the trusted `upsertBatchAsSystem` is not locked. The month grid marks the row
  `locked`, the form shows it read-only and never requires it, and the import template leaves it out.
- **Deleting a month keeps the locked values** (decided here, not by the maintainer): the delete of a month undoes what people
  entered; the refresh's values are not theirs to delete. A month's `storedCount` leaves them out.
- **Values entered before the opt-in stay** and count in the sums, so the months still add up to the total. Opting out, or
  turning lookups off, opens the indicators again.

## Amended: when the lookup fails

(2026-12-01, the maintainer.) With the monthly refresh and the lock, a failed lookup left a month without a citations value that
nobody could fill: the job does not retry a source's failure, "check now" writes no KPI, and the provider may not enter it. And a
single DOI that OpenAlex does not index made a service incomplete every month, so it never had a citations KPI. Three changes:

1. **Catch-up runs.** The job runs on days 1 to 7 (`0 4 1-7 * *`). The run of the 1st is the full run. A scheduled run of every
   service on days 2 to 7 (the day of `since`, so its slices and retries agree) takes only the opted-in services whose citations
   month that just ended is not done, and skips altogether while the citations KPI is off or unusable. What became of each
   service's month is recorded in `biblio_kpi_month` (`written`, `not-in-set`, `incomplete`, `not-countable`, `failed`); `written`
   and `not-in-set` are done. A written month is never written again by a catch-up.
2. **A publication the source does not know is left out, not a blocker.** The refresh stores the DOIs a source answered "not
   found" (`biblio_citation_not_found`; never a count). Such a publication is left out of the total, as long as the source has
   never had a count of it; a DOI the source knew before and now does not find blocks the month like a failed lookup (decided
   here: a gap in the index should not make the months fall and rise again). With no publication found at all nothing is written
   (`not-countable`): unknown is not zero.
3. **A missed month opens to the provider.** From the 8th of the next month, once its catch-up is over, a citations month whose
   outcome is `incomplete`, `not-countable` or `failed` is open to a person in kpi.ingestion: the lock registry's entries now
   answer, per indicator, the months still open. The next automatic month subtracts what they enter, so the months still add up
   to the total. A written month and the publications indicator never open (decided here: the provider fixes the publications by
   giving dates).

## Consequences

- A DOI resolved once serves every service that lists it, and its metadata outlives the publication rows. Adding a
  publication reuses only an `ok` row; a `not-found` or `failed` row is asked again, so adding the DOI anew is how a
  person gets a DOI registered since its last lookup. The weekly job retries only `failed`.
- An instance that turns the module's `enabled` setting off makes no outbound request; publications added meanwhile have no
  metadata until the weekly job of sprint 2 resolves them.
- The trusted write is a second way into the measurements without a permission check. It is not routed, it is documented
  as trusted, and a test in `bibliometrics` checks that only the refresh calls it; `measurement.source` tells its values
  from form and file submissions.
- `bibliometrics` is the first module to write `ctx.audit` entries from its service inside the domain transaction. It needs
  no dependency on `core.audit`: the entry goes through the kernel's audit sink, which is a no-op in a profile without it.
