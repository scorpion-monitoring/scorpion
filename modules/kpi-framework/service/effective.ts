// The effective KPI set of a service (plan §7 item 2; several sets: ADR-0063): the union of the rows of its KPI sets, each
// indicator with the strongest necessity a set gives it, plus the extra indicators it opted into that no set contains, each
// with the necessity `optional`. An indicator in a set cannot be an extra; the sets' rows are never removed or changed by an
// extra; the order is stable (set rows first, then the extras, each by name without case, then name, then id).
//
// `mergeEffective` is the rule, pure and without a database, so the browser draws the same list the server
// answers with (the wizard shows it before the service exists). `effectiveOf` is the one query function that
// reads the rows of the sets and applies it.
import type { Db } from '@scorpion/kernel';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  indicator,
  kpiSet,
  kpiSetIndicator,
  serviceAdditionalSet,
  serviceExtraIndicator,
  serviceSet,
} from '../db/schema.ts';
import {
  compareIndicators,
  compareSets,
  mergeEffective,
  type EffectiveRow,
  type NamedIndicator,
} from './merge.ts';

export {
  compareIndicators,
  EXTRA_NECESSITY,
  mergeEffective,
  type EffectiveRow,
  type NamedIndicator,
} from './merge.ts';

/** What a row of the effective set tells about its indicator (never a value: those are M10's). */
export interface EffectiveIndicator extends NamedIndicator {
  slug: string;
  valueType: string;
  unit: string | null;
  thematic: string;
  qualitative: boolean;
}

/** A KPI set as the KPIs of a service name it. */
export interface SetOfService {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  rimoCategory: string | null;
}

/** The effective list of a state, now or in a past month. */
export interface EffectiveList {
  /** The main KPI set, or `null` when there is none. */
  set: SetOfService | null;
  /** The sets beyond the main one, by name without case, then name, then id. */
  additionalSets: SetOfService[];
  /** The stored extras, in order, including any that a set contains (a set changed under them). */
  extras: EffectiveIndicator[];
  rows: EffectiveRow<EffectiveIndicator>[];
}

/** Whether a person confirmed the main set or something only proposed it; `null` without a main set. */
export type MainState = 'proposed' | 'confirmed' | null;

/** The effective KPI set of a service now: the list, and the state of its main set (which the history does not keep). */
export interface EffectiveSet extends EffectiveList {
  main: MainState;
}

const columns = {
  indicatorId: indicator.id,
  slug: indicator.slug,
  name: indicator.name,
  valueType: indicator.valueType,
  unit: indicator.unit,
  thematic: indicator.thematic,
  qualitative: indicator.qualitative,
};

/**
 * The effective list of a given state: the main KPI set (or none), the additional sets and the stored extras. The one place
 * that reads the rows of the sets and applies `mergeEffective`, for the state a service has now (`effectiveSet`) and for one
 * it had in a past month (`kpisInPeriod`). An id that no longer exists (a set or an extra that was deleted) contributes nothing.
 */
export async function effectiveOf(
  db: Pick<Db, 'select'>,
  state: {
    setId: string | null;
    additionalSetIds: readonly string[];
    extraIds: readonly string[];
  },
): Promise<EffectiveList> {
  const setIds = [...(state.setId === null ? [] : [state.setId]), ...state.additionalSetIds];
  const [sets, setRows, extras] = await Promise.all([
    setIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: kpiSet.id,
            slug: kpiSet.slug,
            name: kpiSet.name,
            description: kpiSet.description,
            rimoCategory: kpiSet.rimoCategory,
          })
          .from(kpiSet)
          .where(inArray(kpiSet.id, setIds)),
    setIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            setId: kpiSetIndicator.setId,
            row: { ...columns, necessity: kpiSetIndicator.necessity },
          })
          .from(kpiSetIndicator)
          .innerJoin(indicator, eq(indicator.id, kpiSetIndicator.indicatorId))
          .where(inArray(kpiSetIndicator.setId, setIds)),
    state.extraIds.length === 0
      ? Promise.resolve([])
      : db
          .select(columns)
          .from(indicator)
          .where(inArray(indicator.id, [...state.extraIds]))
          .orderBy(sql`lower(${indicator.name})`, indicator.name, indicator.id),
  ]);
  const withRows = (set: SetOfService) => ({
    setId: set.id,
    setName: set.name,
    rows: setRows.filter((entry) => entry.setId === set.id).map((entry) => entry.row),
  });
  const main = sets.find((set) => set.id === state.setId) ?? null;
  const additionalSets = sets
    .filter((set) => set.id !== state.setId)
    .sort((a, b) =>
      compareSets({ setId: a.id, setName: a.name }, { setId: b.id, setName: b.name }),
    );
  return {
    set: main,
    additionalSets,
    extras: [...extras].sort(compareIndicators),
    rows: mergeEffective(
      { main: main && withRows(main), additional: additionalSets.map(withRows) },
      extras,
    ),
  };
}

/** The effective KPI set of one service: its links, then `effectiveOf`. Any caller (route, job, export) uses this. */
export async function effectiveSet(
  db: Pick<Db, 'select'>,
  serviceId: string,
): Promise<EffectiveSet> {
  const [links, extras] = await Promise.all([
    // One statement for both kinds of link, so a swap of the main set between two reads cannot hide a set. Without a main
    // set there are no additional ones.
    db
      .select({
        setId: serviceSet.setId,
        confirmedAt: serviceSet.mainConfirmedAt,
        additionalSetId: serviceAdditionalSet.setId,
      })
      .from(serviceSet)
      .leftJoin(serviceAdditionalSet, eq(serviceAdditionalSet.serviceId, serviceSet.serviceId))
      .where(eq(serviceSet.serviceId, serviceId)),
    db
      .select({ id: serviceExtraIndicator.indicatorId })
      .from(serviceExtraIndicator)
      .where(eq(serviceExtraIndicator.serviceId, serviceId)),
  ]);
  const [main] = links;
  const list = await effectiveOf(db, {
    setId: main?.setId ?? null,
    additionalSetIds: links.flatMap((link) => link.additionalSetId ?? []),
    extraIds: extras.map((row) => row.id),
  });
  return { ...list, main: main ? (main.confirmedAt ? 'confirmed' : 'proposed') : null };
}
