// The rule of the effective KPI set, pure: the browser draws the same list the server answers with (the wizard shows it
// before the service exists), so it lives apart from the queries of `effective.ts` and imports nothing but the order of the
// necessities, which is pure too.
import { strongerNecessity } from './necessity.ts';

export const EXTRA_NECESSITY = 'optional';

export interface NamedIndicator {
  indicatorId: string;
  name: string;
}

/** One KPI set of a service with its rows, as the rule needs it. */
export interface SetRows<T extends NamedIndicator & { necessity: string }> {
  setId: string;
  /** Orders the additional sets (and so decides a tie between them); never shown by the rule. */
  setName: string;
  rows: readonly T[];
}

/** A set that holds an indicator, and the necessity it has there. */
export interface SetNecessity {
  setId: string;
  necessity: string;
}

export type EffectiveRow<T extends NamedIndicator> = T & {
  /** The strongest necessity any of the service's sets gives the indicator; `optional` for an extra. */
  necessity: string;
  /** Where the row comes from: the KPI sets or the service's own choice. */
  source: 'set' | 'extra';
  /** The sets that hold the indicator, the main set first, then by name; empty for an extra. */
  sets: SetNecessity[];
};

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** By name without case, then name, then id: the order of every list of indicators in this module. */
export function compareIndicators(a: NamedIndicator, b: NamedIndicator): number {
  return (
    byText(a.name.toLowerCase(), b.name.toLowerCase()) ||
    byText(a.name, b.name) ||
    byText(a.indicatorId, b.indicatorId)
  );
}

/** The same order for the additional sets of a service: by name without case, then name, then id. */
export function compareSets(
  a: { setId: string; setName: string },
  b: { setId: string; setName: string },
): number {
  return (
    byText(a.setName.toLowerCase(), b.setName.toLowerCase()) ||
    byText(a.setName, b.setName) ||
    byText(a.setId, b.setId)
  );
}

/**
 * The rule (ADR-0063 decision 2): the union of the service's sets, then its extras.
 *
 * - An indicator in several sets is one row with the **strongest** necessity any of them gives it. On equal rank (terms an
 *   administrator added) the main set's term wins, then the term of the first additional set by name.
 * - A row of any set wins over an extra of the same indicator (the extra is dropped, not the row).
 * - An indicator or a set listed twice counts once, and the result does not depend on the order of the input.
 */
export function mergeEffective<
  S extends NamedIndicator & { necessity: string },
  E extends NamedIndicator,
>(
  sets: { main: SetRows<S> | null; additional: readonly SetRows<S>[] },
  extras: readonly E[],
): (EffectiveRow<S> | EffectiveRow<E>)[] {
  const inOrder = [
    ...(sets.main ? [sets.main] : []),
    ...[...sets.additional].sort(compareSets),
  ].filter((set, index, all) => all.findIndex((other) => other.setId === set.setId) === index);

  const fromSets = new Map<string, EffectiveRow<S>>();
  for (const { setId, rows } of inOrder)
    for (const row of rows) {
      const found = fromSets.get(row.indicatorId);
      if (!found)
        fromSets.set(row.indicatorId, {
          ...row,
          source: 'set',
          sets: [{ setId, necessity: row.necessity }],
        });
      // A set holds an indicator once (its key); a row repeated within one set is left out.
      else if (!found.sets.some((holder) => holder.setId === setId)) {
        found.necessity = strongerNecessity(found.necessity, row.necessity);
        found.sets.push({ setId, necessity: row.necessity });
      }
    }

  const fromExtras = new Map<string, EffectiveRow<E>>();
  for (const row of extras)
    if (!fromSets.has(row.indicatorId) && !fromExtras.has(row.indicatorId))
      fromExtras.set(row.indicatorId, {
        ...row,
        necessity: EXTRA_NECESSITY,
        source: 'extra',
        sets: [],
      });

  return [
    ...[...fromSets.values()].sort(compareIndicators),
    ...[...fromExtras.values()].sort(compareIndicators),
  ];
}
