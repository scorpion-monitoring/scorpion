// The matching (spec §4, plan §7): an admin decides for each SRP record whether it is the same as a service of this instance
// (`linked`), a service the sync is to create (`new`), or nothing to import (`ignored`). Plus the reads of the matching page
// and the run report: the records with name suggestions, the services no record links to, the runs, the problems of one run.
//
// Every method checks `denbi.srp.admin` itself (the routes check it too). The records come from `denbi_srp_record`, which the
// runs fill; nothing here calls the SRP. Services are read and checked through registry.services, never through their tables.
//
// A write is one transaction with its audit entry (ADR-0021): an admin action without a domain event, since nothing listens
// for a decision yet (the sync of sprint 3 reads the table when it runs). A decision that takes the record's service away
// removes the record's SRP id from that service, and one that links the record to another service moves it there, in the same
// transaction and as the admin who decided (ADR-0061); a first link leaves it to the next sync, which knows the status.
import {
  Conflict,
  Invalid,
  NotFound,
  type Actor,
  type FieldProblem,
  type PageQuery,
} from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { AuditActor, ModuleContext } from '@scorpion/kernel';
import type { OrganisationsPublic } from '@scorpion/registry-organisations/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { and, asc, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { link, problem, record, run } from '../db/schema.ts';
import type { SrpSettings } from '../settings-schema.ts';
import { readAllServices, type CatalogueReads, type CatalogueService } from './catalogue.ts';
import { LINK_DECISIONS, linkedServiceOf, type LinkDecision } from './decisions.ts';
import { decisionStep, SRP_ID_SCHEME } from './identifier.ts';
import { classify, normaliseName, suggest, type MatchClass } from './names.ts';
import { PERMISSION_ADMIN } from './permissions.ts';
import { PROBLEM_KINDS, type ProblemKind } from './problems.ts';
import { statusAction } from './status.ts';

export { LINK_DECISIONS, type LinkDecision };

/** The audit actions of the matching. */
export const AUDIT_DECIDED = 'denbi.srp.link.decided';
export const AUDIT_UNDONE = 'denbi.srp.link.undone';
/** The subject type of their entries: an SRP record, by its SRP id. */
export const AUDIT_SUBJECT = 'denbi.srp.record';

export const RECORD_STATES = ['open', 'decided', 'all'] as const;
export type RecordState = (typeof RECORD_STATES)[number];

/** An SRP id as the routes accept it: what the adapter stores (at most 64), letters, digits and a few separators. */
export const SRP_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export interface ServiceRef {
  id: string;
  slug: string;
  name: string;
  stage: string;
}

export interface LinkView {
  srpId: string;
  decision: LinkDecision;
  serviceId: string | null;
  decidedBy: string;
  decidedAt: Date;
}

export interface RecordRow {
  srpId: string;
  serviceName: string;
  status: string;
  /** The action of its status (`statusActions`), or `null` for a status the settings do not list. */
  action: string | null;
  srpUpdatedAt: Date;
  lastSeenRun: string;
  /** `null` while the record is open. */
  link: (LinkView & { service: ServiceRef | null }) | null;
  /** For an open record: how good the best suggestion is, and the best three services no other record links to. */
  match: MatchClass | null;
  suggestions: (ServiceRef & { score: number })[];
}

export interface RecordQuery extends PageQuery {
  state: RecordState;
  status?: string | undefined;
  decision?: LinkDecision | undefined;
}

export interface RecordPage {
  totalCount: number;
  items: RecordRow[];
  /** Over every record, whatever the filter: each status with its number of records and of open ones. */
  statuses: { status: string; records: number; open: number }[];
}

export interface UnlinkedService extends ServiceRef {
  provider: { id: string; name: string } | null;
}

export interface UnlinkedQuery extends PageQuery {
  /** Part of the name (compared after normalisation). */
  q?: string | undefined;
}

export interface RunRow {
  id: string;
  mode: 'dry' | 'sync';
  startedAt: Date;
  finishedAt: Date;
  error: string | null;
  seen: number;
  created: number;
  updated: number;
  kept: number;
  terminated: number;
  problems: number;
}

export interface ProblemRow {
  id: string;
  srpId: string | null;
  serviceName: string | null;
  kind: string;
  detail: string;
  action: string;
}

export interface ProblemQuery extends PageQuery {
  kind?: ProblemKind | undefined;
}

export interface ProblemPage {
  run: RunRow;
  totalCount: number;
  items: ProblemRow[];
  /** Every kind the run reported, in the order of the report, with its number of lines. */
  kinds: { kind: string; lines: number }[];
}

export interface MatchingService {
  /**
   * Decides a record: `linked` to `serviceId`, `new` or `ignored`. Deciding again replaces the decision (no undo first); the
   * same decision again writes nothing. 404 for an SRP id no run has seen and for a service that does not exist, 409 for a
   * service another record links to, 422 for `linked` without a service or another decision with one.
   */
  decide(
    actor: Actor,
    srpId: string,
    decision: LinkDecision,
    serviceId?: string,
  ): Promise<LinkView>;
  /** Removes the decision, so the record is open again. 404 for an SRP id no run has seen; an open record stays open. */
  undo(actor: Actor, srpId: string): Promise<{ undone: boolean }>;
  listRecords(actor: Actor, query: RecordQuery): Promise<RecordPage>;
  /** The services no record links to (spec §4's reverse list), by name. */
  listUnlinkedServices(
    actor: Actor,
    query: UnlinkedQuery,
  ): Promise<{ totalCount: number; items: UnlinkedService[] }>;
  /** The stored runs, newest first. */
  listRuns(actor: Actor, query: PageQuery): Promise<{ totalCount: number; items: RunRow[] }>;
  /** The problems of one run, by kind (in the order of the report), then name. 404 for a run that is not stored. */
  listProblems(actor: Actor, runId: string, query: ProblemQuery): Promise<ProblemPage>;
}

export interface MatchingDeps {
  authz: Pick<AuthzService, 'require'>;
  services: CatalogueReads &
    Pick<ServicesPublic, 'existsAsSystem' | 'setIdentifier' | 'findByIdentifierAsSystem'>;
  organisations: Pick<OrganisationsPublic, 'findByIdsAsSystem'>;
  settings: () => Promise<Pick<SrpSettings, 'statusActions'>>;
  clock?: () => Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fieldProblem = (
  path: string,
  message: string,
  where: FieldProblem['in'] = 'body',
): FieldProblem => ({ in: where, path, message });

/** The Postgres error code of a unique violation, looking through wrapped causes. */
function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
    const err = e as { code?: string; cause?: unknown };
    if (err.code === '23505') return true;
    e = err.cause;
  }
  return false;
}

function auditActor(actor: Actor): AuditActor {
  if (actor.kind !== 'user') return { kind: 'anonymous' };
  return actor.via === 'token'
    ? { kind: 'token', userId: actor.userId, tokenId: actor.tokenId ?? null }
    : { kind: 'user', userId: actor.userId };
}

const refOf = (service: CatalogueService): ServiceRef => ({
  id: service.id,
  slug: service.slug,
  name: service.name,
  stage: service.stage,
});

type LinkRow = typeof link.$inferSelect;
const viewOf = (row: LinkRow): LinkView => ({
  srpId: row.srpId,
  decision: row.decision as LinkDecision,
  serviceId: row.serviceId,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt,
});

/** The kinds in the order of the report (spec §6); a kind the list does not know (an older run) last. */
const kindOrder = sql.raw(
  `coalesce(array_position(array[${PROBLEM_KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[], kind), ${PROBLEM_KINDS.length + 1})`,
);

export function createMatchingService(
  ctx: Pick<ModuleContext, 'db' | 'audit'>,
  deps: MatchingDeps,
): MatchingService {
  const { db } = ctx;
  const clock = deps.clock ?? (() => new Date());
  const admin = (actor: Actor) => deps.authz.require(actor, PERMISSION_ADMIN);

  /**
   * Moves or removes the record's SRP id when its service changes from `before` to `after`, inside the caller's transaction
   * (registry.services' writer joins it), as the admin who decided.
   */
  async function followService(
    actor: Actor,
    srpId: string,
    before: string | null,
    after: string | null,
  ) {
    if (before === null || before === after) return;
    const holder = await deps.services.findByIdentifierAsSystem(SRP_ID_SCHEME, srpId);
    const step = decisionStep(before, after, holder);
    if (step.remove !== undefined)
      await deps.services.setIdentifier(actor, step.remove, SRP_ID_SCHEME, null);
    if (step.set !== undefined)
      await deps.services.setIdentifier(actor, step.set, SRP_ID_SCHEME, srpId);
  }

  async function recordMustExist(srpId: string) {
    const [row] = SRP_ID_PATTERN.test(srpId)
      ? await db.select({ srpId: record.srpId }).from(record).where(eq(record.srpId, srpId))
      : [];
    if (!row) throw new NotFound('No run has seen an SRP record with this id.');
  }

  function checkInput(decision: LinkDecision, serviceId: string | undefined) {
    if (!LINK_DECISIONS.includes(decision))
      throw new Invalid('The request is not valid.', [
        fieldProblem('decision', `must be one of ${LINK_DECISIONS.join(', ')}`),
      ]);
    if (decision === 'linked' && serviceId === undefined)
      throw new Invalid('The request is not valid.', [
        fieldProblem('serviceId', 'is required to link a record'),
      ]);
    if (decision !== 'linked' && serviceId !== undefined)
      throw new Invalid('The request is not valid.', [
        fieldProblem('serviceId', `is only given to link a record, not for "${decision}"`),
      ]);
    if (serviceId !== undefined && !UUID.test(serviceId))
      throw new Invalid('The request is not valid.', [
        fieldProblem('serviceId', 'must be the id of a service'),
      ]);
  }

  return {
    async decide(actor, srpId, decision, rawServiceId) {
      await admin(actor);
      if (actor.kind !== 'user') throw new Error('unreachable: an admin is a user');
      checkInput(decision, rawServiceId);
      await recordMustExist(srpId);
      const serviceId = rawServiceId?.toLowerCase() ?? null;
      if (serviceId !== null && !(await deps.services.existsAsSystem(serviceId)))
        throw new NotFound('No service has this id.');

      const linkedElsewhere = (other: string | undefined) =>
        new Conflict(
          `This service is linked to another SRP record${other ? ` (${other})` : ''}. Undo that link first.`,
        );
      try {
        return await db.tx(async (tx) => {
          const [current] = await tx.select().from(link).where(eq(link.srpId, srpId)).for('update');
          if (current && current.decision === decision && current.serviceId === serviceId)
            return viewOf(current);
          // `new` again: the record keeps the service the sync may have created for it (a second one would be a duplicate).
          if (current?.decision === 'new' && decision === 'new') return viewOf(current);
          if (serviceId !== null) {
            const [other] = await tx
              .select({ srpId: link.srpId })
              .from(link)
              .where(eq(link.serviceId, serviceId));
            if (other && other.srpId !== srpId) throw linkedElsewhere(other.srpId);
          }
          const values = {
            srpId,
            decision,
            serviceId,
            decidedBy: actor.userId,
            decidedAt: clock(),
          };
          const [stored] = await tx
            .insert(link)
            .values(values)
            .onConflictDoUpdate({
              target: link.srpId,
              set: {
                decision: values.decision,
                serviceId: values.serviceId,
                decidedBy: values.decidedBy,
                decidedAt: values.decidedAt,
              },
            })
            .returning();
          await followService(
            actor,
            srpId,
            current ? linkedServiceOf(viewOf(current)) : null,
            linkedServiceOf(viewOf(stored!)),
          );
          await ctx.audit({
            action: AUDIT_DECIDED,
            outcome: 'ok',
            actor: auditActor(actor),
            subject: { type: AUDIT_SUBJECT, id: srpId },
            payload: {
              decision,
              serviceId,
              previous: current
                ? { decision: current.decision, serviceId: current.serviceId }
                : null,
            },
          });
          return viewOf(stored!);
        });
      } catch (error) {
        // Two links of one service at once: the second meets the unique key.
        if (isUniqueViolation(error)) throw linkedElsewhere(undefined);
        throw error;
      }
    },

    async undo(actor, srpId) {
      await admin(actor);
      await recordMustExist(srpId);
      return db.tx(async (tx) => {
        const [removed] = await tx.delete(link).where(eq(link.srpId, srpId)).returning();
        if (!removed) return { undone: false };
        await followService(actor, srpId, linkedServiceOf(viewOf(removed)), null);
        await ctx.audit({
          action: AUDIT_UNDONE,
          outcome: 'ok',
          actor: auditActor(actor),
          subject: { type: AUDIT_SUBJECT, id: srpId },
          payload: { previous: { decision: removed.decision, serviceId: removed.serviceId } },
        });
        return { undone: true };
      });
    },

    async listRecords(actor, query) {
      await admin(actor);
      const where: SQL[] = [];
      if (query.state === 'open') where.push(isNull(link.srpId));
      if (query.state === 'decided') where.push(isNotNull(link.srpId));
      if (query.status !== undefined) where.push(eq(record.status, query.status));
      if (query.decision !== undefined) where.push(eq(link.decision, query.decision));
      const filter = where.length > 0 ? and(...where) : undefined;

      const [total] = await db
        .select({ n: count() })
        .from(record)
        .leftJoin(link, eq(link.srpId, record.srpId))
        .where(filter);
      const rows = await db
        .select({ record, link })
        .from(record)
        .leftJoin(link, eq(link.srpId, record.srpId))
        .where(filter)
        .orderBy(sql`lower(${record.serviceName})`, asc(record.srpId))
        .limit(query.pageSize)
        .offset(query.page * query.pageSize);
      const statuses = await db
        .select({
          status: record.status,
          records: count(),
          open: sql<number>`count(*) filter (where ${link.srpId} is null)`.mapWith(Number),
        })
        .from(record)
        .leftJoin(link, eq(link.srpId, record.srpId))
        .groupBy(record.status)
        .orderBy(asc(record.status));

      const { statusActions } = await deps.settings();
      // The services, and which of them a record links to, only when the page needs them.
      const all = rows.length > 0 ? await readAllServices(deps.services) : [];
      const byId = new Map(all.map((service) => [service.id, service]));
      const linkedIds = new Set(
        rows.length > 0
          ? (
              await db.select({ id: link.serviceId }).from(link).where(isNotNull(link.serviceId))
            ).map((row) => row.id)
          : [],
      );
      const free = all.filter((service) => !linkedIds.has(service.id));

      const items = rows.map(({ record: row, link: decided }): RecordRow => {
        const base = {
          srpId: row.srpId,
          serviceName: row.serviceName,
          status: row.status,
          action: statusAction(statusActions, row.status) ?? null,
          srpUpdatedAt: row.srpUpdatedAt,
          lastSeenRun: row.lastSeenRun,
        };
        if (decided) {
          const service = decided.serviceId ? byId.get(decided.serviceId) : undefined;
          return {
            ...base,
            link: { ...viewOf(decided), service: service ? refOf(service) : null },
            match: null,
            suggestions: [],
          };
        }
        const found = suggest(row.serviceName, free);
        return {
          ...base,
          link: null,
          match: classify(found[0]?.score),
          suggestions: found.map(({ candidate, score }) => ({
            ...refOf(candidate),
            score: Math.round(score * 100) / 100,
          })),
        };
      });
      return { totalCount: total?.n ?? 0, items, statuses };
    },

    async listUnlinkedServices(actor, query) {
      await admin(actor);
      const linked = new Set(
        (await db.select({ id: link.serviceId }).from(link).where(isNotNull(link.serviceId))).map(
          (row) => row.id,
        ),
      );
      const wanted = query.q === undefined ? '' : normaliseName(query.q);
      const keyed = (await readAllServices(deps.services))
        .filter((service) => !linked.has(service.id))
        .map((service) => ({ service, key: normaliseName(service.name) }))
        .filter((row) => row.key.includes(wanted));
      keyed.sort(
        (a, b) =>
          a.key.localeCompare(b.key) ||
          a.service.name.localeCompare(b.service.name) ||
          a.service.id.localeCompare(b.service.id),
      );
      const page = keyed
        .slice(query.page * query.pageSize, (query.page + 1) * query.pageSize)
        .map((row) => row.service);
      const providers = new Map(
        (
          await deps.organisations.findByIdsAsSystem([
            ...new Set(page.map((service) => service.providerId)),
          ])
        ).map((org) => [org.id, org.name]),
      );
      return {
        totalCount: keyed.length,
        items: page.map((service) => ({
          ...refOf(service),
          provider: providers.has(service.providerId)
            ? { id: service.providerId, name: providers.get(service.providerId)! }
            : null,
        })),
      };
    },

    async listRuns(actor, query) {
      await admin(actor);
      const [total] = await db.select({ n: count() }).from(run);
      const rows = await db
        .select()
        .from(run)
        .orderBy(desc(run.startedAt), desc(run.id))
        .limit(query.pageSize)
        .offset(query.page * query.pageSize);
      return { totalCount: total?.n ?? 0, items: rows.map(runOf) };
    },

    async listProblems(actor, runId, query) {
      await admin(actor);
      const [found] = UUID.test(runId)
        ? await db.select().from(run).where(eq(run.id, runId.toLowerCase()))
        : [];
      if (!found) throw new NotFound('No run with this id is stored.');
      const ofRun = eq(problem.runId, found.id);
      const filter = query.kind === undefined ? ofRun : and(ofRun, eq(problem.kind, query.kind));
      const [total] = await db.select({ n: count() }).from(problem).where(filter);
      const rows = await db
        .select({
          id: problem.id,
          srpId: problem.srpId,
          serviceName: problem.serviceName,
          kind: problem.kind,
          detail: problem.detail,
          action: problem.action,
        })
        .from(problem)
        .where(filter)
        .orderBy(
          kindOrder,
          sql`lower(${problem.serviceName}) nulls first`,
          asc(problem.srpId),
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
      return { run: runOf(found), totalCount: total?.n ?? 0, items: rows, kinds };
    },
  };
}

function runOf(row: typeof run.$inferSelect): RunRow {
  return {
    id: row.id,
    mode: row.mode as RunRow['mode'],
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
    seen: row.seen,
    created: row.created,
    updated: row.updated,
    kept: row.kept,
    terminated: row.terminated,
    problems: row.problems,
  };
}
