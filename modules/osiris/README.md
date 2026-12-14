# osiris

Reads the publications of services from an **OSIRIS** instance's Portfolio API
([docs](https://wiki.osiris-app.de/api/portfolio/)). An OSIRIS infrastructure is one service: its id is the service's identifier
in the scheme the setting `identifierScheme` names (`denbi` by default, the SRP id that `denbi.srp` writes). In the profiles
`denbi` and `full`; `nfdi` leaves it out. Plan: [docs/osiris-publications-plan.md](../../docs/osiris-publications-plan.md);
the identifiers: [ADR-0061](../../docs/adr/0061-service-identifiers.md).

**State (sprint 4, M16c done):** the settings, the activity cache, the account `osiris-sync`, the dry run, the **weekly import**
with its guards and the held removals, the **run report** with the decisions on held removals (pages and routes, Admin only), and
**"From OSIRIS"** on a service's publications list. Decisions: [ADR-0062](../../docs/adr/0062-osiris-import.md).

The permission, the settings, the event, the job, the commands, the routes and the pages are declared in the manifest
([module.ts](module.ts)); this file says what the manifest cannot.

**Depends on** bibliometrics (the publications: `add`, `remove` and the trusted `findByDoisAsSystem` and `findByIdsAsSystem` of its
public service, and its registry `biblio.publicationOrigin`), core.authz (the account's role, `osiris.admin`), core.identity (the
account), core.settings (the settings and the secret) and registry.services (`listIdentifiersAsSystem`: which services have an
identifier of the scheme; `findByIdsAsSystem`: the names on the report). `core.ui-shell` is an optional peer (the pages). It never imports `denbi.srp`
and never reads another module's tables. The adapter is `packages/integrations/src/osiris.ts`; `normaliseDoi` comes from the
same package. No new runtime dependency.

## Before the first run

1. Set the **OSIRIS address** in the settings of `osiris` (https only; with the path in front of `/portfolio/` if the instance
   serves the API under one, such as `https://osiris.example.org/api`). Empty, the default: nothing is read.
2. Store the **Portfolio API key** (the OSIRIS setting `portfolio_apikey`), encrypted, in the secrets store. The value is asked
   for and never taken from the command line:

   ```bash
   pnpm scorpion set-secret osiris.api-key
   ```

   The key goes only into the header `X-API-Key`, never into a URL, a log line, a report or an API response. Note that an
   OSIRIS instance without a Portfolio key configured accepts every request, so a wrong key is no error there.

3. Create the account the import writes as (below): `pnpm scorpion osiris-account`. **Run it before the first import**:
   without the account the import stores a run with the reason `no-account` and writes nothing.
4. Run the dry run and read its counts: `pnpm scorpion osiris-dry-run`.
5. Run the first import at once, or wait for the job: `pnpm scorpion osiris-import`.

Without the address or the key, the dry run, the import and the job do nothing: no request, no run row, one line (the job's at
level info).

## The dry run

`pnpm scorpion osiris-dry-run` reads, in this order:

1. the services with an identifier of `identifierScheme`, through registry.services;
2. the infrastructures OSIRIS lists (`/portfolio/infrastructures`, every page). If this fails, the run is stored with the
   adapter's reason code and the command exits with 1;
3. for each service whose id OSIRIS lists, its activities (`/portfolio/infrastructure/{id}/activities`, every page with
   `limit` and `offset` until `count`), and the detail (`/portfolio/activity/{id}`) of each publication the cache does not hold.

It stores a run of mode `dry` (`osiris_run`) with its problem lines (`osiris_problem`), fills the activity cache
(`osiris_activity`), and prints the counts: services with an identifier, found in OSIRIS, not in OSIRIS, skipped; activities,
rows with a bad id or a wrong shape, **`idFallbacks`** (rows whose id was read from `_id.$oid`); publications with and without a
DOI, not shown by OSIRIS, failed, affiliated; details read and taken from the cache. Counts of rows are per service: an activity
two services list counts twice, but its detail is read once. Infrastructures that no service carries are ignored (and counted).

The cache is not a write to any service. A publication's detail is read again once its cache row is older than
`refetchAfterDays` (default 30), one with a DOI too: OSIRIS may gain, change or drop a DOI, and the import must see it. A failed
read never replaces what an earlier read found. Runs with their problems and held removals older than `runRetentionDays`
(default 90) are deleted at the next run. Each run, dry or import, emits `osiris.run.finished@1` (ids and counts only) in the
transaction that stores it.

## The import

The job `osiris.import` runs weekly, on Mondays at 02:00 UTC (before bibliometrics' monthly citation refresh), and once right
after its schedule is created; `pnpm scorpion osiris-import` runs it at once and prints the counts. It checks, in this order: the
address and the key (without them: nothing, as above), then the account `osiris-sync` (missing, deactivated or without Admin:
the run is stored with that reason, nothing is read and nothing is written; the job's attempt fails and pg-boss tries again).
Then it reads what the dry run reads, and for each service whose activity list it read completely:

- **adds** each publication with a DOI that the service does not have through bibliometrics, as `osiris-sync` (its audit entry
  names the account). bibliometrics looks each added DOI up at doi.org while its setting "Look up publications" (`enabled`) is
  on, unless the metadata is stored already: the first import pays one lookup per DOI (18 on the de.NBI instance in December
  2026);
- **links** a DOI the service lists already (a person added it, or another activity): the import row points to that
  publication, **not owned**;
- **removes** what the import added (owned) and OSIRIS no longer lists for the service, no longer lists as a publication, or
  lists with another DOI or none (then the new DOI is added first). A publication a person added is never removed. A
  publication two activities stand for stays while one of them is listed (that one takes the ownership over);
- marks the rows it saw.

A publication the import added and a person removed comes back at the next run (plan decision D4): OSIRIS is the record. A
service whose identifier was removed is not visited: its import rows and publications stay as they are.

**The guards** (a failure always errs towards keeping): nothing is added or removed for a service whose activity list was not
read completely (a failed page, a body `status` other than 200, a `count` not reached); a row without a readable id (`bad-id`)
or a failed add stops the service's removals for the run (`removals-blocked`); and removals over the **hold limit** are not done
but held (`removals-held`): more than `holdMinimum` (default 2) **and** more than `holdShare` (default 0.5) of the publications
the import added to the service. One failing service is reported and the run goes on.

**The unit.** Each publication's write and its import row are one transaction (bibliometrics' own transaction joins it), so a
publication is never left without its row or the other way round. A service as a whole is not one transaction: an add waits for
its doi.org lookup, and a service may have hundreds.

## The held removals

A held removal waits for an admin with `osiris.admin` (Admin only), per run and service, on the run's report page ("Remove",
after a confirmation, and "Keep") or through its routes:

- **release** removes the publications through bibliometrics **as that admin**, so the audit names a person;
- **dismiss** keeps them, and their import rows are no longer owned: the import never removes them.

A held removal that is no longer what it was (a later run saw the activity again, the row is no longer owned or points to
another publication) is left alone and counted as `stale`; one a person removed meanwhile is counted as `gone`. Each decision
is one transaction with its audit entry, `osiris.held.released` or `osiris.held.dismissed` (subject the run, payload the
service and the counts); a second decision of the same run and service is a 409.

**Only the newest undecided set of a service waits.** An import that reads a service completely and decides its removals afresh
(does them, holds them again as a new set, or finds none due) deletes that service's undecided held removals of earlier runs:
they are moot, and deciding one later would only find them `stale`. A run that a bad id or a failed add stopped decided
nothing, so the older set stays. Decided sets stay until their run passes `runRetentionDays`. Deciding a replaced set answers 404.

## The run report

`/admin/osiris/runs` (navigation "OSIRIS imports", Admin only) lists the runs, newest first, with their counts and the held
removals that wait; a run opens `/admin/osiris/runs/:id`: its counts, its held removals per service (with the publications'
DOIs and titles, read through bibliometrics; "removed already" once one is gone) and its problems grouped by kind. Every route
needs `osiris.admin`, checked by the route and again by the service; every answer is `no-store`; lists use the envelope with
0-based pages.

| Route                                                | Answers                                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /osiris/runs`                                   | The runs with their counts and `heldOpen`, newest first, then by id                                                                      |
| `GET /osiris/runs/{runId}/problems`                  | The run (`run`), every kind with its lines (`kinds`), and one page of problem lines by kind, service id, activity id, id; `kind` filters |
| `GET /osiris/runs/{runId}/held`                      | One item per service whose removals the run held, by service name then id, with its publications and the decision                        |
| `POST /osiris/runs/{runId}/held/{serviceId}/release` | `{ removed, kept, gone, stale }`; 404 when the run held nothing of the service (or a later run replaced it), 409 when decided            |
| `POST /osiris/runs/{runId}/held/{serviceId}/dismiss` | The same                                                                                                                                 |

An id that is no UUID is a 422, an unknown run a 404. The two decisions are audited by the pipeline too (`audit: true`), so a
refused call is recorded.

## From OSIRIS on the publications list

osiris contributes the entry `osiris` to bibliometrics' registry `biblio.publicationOrigin`. bibliometrics asks it with a
service's id and the ids of one page of publications; it answers from `osiris_import` only:

- a publication the import added (owned) is **"From OSIRIS"**, with the hint "Change this publication in OSIRIS; it comes back at
  the next import otherwise" (plan decision D4);
- a publication a person added that OSIRIS lists too (a row made from a 409, not owned) is **"Also in OSIRIS"**, with the hint
  that, removed here, it comes back at the next import while OSIRIS lists it (the import then owns it). "Change it in OSIRIS"
  would be wrong for it: the import never removes it;
- a publication whose held removal an admin kept gets no label (OSIRIS no longer lists its activity).

The list shows the label to everyone and the hint to those who may change the publication.

## The problems

| Kind               | Meaning                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-in-osiris`    | OSIRIS does not list the service's id. A notice: the service is not asked for its activities.                                                                                                                                               |
| `fetch-failed`     | The service's activity list could not be read completely (the service is skipped), or a publication's detail failed or is not shown (`not-found`: hidden, or its subtype is not in the portfolio). The detail is the adapter's reason code. |
| `bad-id`           | A row without a readable id (neither `id` nor `_id.$oid`, or not 24 hex characters). The import will not remove anything for that service in that run.                                                                                      |
| `bad-row`          | A row with an id whose other fields are of a wrong shape, in an activity list or in the infrastructure list (then the service of that infrastructure is reported as not in OSIRIS). The detail names the fields, never a value.             |
| `no-doi`           | A publication without a DOI (or with something that is not one). It is not imported.                                                                                                                                                        |
| `write-failed`     | The import's add or removal through bibliometrics failed (the detail is the error's text, never a value it was given). A failed add stops the service's removals for the run.                                                               |
| `removals-held`    | The service's removals passed the hold limit: they wait for an admin (above). The detail says how many of how many.                                                                                                                         |
| `removals-blocked` | Removals were due but not done: the list had a row without a readable id, or an add of the service failed.                                                                                                                                  |

## The id of an activity

The current OSIRIS release answers the infrastructure's activity list with `_id.$oid` and no `id`. The adapter reads `id` and
falls back to `_id.$oid` (`id` wins when a row has both); the rule lives in the adapter only. Each use of the fallback is
counted (`idFallbacks`), so its removal can be planned once OSIRIS sends `id` (backlog).

## The account

The import writes as its own account, `osiris-sync`, with the Admin role (plan decision D5), so the audit tells it apart from
the SRP sync's `srp-sync`; Admin holds bibliometrics' scoped `bibliometrics.publication.write` on every service. `pnpm scorpion osiris-account` creates it (active, a random password shown nowhere, so nobody signs in
as it) or finds it. It never gives a role to an account it finds: one without Admin, or deactivated, is reported (exit code 1)
and nothing is changed. The dry run does not need the account.
