// The lock of `kpi.indicatorLock` (pure): the union of every entry, an indicator two entries lock open only in the months both leave
// open, and a month matched by `YYYY-MM` whatever day the period names.
import { describe, expect, it } from 'vitest';
import { isLocked, lockedIndicators, type IndicatorLockEntry } from './locks.ts';

const entry = (module: string, locks: Awaited<ReturnType<IndicatorLockEntry['locked']>>) => ({
  module,
  locked: () => Promise.resolve(locks),
});

describe('lockedIndicators', () => {
  it('is nothing without an entry', async () => {
    expect(await lockedIndicators(() => [])('s')).toEqual(new Map());
  });

  it('joins the entries, and opens a month only where every entry that locks the indicator opens it', async () => {
    const locks = await lockedIndicators(() => [
      entry('a', [{ indicatorId: 'c', open: ['2026-05', '2026-06'] }, { indicatorId: 'p' }]),
      entry('b', [{ indicatorId: 'c', open: ['2026-06'] }]),
    ])('s');
    expect(locks).toEqual(
      new Map([
        ['c', new Set(['2026-06'])],
        ['p', new Set()],
      ]),
    );
  });
});

describe('isLocked', () => {
  const locks = new Map([['c', new Set(['2026-06'])]]);
  it.each([
    ['c', '2026-06', false],
    ['c', '2026-06-30', false],
    ['c', '2026-05-31', true],
    ['c', '2026-07', true],
    ['x', '2026-05', false],
  ] as const)('%s in %s: %s', (indicator, period, locked) => {
    expect(isLocked(locks, indicator, period)).toBe(locked);
  });
});
