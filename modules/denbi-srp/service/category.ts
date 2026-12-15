// Categories → KPI sets (docs/kpi-multi-set-spec.md §5.1, ADR-0063 decision 5), pure. Every mapped category of a record gives
// the service its KPI set: one is the main set, the others are additional sets. The SRP does not say which category is the main
// one, so the first one it lists is proposed. A service keeps the main set it has as long as one of its categories still gives
// it, so a change of the array's order between two runs changes nothing. A category without a mapping (Toolbox) is ignored.

export interface CategorySets {
  /** The slugs of the KPI sets of the record's mapped categories, each once, in the order the SRP lists the categories. */
  mapped: string[];
}

export function categorySets(
  categories: readonly { id: number }[],
  mapping: readonly { categoryId: number; kpiSet: string }[],
): CategorySets {
  const sets = new Map(mapping.map((row) => [row.categoryId, row.kpiSet]));
  const mapped = categories
    .map((category) => sets.get(category.id))
    .filter((slug): slug is string => slug !== undefined);
  return { mapped: [...new Set(mapped)] };
}

export interface MainSet {
  set: string;
  /** `true` when the choice is new, a guess that a person has to confirm; `false` when the service keeps the main set it has. */
  proposed: boolean;
}

/**
 * The main set of a service: the one it has (`current`), proposed or confirmed, if it is among the mapped sets; else the first
 * mapped set, as a proposal; `undefined` without a mapped set. `mapped` and `current` name the sets the same way (ids or slugs).
 * **The only place that chooses a main set**: once the SRP provides the main category (spec §8), it replaces this function.
 */
export function mainSetOf(mapped: readonly string[], current: string | null): MainSet | undefined {
  if (current !== null && mapped.includes(current)) return { set: current, proposed: false };
  const [first] = mapped;
  return first === undefined ? undefined : { set: first, proposed: true };
}
