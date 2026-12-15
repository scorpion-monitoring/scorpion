# denbi.srp

Keeps the services of a de.NBI instance in step with the de.NBI **Service Registration Platform (SRP)**: the SRP owns a
service's metadata, Scorpion its KPIs. In the profiles `denbi` and `full` (`full` so that the e2e tests cover its pages; ADR-0058, amended). Spec: [docs/srp-sync-spec.md](../../docs/srp-sync-spec.md);
plan: [docs/srp-sync-plan.md](../../docs/srp-sync-plan.md).

**Sprint 4 (this state, built as planned):** the SRP adapter, the settings, the dry run and the sync's account (sprint 1); the
matching page with its reverse list and the run report (sprint 2); the daily sync job and the command `srp-sync`, which write
services, KPI sets and logos (sprint 3); the mappings page with its pickers, the EDAM topics in the Schema.org profile and the
notice to the provider when the sync changed a service's KPIs (sprint 4). Decisions: [ADR-0060](../../docs/adr/0060-denbi-srp-sync.md).
Since M16c sprint 1 ([docs/osiris-publications-plan.md](../../docs/osiris-publications-plan.md), [ADR-0061](../../docs/adr/0061-service-identifiers.md)):
the SRP id on the service, below.

The permissions, settings, the event, the job, the commands, the pages and their navigation entry, the mail template, the
Schema.org contributor, the identifier scheme and the settings check are declared in the manifest ([module.ts](module.ts)); this file says what the
manifest cannot.

**Depends on** core.authz, core.blob (its upload cap for logos), core.identity, core.notifications (`enqueueTemplate`, for the
notice), core.settings, registry.organisations (reads, and `listApprovedMemberIdsAsSystem` for the notice's recipients),
registry.services (reads; `create`, `update`, `get`, `setIcon`, `setPublication` and `setIdentifier` as the sync's account,
`setIdentifier` as the deciding admin; `listIdentifiersAsSystem`, `findByIdentifierAsSystem`; its registries
`service.profileContributor` and `service.identifierScheme`) and kpi.framework (`sets.list`, `sets.get`, `serviceKpis.get`, `serviceKpis.set` as the sync's
account, and `MAX_EXTRAS`). The logo fetch and the
address-range check come from `packages/integrations`. No new runtime dependency.

## Before the first run

1. Ask the SRP admins for a **read-only admin key** (spec Q1) and store it, encrypted, in the secrets store. The value is
   asked for and never taken from the command line:

   ```bash
   pnpm scorpion set-secret denbi.srp.api-key
   ```

2. Check the settings of the module (Administration → Settings, section "Service Registration Platform sync"):
   - **SRP address** (`baseUrl`): `https://service-registry.bi.denbi.de` by default; https only.
   - **Key scheme** (`authScheme`): `AdminKey` by default. The SRP's documentation names both `AdminKey <key>` and
     `ApiKey <key>`; if the dry run fails with `unauthorized`, try the other one.
   - The **mappings** may stay empty for the first dry run: its report lists every category, host institute label and
     service center the SRP uses, with the number of records, which is what you fill them from.

## The dry run

```bash
pnpm scorpion srp-dry-run
```

It reads every page of `GET /api/v1/submissions/`, applies the status actions, maps every record that the sync would write
(spec §5), suggests services of this instance by name for each approved record that is not linked, and stores the run with
its problems (`denbi_srp_run`, `denbi_srp_problem`) and the records it saw (`denbi_srp_record`). Then it prints:

- the number of records, pages, and records of a wrong shape;
- the statuses with their action (an unknown status is reported, never acted on);
- the matching's decisions (linked, new, ignored, none yet) and what a sync would do now: create, update, terminate, wait for
  the matching. A record follows its decision (see [The matching](#the-matching)); an approved record without one waits while
  **Create new services** is off;
- the name matches of the records without a decision: exact (equal after normalisation), close (similarity ≥ 0.7) or none,
  with the three best services no record links to and their scores;
- the categories, host institute labels and service centers seen, each with its mapping or `(not mapped)`;
- the problem lines (spec §6).

Exit codes: 0 done, 1 the SRP could not be read (a reason code such as `unauthorized`, `timeout`, `not-json`; the run is
stored with it), 2 no key stored or a wrong argument. A dry run never makes the later sync skip a record: it does not set
`synced_hash`.

## The mappings

All mappings are settings, so no institute, category, centre or status is in the code. They are lists of pairs (the settings
form edits lists, not maps), and a key may appear once per list.

| Setting          | Pair                                                 | Rule                                                                                                                                            |
| ---------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `statusActions`  | SRP status → `update`, `hold`, `report`, `terminate` | Defaults as in spec §3; `report` keeps a linked service and lists it (`rejected`). A status not listed: nothing, reported                       |
| `categorySets`   | SRP category id → KPI set slug                       | Every mapped category gives the service its KPI set: one main set, the others additional ([below](#categories-and-kpi-sets)). Leave out Toolbox |
| `institutes`     | SRP host institute label → provider                  | Exact label (trimmed). Several labels may name one provider. Unknown: never guessed, reported                                                   |
| `serviceCenters` | SRP service center id → consortium                   | Unknown: the service is written without that consortium, reported                                                                               |

Next to them, `terminatedStage` (default `TERM`, a key of the stage vocabulary) is the stage `terminate` sets, and
`newServiceStage`, `newServicePublic` and `contactType` say what a created service gets. A KPI set slug that names no set is
reported once as `mapping-invalid` and its category counts as unmapped.

The organisation of a mapping must exist and have the right type (provider, consortium). **Every save checks it** (the
module's entry of `settings.check`, ADR-0057): a row that is new or names another organisation than before is refused with a 422
at that row (`is not a provider`, `is not a consortium`, `names no organisation`), from the mappings page, the generic settings
form or code alike. A row saved before, whose organisation was deleted later, never blocks saving the other settings: the run
ignores it and reports it once as `mapping-invalid`. A KPI set slug is not checked on save (kpi.framework offers no trusted read
of sets by slug); the run reports one that names no set.

### The mappings page

Administration → SRP matching → **Mappings** (`/admin/srp/mappings`, `denbi.srp.admin`) lists, from the newest run that read the
SRP (dry or not; a failed run is skipped), the **host institute labels without a provider**, the **service centers without a
consortium** and the **SRP categories without a KPI set**, each with the number of that run's records that use it, compared with
the settings **as they are now**: a row goes as soon as it is mapped. A row whose mapping names something that does not exist or
does not fit is listed as such.

- **Choose a provider…** and **Choose a consortium…** search the organisations of that type (registry.organisations'
  `GET /organisations`) and save the row; **KPI set** with **Save** does the same for a category. A save goes through core.settings'
  own `PUT /settings/denbi.srp` with the version the page read: when someone saved meanwhile it is refused (409) and the page
  reloads. This module has no write route for the settings.
- An organisation that does not exist yet is not created here: the dialog links to the organisation form
  (`/admin/organisations/new`).
- **Warnings** above the lists: "Stage of a new service" empty while records of that run would be created (each would fail
  `write-failed`), and "Contact type" empty while records would be written (each would lose its contact address), with the number
  of records and a link to the settings.

The read behind it is `GET /api/internal/denbi-srp/mappings/unmapped` (`denbi.srp.admin`, checked again in the service). Every run
stores the categories, labels and centers it saw in its summary, so a sync run feeds the page as a dry run does.

## The problems

| Kind                     | Means                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `invalid-record`         | The record failed the shape check (the paths that failed, never the values)          |
| `unknown-status`         | Its status is not in `statusActions`                                                 |
| `status-reported`        | A linked service whose status has the action `report`                                |
| `waiting-for-matching`   | Approved, no decision yet, and new services are off                                  |
| `link-broken`            | Linked to a service that no longer exists; nothing is done until it is decided again |
| `unknown-host-institute` | The label has no provider                                                            |
| `unknown-service-center` | The center has no consortium                                                         |
| `no-mapped-category`     | None of its categories gives a KPI set                                               |
| `several-licences`       | More than one licence; the first is used (cleanup list)                              |
| `field-rejected`         | A value this instance's field rules refuse; that field is left out                   |
| `logo-failed`            | The logo could not be fetched (a reason code) or core.blob refused it; icon kept     |
| `too-many-sets`          | More than 21 KPI sets (one main, `MAX_ADDITIONAL_SETS`); none of its KPIs is written |
| `too-many-extras`        | Only in runs stored before M16d, when the sync still added extras                    |
| `write-failed`           | The services refused or failed the record's write; nothing of the record is written  |
| `identifier-failed`      | The SRP id could not be set on or removed from the service (an id that is no UUID)   |
| `mapping-invalid`        | A mapping names an organisation or a KPI set that does not exist (or a wrong type)   |

Only records the sync would write (or will write after the matching) are mapped and can have mapping problems; a draft or a
submitted record is counted, not checked.

## The matching

Administration → **SRP matching** (`/admin/srp`, permission `denbi.srp.admin`: Admin only) lists every SRP record a run has
seen (`denbi_srp_record`), never a live call to the SRP: run `srp-dry-run` first, and again to see new records. Each record
shows its SRP status with what the sync does in it, and either its decision or, while it is open, the three services whose
names are most similar (only services no other record links to: linking one of those would be refused).

| Decision                                        | Stored as | What the dry run and the sync do with the record                                                                                                              |
| ----------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Same as** a suggestion, or **Other service…** | `linked`  | The outcomes of a linked service (spec §3): approved updates it, deprecated terminates it, submitted and the like keep it, rejected keeps and reports it      |
| **New service**                                 | `new`     | Approved creates a service even while **Create new services** is off: deciding "new" is the admin's consent. Other statuses: nothing. Once created, as linked |
| **Ignore**                                      | `ignored` | Nothing, and no problem line                                                                                                                                  |

- **Deciding again replaces the decision**; no undo is needed first. The same decision again changes nothing. **Undo** opens
  the record again.
- When the sync creates a service, it stores the link as `new` **with that service** (by the account `srp-sync`, with an audit
  entry), so the record is linked from then on. Deciding "new" again keeps that service; "ignore" or a link to another service
  replaces it, and the created service stays (it is then in the reverse list).
- A service is linked to **one record at most**: linking a service that another record links to is refused (409) until that
  link is undone or changed. A record linked to a service that is later deleted is reported as `link-broken`.
- **The SRP id follows the link** ([below](#the-srp-id-on-the-service)): a decision that links the record to another service moves
  the id there, and an undo, "ignore" or "new" after a link removes it from the old service, in the decision's transaction and
  as the deciding admin. A first link sets nothing at once; the next sync does, knowing the status.
- Every decision and undo is one transaction with an entry in the audit trail (`denbi.srp.link.decided`,
  `denbi.srp.link.undone`, subject `denbi.srp.record` with the SRP id), with the decision before it. No domain event: nothing
  listens for one.
- The filters show open records (the default), decided ones or all, and one SRP status. The chips above the list count the
  records and the open ones per status.
- **The reverse list** below shows the services of this instance that no record links to, by name, with their provider and a
  name search. Registering a service in the SRP is mandatory, so each is a case: register it there, or terminate it here.

**Runs and reports** (`/admin/srp/runs`) lists the stored runs, newest first, with their counts; a run opens its report: the
problem lines grouped by kind in the order of [the problems table](#the-problems), each with the SRP id, the name, the problem and what the sync did,
and a filter per kind.

All of this goes through the internal API under `/api/internal/denbi-srp/` (records, a record's decision, the unlinked services,
the runs, a run's problems, and the mappings page's unmapped values), every route behind `denbi.srp.admin`, checked again in the service. Lists use the envelope with
0-based pages and a stable sort. The services are read through `registry.services` (every provider's services, since
`listForPickerAsSystem` stops at 200); a link holds a plain service id, never a foreign key into the tables of registry.services.

### Deciding the approved records

1. Run `scorpion srp-dry-run`. Open **SRP matching**, filter **SRP status** to `approved` (the chip says how many are open).
2. For a record whose first suggestion is the same service (a green "Same name" badge, or a close one you recognise), press
   **Same as** next to it.
3. When the service is there under another name, press **Other service…**, search part of its name, and **Link** it.
4. For a service this instance does not have yet, press **New service**; for a record that should never be imported, **Ignore**.
5. Page on until the filter shows no open record, then look at the reverse list: every service left there has no SRP record.
6. Run the dry run again: its report should show no `waiting-for-matching` line. Only then turn **Create new services** on.

## What is read and what is not

The adapter (`packages/integrations/src/srp.ts`) keeps only the fields of spec §5. Personal data (`submitter_*`,
`responsible_pis`) and the other fields the spec leaves out are dropped when a record is parsed, so they are never stored.
The key goes only into the `Authorization` header; a `next` link is followed only on the same origin and path, and no
redirect is followed, so it never reaches another host. Runs older than `runRetentionDays` (90) are deleted at the next run.

## The sync

```bash
pnpm scorpion srp-sync
```

The job `denbi.srp.sync` runs the same every day at 03:00 UTC (pg-boss; three retries with backoff; 30 minutes at most); the
command runs it at once in its own process. **Without the secret `denbi.srp.api-key` it does nothing**: no request, no run
row, one log line at info (the job's result says `ran: false`); this is the state of the `full` image and its e2e stack. A
run that cannot read the SRP, or whose account is missing, deactivated or without Admin, is stored with its reason and
writes nothing; the job attempt then fails, so pg-boss tries again. Exit codes of the command: 0 done, 1 stopped with a
reason, 2 no key or a wrong argument.

A run reads every page, stores the records it saw, then handles each record **in one transaction** as the account `srp-sync`:

- **Skip.** A linked record whose SRP `updated_at` and mapped values (a hash, which covers the mappings and which KPI sets they
  give, in the SRP's order, but not the indicators of those sets) are what the sync last wrote is not written; its problem lines are reported again.
- **Status.** The action of its status (spec §3). `update` of a linked service writes only what differs (read with `get`
  first): name, description (plain text), website, `sameAs`, licence, contact point, provider (kept when the label is not
  mapped), consortium (kept when the center is unknown; none when the SRP has none). `update` of an unlinked record creates a
  service only while **Create new services** is on or the record is decided `new`, and only with a mapped provider and a
  `newServiceStage`; its slug comes from the name (`-2`, `-3` when taken), set once. `terminate` sets `terminatedStage` and
  nothing else; nothing is deleted.
- **KPIs.** The KPI sets of its categories ([below](#categories-and-kpi-sets)), through `kpi.framework`; written only when they
  differ, so the history gets a row only for a real change.
- **Own tables.** The SRP's Markdown description (`denbi_srp_description`, for a later Markdown description; the service
  gets the plain text) and the EDAM topics and operations (`denbi_srp_edam_term`).
- A record that fails (`write-failed`) leaves nothing of itself behind, and the run goes on with the next one.

**The logo** is handled after the record's transaction: fetched only when `logo_url` differs from the one stored last
(`denbi_srp_record.synced_logo_url`), **https only, no private, loopback, link-local or other non-public address** (checked
after the DNS lookup and again for every redirect, at most three; the connection goes to the checked address), at most 8 MB
(core.blob's upload cap) within 10 seconds; then registry.services' `setIcon`, where core.blob re-encodes a raster and
sanitises an SVG under its own size limit. A failure keeps the icon, is reported as `logo-failed` and is tried again at the
next run. An empty `logo_url` keeps the icon. A created service is made public after its transaction when
`newServicePublic` is on.

The run stores its report (counts and problem lines) and emits `denbi.srp.run.finished@1` with `mode: 'sync'`; a run in which
no record changed writes nothing else and emits no other event. Two runs at once cannot create a service twice: the link of
the record is locked and checked inside the record's transaction.

## Categories and KPI sets

A service has one main KPI set and up to 20 additional ones (ADR-0063; the model is in the README of `kpi.framework`). Every
mapped category of a record gives the service its set, each once (`service/category.ts`, pure):

- **The main set** is the one the service has, proposed or confirmed, as long as one of the record's categories gives it. Otherwise
  it is the set of the first mapped category in the order the SRP lists them, marked as **proposed**: the SRP does not say which
  category is the main one, so a manager of the provider or an Admin confirms it. `mainSetOf()` is the only place that chooses.
- **The additional sets** are the other mapped sets. A set that a person added and that no category gives is removed by the next run
  that visits the record: the SRP owns the categories. The editor on the service page does not say so (it does not know the link; backlog), so tell providers:
  a further category belongs in the SRP, a further indicator can be added in the service.
- **The extras** are what people chose. The sync does not touch them.
- A change of the order of the categories writes nothing. A record without a mapped category keeps its sets and extras. A record
  mapped to more than 21 sets keeps them too and is reported (`too-many-sets`).
- A created service gets its sets through the wizard field `kpiSet`, in the transaction of the create, with a proposed main set.
- The run passes `mainProposed` to `serviceKpis.set` only when it chose the main set, so it never undoes a confirmation.

A person's change of the sets is not in the hash: the sync sees it when the SRP record changes the next time.

The run counts `mainProposed` (services whose main set it proposed, created ones too) and `converted` (below) in its summary, the
command's output and the job's result.

### The upgrade

Before M16d the category with the lowest id gave the only set, and the sync added the indicators of the other categories as extras,
which it remembered in `denbi_srp_sync_extra`. A run converts such a service when it visits its record with a mapped category. What
is stored decides, not a date or a first run:

- A confirmed main set that the account `srp-sync` wrote last, and that the migration (`confirmedBy` null) or that account confirmed,
  is proposed again: the lowest id picked it, no person. One that a person chose or confirmed stays confirmed.
- The extras in `denbi_srp_sync_extra` are removed from the service, their sets come in as additional sets, and the rows are
  deleted, all in the record's transaction. The provider's own extras stay.

It is one change per service: one history row, one event and at most one notice. A service that only gets its main set proposed again
keeps its KPIs, so it gets the event (the audit) and neither a history row nor a notice. **A KPI can become `recommended` or
`mandatory` that was `optional`:** as an extra it had lost the necessity its set gives it.

A terminated record, one without a mapped category, one on hold and one that fails are not converted: their services keep their KPIs
and their rows until a run visits them with a mapped category. Nothing writes new rows, so the table can be dropped once it is empty.

## The SRP id on the service

The module contributes the identifier scheme **`denbi`** to registry.services' `service.identifierScheme` (ADR-0061): label
"SRP id" (code strings may not name the network: the branding guard), `editable: false`, no link (the SRP has no public page per
record), and a UUID as its form, which every SRP submission id is (the fixtures and the 146 approved records of the dev instance).
The service page shows it under "SRP id", the edit form read-only. Another module reads services by it through registry.services
(`listIdentifiersAsSystem('denbi')`), never through this module: the OSIRIS import of M16c is the first.

The sync owns the id's whole lifecycle. After each record's write (whatever it did, also for a record whose data did not
change), as the account `srp-sync`:

| The record                                      | The SRP id on its service                                   |
| ----------------------------------------------- | ----------------------------------------------------------- |
| linked (or created now), status action `update` | set; moved, in one transaction, from a service that held it |
| linked, `terminate`                             | removed (from whichever service holds it)                   |
| linked, `hold`, `report` or an unknown status   | kept as it is                                               |
| open, ignored, waiting, or its service is gone  | nothing                                                     |

A service that holds the id already is not written, so a second run writes nothing; the **first run after the upgrade** sets it on
every linked, approved service. A refusal (an id that is not a UUID) is reported as `identifier-failed`, and the record's other
writes stand. The run counts the ids set and removed (`identifiersSet`, `identifiersRemoved` in its summary, the command's output
and the job's result). Each write is an audit entry of registry.services (`registry.services.identifier.set` or `.removed`) naming
the account or the deciding admin.

## The sync's account

Scorpion has no system actor. The sync writes through `registry.services` and `kpi.framework` as an account of
its own, as the legacy migration does (ADR-0052 decision 5), so every write passes the same permission check as a request and
the audit trail names the sync. Create it once:

```bash
pnpm scorpion srp-account
```

It finds the account `srp-sync` or creates it as `create-admin` makes the first administrator: active, with the **Admin**
role, in one transaction, with a random password shown nowhere, so nobody signs in as it. It never gives a role to an account
it finds: an account of that name without Admin is reported (exit code 1) and the services would refuse its first write with
nothing written; a deactivated one is reported too. Running it again changes nothing.

Why Admin (plan decision D2, 2026-12-08): the sync needs `registry.services.service.create` and `.manage` (any provider, any
service), `.publish` when new services are made public, `kpi.framework.service.kpis.edit` and `kpi.framework.set.read`, and
`registry.organisations.organisation.read`. A module cannot contribute a role of its own yet: core.authz seeds three fixed roles,
and `authz.defaultRole` only adds permissions to them, so a narrow role needs a change to core.authz (backlog). The dry run
needs no account: it only reads. The sync checks the account before it reads the SRP.

## EDAM topics in the Schema.org profile

The module contributes one entry to registry.services' `service.profileContributor` (`denbi-srp-edam`): the EDAM **topics** the
sync stored for a service (`denbi_srp_edam_term`, kind `topic`) become the profile's `category`, each **its EDAM URI as a
string** (`http://edamontology.org/topic_0080`), sorted, at most 50 (the builder's limit per property; more would drop the
property). Only `http` and `https` URIs are given; a service without topics gets no `category`. EDAM **operations** are stored and
never exposed.

Why not a `DefinedTerm` with its label (spec §5.4): registry.services' builder and the public v1 route
`GET /api/v1/services/{id}/schema-org` accept a string or a list of strings for `category`. An object there widens a v1 response
type, which the OpenAPI diff counts as breaking (a v2 question; `docs/backlog.md`). The builder's allow-list already holds
`category`, so nothing in registry.services changed.

## The notice to the provider

When the sync **changes the KPI sets** of a linked service, every approved member of the service's provider
(registry.organisations' `listApprovedMemberIdsAsSystem`, read when it is sent) with an active account gets the notice
`denbi.srp.kpis-changed`: an inbox item and, unless they switched the category `srp-sync` off, a mail in their language (English or
German). It names the service, its main set and the one before, the additional sets and the number of extras, and links to the
service; it names nobody. It also says when the main set is only proposed and has to be confirmed, and when a main set that a person
had confirmed was replaced because none of the service's categories gives it any more.

- It is written **in the record's transaction** (core.notifications' outbox): a record that fails or rolls back sends nothing.
- Only a change of the sets sends it: a run that writes nothing, a change of metadata only, or a main set that the upgrade only
  proposes again sends none. One change, one notice per person.
- A service the sync **creates** gets none: it had no KPIs to change, and its provider learns of it from the service itself.
- The sync's own account is never a recipient.
