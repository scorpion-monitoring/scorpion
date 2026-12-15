// The KPIs of a service: its main KPI set, its additional sets (ADR-0063) and the extra indicators it opted into (Decision 6
// of the M9 plan). The link
// lives in this module's own tables with the service id as a plain column; whether the service exists is asked of
// `registry.services/public`. A change replaces the sets and the extras in one transaction with its event in the
// outbox. The same writer serves the route and the create wizard (the field type's `store`), so there is one
// place that decides what an extra is.
import { Conflict, Invalid, NotFound, type Actor, type FieldProblem } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { DbTx, Db, ModuleContext } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  indicator,
  kpiSet,
  kpiSetIndicator,
  serviceAdditionalSet,
  serviceExtraIndicator,
  serviceSet,
} from '../db/schema.ts';
import {
  effectiveSet,
  type EffectiveIndicator,
  type EffectiveRow,
  type MainState,
  type SetOfService,
} from './effective.ts';
import { appendHistory } from './history.ts';
import {
  confirmMainSchema,
  parseInput,
  requireId,
  serviceKpisSchema,
  type ConfirmMainInput,
  type ServiceKpisInput,
} from './input.ts';
import { iriFor } from './iri.ts';
import {
  PERMISSION_SERVICE_KPIS_EDIT,
  PERMISSION_SET_READ,
  RESOURCE_SERVICE,
} from './permissions.ts';
import { actorId, iriBaseOf } from './shared.ts';

export interface ServiceKpisView {
  serviceId: string;
  /** The main KPI set. */
  set: (SetOfService & { iri: string }) | null;
  /** Whether the main set is confirmed or only proposed; `null` without one. */
  main: MainState;
  /** The sets beyond the main one, by name. */
  additionalSets: (SetOfService & { iri: string })[];
  /** The effective set (the rows of the sets with the strongest necessity, then the extras as `optional`), in a stable order. */
  rows: EffectiveRow<EffectiveIndicator>[];
  /** The indicators the service chose beyond its sets, as stored. */
  extras: EffectiveIndicator[];
  /** Whether the caller may change them (managers and Admin): the answer to the question the page would otherwise guess. */
  canEdit: boolean;
}

export interface ServiceKpisService {
  /** The sets, the extras and the effective list of one service. `NotFound` for a service that does not exist. */
  get(actor: Actor, serviceId: string): Promise<ServiceKpisView>;
  /**
   * Replaces the service's main set, additional sets and extras in one transaction. An unknown set or indicator is 422
   * naming the path, never a 500; an extra that a set contains is dropped; an extra that is left out is removed;
   * `additionalSetIds` left out keeps the ones the service has. A different main set is confirmed by the caller, unless
   * `mainProposed` says that it is only proposed: an option for callers inside the process, which no route passes.
   * Needs `kpi.framework.service.kpis.edit` on the service (Admin, or an approved manager of its provider).
   */
  set(
    actor: Actor,
    serviceId: string,
    input: ServiceKpisInput,
    options?: WriteOptions,
  ): Promise<ServiceKpisView>;
  /**
   * Confirms the main set, or makes one of the additional sets the confirmed main set (the two change places, so the KPIs
   * stay the same and only the headline moves). A set the service does not have is 422 naming `setId`. The same permission.
   */
  confirmMain(actor: Actor, serviceId: string, input: ConfirmMainInput): Promise<ServiceKpisView>;
}

export interface ServiceKpisDeps {
  authz: Pick<AuthzService, 'require' | 'can'>;
  services: Pick<ServicesPublic, 'existsAsSystem'>;
}

export interface WriteOptions {
  /** The main set is a proposal, not a person's choice. Only callers inside the process can say so (ADR-0063 decision 4). */
  mainProposed?: boolean;
}

/** What the writer needs to know about the caller of the create wizard: who, never what they may do. */
export interface KpisWriter {
  /** Validates `input` against the tables, as the route does. 422 for an unknown set or indicator. */
  check(input: ServiceKpisInput): Promise<void>;
  /** Writes inside the transaction of the caller and emits the event there. Returns what changed. */
  write(
    tx: DbTx,
    serviceId: string,
    input: ServiceKpisInput,
    by: string | null,
    options?: WriteOptions,
  ): Promise<string[]>;
  /**
   * Makes one of the service's current sets its confirmed main set, inside the transaction of the caller; an additional one
   * changes places with the main one. 422 for any other set. Always emits the event: it is the audit of a confirmation.
   */
  confirmMain(tx: DbTx, serviceId: string, setId: string, by: string | null): Promise<string[]>;
}

/** The links of a service as they are stored. */
interface Links {
  setId: string | null;
  /** Whether the main set is only proposed; false without one. */
  proposed: boolean;
  additionalSetIds: string[];
  extras: string[];
}

const NEEDS_MAIN: FieldProblem = {
  in: 'body',
  path: 'additionalSetIds',
  message: 'A service without a main KPI set cannot have additional sets.',
};

export function createKpisWriter(ctx: ModuleContext): KpisWriter {
  const db: Db = ctx.db;

  /** The links of a service, read under the lock of the writer. */
  async function linksOf(tx: DbTx, serviceId: string): Promise<Links> {
    const [main] = await tx.select().from(serviceSet).where(eq(serviceSet.serviceId, serviceId));
    const additional = await tx
      .select({ id: serviceAdditionalSet.setId })
      .from(serviceAdditionalSet)
      .where(eq(serviceAdditionalSet.serviceId, serviceId));
    const extras = await tx
      .select({ id: serviceExtraIndicator.indicatorId })
      .from(serviceExtraIndicator)
      .where(eq(serviceExtraIndicator.serviceId, serviceId));
    return {
      setId: main?.setId ?? null,
      proposed: main !== undefined && main.mainConfirmedAt === null,
      additionalSetIds: additional.map((row) => row.id),
      extras: extras.map((row) => row.id),
    };
  }

  /** The extras that none of the sets contains: an indicator in a set is not an extra, whoever the caller is. */
  async function withoutHeld(
    tx: DbTx,
    setIds: readonly string[],
    extras: readonly string[],
  ): Promise<string[]> {
    if (setIds.length === 0 || extras.length === 0) return [...extras];
    const held = new Set(
      (
        await tx
          .select({ id: kpiSetIndicator.indicatorId })
          .from(kpiSetIndicator)
          .where(inArray(kpiSetIndicator.setId, [...setIds]))
      ).map((row) => row.id),
    );
    return extras.filter((id) => !held.has(id));
  }

  /** Replaces the additional sets by `wanted`; by the service and the set, nothing wider. Says whether that changed any. */
  async function replaceAdditional(
    tx: DbTx,
    serviceId: string,
    had: readonly string[],
    wanted: readonly string[],
  ): Promise<boolean> {
    const gone = had.filter((id) => !wanted.includes(id));
    const added = wanted.filter((id) => !had.includes(id));
    if (gone.length > 0)
      await tx
        .delete(serviceAdditionalSet)
        .where(
          and(
            eq(serviceAdditionalSet.serviceId, serviceId),
            inArray(serviceAdditionalSet.setId, gone),
          ),
        );
    if (added.length > 0)
      await tx.insert(serviceAdditionalSet).values(added.map((setId) => ({ serviceId, setId })));
    return gone.length > 0 || added.length > 0;
  }

  /** Writes the main set with its state. `updated_by` is who last changed either, so an upgrade can tell who chose it. */
  async function writeMain(
    tx: DbTx,
    serviceId: string,
    setId: string,
    proposed: boolean,
    by: string | null,
  ): Promise<void> {
    const now = new Date();
    const values = {
      setId,
      updatedAt: now,
      updatedBy: by,
      mainConfirmedAt: proposed ? null : now,
      mainConfirmedBy: proposed ? null : by,
    };
    await tx
      .insert(serviceSet)
      .values({ serviceId, ...values })
      .onConflictDoUpdate({ target: serviceSet.serviceId, set: values });
  }

  /**
   * The history row and the event of a change, in its transaction: a rolled-back change leaves neither (ADR-0041 Decision 3).
   * A change of the main set's state alone is no change of the KPIs, so it is in the event (the audit) and not in the history.
   */
  async function record(
    tx: DbTx,
    serviceId: string,
    state: Pick<Links, 'setId' | 'additionalSetIds' | 'extras'>,
    fields: string[],
    by: string | null,
  ): Promise<string[]> {
    if (fields.some((field) => field !== 'main')) await appendHistory(tx, serviceId, state, by);
    if (fields.length > 0)
      await ctx.events.emit('kpi.serviceSet.changed@1', {
        serviceId,
        setId: state.setId,
        fields,
        actorId: by,
      });
    return fields;
  }

  return {
    async check(input) {
      const problems: FieldProblem[] = [];
      const additional = input.additionalSetIds ?? [];
      const asked = [...(input.setId ? [input.setId] : []), ...additional];
      if (asked.length > 0) {
        const known = new Set(
          (await db.select({ id: kpiSet.id }).from(kpiSet).where(inArray(kpiSet.id, asked))).map(
            (row) => row.id,
          ),
        );
        if (input.setId && !known.has(input.setId))
          problems.push({ in: 'body', path: 'setId', message: 'There is no such KPI set.' });
        additional.forEach((id, index) => {
          if (!known.has(id))
            problems.push({
              in: 'body',
              path: `additionalSetIds[${index}]`,
              message: 'There is no such KPI set.',
            });
        });
      }
      if (input.setId === null && additional.length > 0) problems.push(NEEDS_MAIN);
      if (input.extras.length > 0) {
        const known = new Set(
          (
            await db
              .select({ id: indicator.id })
              .from(indicator)
              .where(inArray(indicator.id, input.extras))
          ).map((row) => row.id),
        );
        input.extras.forEach((id, index) => {
          if (!known.has(id))
            problems.push({
              in: 'body',
              path: `extras[${index}]`,
              message: 'There is no such indicator.',
            });
        });
      }
      if (problems.length > 0) throw new Invalid('The request is not valid.', problems);
    },

    async write(tx, serviceId, input, by, options = {}) {
      // Writers of one service wait for each other, so two changes never interleave their tables.
      await tx.execute(sqlLock(serviceId));
      const before = await linksOf(tx, serviceId);
      const { setId } = input;
      // Left out, the additional sets stay; the main set is never one of them.
      const additional = [...new Set(input.additionalSetIds ?? before.additionalSetIds)].filter(
        (id) => id !== setId,
      );
      // Also when the sets to keep are the stored ones: removing the main set must not drop them unsaid.
      if (setId === null && additional.length > 0)
        throw new Invalid('The request is not valid.', [NEEDS_MAIN]);
      const extras = await withoutHeld(
        tx,
        [...(setId === null ? [] : [setId]), ...additional],
        input.extras,
      );

      // A different main set is the caller's choice and so confirmed, unless the caller says it only proposes; the same one
      // keeps its state, unless the caller proposes it again.
      const changed = setId !== before.setId;
      const proposed =
        setId !== null && (options.mainProposed === true || (!changed && before.proposed));
      const fields: string[] = [];
      if (setId === null) {
        if (changed) await tx.delete(serviceSet).where(eq(serviceSet.serviceId, serviceId));
      } else if (changed || proposed !== before.proposed)
        await writeMain(tx, serviceId, setId, proposed, by);
      if (changed) fields.push('set');

      if (await replaceAdditional(tx, serviceId, before.additionalSetIds, additional))
        fields.push('additionalSets');

      const gone = before.extras.filter((id) => !extras.includes(id));
      const added = extras.filter((id) => !before.extras.includes(id));
      // By the service and the indicator, nothing wider: one service's extras never touch another's.
      if (gone.length > 0)
        await tx
          .delete(serviceExtraIndicator)
          .where(
            and(
              eq(serviceExtraIndicator.serviceId, serviceId),
              inArray(serviceExtraIndicator.indicatorId, gone),
            ),
          );
      if (added.length > 0)
        await tx
          .insert(serviceExtraIndicator)
          .values(added.map((indicatorId) => ({ serviceId, indicatorId })));
      if (gone.length > 0 || added.length > 0) fields.push('extras');
      // `main` only when the state moved between proposed and confirmed: a person's change of the set is `set`, as ever.
      if (proposed !== before.proposed) fields.push('main');

      return record(tx, serviceId, { setId, additionalSetIds: additional, extras }, fields, by);
    },

    async confirmMain(tx, serviceId, setId, by) {
      await tx.execute(sqlLock(serviceId));
      const before = await linksOf(tx, serviceId);
      const swap = setId !== before.setId;
      if (swap && !before.additionalSetIds.includes(setId))
        throw new Invalid('The request is not valid.', [
          { in: 'body', path: 'setId', message: 'This is not one of the KPI sets of the service.' },
        ]);
      const additional = swap
        ? before.additionalSetIds.map((id) => (id === setId ? before.setId! : id))
        : before.additionalSetIds;
      if (swap) await replaceAdditional(tx, serviceId, before.additionalSetIds, additional);
      await writeMain(tx, serviceId, setId, false, by);
      // The union is the same, so the stored extras stay; the history names them without the ones a set contains, as always.
      const extras = swap
        ? await withoutHeld(tx, [setId, ...additional], before.extras)
        : before.extras;
      return record(
        tx,
        serviceId,
        { setId, additionalSetIds: additional, extras },
        swap ? ['set', 'additionalSets', 'main'] : ['main'],
        by,
      );
    },
  };
}

function sqlLock(serviceId: string) {
  return sql`select pg_advisory_xact_lock(hashtextextended(${`kpif:${serviceId}`}, 0))`;
}

export function createServiceKpisService(
  ctx: ModuleContext,
  deps: ServiceKpisDeps,
  writer: KpisWriter,
): ServiceKpisService {
  const db: Db = ctx.db;
  const iriBase = iriBaseOf(ctx);

  async function requireService(serviceId: string): Promise<void> {
    requireId(serviceId, 'id');
    if (!(await deps.services.existsAsSystem(serviceId)))
      throw new NotFound('There is no such service.');
  }

  async function view(actor: Actor, serviceId: string): Promise<ServiceKpisView> {
    const [current, base, canEdit] = await Promise.all([
      effectiveSet(db, serviceId),
      iriBase(),
      deps.authz.can(actor, PERMISSION_SERVICE_KPIS_EDIT, {
        type: RESOURCE_SERVICE,
        id: serviceId,
      }),
    ]);
    const named = (set: SetOfService) => ({ ...set, iri: iriFor('set', set.slug, base) });
    return {
      serviceId,
      set: current.set && named(current.set),
      main: current.main,
      additionalSets: current.additionalSets.map(named),
      rows: current.rows,
      extras: current.extras,
      canEdit,
    };
  }

  /**
   * The authorization of both writes: their routes carry the plain read permission (ADR-0034). The service first (404
   * reveals nothing, a service is readable by everybody), then the access; the caller judges its input after this.
   */
  async function requireEdit(actor: Actor, serviceId: string): Promise<void> {
    await deps.authz.require(actor, PERMISSION_SET_READ);
    await requireService(serviceId);
    await deps.authz.require(actor, PERMISSION_SERVICE_KPIS_EDIT, {
      type: RESOURCE_SERVICE,
      id: serviceId,
    });
  }

  return {
    async get(actor, serviceId) {
      await deps.authz.require(actor, PERMISSION_SET_READ);
      await requireService(serviceId);
      return view(actor, serviceId);
    },

    async set(actor, serviceId, input, options) {
      await requireEdit(actor, serviceId);
      const body = parseInput(serviceKpisSchema, input);
      await writer.check(body);
      try {
        await db.tx((tx) => writer.write(tx, serviceId, body, actorId(actor), options));
      } catch (error) {
        // A set or an indicator deleted between the check and the write: the key refuses, nothing is kept.
        if ((error as { cause?: { code?: string } }).cause?.code === '23503')
          throw new Conflict('The set or an indicator was deleted meanwhile; try again.');
        throw error;
      }
      return view(actor, serviceId);
    },

    async confirmMain(actor, serviceId, input) {
      await requireEdit(actor, serviceId);
      const { setId } = parseInput(confirmMainSchema, input);
      await db.tx((tx) => writer.confirmMain(tx, serviceId, setId, actorId(actor)));
      return view(actor, serviceId);
    },
  };
}
