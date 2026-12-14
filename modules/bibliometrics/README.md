# bibliometrics

The publications of a service, by DOI, and their citation counts over time. Decisions:
[ADR-0056](../../docs/adr/0056-bibliometrics-publications-citations-and-the-trusted-kpi-write.md); plan:
[M16](../../docs/m16-sprint-plan.md).

Status: M16 done (sprint 3). The service page has a section "Publications"; the monthly citation refresh can fill two
Bibliographic KPIs, new citations and publications per month ([below](#the-bibliographic-kpis)).

Dependencies: `core.authz`, `core.settings`, `registry.services`, `kpi.framework` (the indicator of the KPI) and
`kpi.ingestion` (its trusted write); `core.ui-shell` is an optional peer (the `ui` entry runs in its web app). `osiris` depends
on it: its import adds and removes publications through `publications.add` and `remove` as its account, reads
`findByDoisAsSystem` and `findByIdsAsSystem` ([below](#for-trusted-code)), and contributes "From OSIRIS" to
`biblio.publicationOrigin` ([below](#where-a-publication-came-from)).

The manifest (`module.ts`) is the reference for the permissions, the settings and their meaning
(`pnpm scorpion docs:export`). This file says what the manifest cannot.

## Who may change the publications of a service

`bibliometrics.publication.write` is scoped to the service. Admin holds it for every service. The approved members of
the service's provider, managers included, hold it through the module's resource policy, which asks `registry.services` at
every call. A person who only asked to join, left, or belongs to another provider holds nothing. No role holds it, so an
instance cannot grant it through a role.

The add, remove and "check now" routes name the plain `bibliometrics.publication.read`, which keeps out anyone who is not signed in.
The service then checks the scoped write with the service as the resource (a delegated route, ADR-0034). A signed-in
non-member gets 403, and gets it before learning whether the service exists.

## The provider's opt-in to citation retrieval

Turning lookups on in the settings (`enabled`) is not enough for a service: its **provider must opt in** too
([ADR-0056](../../docs/adr/0056-bibliometrics-publications-citations-and-the-trusted-kpi-write.md), "Amended: the provider
opts in"). Every service starts opted out, including those that listed publications before the opt-in existed. Until its
provider opts in:

- the monthly refresh sends none of its DOIs to a citation source (a DOI another, opted-in service lists is still asked,
  for that service);
- "check now" is a 409 (the page disables the button and says why);
- no Bibliographic KPI is written for it, and it is not counted as skipped in the job's report: it is in no slice.

**Locked against manual submissions.** While a service is opted in (and lookups are on), its two Bibliographic KPI
indicators are filled in by the refresh only: this module contributes them to kpi.ingestion's registry
`kpi.indicatorLock`, so the Data Submission form shows them read-only, a file, an internal call or API v1 that gives one
is a 422 naming the row, the import template leaves them out, and deleting a month keeps them. Opted out, or with lookups
off, they are open to a person again.

What it keeps: its publications, the title lookup at doi.org when one is added, and every count already stored (the list,
the total and the history still show them). Opting out again stops the next refresh; nothing is deleted. A service that
opts in again gets, in its next month, the citations of the months it missed, so the months still add up to the total.

The switch is on the service page ("Citation lookups"), shown to everyone; only Admin and the approved **managers** of the
service's provider can change it. That needs `bibliometrics.retrieval.manage`, scoped to the service and granted to managers
by the same resource policy (a member who is not a manager may add publications but not opt the service in). The route
`PUT /retrieval` is delegated like the writes above. Each change writes an audit entry.

Publications are visible to signed-in people only. They are not on the public catalogue page and not in public API v1
(both in the backlog).

## Routes

All under `/api/internal/bibliometrics/services/{serviceId}`, answered with `Cache-Control: no-store`:

| Route                                              | Answers                                                                                                                                                                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /publications`                                | The list envelope, 0-based pages, 5 per page by default and at most 50, plus `citations` (the service total) and `retrieval` (the opt-in, and whether the caller may change it); 404 for an unknown service |
| `POST /publications` `{ doi }`                     | 201 with the publication; 409 if the service lists the DOI already; 422 naming `doi`                                                                                                                        |
| `DELETE /publications/{publicationId}`             | 204; 404 for a publication of another service, which is not touched                                                                                                                                         |
| `PATCH /publications/{publicationId}` `{ issued }` | 200 with the publication; the month or day a provider gives ([below](#the-month-of-a-publication)); 404 for another service's; 422 naming `issued`                                                          |
| `GET /publications/{publicationId}/history`        | The citation counts over time: one point per source and month (the latest of the month), the last 120, oldest first; 404 for another service's                                                              |
| `POST /citations/refresh` ("check now")            | 202 with `runIds` (one per citation source that is on); 409 while lookups are off or the service is not opted in; 429 with `Retry-After` within ten minutes (rate limit `strict`)                           |
| `PUT /retrieval` `{ optedIn }`                     | 200 with `{ optedIn, changedAt }`; the provider's opt-in ([above](#the-providers-opt-in-to-citation-retrieval)); 403 for anyone but Admin and a manager of the provider; 404 for an unknown service         |

Each publication of the list carries `origins`: where another module put it from ([below](#where-a-publication-came-from)),
empty for one a person added.

The list is ordered by the date the work was issued (the one a provider gave, else the agency's), newest first, with unknown dates last, then by id. Dates are as
precise as the registration agency knows them: `2020`, `2020-09` or `2020-09-16`.

## The DOI and its metadata

A DOI may be given as `10.1234/abc`, `doi:10.1234/abc` or `https://doi.org/10.1234/abc` (any case). It is stored lower
case without the prefix, so two spellings of one DOI are a duplicate.

Adding a publication looks the DOI up at `doi.org` (CSL-JSON, adapter `doi` of `packages/integrations`) before it
answers, within 5 seconds. The answer is kept per DOI in `biblio_doi_metadata` and shared by every service that lists the
DOI. It outlives the publications. Its `status` means:

| `status`    | Meaning                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| `ok`        | Title, authors (at most 100), date, journal or repository, type. Reused by every later add of the DOI               |
| `not-found` | doi.org does not know the DOI. Asked again when the DOI is added anew, for example once it has been registered      |
| `failed`    | The lookup did not work (timeout, the agency answered no CSL-JSON, ...). The publication is kept; asked again later |
| none        | The setting `enabled` was off when it was added, so nothing was asked                                               |

With `enabled` off the instance makes no request to doi.org and none to OpenAlex.

The lookup goes only to `doi.org` and the registration agency it redirects to (`https:` only, at most five redirects, at
most 1 MiB). What a person types cannot choose the host. Crossref and DataCite (Zenodo software DOIs too) answer;
an agency without CSL-JSON support gives `failed`.

## Citations

On the 1st of every month at 04:00 UTC the job `bibliometrics.citations.refresh` asks every citation source that is on for the
citation counts of all DOIs that services **opted in** to retrieval list ([above](#the-providers-opt-in-to-citation-retrieval)). Each DOI is asked once, however many services list it. The only built-in
source is OpenAlex (`https://api.openalex.org/works`, 100 DOIs per request, at most three attempts, 5 seconds each).
One run of the job handles at most 2,000 DOIs and queues the next part, which carries when the refresh began (`since`). It also looks up again (at doi.org) the title of every DOI of its slice, so of an opted-in service,
whose lookup failed, or that was added while lookups were off. A DOI that doi.org did not know (`not-found`) is not
asked again; adding it anew asks again. The admin job page (`/admin/system`) lists the runs with their counts; it has no
"run now" (a platform trigger is in the backlog), so between two monthly runs only "check now" of one service starts a refresh.

What a run stored is kept as history: one snapshot per DOI and source, with its date. The history of a publication shows
one point per source and month, the latest count of that month (with the day it was taken), at most the last 120 months.
Running twice is harmless: the history keeps the latest count of each month, and the snapshots themselves all stay. A
citation series of a whole service is the citations KPI below (the Trend widget reads it).

**Unknown is not zero.** A publication has `citedByCount: null` until a source has given a count. That happens when:

- it has not been asked yet;
- OpenAlex does not know the DOI (it indexes most journal articles, and Zenodo software and datasets in its "expansion"
  corpus, which the refresh includes);
- the request for its batch failed (the run records `failed` and why);
- lookups are off.

A count of 0 that OpenAlex gave is shown as 0. The service total (`citations` in the list) adds up the known counts and
says over how many publications it is taken: `{ total: 312, found: 4, of: 5 }`. With no known count, `total` is `null`.

**Check now** (`POST .../citations/refresh`) queues the refresh of one service for the job and answers 202 at once; the
counts appear when the worker has run it. It needs the same scoped write as adding a publication, and it is refused for
ten minutes after the last "check now" of that service. This keeps a person from spending the instance's daily OpenAlex
budget. The monthly run does not count toward the ten minutes. "Check now" updates the counts (the list, the total and
the history) but **writes no KPI value**, so it can never overwrite a month with a partial value.

**Runs** are rows of `biblio_citation_run`: per source and part, `asked`, `found`, `failed`, and a fixed `error` text
such as `rate-limited: 100 DOIs`. It never holds a URL or a key.

### The OpenAlex key

OpenAlex needs no account. Without a key, an instance shares a small daily budget with everything else on its IP address
(about 1,000 requests of 100 DOIs, more than enough for the monthly run and its catch-ups). A free key raises it tenfold. To use one, get it at
`openalex.org` (a verified mail address) and store it:

```bash
pnpm scorpion set-secret bibliometrics.openalex-api-key
```

It is read at every batch, sent only in the `Authorization` header, and never logged. A key that OpenAlex refuses makes
the batch fail with `key-refused`; nothing falls back to keyless. The instance sends no mail address to OpenAlex (the old
`mailto` parameter is no longer documented).

### Adding a citation source

Another module contributes an entry to the registry `biblio.citationSource`:
`{ id, label, enabled(settings), fetchCounts(dois, { signal }) }`. `fetchCounts` gets at most 100 normalised DOIs and
answers `{ counts, notFound, failed: [{ dois, reason }] }`; it never writes. Every entry that is on is asked, and its
snapshots are stored under its `id`. The list and the total show the first entry of the registry that is on (OpenAlex).

### Where a publication came from

Another module that adds publications to a service contributes an entry to the registry `biblio.publicationOrigin`:
`{ id, origins(serviceId, publicationIds) }`. The list asks every entry, once per page, with the service's id and the ids of
the page's publications, nothing else (no caller, no DOI): a trusted read of the entry's own tables. It answers
`{ publicationId, label: { en, de? }, hint: { en, de? } }[]` for the publications it put there; the section shows the label
as a badge to everyone and the hint to those who may change the publication (in German when the entry has a German text and
the page is German). This module stores nothing of the answers and never branches on an entry's id.

What an entry answers is checked: a publication that was not asked about, a second answer of one entry for one publication and
an answer of a wrong shape are dropped; an entry that throws is logged and answers nothing. The list never fails because of an
entry. Two entries may answer for one publication: both labels show, in the order of the registry. Two entries with one `id`
stop the start. The only entry today is `osiris`' ("From OSIRIS", ADR-0062).

### The event

`bibliometrics.citations.updated@1` is emitted when a run of a source finishes: `runId`, `serviceIds` (at most 2,000),
`found`, `failed`. Ids and counts only, never a DOI, a title or a URL. Nothing listens yet.

## The Bibliographic KPIs

Two indicators, each off by default, both written so that the **Trend widget**, which adds the months up, shows totals.
To turn them on:

1. Create (or choose) indicators in **Administration → Indicators** with a **numeric** value type (a whole number fits)
   and the thematic category **Bibliographic**: one for citations, one for publications. The citations indicator must
   allow **negative** values (no minimum of 0, see below).
2. Add them to the KPI sets of the services that should report them (or as extras of a service).
3. Choose them in **Administration → Settings → Publications and citations**: **Citations KPI** and **Publications
   KPI**. The pickers offer only numeric indicators in `Bibliographic`, and the server refuses any other, and the same
   indicator for both, with a 422 on `kpi.citationsIndicatorId` or `kpi.publicationsIndicatorId`, whatever sends it (a
   contribution to `core.settings`' registry `settings.check`, ADR-0057). Only an id that changed is checked, so an
   indicator that changed category later does not stop an administrator from saving the other settings.

From then on the monthly refresh (not "check now") writes, with source `bibliometrics`, through `kpi.ingestion`'s
trusted `upsertBatchAsSystem` (ADR-0056 decision 7 as amended), the values of **the month that just ended**: the month
before the refresh began (`since`, which every slice and retry of the refresh carries), so the run of 1 July writes June
and the run of 1 January writes December of the year before, however late a slice runs:

- **Citations: the month's new citations.** The service's citation total now (of the source the list shows,
  OpenAlex) minus the sum of what the indicator holds for the service's months **before** the written one
  (`totalsAsSystem` of kpi.ingestion, whatever wrote them). With nothing there, the whole total goes in as its start. A
  second refresh for the same month replaces its value. A removed publication or a count OpenAlex lowered gives a **negative** month, so
  the months always add up to the total; an indicator with a minimum of 0 refuses that value (`kpiFailed`). The total
  is taken only when **every** publication has a count from **this** refresh; a partial total is not written. That
  month stays empty, and the next complete month includes its citations.
- **Publications: the number issued per month**, from the month of the first publication to the written month, 0 for
  a month with none (so a removed publication drops out of its month at the next refresh). The month of a publication
  is the one a member of the provider gave on the page, else the agency's date at month or day precision. A
  publication dated after the written month is left out; the run of its own month counts it. One before 1900 counts
  in January 1900. **A service with a
  publication of no known month is skipped** until a member gives it: the section shows how many lack one and offers
  "Set the month" (nothing is guessed from a year).

A service is **skipped**, and counted in the job's report, when:

| Report count                   | Why                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `citationsSkippedNotInSet`     | its effective KPI set does not hold the citations indicator (never an error)                          |
| `citationsSkippedIncomplete`   | a lookup of one of its publications failed in this refresh (or a DOI counted before is not found now) |
| `citationsSkippedNotCountable` | none of its publications is in the source: nothing is written                                         |
| `publicationsSkippedNotInSet`  | its effective KPI set does not hold the publications indicator                                        |
| `publicationsSkippedUndated`   | one of its publications has no month: the provider is asked for it on the page                        |
| `kpiFailed`                    | `kpi.ingestion` refused a value (a bound of the indicator, a set changed meanwhile); logged           |

`citationsWritten` and `publicationsWritten` count the services written; `citationsKpi` and `publicationsKpi` are `off`
with the setting empty and `unusable` when the chosen indicator was deleted or is no longer numeric and Bibliographic
(nothing is written; the log says so). A service whose DOIs cross two slices of the monthly run is decided by the slice
that holds its last DOI. A service whose last publication was removed is in no slice, so its values stay as they were.

**When a lookup fails** ([ADR-0056](../../docs/adr/0056-bibliometrics-publications-citations-and-the-trusted-kpi-write.md),
"Amended: when the lookup fails"):

- The job also runs on **days 2 to 7** (`0 4 1-7 * *`). Those catch-up runs ask only for the services whose citations month
  that just ended is not done yet (a lookup failed, or the run of the 1st did not happen), and do nothing while the
  citations KPI is off. A month already written is never written again. `biblio_kpi_month` records per service and month
  what happened: `written`, `not-in-set`, `incomplete`, `not-countable` or `failed`.
- A publication OpenAlex **does not know** (answered "not found", and never counted before) is left out of the total
  instead of blocking the service. A DOI OpenAlex knew before and no longer finds blocks the month like a failure. With no
  publication found at all nothing is written (`citationsSkippedNotCountable`).
- A citations month that is still empty after its catch-up (from the **8th** of the next month) is **open to the
  provider**: the Data Submission form lets them enter that month by hand, and the next automatic month counts it. Every
  other month, and the publications indicator, stay locked.

**Changeover from the weekly run (December 2026).** Until 30 November 2026 the job ran every Monday and wrote the month it
ran in. Its last run, on Monday 1 December 2026, wrote a partial December; the run of 1 January 2027 overwrites December
with the full value (the total minus everything before December), so nothing needs migrating. Citations gained from 24 to
30 November count in December.

## The month of a publication

`PATCH /publications/{publicationId}` `{ issued: "2020-09" | "2020-09-16" | null }` (the scoped write, as the add) stores
the month or day a member of the provider gives; it wins over the agency's date in the list, its order and the
Publications KPI, and `null` takes it back. Not before 1900 and not after the current month (422 naming `issued`).
The list answers it as `issued`, says per row whether a month is known (`monthKnown`) and counts the service's
publications without one (`undated`).

## For trusted code

`publications.findByDoisAsSystem(serviceId, dois)` answers the ids of the service's publications of these DOIs, by normalised
DOI (a DOI the service does not list is absent; one that is not a DOI is ignored). It checks no permission and no route calls it.
It exists so that trusted code which adds publications can find the publication a 409 points to without reading the error's
message, also when two adds raced and the 409 carries no id. Inside a caller's `ctx.db.tx()` it reads through that transaction.
`add` and `remove` join a caller's transaction too (their own `tx()` becomes a savepoint of it), but `add` looks the DOI up at
doi.org before it returns: a caller that wraps it holds its transaction open for that lookup.

`publications.findByIdsAsSystem(serviceId, publicationIds)` answers the DOI and the looked-up title (`null` until a lookup found
one) of the service's publications of these ids, by id; an id that is not one of **this** service's publications is absent. It
checks no permission; the OSIRIS run report uses it to show the publications a run held, behind its own permission.

## Audit

Adding and removing a publication and giving its date write `bibliometrics.publication.added`,
`bibliometrics.publication.removed` and `bibliometrics.publication.dated` to the audit trail, with the service id and the
DOI (and the date given), in the same transaction as the change. Opting a service in or out writes
`bibliometrics.retrieval.opted-in` or `bibliometrics.retrieval.opted-out` (subject `bibliometrics.retrieval`, the service id),
in the transaction of the change; setting the state the service has already writes nothing. Without `core.audit` in the profile
nothing is written and the change still happens.

## Demo data

`pnpm scorpion seed --demo` adds three fictional publications under the Crossref test prefix `10.5555/` to the first two
demo services, opts those services in to citation retrieval (as the demo Admin), adds their metadata and two fictional
citation counts (one in the previous month, one now, so the history shows two points), and makes no network request.
