// Categories → KPI set and extras (spec §5.1, decided 2026-12-09), pure. A service has exactly one KPI set
// (kpi.framework's `serviceKpis`): it is the set of the mapped category with the lowest SRP id. A service in several categories is
// valid: the indicators of the other mapped categories' sets join the service as extras (`serviceKpis.set`'s `extras`).
// The API's array order is not relied on: if it changed between runs, the set would flip and every flip would write a
// history row. A category without a mapping (Toolbox) is ignored.

export interface CategorySets {
  /** The slug of the service's KPI set, or `undefined` when no category of the record is mapped. */
  kpiSet: string | undefined;
  /** The SRP id of the category that gives it. */
  categoryId: number | undefined;
  /**
   * The KPI sets of the other mapped categories, by category id, each once and never the primary set: their indicators become
   * the service's extras.
   */
  extraSets: string[];
  /** The SRP ids of those other mapped categories, ascending (also those whose set is the primary one). */
  extraCategoryIds: number[];
}

export function categorySets(
  categories: readonly { id: number }[],
  mapping: readonly { categoryId: number; kpiSet: string }[],
): CategorySets {
  const sets = new Map(mapping.map((row) => [row.categoryId, row.kpiSet]));
  const mapped = [...new Set(categories.map((category) => category.id))]
    .filter((id) => sets.has(id))
    .sort((a, b) => a - b);
  const [first, ...others] = mapped;
  const kpiSet = first === undefined ? undefined : sets.get(first);
  const extraSets: string[] = [];
  for (const id of others) {
    const slug = sets.get(id)!;
    if (slug !== kpiSet && !extraSets.includes(slug)) extraSets.push(slug);
  }
  return { kpiSet, categoryId: first, extraSets, extraCategoryIds: others };
}

/**
 * The extras of a service: every indicator of the extra sets that the primary set does not hold, each once, sorted, so the
 * same categories always give the same list (and an unchanged list writes no history row). `kpi.framework` drops an extra
 * its set holds too; this does it first so the comparison with the stored extras is exact.
 */
export function extraIndicators(
  primary: readonly string[],
  extraSets: readonly (readonly string[])[],
): string[] {
  const inSet = new Set(primary);
  return [...new Set(extraSets.flat())].filter((id) => !inSet.has(id)).sort();
}
