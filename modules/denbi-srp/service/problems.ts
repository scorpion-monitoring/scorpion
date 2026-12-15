// The problems a run reports (spec §6), with what the sync does about each. The kinds are stored as text in
// `denbi_srp_problem.kind`; this list is the one place that names them.
import type { Outcome } from './status.ts';

export const PROBLEM_KINDS = [
  'invalid-record',
  'unknown-status',
  'status-reported',
  'waiting-for-matching',
  'link-broken',
  'unknown-host-institute',
  'unknown-service-center',
  'no-mapped-category',
  'several-licences',
  'field-rejected',
  'logo-failed',
  'too-many-sets',
  // No longer reported since M16d (the sync adds no extras any more); runs stored before it still hold it.
  'too-many-extras',
  'write-failed',
  'identifier-failed',
  'mapping-invalid',
] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** One line of the report. `srpId` is `null` for a problem of the settings. */
export interface ProblemLine {
  srpId: string | null;
  serviceName: string | null;
  kind: ProblemKind;
  detail: string;
  action: string;
}

/** What the sync does about a problem of a record whose outcome is `outcome`. */
export function actionOf(kind: ProblemKind, outcome: Outcome | undefined): string {
  const creating = outcome === 'create' || outcome === 'wait' || outcome === 'skip';
  switch (kind) {
    case 'invalid-record':
      return 'nothing: the record was not read';
    case 'unknown-status':
      return outcome === 'keep' ? 'service kept as it is' : 'nothing';
    case 'status-reported':
      return 'service kept as it is';
    case 'waiting-for-matching':
      return 'nothing: waits for the matching';
    case 'link-broken':
      return 'nothing: decide the record again';
    case 'unknown-host-institute':
      return creating ? 'not created' : 'provider kept';
    case 'unknown-service-center':
      return 'written without that consortium';
    case 'no-mapped-category':
      return creating ? 'no KPI set' : 'KPI set kept';
    case 'several-licences':
      return 'the first licence used';
    case 'field-rejected':
      return creating ? 'that field left out' : 'that field kept, the others written';
    case 'logo-failed':
      return 'icon kept';
    case 'too-many-sets':
      return creating ? 'created without a KPI set' : 'KPI sets and extras kept';
    case 'too-many-extras':
      return creating ? 'created without a KPI set' : 'KPI set and extras kept';
    case 'identifier-failed':
      return 'SRP id of the service not changed';
    case 'write-failed':
      return 'nothing of this record written';
    case 'mapping-invalid':
      return 'the mapping entry ignored';
  }
}
