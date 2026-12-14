// The SRP id on a service (docs/osiris-publications-plan.md §5, ADR-0061), pure. denbi.srp contributes the identifier scheme
// `denbi` to registry.services and owns its whole lifecycle: the sync sets it on the service of a linked (or created) record whose
// status action is `update`, and removes it for `terminate`; `hold` and `report` keep it. The link routes remove it when a
// decision takes the record's service away and move it when a decision links the record to another service.
//
// The scheme's label avoids the network's name (the branding guard forbids it in code strings of modules).
import type { IdentifierSchemeEntry } from '@scorpion/registry-services/public';
import type { Outcome } from './status.ts';

/** The scheme's id. It is the network's, not this module's: another module (OSIRIS, plan §5) reads services by it. */
export const SRP_ID_SCHEME = 'denbi';

/**
 * The form of an SRP id: a UUID. Every submission id of the SRP's API is one (the fixtures, and the 146 ids of the dev
 * instance's copy); the adapter accepts any string of up to 64 characters, so a record whose id is not a UUID keeps its link but
 * gets no identifier, and the run reports it (`identifier-failed`).
 */
export const SRP_ID_FORM =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** The contribution to registry.services' `service.identifierScheme`. No link: the SRP has no public page per record. */
export const SRP_ID_SCHEME_ENTRY: IdentifierSchemeEntry = {
  id: SRP_ID_SCHEME,
  label: 'SRP id',
  pattern: SRP_ID_FORM,
  editable: false,
};

/** Who holds which SRP id now: by service and by value (one service per value, one value per service). */
export interface HeldIds {
  byService: Map<string, string>;
  byValue: Map<string, string>;
}

export const heldIds = (rows: readonly { serviceId: string; value: string }[]): HeldIds => ({
  byService: new Map(rows.map((row) => [row.serviceId, row.value])),
  byValue: new Map(rows.map((row) => [row.value, row.serviceId])),
});

/** What to write for one record: nothing, the id on its service (moved from `from` when another service holds it), or none. */
export type IdentifierStep =
  | { kind: 'none' }
  | { kind: 'set'; serviceId: string; from?: string }
  | { kind: 'remove'; serviceId: string };

/**
 * The step for a record whose outcome in this run is `outcome` and whose service (linked, or created in this run) is
 * `serviceId`. Nothing when the service holds what it should, so a second run writes nothing.
 */
export function identifierStep(
  srpId: string,
  outcome: Outcome,
  serviceId: string | null,
  held: HeldIds,
): IdentifierStep {
  if (serviceId === null) return { kind: 'none' };
  const holder = held.byValue.get(srpId);
  if (outcome === 'update' || outcome === 'create') {
    if (holder === serviceId) return { kind: 'none' };
    return holder === undefined
      ? { kind: 'set', serviceId }
      : { kind: 'set', serviceId, from: holder };
  }
  // A terminated record's id leaves whichever service holds it.
  if (outcome === 'terminate' && holder !== undefined) return { kind: 'remove', serviceId: holder };
  return { kind: 'none' };
}

/** `held` after a step was written. */
export function applyStep(held: HeldIds, srpId: string, step: IdentifierStep): void {
  if (step.kind === 'none') return;
  if (step.kind === 'remove') {
    held.byService.delete(step.serviceId);
    held.byValue.delete(srpId);
    return;
  }
  if (step.from !== undefined) held.byService.delete(step.from);
  const replaced = held.byService.get(step.serviceId);
  if (replaced !== undefined) held.byValue.delete(replaced);
  held.byService.set(step.serviceId, srpId);
  held.byValue.set(srpId, step.serviceId);
}

/**
 * The step of a decision on the matching page: the record's service was `before` and is `after` (`null`: none). When the old
 * service holds the record's SRP id, it moves to the new one, or leaves when there is none. Nothing otherwise: a record linked
 * for the first time gets its id from the next sync, which knows its status.
 */
export function decisionStep(
  before: string | null,
  after: string | null,
  holder: string | undefined,
): { remove?: string; set?: string } {
  if (before === null || before === after || holder !== before) return {};
  return after === null ? { remove: before } : { remove: before, set: after };
}
