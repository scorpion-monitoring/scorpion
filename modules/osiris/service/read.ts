// The read that the dry run and the import share (docs/osiris-publications-plan.md §5 "One service in one run", steps 1 to 3):
// the infrastructures OSIRIS lists, and for each service whose id it lists, every page of its activities and the detail of each
// publication the cache does not hold (or holds for longer than `refetchAfterDays`). It counts and reports as it goes. Its only
// writes are the activity cache, which is not a write to any service.
//
// A service whose activity list was not read completely is skipped (reported, counted); `visit` is called only for a service
// whose list was read completely, with what this run found. The dry run passes no `visit`; the import passes the step that
// writes (`import.ts`).
import {
  normaliseDoi,
  type OsirisActivityRow,
  type OsirisClient,
  type OsirisFailure,
} from '@scorpion/integrations';
import type { ModuleContext } from '@scorpion/kernel';
import type { OsirisSettings } from '../settings-schema.ts';
import type { ActivityState, ProblemLine } from './kinds.ts';
import { readCache, writeCache, type CachedActivity, type RunCounts } from './run-store.ts';

/** The counts of a run (plan §8 "done when"). Counts of rows are per service: an activity two services list counts twice. */
export interface DryRunSummary extends RunCounts {
  scheme: string;
  /** Infrastructures OSIRIS lists, and those no service of the scheme carries (ignored, plan §2 item 2). */
  infrastructures: number;
  unclaimed: number;
  notInOsiris: number;
  /** Rows without a readable id, and rows of a wrong shape. */
  badIds: number;
  badRows: number;
  withDoi: number;
  /** Publications OSIRIS lists but does not show (hidden, or a subtype not in the portfolio), and failed detail reads. */
  notFound: number;
  detailFailed: number;
  /** Publications whose `affiliated` is true. */
  affiliated: number;
  /** Distinct details read from OSIRIS in this run, and taken from the cache. */
  details: { fetched: number; cached: number };
}

/** One publication of a service's list, with what this run's read (or the cache) found. `doi` is set when `state` is `ok`. */
export interface PublicationRead {
  activityId: string;
  state: ActivityState;
  doi: string | null;
}

/** What a complete read of one service's activity list found. */
export interface ServiceRead {
  serviceId: string;
  infrastructureId: string;
  /** Every row with a good id and shape, of any type. */
  rows: readonly OsirisActivityRow[];
  /** The ids of rows of a wrong shape: listed, so not gone, but not readable. */
  badRowIds: readonly string[];
  /** Rows without a readable id: the import removes nothing for the service (plan §5 step 2). */
  badIds: number;
  /** The rows of type `publication`, with their detail. */
  publications: readonly PublicationRead[];
}

export const zeroSummary = (scheme: string): DryRunSummary => ({
  scheme,
  services: 0,
  found: 0,
  skipped: 0,
  activities: 0,
  publications: 0,
  withoutDoi: 0,
  added: 0,
  removed: 0,
  held: 0,
  idFallbacks: 0,
  infrastructures: 0,
  unclaimed: 0,
  notInOsiris: 0,
  badIds: 0,
  badRows: 0,
  withDoi: 0,
  notFound: 0,
  detailFailed: 0,
  affiliated: 0,
  details: { fetched: 0, cached: 0 },
});

export const countsOf = (summary: DryRunSummary): RunCounts => ({
  services: summary.services,
  found: summary.found,
  skipped: summary.skipped,
  activities: summary.activities,
  publications: summary.publications,
  withoutDoi: summary.withoutDoi,
  added: summary.added,
  removed: summary.removed,
  held: summary.held,
  idFallbacks: summary.idFallbacks,
});

const DAY_MS = 86_400_000;

/** What the read of one activity's detail found in this run; `reason` is the adapter's code of a failed read. */
interface Read {
  state: ActivityState;
  doi: string | null;
  reason: string;
}

export interface ReadInput {
  settings: OsirisSettings;
  client: OsirisClient;
  /** The services with an identifier of the scheme, and the identifier (the infrastructure id). */
  holders: readonly { serviceId: string; value: string }[];
  startedAt: Date;
  clock: () => Date;
  /** Filled in place. */
  summary: DryRunSummary;
  /** Filled in place. */
  problems: ProblemLine[];
  signal?: AbortSignal;
  /** Called for each service whose activity list was read completely, after its details were read. */
  visit?: (read: ServiceRead) => Promise<void>;
}

/** Reads OSIRIS for the holders. `failed`: the infrastructure list could not be read, and nothing else was. */
export async function readOsiris(
  ctx: Pick<ModuleContext, 'db'>,
  input: ReadInput,
): Promise<{ status: 'ok' } | { status: 'failed'; reason: OsirisFailure }> {
  const { settings, client, holders, summary, problems, clock } = input;
  const options = input.signal ? { signal: input.signal } : {};
  summary.services = holders.length;
  const listed = await client.listInfrastructures(options);
  if (listed.status === 'failed') return { status: 'failed', reason: listed.reason };
  // A row of the list that is of a wrong shape may be a service's infrastructure: that service is then reported as not in
  // OSIRIS, and this line says why.
  for (const bad of listed.invalid) {
    summary.badRows += 1;
    problems.push({
      serviceId: null,
      infrastructureId: bad.id,
      activityId: null,
      kind: 'bad-row',
      detail: `infrastructure row ${bad.position}: ${bad.problems.join('; ')}`,
    });
  }
  const known = new Set(listed.rows.map((row) => row.id));
  summary.infrastructures = listed.count;
  const claimed = new Set(holders.map((holder) => holder.value));
  summary.unclaimed = [...known].filter((id) => !claimed.has(id)).length;

  // Each detail is read at most once per run, whichever services list it.
  const seen = new Map<string, Read>();
  const refetchBefore = new Date(input.startedAt.getTime() - settings.refetchAfterDays * DAY_MS);

  async function detailOf(activityId: string, cached: CachedActivity | undefined): Promise<Read> {
    const already = seen.get(activityId);
    if (already) return already;
    // Any row is read again after refetchAfterDays, one with a DOI too: OSIRIS may change or drop a DOI (plan §9, as built).
    if (cached && cached.fetchedAt >= refetchBefore) {
      summary.details.cached += 1;
      const read: Read = {
        state: cached.state,
        doi: cached.doi,
        reason: 'failed at an earlier run',
      };
      seen.set(activityId, read);
      return read;
    }
    summary.details.fetched += 1;
    const answer = await client.getActivity(activityId, options);
    const base = {
      activityId,
      doi: null,
      pubmed: null,
      title: null,
      subtype: null,
      year: null,
      month: null,
      affiliated: null,
      fetchedAt: clock(),
    };
    let row: CachedActivity;
    let reason = '';
    if (answer.status === 'ok') {
      const doi = answer.activity.doi === null ? undefined : normaliseDoi(answer.activity.doi);
      const { pubmed, title, subtype, year, month, affiliated } = answer.activity;
      row = {
        ...base,
        pubmed,
        title,
        subtype,
        year,
        month,
        affiliated,
        doi: doi?.ok ? doi.doi : null,
        state: doi?.ok ? 'ok' : 'no-doi',
      };
    } else if (answer.status === 'not-found') row = { ...base, state: 'not-found' };
    else {
      row = { ...base, state: 'failed' };
      reason = answer.reason;
    }
    await writeCache(ctx, row);
    const result: Read = { state: row.state, doi: row.doi, reason };
    seen.set(activityId, result);
    return result;
  }

  for (const { serviceId, value } of holders) {
    const where = { serviceId, infrastructureId: value };
    if (!known.has(value)) {
      summary.notInOsiris += 1;
      problems.push({ ...where, activityId: null, kind: 'not-in-osiris', detail: '' });
      continue;
    }
    summary.found += 1;
    const activities = await client.listActivities(value, options);
    if (activities.status === 'failed') {
      summary.skipped += 1;
      problems.push({
        ...where,
        activityId: null,
        kind: 'fetch-failed',
        detail: activities.reason,
      });
      continue;
    }
    let badIds = 0;
    const badRowIds: string[] = [];
    for (const bad of activities.invalid) {
      if (bad.kind === 'bad-id') badIds += 1;
      else if (bad.id !== null) badRowIds.push(bad.id);
      summary[bad.kind === 'bad-id' ? 'badIds' : 'badRows'] += 1;
      problems.push({
        ...where,
        activityId: bad.id,
        kind: bad.kind,
        detail: `row ${bad.position}: ${bad.problems.join('; ')}`,
      });
    }
    summary.activities += activities.rows.length;
    summary.idFallbacks += activities.rows.filter((row) => row.idSource === 'oid').length;
    const publicationRows = activities.rows.filter((row) => row.type === 'publication');
    const cache = await readCache(
      ctx,
      publicationRows.map((row) => row.id),
    );
    const publications: PublicationRead[] = [];
    for (const publication of publicationRows) {
      summary.publications += 1;
      if (publication.affiliated === true) summary.affiliated += 1;
      const { state, doi, reason } = await detailOf(publication.id, cache.get(publication.id));
      publications.push({ activityId: publication.id, state, doi });
      const line = (kind: ProblemLine['kind'], detail: string) =>
        problems.push({ ...where, activityId: publication.id, kind, detail });
      switch (state) {
        case 'ok':
          summary.withDoi += 1;
          break;
        case 'no-doi':
          summary.withoutDoi += 1;
          line('no-doi', 'not imported');
          break;
        case 'not-found':
          summary.notFound += 1;
          line('fetch-failed', 'not-found: hidden, or its subtype is not in the portfolio');
          break;
        case 'failed':
          summary.detailFailed += 1;
          line('fetch-failed', reason);
          break;
      }
    }
    await input.visit?.({
      serviceId,
      infrastructureId: value,
      rows: activities.rows,
      badRowIds,
      badIds,
      publications,
    });
  }
  return { status: 'ok' };
}
