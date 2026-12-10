// The dry run (docs/osiris-publications-plan.md §8 item 4, §5 "One service in one run" steps 1 to 3): reads the services with an
// identifier of the scheme the settings name (through registry.services, never denbi.srp), the infrastructures OSIRIS lists, and
// for each service found its activities and the details of the publications the cache does not hold yet. It stores a run of mode
// `dry` with its problems and prints the counts. It writes no publication and no service: its only writes are this module's own
// tables (the activity cache, which is not a write to any service, and the run).
//
// Without the key or the address it does nothing: no request, no run row. A failure to read the infrastructure list stores the
// run with its reason; a failure of one service's list skips that service and the run goes on.
import { normaliseDoi, type OsirisClient, type OsirisFailure } from '@scorpion/integrations';
import { ids, type ModuleContext } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import type { OsirisSettings } from '../settings-schema.ts';
import type { ActivityState, ProblemLine } from './kinds.ts';
import {
  readCache,
  storeRun,
  writeCache,
  type CachedActivity,
  type RunCounts,
} from './run-store.ts';

export interface ClientConfig {
  baseUrl: string;
  apiKey: string;
}

export interface DryRunDeps {
  settings: () => Promise<OsirisSettings>;
  /** The Portfolio key from the secrets store (a trusted read), or `undefined` when none is stored. */
  apiKey: () => Promise<string | undefined>;
  client: (config: ClientConfig) => OsirisClient;
  services: Pick<ServicesPublic, 'listIdentifiersAsSystem'>;
  clock?: () => Date;
}

/** The counts of a dry run (plan §8 "done when"). Counts of rows are per service: an activity two services list counts twice. */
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

export type DryRunReport =
  | { status: 'no-key' }
  | { status: 'no-base-url' }
  | { status: 'failed'; runId: string; reason: OsirisFailure }
  | { status: 'ok'; runId: string; summary: DryRunSummary; problems: ProblemLine[] };

export interface DryRunService {
  /**
   * Reads OSIRIS and stores a run of mode `dry` with its problems; writes no publication. **A trusted method**: it checks no
   * permission and no route calls it. Its one caller is the command `osiris-dry-run` (an operator with a shell).
   */
  dryRunAsSystem(): Promise<DryRunReport>;
}

const DAY_MS = 86_400_000;

/** What the read of one activity's detail found in this run; `reason` is the adapter's code of a failed read. */
interface Read {
  state: ActivityState;
  reason: string;
}

const zero = (scheme: string): DryRunSummary => ({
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

const countsOf = (summary: DryRunSummary): RunCounts => ({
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

export function createDryRunService(ctx: ModuleContext, deps: DryRunDeps): DryRunService {
  const clock = deps.clock ?? (() => new Date());

  return {
    async dryRunAsSystem() {
      const settings = await deps.settings();
      if (settings.baseUrl === '') return { status: 'no-base-url' };
      const apiKey = await deps.apiKey();
      if (apiKey === undefined || apiKey.trim() === '') return { status: 'no-key' };
      const client = deps.client({ baseUrl: settings.baseUrl, apiKey });
      const runId = ids.uuidv7();
      const startedAt = clock();
      const summary = zero(settings.identifierScheme);
      const problems: ProblemLine[] = [];
      const store = (error: string | null) =>
        storeRun(ctx, {
          runId,
          mode: 'dry',
          startedAt,
          finishedAt: clock(),
          retentionDays: settings.runRetentionDays,
          error,
          counts: countsOf(summary),
          problems,
          summary,
        });

      const holders = await deps.services.listIdentifiersAsSystem(settings.identifierScheme);
      summary.services = holders.length;
      const listed = await client.listInfrastructures();
      if (listed.status === 'failed') {
        await store(listed.reason);
        return { status: 'failed', runId, reason: listed.reason };
      }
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
      const refetchBefore = new Date(startedAt.getTime() - settings.refetchAfterDays * DAY_MS);

      async function detailOf(
        activityId: string,
        cached: CachedActivity | undefined,
      ): Promise<Read> {
        const already = seen.get(activityId);
        if (already) return already;
        if (cached && (cached.state === 'ok' || cached.fetchedAt >= refetchBefore)) {
          summary.details.cached += 1;
          const read: Read = { state: cached.state, reason: 'failed at an earlier run' };
          seen.set(activityId, read);
          return read;
        }
        summary.details.fetched += 1;
        const read = await client.getActivity(activityId);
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
        if (read.status === 'ok') {
          const doi = read.activity.doi === null ? undefined : normaliseDoi(read.activity.doi);
          const { pubmed, title, subtype, year, month, affiliated } = read.activity;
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
        } else if (read.status === 'not-found') row = { ...base, state: 'not-found' };
        else {
          row = { ...base, state: 'failed' };
          reason = read.reason;
        }
        await writeCache(ctx, row);
        const result: Read = { state: row.state, reason };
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
        const activities = await client.listActivities(value);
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
        for (const bad of activities.invalid) {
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
        const publications = activities.rows.filter((row) => row.type === 'publication');
        const cache = await readCache(
          ctx,
          publications.map((row) => row.id),
        );
        for (const publication of publications) {
          summary.publications += 1;
          if (publication.affiliated === true) summary.affiliated += 1;
          const { state, reason } = await detailOf(publication.id, cache.get(publication.id));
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
      }

      await store(null);
      return { status: 'ok', runId, summary, problems };
    },
  };
}
