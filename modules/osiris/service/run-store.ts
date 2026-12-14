// The writes of the module's own tables that the dry run and the import share: the activity cache, and the run with its
// problems, its held removals and its event.
import { ids, type ModuleContext } from '@scorpion/kernel';
import { and, inArray, isNull, lt, ne } from 'drizzle-orm';
import { activity, heldRemoval, problem, run } from '../db/schema.ts';
import { RUN_FINISHED_EVENT, type RunFinished } from './events.ts';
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
  /** The removals the hold limit kept back (an import only). */
  held?: readonly HeldLine[];
  /**
   * Services whose removals this run decided afresh (an import that read the service completely and was not stopped): their
   * undecided held removals of earlier runs are moot and are deleted, so only the newest undecided set of a service waits for an
   * admin. Decided sets stay.
   */
  superseded?: readonly string[];
  summary: object;
}

/** A removal the hold limit kept back: the publication the import would have removed, and the activity it stood for. */
export interface HeldLine {
  serviceId: string;
  publicationId: string;
  activityId: string;
}

/**
 * Stores the run, its problems and its held removals, deletes the runs older than the retention and the undecided held removals
 * this run superseded, and emits `osiris.run.finished`, in one transaction.
 */
export async function storeRun(ctx: Pick<ModuleContext, 'db' | 'events'>, input: StoredRun) {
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
    const superseded = [...new Set(input.superseded ?? [])];
    for (let i = 0; i < superseded.length; i += 500)
      await tx
        .delete(heldRemoval)
        .where(
          and(
            isNull(heldRemoval.decision),
            inArray(heldRemoval.serviceId, superseded.slice(i, i + 500)),
            ne(heldRemoval.runId, input.runId),
          ),
        );
    const held = input.held ?? [];
    for (let i = 0; i < held.length; i += 500)
      await tx
        .insert(heldRemoval)
        .values(
          held.slice(i, i + 500).map((line) => ({ id: ids.uuidv7(), runId: input.runId, ...line })),
        );
    const payload: RunFinished = {
      runId: input.runId,
      mode: input.mode,
      failed: input.error,
      services: input.counts.services,
      found: input.counts.found,
      skipped: input.counts.skipped,
      publications: input.counts.publications,
      added: input.counts.added,
      removed: input.counts.removed,
      held: input.counts.held,
      idFallbacks: input.counts.idFallbacks,
      problems: input.problems.length,
    };
    await ctx.events.emit(RUN_FINISHED_EVENT, payload);
  });
}
