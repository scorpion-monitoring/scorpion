# ADR-0060: `denbi.srp`, the sync of de.NBI services from the SRP

- Status: Accepted. Decisions 4 and 5 superseded by [ADR-0063](0063-several-kpi-sets-per-service-with-a-main-set.md)
- Date: 2026-12-10
- Relates to: [ADR-0004](0004-migration-journal-and-locking.md), [ADR-0052](0052-legacy-migration-snapshot-and-actor.md),
  [ADR-0057](0057-settings-checks-that-need-another-module.md), [ADR-0058](0058-denbi-and-nfdi-profiles.md) (amended
  2026-12-09)
- Spec: [srp-sync-spec.md](../srp-sync-spec.md). Plan: [srp-sync-plan.md](../srp-sync-plan.md). Milestone: M16b (`0.21.0`).

## Context

Registering a service in the de.NBI **Service Registration Platform (SRP)** is mandatory in de.NBI. The same services were
kept a second time in Scorpion by hand, and the two drifted apart. The SRP has a read API for administrators (a key per
instance). Scorpion has no way to write a service other than through `registry.services`, and no account that a job could
act as other than the migration account of ADR-0052.

## Decision

1. **A module of its own,** `denbi.srp` (package `@scorpion/denbi-srp`, table prefix `denbi_srp_`), in the `denbi` and
   `full` profiles (ADR-0058 as amended). The SRP adapter lives in `packages/integrations` with the other external adapters.
   The module reads and writes only its own tables; services, organisations and KPI sets change only through the public
   services of `registry.services`, `registry.organisations` and `kpi.framework`. It never writes to the SRP.
2. **The ownership split.** The SRP owns the service metadata: name, description, links, logo, categories, host institute,
   service center and status. This instance owns the KPIs: values, history and analytics. A run overwrites a linked
   service's metadata with the SRP's and leaves its measurements alone.
3. **The `srp-sync` account.** The sync writes as an account of its own (`srp-sync`, created by `scorpion srp-account`),
   with **Admin for now** (decision D2 of the plan), as ADR-0052's migration account does. A module cannot contribute a role
   yet; the narrow role (create and edit services, set KPI sets, read organisations) needs a role registry in core.authz and
   is in the backlog. Each run checks the account first and stops with the reason (`no-account`, `account-inactive`,
   `account-without-admin`). The writers it calls check the account's permission as a request would (ADR-0052 decision 4).
4. **Categories give the KPI set and extras.** The mapped SRP category with the lowest id gives the service's KPI set; the
   indicators of the other mapped categories' sets that the first set lacks join the service as extras. A record without a
   mapped category keeps its KPI set and its extras.
5. **Extras a person added (D6).** The sync owns only the extras it put there: it stores them per service
   (`denbi_srp_sync_extra`), and each run sets the extras to the current extras without those it put there before, plus the
   extras of today's categories. A provider's own extra stays; the extras of a category removed in the SRP go.
6. **The choices of the sync, as built in sprint 3:**
   - **A create carries its KPI set** through kpi.framework's field of the create wizard, in the record's transaction,
     because `serviceKpis.set` reads the service outside the caller's transaction and would not find it.
   - **The logo and the publication of a created service are written after the record's transaction,** for the same
     reason. A logo that fails is reported and tried again at the next run; the old icon stays.
   - **A `new` link holds its service.** The service a run created is stored in the link with decision `new`, so the next
     run updates it and does not create another.
   - **The link is written only into an open record** (or into a `new` one without a service). Two runs at once therefore
     create one service: the second one's record transaction rolls back with its service.
7. **Mappings are settings,** saved through core.settings' versioned write (409 on a stale version). A `settings.check`
   of the module (ADR-0057) refuses a host-institute mapping to an organisation that is not a provider and a service-center
   mapping to one that is not a consortium (422). The admin page's pickers write through the same route; the module adds no
   write route of its own.
8. **The notice to the provider.** When a run changes the KPI set or the extras of a linked service, the provider's approved
   members are told through a `notify.template` of the module, enqueued in the record's transaction (so it rolls back with
   it). No notice for a created service, a run that writes nothing, or a change of the metadata only.
9. **EDAM topics in the Schema.org profile** as `category`, a list of EDAM URIs, through one `service.profileContributor`
   entry. The spec asked for `DefinedTerm`s with the label; the builder's values and public v1's response type are strings,
   and widening that type is a breaking change of v1 (v2 and an ADR). EDAM operations stay stored and are not exposed.

## Consequences

- A de.NBI instance keeps its services in step with the SRP once the matching is done and `autoCreate` is on; bad data in
  the SRP (an over-long description, a logo over 2 MB, a URL as a contact address) is reported per record and is the
  service provider's to fix in the SRP. Scorpion's limits stay as they are.
- The `srp-sync` account is an administrator. A leaked session of it is an administrator's until the narrow role exists.
- The run report, the matching page and the mappings page are for `denbi.srp.admin` (Admin) only.
- Backlog: the narrow role; labels of the EDAM topics (`DefinedTerm`, v2); EDAM operations; read-only SRP fields in the
  service form; publications from `publication_pmids`.
