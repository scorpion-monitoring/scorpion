// The words osiris stores as text: one place names them, the table checks and the code use them.

/** A dry run reads and reports; an import (sprint 3) also writes publications. */
export const RUN_MODES = ['dry', 'import'] as const;
export type RunMode = (typeof RUN_MODES)[number];

/**
 * What a read of an activity's detail found: `ok` a DOI, `no-doi` none (or not a valid one), `not-found` OSIRIS does not show
 * it (hidden, or a subtype not enabled for the portfolio), `failed` the read failed.
 */
export const ACTIVITY_STATES = ['ok', 'no-doi', 'not-found', 'failed'] as const;
export type ActivityState = (typeof ACTIVITY_STATES)[number];

/**
 * The problems a run reports. `not-in-osiris`: OSIRIS does not list the service's id (a notice, not an error). `fetch-failed`:
 * the service's activity list, or a publication's detail, could not be read. `bad-id`: a row without a readable id.
 * `bad-row`: a row with an id whose other fields are of a wrong shape. `no-doi`: a publication without a DOI, not imported.
 */
export const PROBLEM_KINDS = [
  'not-in-osiris',
  'fetch-failed',
  'bad-id',
  'bad-row',
  'no-doi',
] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** One line of the report. */
export interface ProblemLine {
  serviceId: string | null;
  infrastructureId: string | null;
  activityId: string | null;
  kind: ProblemKind;
  detail: string;
}
