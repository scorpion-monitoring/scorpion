# denbi.srp

Keeps the services of a de.NBI instance in step with the de.NBI **Service Registration Platform (SRP)**: the SRP owns a
service's metadata, Scorpion its KPIs. In the profiles `denbi` and `full` (`full` so that the e2e tests cover its pages; ADR-0058, amended). Spec: [docs/srp-sync-spec.md](../../docs/srp-sync-spec.md);
plan: [docs/srp-sync-plan.md](../../docs/srp-sync-plan.md).

**Sprint 2 (this state):** the SRP adapter, the settings, the dry run and the sync's account (sprint 1); the matching page with
its reverse list and the run report (sprint 2). The module reads the SRP and reports what a sync would do; it writes no service,
organisation or KPI set, only its own tables. The scheduled sync (sprint 3) and the mapping pickers (sprint 4) are not built
yet.

The permissions, settings, the event, the commands, the pages and their navigation entry are declared in the manifest
([module.ts](module.ts)); this file says what the manifest cannot.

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

| Setting          | Pair                                                 | Rule                                                                                                                                                   |
| ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `statusActions`  | SRP status → `update`, `hold`, `report`, `terminate` | Defaults as in spec §3; `report` keeps a linked service and lists it (`rejected`). A status not listed: nothing, reported                              |
| `categorySets`   | SRP category id → KPI set slug                       | The mapped category with the **lowest id** gives the KPI set; every other mapped category adds its indicators as extras (spec §5.1). Leave out Toolbox |
| `institutes`     | SRP host institute label → provider                  | Exact label (trimmed). Several labels may name one provider. Unknown: never guessed, reported                                                          |
| `serviceCenters` | SRP service center id → consortium                   | Unknown: the service is written without that consortium, reported                                                                                      |

The organisation of a mapping must exist and have the right type (provider, consortium); an entry that does not is ignored
and reported once as `mapping-invalid`. Until the pickers of sprint 4, the organisation id is the UUID in the organisation's
page address.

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
| `mapping-invalid`        | A mapping names an organisation that does not exist or has the wrong type            |

Only records the sync would write (or will write after the matching) are mapped and can have mapping problems; a draft or a
submitted record is counted, not checked.

## The matching

Administration → **SRP matching** (`/admin/srp`, permission `denbi.srp.admin`: Admin only) lists every SRP record a run has
seen (`denbi_srp_record`), never a live call to the SRP: run `srp-dry-run` first, and again to see new records. Each record
shows its SRP status with what the sync does in it, and either its decision or, while it is open, the three services whose
names are most similar (only services no other record links to: linking one of those would be refused).

| Decision                                        | Stored as | What the dry run (and the sync of sprint 3) does with the record                                                                                         |
| ----------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Same as** a suggestion, or **Other service…** | `linked`  | The outcomes of a linked service (spec §3): approved updates it, deprecated terminates it, submitted and the like keep it, rejected keeps and reports it |
| **New service**                                 | `new`     | Approved creates a service even while **Create new services** is off: deciding "new" is the admin's consent. Other statuses: nothing                     |
| **Ignore**                                      | `ignored` | Nothing, and no problem line                                                                                                                             |

- **Deciding again replaces the decision**; no undo is needed first. The same decision again changes nothing. **Undo** opens
  the record again.
- A service is linked to **one record at most**: linking a service that another record links to is refused (409) until that
  link is undone or changed. A record linked to a service that is later deleted is reported as `link-broken`.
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
the runs, a run's problems), every route behind `denbi.srp.admin`, checked again in the service. Lists use the envelope with
0-based pages and a stable sort. The services are read through `registry.services` (every provider's services, since
`listForPickerAsSystem` stops at 200); a link holds a plain service id, never a foreign key into `svc_*`.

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

## The sync's account

Scorpion has no system actor. The sync of sprint 3 writes through `registry.services` and `kpi.framework` as an account of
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
needs no account: it only reads.
