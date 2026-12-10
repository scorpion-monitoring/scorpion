// The mappings page (plan §9 item 1, sprint 4): what the last run saw without a mapping, and the rule every save of the module's
// settings must keep.
//
// `unmapped` lists the host institute labels, service centers and SRP categories of the last run that stored what it saw (a dry
// run or a sync that read the SRP), each with how many of its records use it, against the settings **as they are now**: a row
// goes as soon as it is mapped, without another run. A mapping to an organisation that is gone or of the wrong type, or to a KPI
// set slug that names no set, counts as unmapped and says so. Next to the lists, the two settings that make every create fail or
// leave out every contact address when empty (`newServiceStage`, `contactType`), with the records of the last run they would hit.
//
// The page writes a mapping through core.settings' own `PUT /settings/denbi.srp` with the version it read (409 when another save
// came first); this module has no write route of its own. `mappingCheck` is the module's entry of `settings.check` (ADR-0057):
// on every save, from the page, the generic settings form or code, an institute row must name a provider and a service center
// row a consortium, else the save is refused with a 422 at that row. It asks only about the rows that changed.
import type { Actor, FieldProblem } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { ModuleContext } from '@scorpion/kernel';
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import { CONSORTIUM_TYPE, type OrganisationsPublic } from '@scorpion/registry-organisations/public';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { link, record, run } from '../db/schema.ts';
import type { SrpSettings } from '../settings-schema.ts';
import { setIdsBySlug } from './kpi-sets.ts';
import { PERMISSION_ADMIN } from './permissions.ts';
import { PROVIDER_TYPE, type SeenValues } from './run-store.ts';
import { statusAction } from './status.ts';

/** Why a row is listed: nothing maps it, or its mapping names something that does not exist or does not fit. */
export type MappingState = 'unmapped' | 'invalid';

export interface UnmappedView {
  /** The run the lists come from; `null` when no run stored what it saw yet. */
  run: { id: string; mode: 'dry' | 'sync'; finishedAt: Date } | null;
  institutes: { label: string; records: number; state: MappingState }[];
  serviceCenters: { id: string; shortName: string | null; records: number; state: MappingState }[];
  categories: { id: number; name: string; records: number; state: MappingState }[];
  /**
   * For each of the two settings: the records of the last run it would hit while it is empty (every create fails without a
   * stage; every contact address is left out without a contact type), or `null` when it is set or hits none.
   */
  warnings: { newServiceStage: number | null; contactType: number | null };
}

export interface MappingsService {
  /** What the last run saw without a mapping. Needs `denbi.srp.admin`. */
  unmapped(actor: Actor): Promise<UnmappedView>;
}

export interface MappingsDeps {
  authz: Pick<AuthzService, 'require'>;
  organisations: Pick<OrganisationsPublic, 'findByIdsAsSystem'>;
  kpis: { sets: Pick<KpiFrameworkPublic['sets'], 'list'> };
  settings: () => Promise<SrpSettings>;
}

/** The organisation type each mapping needs. */
const TYPES = { institutes: PROVIDER_TYPE, serviceCenters: CONSORTIUM_TYPE } as const;

export function createMappingsService(
  ctx: Pick<ModuleContext, 'db'>,
  deps: MappingsDeps,
): MappingsService {
  const { db } = ctx;
  return {
    async unmapped(actor) {
      await deps.authz.require(actor, PERMISSION_ADMIN);
      const settings = await deps.settings();
      // The newest run that read the SRP: one that failed stored nothing it saw.
      const [last] = await db
        .select({ id: run.id, mode: run.mode, finishedAt: run.finishedAt, summary: run.summary })
        .from(run)
        .where(and(isNull(run.error), sql`${run.summary} ? 'institutes'`))
        .orderBy(desc(run.startedAt), desc(run.id))
        .limit(1);
      if (!last)
        return {
          run: null,
          institutes: [],
          serviceCenters: [],
          categories: [],
          warnings: { newServiceStage: null, contactType: null },
        };
      const seen = last.summary as Partial<SeenValues>;

      const organisations = new Map(
        (
          await deps.organisations.findByIdsAsSystem([
            ...settings.institutes.map((row) => row.organisationId),
            ...settings.serviceCenters.map((row) => row.organisationId),
          ])
        ).map((org) => [org.id, org.type]),
      );
      const stateOf = (organisationId: string | undefined, type: string): MappingState | null =>
        organisationId === undefined
          ? 'unmapped'
          : organisations.get(organisationId) === type
            ? null
            : 'invalid';
      const institutes = new Map(settings.institutes.map((row) => [row.label, row.organisationId]));
      const centers = new Map(
        settings.serviceCenters.map((row) => [row.serviceCenterId, row.organisationId]),
      );
      const slugs = await setIdsBySlug(deps.kpis.sets, actor);
      const sets = new Map(settings.categorySets.map((row) => [row.categoryId, row.kpiSet]));
      const setState = (slug: string | undefined): MappingState | null =>
        slug === undefined ? 'unmapped' : slugs.has(slug.toLowerCase()) ? null : 'invalid';

      const listed = <T, R>(
        rows: readonly T[] | undefined,
        state: (row: T) => MappingState | null,
        out: (row: T, s: MappingState) => R,
      ) =>
        (rows ?? []).flatMap((row) => {
          const s = state(row);
          return s === null ? [] : [out(row, s)];
        });

      return {
        run: { id: last.id, mode: last.mode as 'dry' | 'sync', finishedAt: last.finishedAt },
        institutes: listed(
          seen.institutes,
          (row) => stateOf(institutes.get(row.label), TYPES.institutes),
          (row, state) => ({ label: row.label, records: row.records, state }),
        ),
        serviceCenters: listed(
          seen.serviceCenters,
          (row) => stateOf(centers.get(row.id), TYPES.serviceCenters),
          (row, state) => ({ id: row.id, shortName: row.shortName, records: row.records, state }),
        ),
        categories: listed(
          seen.categories,
          (row) => setState(sets.get(row.id)),
          (row, state) => ({ id: row.id, name: row.name, records: row.records, state }),
        ),
        warnings: await warnings(last.id, settings),
      };
    },
  };

  /** The records of the run that the sync would create, and those it would write (created or linked), in status `update`. */
  async function warnings(runId: string, settings: SrpSettings): Promise<UnmappedView['warnings']> {
    const rows = await db
      .select({
        status: record.status,
        decision: link.decision,
        withService: sql<boolean>`${link.serviceId} is not null`,
        records: count(),
      })
      .from(record)
      .leftJoin(link, eq(link.srpId, record.srpId))
      .where(eq(record.lastSeenRun, runId))
      .groupBy(record.status, link.decision, sql`${link.serviceId} is not null`);
    let creates = 0;
    let writes = 0;
    for (const row of rows) {
      if (statusAction(settings.statusActions, row.status) !== 'update') continue;
      const create =
        (row.decision === null && settings.autoCreate) ||
        (row.decision === 'new' && !row.withService);
      const linked = row.decision === 'linked' || (row.decision === 'new' && row.withService);
      if (create) creates += row.records;
      if (create || linked) writes += row.records;
    }
    return {
      newServiceStage: settings.newServiceStage === '' && creates > 0 ? creates : null,
      contactType: settings.contactType === '' && writes > 0 ? writes : null,
    };
  }
}

/** The rows of one mapping list as `[key, organisationId]`, whatever the stored value holds. */
function pairsOf(values: unknown, list: 'institutes' | 'serviceCenters'): [string, string][] {
  const rows = (values as Record<string, unknown> | null | undefined)?.[list];
  if (!Array.isArray(rows)) return [];
  const key = list === 'institutes' ? 'label' : 'serviceCenterId';
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return rows.map((row) => {
    const r = (row ?? {}) as Record<string, unknown>;
    return [text(r[key]), text(r.organisationId)];
  });
}

/**
 * The module's entry of `settings.check` (ADR-0057): an institute row must name a provider, a service center row a consortium.
 * Asks only about rows that are new or name another organisation than before, so an organisation deleted later never keeps an
 * administrator from saving the other settings (the run reports such a row as `mapping-invalid`).
 */
export function mappingCheck(organisations: () => Pick<OrganisationsPublic, 'findByIdsAsSystem'>) {
  return async (values: unknown, before: unknown): Promise<Omit<FieldProblem, 'in'>[]> => {
    const asked: { list: keyof typeof TYPES; index: number; organisationId: string }[] = [];
    for (const list of ['institutes', 'serviceCenters'] as const) {
      const had = new Set(pairsOf(before, list).map(([key, id]) => `${key}\n${id}`));
      pairsOf(values, list).forEach(([key, organisationId], index) => {
        if (!had.has(`${key}\n${organisationId}`)) asked.push({ list, index, organisationId });
      });
    }
    if (asked.length === 0) return [];
    const found = new Map(
      (await organisations().findByIdsAsSystem(asked.map((row) => row.organisationId))).map(
        (org) => [org.id, org.type],
      ),
    );
    return asked.flatMap(({ list, index, organisationId }) => {
      const type = found.get(organisationId);
      if (type === TYPES[list]) return [];
      return [
        {
          path: `${list}.${index}.organisationId`,
          message:
            type === undefined
              ? 'names no organisation'
              : list === 'institutes'
                ? 'is not a provider'
                : 'is not a consortium',
        },
      ];
    });
  };
}
