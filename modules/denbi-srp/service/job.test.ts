// What the job `denbi.srp.sync` returns and when it fails, table-driven over the sync's reports.
import { JobError } from '@scorpion/kernel';
import { describe, expect, it, vi } from 'vitest';
import { syncJobResult } from './job.ts';

describe('syncJobResult', () => {
  it('does nothing without a key and says so in one line at info', () => {
    const info = vi.fn();
    expect(syncJobResult({ status: 'no-key' }, { info } as never)).toEqual({ ran: false });
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]![0])).toMatch(/no SRP key is stored/);
  });

  it.each(['no-account', 'account-without-admin', 'unauthorized', 'timeout'] as const)(
    'fails the attempt when the run stopped (%s), so pg-boss tries again',
    (reason) => {
      expect(() =>
        syncJobResult({ status: 'failed', runId: 'r', reason }, { info: vi.fn() } as never),
      ).toThrow(JobError);
    },
  );

  it('returns the counts of a run', () => {
    expect(
      syncJobResult(
        {
          status: 'ok',
          runId: 'r',
          seen: 9,
          created: 1,
          updated: 2,
          terminated: 3,
          kept: 3,
          identifiers: { set: 4, removed: 1 },
          kpis: { mainProposed: 2, converted: 5 },
          problems: [
            { srpId: 'x', serviceName: 'X', kind: 'several-licences', detail: '', action: '' },
          ],
        },
        { info: vi.fn() } as never,
      ),
    ).toEqual({
      ran: true,
      seen: 9,
      created: 1,
      updated: 2,
      terminated: 3,
      kept: 3,
      identifiersSet: 4,
      identifiersRemoved: 1,
      mainProposed: 2,
      converted: 5,
      problems: 1,
    });
  });
});
