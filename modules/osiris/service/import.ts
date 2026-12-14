// The import (docs/osiris-publications-plan.md §5 "One service in one run", §9): the read the dry run does (`read.ts`), then for
// each service whose activity list was read completely, the mirror: what OSIRIS lists is added to the service's publications,
// what OSIRIS stops listing is removed, but only what the import itself added (`owned`). It writes as the account `osiris-sync`,
// through bibliometrics' public service only.
//
// The guards (plan §4, "a failure always errs towards keeping"):
// - a service whose list was not read completely is skipped by the read: nothing is added or removed for it;
// - a row without a readable id (`bad-id`) blocks the service's removals in this run;
// - a failed add blocks the service's removals in this run (adds go first);
// - removals over the hold limit (more than `holdMinimum` and more than `holdShare` of the service's owned imports) are stored
//   as held and wait for an admin (`held.ts`);
// - a publication a 409 points to (the service listed the DOI already) is never owned, so nothing a person added is removed.
//
// The unit (plan §9, as built): each publication's write through bibliometrics and its import row run in one transaction of
// this module; bibliometrics' own `tx()` joins it as a savepoint, so the two commit or roll back together. A whole service is
// not one transaction: `add` looks the DOI up at doi.org before it returns, and a service may add hundreds. One failing service
// is reported and the run goes on.
import type { BibliometricsPublic } from '@scorpion/bibliometrics/public';
import { Conflict, DomainError, NotFound, type UserActor } from '@scorpion/contracts';
import type { OsirisFailure } from '@scorpion/integrations';
import { ids, type DbTx, type ModuleContext } from '@scorpion/kernel';
import { and, eq, inArray } from 'drizzle-orm';
import { importRow } from '../db/schema.ts';
import type { AccountService } from './account.ts';
import { openClient, type DryRunDeps } from './dry-run.ts';
import type { ProblemLine } from './kinds.ts';
import { countsOf, readOsiris, zeroSummary, type DryRunSummary, type ServiceRead } from './read.ts';
import { storeRun, type HeldLine } from './run-store.ts';

export type PublicationWrites = Pick<
  BibliometricsPublic['publications'],
  'add' | 'remove' | 'findByDoisAsSystem'
>;

export interface ImportDeps extends DryRunDeps {
  account: Pick<AccountService, 'stateAsSystem'>;
  publications: PublicationWrites;
}

/** The counts of an import: those of the dry run, and what it wrote. */
export interface ImportSummary extends DryRunSummary {
  /** Import rows made for a publication the service listed already (a person's, or another activity's): never owned. */
  linked: number;
  /** Adds and removals through bibliometrics that failed. */
  writeFailed: number;
  /** Services whose due removals were not done: a row without a readable id, or a failed add. */
  blocked: number;
}

/** Why an import stopped before it read the services: its account, or the adapter's reason for the infrastructure list. */
export type ImportFailure =
  'no-account' | 'account-inactive' | 'account-without-admin' | OsirisFailure;

export type ImportReport =
  | { status: 'no-key' }
  | { status: 'no-base-url' }
  | { status: 'failed'; runId: string; reason: ImportFailure }
  | {
      status: 'ok';
      runId: string;
      summary: ImportSummary;
      problems: ProblemLine[];
      held: HeldLine[];
    };

export interface ImportService {
  /**
   * Reads OSIRIS and mirrors it into the services' publications as `osiris-sync`; stores a run of mode `import` with its
   * problems and held removals, and emits `osiris.run.finished`. **A trusted method**: it checks no permission of its own (each
   * write is checked as the account's) and no route calls it. Its callers are the job `osiris.import` and the command
   * `osiris-import` (an operator with a shell).
   */
  importAsSystem(options?: { signal?: AbortSignal }): Promise<ImportReport>;
}

type ImportRow = typeof importRow.$inferSelect;

/** What a domain error says, for the report: its text and the paths it names. Never a value it was given, never a key. */
export function reasonOf(error: unknown): string {
  if (error instanceof DomainError) {
    const paths = (error.errors ?? []).map((entry) => `${entry.path}: ${entry.message}`);
    return [error.message, ...paths].join(' ').slice(0, 1000);
  }
  return 'an unexpected error (see the server log)';
}

/** A write the import plans for one listed publication, before any is done. */
type Step =
  /** The service has no publication of the DOI: add it (a new activity, a publication a person removed, or a changed DOI). */
  | { kind: 'add'; activityId: string; doi: string }
  /** The service lists the DOI already: point the import row at that publication, not owned. */
  | { kind: 'link'; activityId: string; doi: string; publicationId: string };

/** An owned row whose publication is due for removal; `next` the activity's new DOI when OSIRIS changed it. */
interface Due {
  row: ImportRow;
  next?: string;
  /** Another import row of the service that points to the same publication and stays: it takes the ownership over. */
  heir?: ImportRow;
}

export function createImportService(
  ctx: Pick<ModuleContext, 'db' | 'events' | 'log'>,
  deps: ImportDeps,
): ImportService {
  const clock = deps.clock ?? (() => new Date());
  const db = ctx.db;

  /** Writes the import row of an activity: made at its first sight, else changed; seen in this run either way. */
  const upsertRow = (
    tx: DbTx,
    runId: string,
    row: {
      serviceId: string;
      activityId: string;
      doi: string;
      publicationId: string | null;
      owned: boolean;
    },
  ) =>
    tx
      .insert(importRow)
      .values({ ...row, firstSeenRun: runId, lastSeenRun: runId })
      .onConflictDoUpdate({
        target: [importRow.serviceId, importRow.activityId],
        set: {
          doi: row.doi,
          publicationId: row.publicationId,
          owned: row.owned,
          lastSeenRun: runId,
        },
      });

  return {
    async importAsSystem(options = {}) {
      const opened = await openClient(deps);
      if (opened.status !== 'ready') return { status: opened.status };
      const { settings, client } = opened;
      const runId = ids.uuidv7();
      const startedAt = clock();
      const summary: ImportSummary = {
        ...zeroSummary(settings.identifierScheme),
        linked: 0,
        writeFailed: 0,
        blocked: 0,
      };
      const problems: ProblemLine[] = [];
      const held: HeldLine[] = [];
      /** The services whose removals this run decided afresh: their older undecided held sets are moot (`storeRun`). */
      const superseded: string[] = [];
      const store = (error: string | null) =>
        storeRun(ctx, {
          runId,
          mode: 'import',
          startedAt,
          finishedAt: clock(),
          retentionDays: settings.runRetentionDays,
          error,
          counts: countsOf(summary),
          problems,
          held,
          superseded,
          summary,
        });
      const failed = async (reason: ImportFailure): Promise<ImportReport> => {
        await store(reason);
        return { status: 'failed', runId, reason };
      };

      // The account first: without one that may write, nothing is read and nothing is written.
      const account = await deps.account.stateAsSystem();
      if (account === undefined) return failed('no-account');
      if (account.state === 'found-inactive') return failed('account-inactive');
      if (account.state === 'found-without-admin') return failed('account-without-admin');
      const actor: UserActor = {
        kind: 'user',
        userId: account.userId,
        username: account.username,
        roles: [],
        via: 'session',
      };

      /**
       * Adds a DOI to the service inside the caller's transaction: owned when it was added now (201), else the publication the
       * service lists already (409, a person's or another activity's), never owned.
       */
      async function addOne(
        serviceId: string,
        doi: string,
      ): Promise<{ publicationId: string | null; owned: boolean }> {
        try {
          return {
            publicationId: (await deps.publications.add(actor, serviceId, doi)).id,
            owned: true,
          };
        } catch (error) {
          if (!(error instanceof Conflict)) throw error;
          const existing = await deps.publications.findByDoisAsSystem(serviceId, [doi]);
          return { publicationId: existing.get(doi) ?? null, owned: false };
        }
      }

      /** Removes a publication inside the caller's transaction; `false` when it was gone already. */
      async function removeOne(serviceId: string, publicationId: string): Promise<boolean> {
        try {
          await deps.publications.remove(actor, serviceId, publicationId);
          return true;
        } catch (error) {
          if (error instanceof NotFound) return false;
          throw error;
        }
      }

      /** Counts what one committed unit wrote. */
      const count = (result: { owned: boolean } | undefined, removed = false) => {
        if (result) summary[result.owned ? 'added' : 'linked'] += 1;
        if (removed) summary.removed += 1;
      };

      async function importService(read: ServiceRead) {
        const { serviceId } = read;
        const where = { serviceId, infrastructureId: read.infrastructureId };
        const line = (kind: ProblemLine['kind'], detail: string, activityId: string | null) =>
          problems.push({ ...where, activityId, kind, detail });

        const rows = new Map(
          (await db.select().from(importRow).where(eq(importRow.serviceId, serviceId))).map(
            (row) => [row.activityId, row] as const,
          ),
        );
        const listedPublications = new Set(read.publications.map((p) => p.activityId));
        const unreadable = new Set(read.badRowIds);
        const current = await deps.publications.findByDoisAsSystem(
          serviceId,
          read.publications.flatMap((p) => (p.state === 'ok' && p.doi ? [p.doi] : [])),
        );

        // Plan every write before doing any (steps 4 and 5).
        const steps: Step[] = [];
        const seen: string[] = [];
        const due: Due[] = [];
        const drops: ImportRow[] = [];
        const toStep = (activityId: string, doi: string): Step => {
          const there = current.get(doi);
          return there === undefined
            ? { kind: 'add', activityId, doi }
            : { kind: 'link', activityId, doi, publicationId: there };
        };
        for (const publication of read.publications) {
          const { activityId, state, doi } = publication;
          const row = rows.get(activityId);
          if (state === 'ok' && doi !== null) {
            if (!row) steps.push(toStep(activityId, doi));
            else if (row.doi === doi) {
              // Still the same DOI: seen, unless its publication is gone (a person removed it: it comes back, D4) or another
              // publication of the DOI took its place (a person removed and added it again: theirs, not owned).
              if (current.get(doi) === row.publicationId) seen.push(activityId);
              else steps.push(toStep(activityId, doi));
            } else if (row.owned) due.push({ row, next: doi });
            else steps.push(toStep(activityId, doi));
          } else if (row) {
            // No DOI any more: OSIRIS dropped it. Not shown or failed: unknown, so the row stays as it is.
            if (state !== 'no-doi') seen.push(activityId);
            else if (row.owned) due.push({ row });
            else drops.push(row);
          }
        }
        for (const row of rows.values()) {
          if (listedPublications.has(row.activityId)) continue;
          // Listed, but in a row of a wrong shape: not gone.
          if (unreadable.has(row.activityId)) seen.push(row.activityId);
          // No longer listed, or no longer a publication.
          else if (row.owned) due.push({ row });
          else drops.push(row);
        }
        // A publication two activities of the service stand for stays while one of them stays: that one takes the ownership.
        const leaving = new Set([...due.map((d) => d.row), ...drops]);
        for (const item of due)
          item.heir = [...rows.values()].find(
            (row) =>
              !leaving.has(row) && row !== item.row && row.publicationId === item.row.publicationId,
          );

        // The adds first: each publication and its row in one transaction.
        let addFailed = false;
        for (const step of steps) {
          try {
            const result = await db.tx(async (tx) => {
              const target =
                step.kind === 'add'
                  ? await addOne(serviceId, step.doi)
                  : { publicationId: step.publicationId, owned: false };
              await upsertRow(tx, runId, {
                serviceId,
                activityId: step.activityId,
                doi: step.doi,
                ...target,
              });
              return target;
            });
            count(result);
          } catch (error) {
            addFailed = true;
            summary.writeFailed += 1;
            ctx.log.warn({ serviceId, err: error }, 'osiris: an add of the import failed');
            line('write-failed', `add: ${reasonOf(error)}`, step.activityId);
          }
        }

        // The removals, if nothing stops them.
        let blocked = false;
        if (due.length + drops.length > 0) {
          const removing = due.filter((item) => !item.heir);
          const owned = [...rows.values()].filter((row) => row.owned).length;
          const stopped =
            read.badIds > 0
              ? 'a row without a readable id'
              : addFailed
                ? 'an add of this service failed'
                : undefined;
          if (stopped !== undefined) {
            blocked = true;
            summary.blocked += 1;
            line(
              'removals-blocked',
              `${removing.length} removal(s) due, none done: ${stopped}`,
              null,
            );
          } else if (
            removing.length > settings.holdMinimum &&
            removing.length > settings.holdShare * owned
          ) {
            summary.held += removing.length;
            for (const item of removing)
              held.push({
                serviceId,
                publicationId: item.row.publicationId!,
                activityId: item.row.activityId,
              });
            line(
              'removals-held',
              `${removing.length} of ${owned} imported publication(s) to remove: held for an admin`,
              null,
            );
          } else {
            for (const item of due) {
              const { row, next, heir } = item;
              try {
                const done = await db.tx(async (tx) => {
                  if (heir)
                    await tx
                      .update(importRow)
                      .set({ owned: true })
                      .where(
                        and(
                          eq(importRow.serviceId, serviceId),
                          eq(importRow.activityId, heir.activityId),
                        ),
                      );
                  // A changed DOI: the new one first, so a failure keeps the old.
                  const added = next === undefined ? undefined : await addOne(serviceId, next);
                  const removed = heir ? false : await removeOne(serviceId, row.publicationId!);
                  if (added && next !== undefined)
                    await upsertRow(tx, runId, {
                      serviceId,
                      activityId: row.activityId,
                      doi: next,
                      ...added,
                    });
                  else
                    await tx
                      .delete(importRow)
                      .where(
                        and(
                          eq(importRow.serviceId, serviceId),
                          eq(importRow.activityId, row.activityId),
                        ),
                      );
                  return { added, removed };
                });
                count(done.added, done.removed);
              } catch (error) {
                summary.writeFailed += 1;
                ctx.log.warn({ serviceId, err: error }, 'osiris: a removal of the import failed');
                line('write-failed', `remove: ${reasonOf(error)}`, row.activityId);
              }
            }
            if (drops.length > 0)
              await db.delete(importRow).where(
                and(
                  eq(importRow.serviceId, serviceId),
                  inArray(
                    importRow.activityId,
                    drops.map((row) => row.activityId),
                  ),
                ),
              );
          }
        }

        // Step 6: the rows seen in this run.
        for (let i = 0; i < seen.length; i += 500)
          await db
            .update(importRow)
            .set({ lastSeenRun: runId })
            .where(
              and(
                eq(importRow.serviceId, serviceId),
                inArray(importRow.activityId, seen.slice(i, i + 500)),
              ),
            );

        // Older held sets of the service are moot once this run decided its removals afresh: done, held again (a new set), or
        // none due. A run stopped by a bad id or a failed add decided nothing, so they stay.
        if (!blocked && !addFailed) superseded.push(serviceId);
      }

      const holders = await deps.services.listIdentifiersAsSystem(settings.identifierScheme);
      const read = await readOsiris(ctx, {
        settings,
        client,
        holders,
        startedAt,
        clock,
        summary,
        problems,
        ...(options.signal ? { signal: options.signal } : {}),
        async visit(serviceRead) {
          try {
            await importService(serviceRead);
          } catch (error) {
            // One failing service never stops the run.
            summary.writeFailed += 1;
            ctx.log.warn(
              { serviceId: serviceRead.serviceId, err: error },
              'osiris: the import of a service failed',
            );
            problems.push({
              serviceId: serviceRead.serviceId,
              infrastructureId: serviceRead.infrastructureId,
              activityId: null,
              kind: 'write-failed',
              detail: reasonOf(error),
            });
          }
        },
      });
      if (read.status === 'failed') return failed(read.reason);
      await store(null);
      return { status: 'ok', runId, summary, problems, held };
    },
  };
}
