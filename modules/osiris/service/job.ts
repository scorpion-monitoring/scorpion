// The job `osiris.import` (docs/osiris-publications-plan.md §5): what its run returns to the job page, and when it fails so
// pg-boss tries again.
import { JobError, type JobResult, type Logger } from '@scorpion/kernel';
import type { ImportReport } from './import.ts';

export const IMPORT_JOB = 'osiris.import';

/**
 * The job's result: the counts of the run. Without the address or the key the job did nothing (one line at info, no run row);
 * a run that could not read OSIRIS or write as its account throws, so the attempt counts as failed and is tried again.
 */
export function importJobResult(report: ImportReport, log: Pick<Logger, 'info'>): JobResult {
  switch (report.status) {
    case 'no-base-url':
      log.info('osiris: no OSIRIS address is set, so the import did nothing');
      return { ran: false };
    case 'no-key':
      log.info(
        'osiris: no OSIRIS key is stored (secret osiris.api-key), so the import did nothing',
      );
      return { ran: false };
    case 'failed':
      throw new JobError(`osiris: the import stopped: ${report.reason} (run ${report.runId})`);
    case 'ok':
      return {
        ran: true,
        services: report.summary.services,
        found: report.summary.found,
        skipped: report.summary.skipped,
        added: report.summary.added,
        linked: report.summary.linked,
        removed: report.summary.removed,
        held: report.summary.held,
        writeFailed: report.summary.writeFailed,
        idFallbacks: report.summary.idFallbacks,
        problems: report.problems.length,
      };
  }
}
