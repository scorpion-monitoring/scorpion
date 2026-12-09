# denbi.srp

Keeps the services of a de.NBI instance in step with the de.NBI **Service Registration Platform (SRP)**: the SRP owns a
service's metadata, Scorpion its KPIs. Only in the profile `denbi`. Spec: [docs/srp-sync-spec.md](../../docs/srp-sync-spec.md);
plan: [docs/srp-sync-plan.md](../../docs/srp-sync-plan.md).

**Sprint 1 (this state):** the SRP adapter, the settings, the dry run and the sync's account. The module reads the SRP and reports what a sync
would do; it writes no service, organisation or KPI set. The link table and the matching page (sprint 2), the scheduled sync
(sprint 3) and the mapping pickers (sprint 4) are not built yet.

The permissions, settings, the event and the command are declared in the manifest ([module.ts](module.ts)); this file says
what the manifest cannot.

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
- what a sync would do now: create, update, terminate, wait for the matching. No record is linked before sprint 2, so every
  approved record waits while **Create new services** is off;
- the name matches of the waiting records: exact (equal after normalisation), close (similarity ≥ 0.7) or none, with the
  three best services and their scores;
- the categories, host institute labels and service centers seen, each with its mapping or `(not mapped)`;
- the problem lines (spec §6).

Exit codes: 0 done, 1 the SRP could not be read (a reason code such as `unauthorized`, `timeout`, `not-json`; the run is
stored with it), 2 no key stored or a wrong argument. A dry run never makes the later sync skip a record: it does not set
`synced_hash`.

## The mappings

All mappings are settings, so no institute, category, centre or status is in the code. They are lists of pairs (the settings
form edits lists, not maps), and a key may appear once per list.

| Setting          | Pair                                                 | Rule                                                                                                                      |
| ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `statusActions`  | SRP status → `update`, `hold`, `report`, `terminate` | Defaults as in spec §3; `report` keeps a linked service and lists it (`rejected`). A status not listed: nothing, reported |
| `categorySets`   | SRP category id → KPI set slug                       | The mapped category with the **lowest id** wins; leave out Toolbox. More than one mapped: "several categories"            |
| `institutes`     | SRP host institute label → provider                  | Exact label (trimmed). Several labels may name one provider. Unknown: never guessed, reported                             |
| `serviceCenters` | SRP service center id → consortium                   | Unknown: the service is written without that consortium, reported                                                         |

The organisation of a mapping must exist and have the right type (provider, consortium); an entry that does not is ignored
and reported once as `mapping-invalid`. Until the pickers of sprint 4, the organisation id is the UUID in the organisation's
page address.

## The problems

| Kind                     | Means                                                                       |
| ------------------------ | --------------------------------------------------------------------------- |
| `invalid-record`         | The record failed the shape check (the paths that failed, never the values) |
| `unknown-status`         | Its status is not in `statusActions`                                        |
| `status-reported`        | A linked service whose status has the action `report`                       |
| `waiting-for-matching`   | Approved, not linked, and new services are off                              |
| `unknown-host-institute` | The label has no provider                                                   |
| `unknown-service-center` | The center has no consortium                                                |
| `no-mapped-category`     | None of its categories gives a KPI set                                      |
| `several-categories`     | More than one mapped category (cleanup list for the SRP coordinators)       |
| `several-licences`       | More than one licence; the first is used (cleanup list)                     |
| `field-rejected`         | A value this instance's field rules refuse; that field is left out          |
| `mapping-invalid`        | A mapping names an organisation that does not exist or has the wrong type   |

Only records the sync would write (or will write after the matching) are mapped and can have mapping problems; a draft or a
submitted record is counted, not checked.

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
