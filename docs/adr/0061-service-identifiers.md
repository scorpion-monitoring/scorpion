# ADR-0061: Identifiers of a service in other systems

- Status: Accepted
- Date: 2026-12-10
- Relates to: [ADR-0004](0004-migration-journal-and-locking.md), [ADR-0035](0035-service-model.md),
  [ADR-0052](0052-legacy-migration-snapshot-and-actor.md), [ADR-0060](0060-denbi-srp-sync.md)
- Plan: [osiris-publications-plan.md](../osiris-publications-plan.md) (§2 item 3, §5, sprint 1). Milestone: M16c (`0.22.0`).

## Context

The OSIRIS import of M16c finds a service's publications by its OSIRIS infrastructure id, which is the service's id in the
de.NBI Service Registration Platform (SRP). Only `denbi.srp` knows that id: `denbi_srp_link` maps it to a service, and the
module offers no read of it. A second module reading `denbi.srp`'s tables, or importing `denbi.srp`, would tie the import to one
network; the plan wants the import to work for any instance that runs OSIRIS (decision D3). bio.tools ids are the expected
second kind of id. `registry.services` had no place for an id a service has in another system.

## Decision

1. **External identifiers are a concept of `registry.services`** (option C of the plan's brainstorm). Table
   `svc_service_identifier`: `service_id` (foreign key to `svc_service`, cascade), `scheme`, `value`, `set_at`, `set_by`.
   Primary key `(service_id, scheme)`: one value per scheme per service. **Unique `(scheme, value)`**: one service per value, which
   also enforces the plan's "one infrastructure is one service". A check holds `scheme` to the form of a scheme id; the value is
   1 to 200 characters.
2. **Schemes are a registry, `service.identifierScheme`**, with entries `{ id, label, pattern, url?, editable }`. `id` matches
   `^[a-z][a-z0-9-]{0,31}$`; `pattern` is an anchored `RegExp` that a value must match; `url` is an https template with one
   `{value}` for a link on the service page; `editable: false` means only the contributing module's trusted code writes it, and
   the service form shows it read-only. A scheme contributed twice stops the start. A value for a scheme no module of the profile
   contributes is a 422 naming `scheme`, one the pattern refuses a 422 naming `value`; a stored value of a scheme whose module left
   the profile is not shown and not found.
3. **A registry contribution, not a `core.settings` vocabulary** (CLAUDE.md rule 8 is about lists of terms): a scheme has
   behaviour (a pattern that checks a value, a link template, whether a person may edit it) and belongs to the code of the module
   that knows the other system. An operator cannot meaningfully add a scheme without that code. `registry.services` names no
   scheme itself; `denbi.srp` contributes `denbi`.
4. **Who writes a scheme.** `setIdentifier(actor, serviceId, scheme, value | null)` on `ServicesPublic` needs
   `registry.services.service.manage` (Admin) and is called by the contributing module as its account (the `srp-sync` account of
   ADR-0060, or the admin who decides a link), so the audit entry (`registry.services.identifier.set` or `.removed`) names who did
   it. A value another service holds is a 409. No route writes an identifier yet: no scheme is editable. Reads for other modules
   are `listIdentifiersAsSystem(scheme)` and `findByIdentifierAsSystem(scheme, value)`.
5. **The move joins the caller's transaction.** `ctx.db.tx()` nests through the kernel's AsyncLocalStorage as a savepoint of the
   caller's transaction, and `setIdentifier` does every read and write through its own `tx`, so it sees what the caller wrote (a
   service created in the same transaction) and commits or rolls back with it. Moving a value is therefore `null` on the old
   holder, then the value on the new one, inside one transaction of the caller; no `move` option was needed. (The writers of
   ADR-0060's sprint 3 could not join because they read the service through `db`, outside the transaction.)
6. **`denbi.srp` owns the scheme `denbi`'s lifecycle.** The scheme's label is "SRP id" (the branding guard forbids the network's
   name in code strings), its pattern a UUID (every SRP submission id is one), no link (the SRP has no public page per record).
   The sync sets the id on the service of a linked or created record whose status action is `update` and removes it for
   `terminate`; `hold` and `report` keep it. A decision on the matching page that links the record to another service moves it,
   and one that takes the service away (undo, `ignored`, `new`) removes it, in the decision's transaction. A first link sets
   nothing: the next sync does, knowing the status. A service that holds the id already is not written, so the first run after
   the upgrade sets it on every linked, approved service and the next run writes nothing.

## Consequences

- The OSIRIS import (sprint 2 of the plan) reads the services of the scheme its setting names (`denbi` by default) through
  `registry.services` and needs nothing of `denbi.srp`; neither module imports the other.
- A bio.tools scheme is one registry entry of a future module (link template `https://bio.tools/{value}`); editable identifiers
  need a route that refuses a scheme with `editable: false` and a field of the service form (backlog).
- The service routes answer `identifiers` (additive). The public API v1 and the Schema.org `identifier` do not carry them yet
  (backlog: additive in v1).
- An SRP record whose id is not a UUID keeps its link and its writes and gets no identifier; the run reports it as
  `identifier-failed`.
