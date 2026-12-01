// The opt-in of a service's provider to citation retrieval (ADR-0056, "Amended: the provider opts in"). Once an administrator has
// turned lookups on, the refresh asks a citation source only for the DOIs of services whose provider allowed it, and writes the
// Bibliographic KPIs only for those; "check now" is a 409 for the others. Every service starts opted out. The one way to change
// `biblio_service_retrieval`; the route goes through it.
//
// Changing it needs the scoped `bibliometrics.retrieval.manage` on the service: Admin, or an approved manager of its provider (the
// policy). Reading it needs the plain read, as the publications do. The publications, their metadata lookup at doi.org and the
// counts already stored stay as they are either way.
import { Invalid, NotFound, type Actor } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { Db, ModuleContext } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { and, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import { kpiMonth, serviceRetrieval } from '../db/schema.ts';
import { PERMISSION_READ, PERMISSION_RETRIEVAL, RESOURCE_SERVICE } from './permissions.ts';
import type { BibliometricsSettings } from '../settings-schema.ts';
import { kpiPeriodOf } from './kpi-write.ts';
import { auditActor } from './publications.ts';

export const RETRIEVAL_OPTED_IN_AUDIT = 'bibliometrics.retrieval.opted-in';
export const RETRIEVAL_OPTED_OUT_AUDIT = 'bibliometrics.retrieval.opted-out';

/** Whether the provider of a service allows citation retrieval, and who changed it last. */
export interface RetrievalState {
  optedIn: boolean;
  /** `null` while nobody has changed it (the service has never opted in). */
  changedAt: Date | null;
  changedBy: string | null;
}

export interface RetrievalService {
  /** The state of a service, and whether the caller may change it. Needs the plain read; 404 for an unknown service. */
  get(actor: Actor, serviceId: string): Promise<RetrievalState & { canChange: boolean }>;
  /**
   * Opts the service in or out. Needs `bibliometrics.retrieval.manage` on the service; 404 for an unknown service. Writes the row
   * and its audit entry in one transaction; setting the state it has already changes nothing and writes no entry.
   */
  set(actor: Actor, serviceId: string, optedIn: boolean): Promise<RetrievalState>;
  /** Trusted: whether the service is opted in (no permission check; the caller has checked one). */
  isOptedInAsSystem(serviceId: string): Promise<boolean>;
}

export interface RetrievalDeps {
  authz: Pick<AuthzService, 'require' | 'can'>;
  services: Pick<ServicesPublic, 'existsAsSystem'>;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The services whose provider opted in, as a subquery the refresh filters on (`service_id in (...)`). */
export const optedInServices = sql`(select ${serviceRetrieval.serviceId} from ${serviceRetrieval} where ${serviceRetrieval.optedIn})`;

export function createRetrievalService(
  ctx: Pick<ModuleContext, 'db' | 'audit'>,
  deps: RetrievalDeps,
): RetrievalService {
  const db: Db = ctx.db;

  async function serviceMustExist(serviceId: string): Promise<string> {
    if (!uuidPattern.test(serviceId))
      throw new Invalid('The request is not valid.', [
        { in: 'path', path: 'serviceId', message: 'must be the id of a service' },
      ]);
    const service = serviceId.toLowerCase();
    if (!(await deps.services.existsAsSystem(service)))
      throw new NotFound('There is no such service.');
    return service;
  }

  async function stateOf(service: string): Promise<RetrievalState> {
    const [row] = await db
      .select()
      .from(serviceRetrieval)
      .where(eq(serviceRetrieval.serviceId, service));
    return row
      ? { optedIn: row.optedIn, changedAt: row.changedAt, changedBy: row.changedBy }
      : { optedIn: false, changedAt: null, changedBy: null };
  }

  return {
    async get(actor, serviceId) {
      await deps.authz.require(actor, PERMISSION_READ);
      const service = await serviceMustExist(serviceId);
      return {
        ...(await stateOf(service)),
        canChange: await deps.authz.can(actor, PERMISSION_RETRIEVAL, {
          type: RESOURCE_SERVICE,
          id: service,
        }),
      };
    },

    async set(actor, serviceId, optedIn) {
      await deps.authz.require(actor, PERMISSION_RETRIEVAL, {
        type: RESOURCE_SERVICE,
        id: serviceId,
      });
      const service = await serviceMustExist(serviceId);
      const changedBy = actor.kind === 'user' ? actor.userId : null;
      return db.tx(async (tx) => {
        // One change per service at a time: the read, the write and the audit entry are one step.
        const [current] = await tx
          .select()
          .from(serviceRetrieval)
          .where(eq(serviceRetrieval.serviceId, service))
          .for('update');
        if ((current?.optedIn ?? false) === optedIn)
          return current
            ? { optedIn, changedAt: current.changedAt, changedBy: current.changedBy }
            : { optedIn, changedAt: null, changedBy: null };
        const [row] = await tx
          .insert(serviceRetrieval)
          .values({ serviceId: service, optedIn, changedBy, changedAt: sql`now()` })
          .onConflictDoUpdate({
            target: serviceRetrieval.serviceId,
            set: { optedIn, changedBy, changedAt: sql`now()` },
          })
          .returning();
        await ctx.audit({
          action: optedIn ? RETRIEVAL_OPTED_IN_AUDIT : RETRIEVAL_OPTED_OUT_AUDIT,
          outcome: 'ok',
          actor: auditActor(actor),
          subject: { type: 'bibliometrics.retrieval', id: service },
          payload: { serviceId: service },
        });
        return { optedIn: row!.optedIn, changedAt: row!.changedAt, changedBy: row!.changedBy };
      });
    },

    async isOptedInAsSystem(serviceId) {
      return (await stateOf(serviceId.toLowerCase())).optedIn;
    },
  };
}

/** The day of the month from which a month the catch-up runs (days 1 to 7) could not fill opens for a person. */
export const OPEN_FROM_DAY = 8;
/** The outcomes of a citations month that leave it without a value the refresh took. */
const MISSED_OUTCOMES = ['incomplete', 'not-countable', 'failed'] as const;

/**
 * The contribution to kpi.ingestion's registry `kpi.indicatorLock` (ADR-0056, "Amended: locked against manual submissions" and
 * "Amended: when the lookup fails"): for a service whose provider opted in, while lookups are on, the indicators of the two
 * Bibliographic KPI settings are filled in by the refresh, so no person may enter them by hand (the form shows them read-only, a file
 * or API value for them is a 422). One exception: a citations month the refresh tried and could not fill (a failed lookup, nothing
 * countable, a refused write) opens to a person once its catch-up is over, from the 8th of the next month; the next month's value
 * then counts what they enter. The publications indicator has no such month: its provider fixes it by giving dates. Opted out, or
 * with lookups off, both are open again.
 */
export function kpiLock(deps: {
  db: Db;
  retrieval: Pick<RetrievalService, 'isOptedInAsSystem'>;
  settings: () => Promise<Pick<BibliometricsSettings, 'enabled' | 'kpi'>>;
  clock: () => Date;
}) {
  return async (
    serviceId: string,
  ): Promise<{ indicatorId: string; open?: readonly string[] }[]> => {
    const settings = await deps.settings();
    const { citationsIndicatorId, publicationsIndicatorId } = settings.kpi;
    if (!settings.enabled || (!citationsIndicatorId && !publicationsIndicatorId)) return [];
    if (!uuidPattern.test(serviceId)) return [];
    const service = serviceId.toLowerCase();
    if (!(await deps.retrieval.isOptedInAsSystem(service))) return [];
    const locks: { indicatorId: string; open?: readonly string[] }[] = [];
    if (citationsIndicatorId) {
      const now = deps.clock();
      // The month that just ended is still being caught up until the 8th; every month before it is past its catch-up.
      const lastClosed = kpiPeriodOf(now);
      const rows = await deps.db
        .select({ period: kpiMonth.period })
        .from(kpiMonth)
        .where(
          and(
            eq(kpiMonth.serviceId, service),
            inArray(kpiMonth.outcome, [...MISSED_OUTCOMES]),
            now.getUTCDate() >= OPEN_FROM_DAY
              ? lte(kpiMonth.period, lastClosed)
              : lt(kpiMonth.period, lastClosed),
          ),
        );
      locks.push({ indicatorId: citationsIndicatorId, open: rows.map((row) => row.period) });
    }
    if (publicationsIndicatorId) locks.push({ indicatorId: publicationsIndicatorId });
    return locks;
  };
}
