// The status mapping of spec §3, pure. A record's SRP status gives an action (a setting); the action and whether the record
// is linked give what the sync does. An unknown status never creates, updates or terminates: a renamed status in the SRP
// would otherwise do it to every record.
import type { StatusAction } from '../settings-schema.ts';

/** What the sync does with one record. `skip`: nothing, the record is not linked. */
export type Outcome = 'create' | 'update' | 'terminate' | 'keep' | 'wait' | 'skip';

/** The action of a status (compared trimmed and without case), or `undefined` for a status the settings do not list. */
export function statusAction(
  actions: readonly { status: string; action: StatusAction }[],
  status: string,
): StatusAction | undefined {
  const wanted = status.trim().toLowerCase();
  return actions.find((row) => row.status.trim().toLowerCase() === wanted)?.action;
}

export interface Decision {
  outcome: Outcome;
  /** The problem the report lists for it, if any. */
  problem?: 'unknown-status' | 'status-reported' | 'waiting-for-matching';
}

/**
 * Spec §3's table: `update` updates a linked service and creates an unlinked one only while `autoCreate` is on (else it
 * waits for the matching); `hold` keeps; `report` keeps and reports a linked one; `terminate` terminates a linked one; an
 * unknown status keeps a linked service, does nothing to an unlinked record, and is reported either way.
 */
export function decide(
  action: StatusAction | undefined,
  linked: boolean,
  autoCreate: boolean,
): Decision {
  switch (action) {
    case undefined:
      return { outcome: linked ? 'keep' : 'skip', problem: 'unknown-status' };
    case 'update':
      if (linked) return { outcome: 'update' };
      return autoCreate
        ? { outcome: 'create' }
        : { outcome: 'wait', problem: 'waiting-for-matching' };
    case 'hold':
      return { outcome: linked ? 'keep' : 'skip' };
    case 'report':
      return linked ? { outcome: 'keep', problem: 'status-reported' } : { outcome: 'skip' };
    case 'terminate':
      return { outcome: linked ? 'terminate' : 'skip' };
  }
}
