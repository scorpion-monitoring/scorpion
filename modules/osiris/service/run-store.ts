// The writes of the module's own tables that the dry run (and the import of sprint 3) share: the activity cache and the run with
// its problems.
import { ids, type ModuleContext } from '@scorpion/kernel';
import { inArray, lt } from 'drizzle-orm';
import { activity, problem, run } from '../db/schema.ts';
import type { ActivityState, ProblemLine, RunMode } from './kinds.ts';

/** A row of the activity cache. */
export interface CachedActivity {
  activityId: string;
  doi: string | null;
  pubmed: string | null;
  title: string | null;
  subtype: string | null;
  year: number | null;
  month: number | null;
  affiliated: boolean | null;
  fetchedAt: Date;
  state: ActivityState;
}

/** The cache rows of these activities, by id. */
export async function readCache(
  ctx: Pick<ModuleContext, 'db'>,
  activityIds: readonly string[],
): Promise<Map<string, CachedActivity>> {
  const out = new Map<string, CachedActivity>();
  const wanted = [...new Set(activityIds)];
  for (let i = 0; i < wanted.length; i += 500) {
    const rows = await ctx.db
      .select()
      .from(activity)
      .where(inArray(activity.activityId, wanted.slice(i, i + 500)));
    for (const row of rows) out.set(row.activityId, { ...row, state: row.state as ActivityState });
  }
  return out;
}

/**
 * Stores what a read of one activity found. A failed read never replaces a row that holds what an earlier read found: it is
 * stored only when the cache has nothing for the activity, and the row is read again at the next run after `refetchAfterDays`.
 */
export async function writeCache(ctx: Pick<ModuleContext, 'db'>, row: CachedActivity) {
  const insert = ctx.db.insert(activity).values(row);
  if (row.state === 'failed') await insert.onConflictDoNothing({ target: activity.activityId });
  else {
    const { doi, pubmed, title, subtype, year, month, affiliated, fetchedAt, state } = row;
    await insert.onConflictDoUpdate({
      target: activity.activityId,
      set: { doi, pubmed, title, subtype, year, month, affiliated, fetchedAt, state },
    });
  }
}

/** The columns of a run. */
export interface RunCounts {
  services: number;
  found: number;
  skipped: number;
  activities: number;
  publications: number;
  withoutDoi: number;
  added: number;
  removed: number;
  held: number;
  idFallbacks: number;
}

export interface StoredRun {
  runId: string;
  mode: RunMode;
  startedAt: Date;
  finishedAt: Date;
  retentionDays: number;
  error: string | null;
  counts: RunCounts;
  problems: readonly ProblemLine[];
  summary: object;
}

/** Stores the run and its problems and deletes the runs older than the retention, in one transaction. */
export async function storeRun(ctx: Pick<ModuleContext, 'db'>, input: StoredRun) {
  const retention = new Date(input.finishedAt.getTime() - input.retentionDays * 86_400_000);
  await ctx.db.tx(async (tx) => {
    await tx.delete(run).where(lt(run.startedAt, retention));
    await tx.insert(run).values({
      id: input.runId,
      mode: input.mode,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      error: input.error,
      ...input.counts,
      problems: input.problems.length,
      summary: input.summary,
    });
    for (let i = 0; i < input.problems.length; i += 500)
      await tx.insert(problem).values(
        input.problems.slice(i, i + 500).map((line) => ({
          id: ids.uuidv7(),
          runId: input.runId,
          ...line,
          detail: line.detail.slice(0, 2000),
        })),
      );
  });
}
