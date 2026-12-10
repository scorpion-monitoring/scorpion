// What the job `osiris.import` answers the job page for each outcome of a run, and that a stopped run fails the attempt.
import { JobError } from '@scorpion/kernel';
import { describe, expect, it, vi } from 'vitest';
import { importJobResult } from './job.ts';
import type { ImportSummary } from './import.ts';

describe('importJobResult', () => {
  it.each([
    ['no-base-url', 'osiris: no OSIRIS address is set, so the import did nothing'],
    [
      'no-key',
      'osiris: no OSIRIS key is stored (secret osiris.api-key), so the import did nothing',
    ],
  ] as const)('logs one line at info and did nothing for %s', (status, line) => {
    const info = vi.fn();
    expect(importJobResult({ status }, { info } as never)).toEqual({ ran: false });
    expect(info.mock.calls).toEqual([[line]]);
  });

  it.each(['no-account', 'account-without-admin', 'timeout'] as const)(
    'throws a JobError for a stopped run (%s), so pg-boss tries again',
    (reason) => {
      expect(() =>
        importJobResult({ status: 'failed', runId: 'r', reason }, { info: vi.fn() } as never),
      ).toThrow(JobError);
    },
  );

  it('answers the counts of a run', () => {
    const summary = {
      services: 3,
      found: 2,
      skipped: 1,
      added: 4,
      linked: 1,
      removed: 2,
      held: 0,
      writeFailed: 0,
      idFallbacks: 7,
    } as ImportSummary;
    expect(
      importJobResult({ status: 'ok', runId: 'r', summary, problems: [], held: [] }, {
        info: vi.fn(),
      } as never),
    ).toEqual({
      ran: true,
      services: 3,
      found: 2,
      skipped: 1,
      added: 4,
      linked: 1,
      removed: 2,
      held: 0,
      writeFailed: 0,
      idFallbacks: 7,
      problems: 0,
    });
  });
});
