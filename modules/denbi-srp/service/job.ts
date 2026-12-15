// The job `denbi.srp.sync` (plan §8): what its run returns to the job page, and when it fails so pg-boss tries again.
import { JobError, type JobResult, type Logger } from '@scorpion/kernel';
import type { SyncReport } from './sync.ts';

export const SYNC_JOB = 'denbi.srp.sync';

/**
 * The job's result: the counts of the run. Without a key the job did nothing (one line at info, no run row); a run that could
 * not read the SRP or write as its account throws, so the attempt counts as failed and is tried again.
 */
export function syncJobResult(report: SyncReport, log: Pick<Logger, 'info'>): JobResult {
  switch (report.status) {
    case 'no-key':
      log.info(
        'denbi.srp: no SRP key is stored (secret denbi.srp.api-key), so the sync did nothing',
      );
      return { ran: false };
    case 'failed':
      throw new JobError(`denbi.srp: the sync stopped: ${report.reason} (run ${report.runId})`);
    case 'ok':
      return {
        ran: true,
        seen: report.seen,
        created: report.created,
        updated: report.updated,
        terminated: report.terminated,
        kept: report.kept,
        identifiersSet: report.identifiers.set,
        identifiersRemoved: report.identifiers.removed,
        mainProposed: report.kpis.mainProposed,
        converted: report.kpis.converted,
        problems: report.problems.length,
      };
  }
}
