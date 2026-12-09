// Category → KPI set (spec §5.1), pure. A service has exactly one KPI set, so of a record's categories the mapped one with
// the lowest SRP id is used. The API's array order is not relied on: if it changed between runs, the set would flip and every
// flip would write a history row. A category without a mapping (Toolbox) is ignored.

export interface FirstCategory {
  /** The slug of the KPI set, or `undefined` when no category of the record is mapped. */
  kpiSet: string | undefined;
  /** The SRP id of the category used. */
  categoryId: number | undefined;
  /** More than one of the record's categories is mapped: the others are ignored and the record is reported. */
  several: boolean;
}

export function firstCategory(
  categories: readonly { id: number }[],
  mapping: readonly { categoryId: number; kpiSet: string }[],
): FirstCategory {
  const sets = new Map(mapping.map((row) => [row.categoryId, row.kpiSet]));
  const mapped = [...new Set(categories.map((category) => category.id))]
    .filter((id) => sets.has(id))
    .sort((a, b) => a - b);
  const [first] = mapped;
  return {
    kpiSet: first === undefined ? undefined : sets.get(first),
    categoryId: first,
    several: mapped.length > 1,
  };
}
