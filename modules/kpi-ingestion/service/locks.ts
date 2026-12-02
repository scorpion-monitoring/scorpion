// Indicators another module fills in for a service, which no person may enter by hand (ADR-0056, "Amended: locked against
// manual submissions"). kpi.ingestion declares the registry and never names a contributor: `bibliometrics` contributes the two
// Bibliographic indicators of a service whose provider opted in to citation retrieval. An entry answers the indicators it locks for
// one service now, each with the months a person may still enter (`open`: a month the module could not fill in, such as a citations
// month whose lookup failed); the lock is the union of every entry's answer, asked at every write, never cached.
//
// What a lock does: `upsertBatch` (the form, the CSV and XLSX files, the internal routes, API v1 and the migration tool) refuses a
// row of a locked indicator with a 422 naming it; `deleteMonth` keeps its values; the month grid marks it `locked`, so the form
// shows it read-only; the import template leaves it out. The trusted `upsertBatchAsSystem`, which the contributor itself writes
// through, is not locked.
import { z } from '@scorpion/contracts';

export const INDICATOR_LOCK_REGISTRY = 'kpi.indicatorLock';

const fn = <T>() =>
  z.custom<T>((value) => typeof value === 'function', { message: 'expected a function' });

/** An indicator a module fills in for a service, and the months (`YYYY-MM`) a person may still enter it (none by default). */
export interface IndicatorLock {
  indicatorId: string;
  open?: readonly string[];
}

/** `module` is the id of the contributing module. `locked` answers the indicators it fills in for the service. */
export const indicatorLockEntrySchema = z.strictObject({
  module: z.string().min(1).max(64),
  locked: fn<(serviceId: string) => Promise<readonly IndicatorLock[]>>(),
});
export type IndicatorLockEntry = z.output<typeof indicatorLockEntrySchema>;

/** The indicators locked for a service now, each with the months (`YYYY-MM`) still open to a person. */
export type Locks = ReadonlyMap<string, ReadonlySet<string>>;
export type LockedIndicators = (serviceId: string) => Promise<Locks>;

export const noLocks: LockedIndicators = () => Promise.resolve(new Map());

/** The union of every entry's answer; an indicator two entries lock is open only in the months both leave open. */
export function lockedIndicators(entries: () => readonly IndicatorLockEntry[]): LockedIndicators {
  return async (serviceId) => {
    const answers = await Promise.all(entries().map((entry) => entry.locked(serviceId)));
    const locks = new Map<string, Set<string>>();
    for (const lock of answers.flat()) {
      const open = new Set(lock.open ?? []);
      const before = locks.get(lock.indicatorId);
      locks.set(
        lock.indicatorId,
        before ? new Set([...before].filter((month) => open.has(month))) : open,
      );
    }
    return locks;
  };
}

/** Whether a person may not enter the indicator for the period (`YYYY-MM` or a day of the month). */
export const isLocked = (locks: Locks, indicatorId: string, period: string): boolean => {
  const open = locks.get(indicatorId);
  return open !== undefined && !open.has(period.slice(0, 7));
};

/** The problem of a row that names a locked indicator. */
export const LOCKED_PROBLEM =
  'is filled in automatically for this service and cannot be entered by hand';
