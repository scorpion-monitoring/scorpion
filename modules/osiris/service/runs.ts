// The run report (docs/osiris-publications-plan.md §10 item 1): the stored runs with their counts, one run's problem lines by
// kind, and the removals it held per service, with the service's name (through registry.services) and the publication's DOI
// and title (through bibliometrics). Every method needs `osiris.admin` (Admin only), which the routes check too. Reads only:
// the decisions are `held.ts`.
//
// A held set is one run's held removals of one service. Only the newest undecided set of a service counts: a later import that
// reads the service completely drops the older undecided sets (`import.ts`), so a run page never offers a decision that a later
// run has made moot.
import { NotFound, type Actor, type PageQuery } from '@scorpion/contracts';
import type { BibliometricsPublic } from '@scorpion/bibliometrics/public';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { ModuleContext } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { heldRemoval, problem, run } from '../db/schema.ts';
import { PROBLEM_KINDS, type HeldDecision, type ProblemKind, type RunMode } from './kinds.ts';
import { PERMISSION_ADMIN } from './permissions.ts';

/** A run with its counts, as the report lists it. */
export interface RunRow {
  id: string;
  mode: RunMode;
  startedAt: Date;
  finishedAt: Date;
  error: string | null;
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
  problems: number;
  /** Held removals of this run that wait for a decision. */
  heldOpen: number;
}

/** A service as the report names it; `null` when registry.services no longer has it. */
export interface ServiceRef {
  id: string;
  slug: string;
  name: string;
}

export interface ProblemRow {
  id: string;
  serviceId: string | null;
  service: ServiceRef | null;
  infrastructureId: string | null;
  activityId: string | null;
  kind: string;
  detail: string;
}

export interface ProblemQuery extends PageQuery {
  kind?: ProblemKind | undefined;
}

export interface ProblemPage {
  run: RunRow;
  totalCount: number;
  items: ProblemRow[];
  /** Every kind of the run (whatever the filter), in the order of `PROBLEM_KINDS`. */
  kinds: { kind: string; lines: number }[];
}

/** One publication a run held: the DOI and title as bibliometrics has them, `null` when the publication is gone. */
export interface HeldPublication {
  publicationId: string;
  activityId: string;
  doi: string | null;
  title: string | null;
}

/** The removals one run held for one service, and what an admin decided (`null`: waiting). */
export interface HeldSet {
  serviceId: string;
  service: ServiceRef | null;
  decision: HeldDecision | null;
  decidedAt: Date | null;
  decidedBy: string | null;
  publications: HeldPublication[];
}

export interface HeldPage {
  totalCount: number;
  items: HeldSet[];
}

export interface RunsService {
  /** The runs, newest first. */
  listRuns(actor: Actor, query: PageQuery): Promise<{ totalCount: number; items: RunRow[] }>;
  /** One run's problems, by kind (in the order of the report), then service, activity and id. 404 for no such run. */
  listProblems(actor: Actor, runId: string, query: ProblemQuery): Promise<ProblemPage>;
  /** One run's held removals, one item per service, by service name then id. 404 for no such run. */
  listHeld(actor: Actor, runId: string, query: PageQuery): Promise<HeldPage>;
}

export interface RunsDeps {
  authz: Pick<AuthzService, 'require'>;
  services: Pick<ServicesPublic, 'findByIdsAsSystem'>;
  publications: Pick<BibliometricsPublic['publications'], 'findByIdsAsSystem'>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The kinds in the order of the report; a kind the list does not know (an older run) last. */
const kindOrder = sql.raw(
  `coalesce(array_position(array[${PROBLEM_KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[], kind), ${PROBLEM_KINDS.length + 1})`,
);

/** Undecided held removals per run (the names are written out: drizzle leaves a column of a subquery unqualified). */
const heldOpenOf = sql<number>`(select count(*)::int from osiris_held_removal h where h.run_id = "osiris_run"."id" and h.decision is null)`;

function runOf(row: typeof run.$inferSelect, heldOpen: number): RunRow {
  return {
    id: row.id,
    mode: row.mode as RunMode,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
    services: row.services,
    found: row.found,
    skipped: row.skipped,
    activities: row.activities,
    publications: row.publications,
    withoutDoi: row.withoutDoi,
    added: row.added,
    removed: row.removed,
    held: row.held,
    idFallbacks: row.idFallbacks,
    problems: row.problems,
    heldOpen,
  };
}

export function createRunsService(ctx: Pick<ModuleContext, 'db'>, deps: RunsDeps): RunsService {
  const db = ctx.db;
  const admin = (actor: Actor) => deps.authz.require(actor, PERMISSION_ADMIN);

  async function runMustExist(runId: string): Promise<RunRow> {
    const [found] = UUID.test(runId)
      ? await db
          .select({ run, heldOpen: heldOpenOf })
          .from(run)
          .where(eq(run.id, runId.toLowerCase()))
      : [];
    if (!found) throw new NotFound('No run with this id is stored.');
    return runOf(found.run, found.heldOpen);
  }

  async function servicesOf(ids: readonly (string | null)[]): Promise<Map<string, ServiceRef>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const found = await deps.services.findByIdsAsSystem(wanted);
    return new Map(
      found.map((service) => [
        service.id,
        { id: service.id, slug: service.slug, name: service.name },
      ]),
    );
  }

  return {
    async listRuns(actor, query) {
      await admin(actor);
      const [total] = await db.select({ n: count() }).from(run);
      const rows = await db
        .select({ run, heldOpen: heldOpenOf })
        .from(run)
        .orderBy(desc(run.startedAt), desc(run.id))
        .limit(query.pageSize)
        .offset(query.page * query.pageSize);
      return {
        totalCount: total?.n ?? 0,
        items: rows.map((row) => runOf(row.run, row.heldOpen)),
      };
    },

    async listProblems(actor, runId, query) {
      await admin(actor);
      const found = await runMustExist(runId);
      const ofRun = eq(problem.runId, found.id);
      const filter = query.kind === undefined ? ofRun : and(ofRun, eq(problem.kind, query.kind));
      const [total] = await db.select({ n: count() }).from(problem).where(filter);
      const rows = await db
        .select({
          id: problem.id,
          serviceId: problem.serviceId,
          infrastructureId: problem.infrastructureId,
          activityId: problem.activityId,
          kind: problem.kind,
          detail: problem.detail,
        })
        .from(problem)
        .where(filter)
        .orderBy(
          kindOrder,
          sql`${problem.serviceId} nulls first`,
          sql`${problem.activityId} nulls first`,
          asc(problem.id),
        )
        .limit(query.pageSize)
        .offset(query.page * query.pageSize);
      const kinds = await db
        .select({ kind: problem.kind, lines: count() })
        .from(problem)
        .where(ofRun)
        .groupBy(problem.kind)
        .orderBy(kindOrder, asc(problem.kind));
      const names = await servicesOf(rows.map((row) => row.serviceId));
      return {
        run: found,
        totalCount: total?.n ?? 0,
        items: rows.map((row) => ({
          ...row,
          service: row.serviceId === null ? null : (names.get(row.serviceId) ?? null),
        })),
        kinds,
      };
    },

    async listHeld(actor, runId, query) {
      await admin(actor);
      const found = await runMustExist(runId);
      const rows = await db
        .select()
        .from(heldRemoval)
        .where(eq(heldRemoval.runId, found.id))
        .orderBy(asc(heldRemoval.serviceId), asc(heldRemoval.id));
      // One set per service. A run holds the removals of few services: the sets are grouped and sorted here, by the service's
      // name (one registry.services no longer has last), then its id, so the page order is stable.
      const sets = new Map<string, (typeof rows)[number][]>();
      for (const row of rows) sets.set(row.serviceId, [...(sets.get(row.serviceId) ?? []), row]);
      const names = await servicesOf([...sets.keys()]);
      const order = [...sets.keys()].sort((a, b) => {
        const [na, nb] = [names.get(a)?.name.toLowerCase(), names.get(b)?.name.toLowerCase()];
        if (na !== nb) return na === undefined ? 1 : nb === undefined ? -1 : na < nb ? -1 : 1;
        return a < b ? -1 : a > b ? 1 : 0;
      });
      const page = order.slice(query.page * query.pageSize, (query.page + 1) * query.pageSize);
      const items: HeldSet[] = [];
      for (const serviceId of page) {
        const lines = sets.get(serviceId)!;
        const known = await deps.publications.findByIdsAsSystem(
          serviceId,
          lines.map((line) => line.publicationId),
        );
        // The rows of one set are decided together: the first says what was decided.
        const first = lines[0]!;
        items.push({
          serviceId,
          service: names.get(serviceId) ?? null,
          decision: first.decision as HeldDecision | null,
          decidedAt: first.decidedAt,
          decidedBy: first.decidedBy,
          publications: lines.map((line) => ({
            publicationId: line.publicationId,
            activityId: line.activityId,
            doi: known.get(line.publicationId)?.doi ?? null,
            title: known.get(line.publicationId)?.title ?? null,
          })),
        });
      }
      return { totalCount: order.length, items };
    },
  };
}
