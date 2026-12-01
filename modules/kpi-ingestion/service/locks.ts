// Indicators another module fills in for a service, which no person may enter by hand (ADR-0056, "Amended: locked against
// manual submissions"). kpi.ingestion declares the registry and never names a contributor: `bibliometrics` contributes the two
// Bibliographic indicators of a service whose provider opted in to citation retrieval. An entry answers the ids of the indicators
// it locks for one service now; the lock is the union of every entry's answer, asked at every write, never cached.
//
// What a lock does: `upsertBatch` (the form, the CSV and XLSX files, the internal routes, API v1 and the migration tool) refuses a
// row of a locked indicator with a 422 naming it; `deleteMonth` keeps its values; the month grid marks it `locked`, so the form
// shows it read-only; the import template leaves it out. The trusted `upsertBatchAsSystem`, which the contributor itself writes
// through, is not locked.
import { z } from '@scorpion/contracts';

export const INDICATOR_LOCK_REGISTRY = 'kpi.indicatorLock';

const fn = <T>() =>
  z.custom<T>((value) => typeof value === 'function', { message: 'expected a function' });

/** `module` is the id of the contributing module. `locked` answers the ids of the indicators it fills in for the service. */
export const indicatorLockEntrySchema = z.strictObject({
  module: z.string().min(1).max(64),
  locked: fn<(serviceId: string) => Promise<readonly string[]>>(),
});
export type IndicatorLockEntry = z.output<typeof indicatorLockEntrySchema>;

/** The indicators locked for a service now: the union of every entry's answer. */
export type LockedIndicators = (serviceId: string) => Promise<ReadonlySet<string>>;

export const noLocks: LockedIndicators = () => Promise.resolve(new Set());

export function lockedIndicators(entries: () => readonly IndicatorLockEntry[]): LockedIndicators {
  return async (serviceId) => {
    const answers = await Promise.all(entries().map((entry) => entry.locked(serviceId)));
    return new Set(answers.flat());
  };
}

/** The problem of a row that names a locked indicator. */
export const LOCKED_PROBLEM =
  'is filled in automatically for this service and cannot be entered by hand';
