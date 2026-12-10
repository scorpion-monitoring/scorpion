# osiris

Reads the publications of services from an **OSIRIS** instance's Portfolio API
([docs](https://wiki.osiris-app.de/api/portfolio/)). An OSIRIS infrastructure is one service: its id is the service's identifier
in the scheme the setting `identifierScheme` names (`denbi` by default, the SRP id that `denbi.srp` writes). In the profiles
`denbi` and `full`; `nfdi` leaves it out. Plan: [docs/osiris-publications-plan.md](../../docs/osiris-publications-plan.md);
the identifiers: [ADR-0061](../../docs/adr/0061-service-identifiers.md).

**Sprint 2 (this state):** the settings, the activity cache and the run tables, the account `osiris-sync` and the dry run. It
writes **no publication**. The import (sprint 3) adds the weekly job, the writes through `bibliometrics`, the removals and the
held removals; the run report pages and "From OSIRIS" on the publications list come with sprint 4.

The settings and the commands are declared in the manifest ([module.ts](module.ts)); this file says what the manifest cannot.
No permission, event, job or route yet: nothing of sprint 2 checks a permission (the commands are an operator's, with a shell),
and the event `osiris.run.finished` comes with the import, whose counts it carries.

**Depends on** core.authz (the account's role), core.identity (the account), core.settings (the settings and the secret) and
registry.services (`listIdentifiersAsSystem`: which services have an identifier of the scheme). It never imports `denbi.srp`.
The adapter is `packages/integrations/src/osiris.ts`; `normaliseDoi` comes from the same package. No new runtime dependency.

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

3. Create the account the import will write as (below): `pnpm scorpion osiris-account`.
4. Run the dry run and read its counts: `pnpm scorpion osiris-dry-run`.

Without the address or the key, both the dry run and (later) the import do nothing: no request, no run row, one line.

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

The cache is not a write to any service. A publication whose detail had a DOI (`ok`) is never read again; one without a DOI,
not found or failed is read again after `refetchAfterDays` (default 30). A failed read never replaces what an earlier read
found. Runs and their problems older than `runRetentionDays` (default 90) are deleted at the next run.

## The problems

| Kind            | Meaning                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-in-osiris` | OSIRIS does not list the service's id. A notice: the service is not asked for its activities.                                                                                                                                               |
| `fetch-failed`  | The service's activity list could not be read completely (the service is skipped), or a publication's detail failed or is not shown (`not-found`: hidden, or its subtype is not in the portfolio). The detail is the adapter's reason code. |
| `bad-id`        | A row without a readable id (neither `id` nor `_id.$oid`, or not 24 hex characters). The import will not remove anything for that service in that run.                                                                                      |
| `bad-row`       | A row with an id whose other fields are of a wrong shape, in an activity list or in the infrastructure list (then the service of that infrastructure is reported as not in OSIRIS). The detail names the fields, never a value.             |
| `no-doi`        | A publication without a DOI (or with something that is not one). It is not imported.                                                                                                                                                        |

## The id of an activity

The current OSIRIS release answers the infrastructure's activity list with `_id.$oid` and no `id`. The adapter reads `id` and
falls back to `_id.$oid` (`id` wins when a row has both); the rule lives in the adapter only. Each use of the fallback is
counted (`idFallbacks`), so its removal can be planned once OSIRIS sends `id` (backlog).

## The account

The import writes as its own account, `osiris-sync`, with the Admin role (plan decision D5), so the audit tells it apart from
the SRP sync's `srp-sync`. `pnpm scorpion osiris-account` creates it (active, a random password shown nowhere, so nobody signs in
as it) or finds it. It never gives a role to an account it finds: one without Admin, or deactivated, is reported (exit code 1)
and nothing is changed. The dry run does not need the account.
