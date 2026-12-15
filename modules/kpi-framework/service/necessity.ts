// The order of the necessities, pure and without imports (the browser uses it through `merge.ts`). This is the ONE place that
// orders them: the RDF export (`rdf.ts`) and the effective list (`merge.ts`) both ask here, so they cannot disagree (ADR-0063
// decision 3).
//
// The order is RIMO's, not instance data: `mandatory` is `rimo:mandatoryFor`, `recommended` is `rimo:recommendedFor`, and every
// other term of the vocabulary `necessity` (the seeded `optional` and any an administrator adds) is the base property
// `rimo:appliedTo`. The vocabulary's `sortOrder` orders the display only: changing it must not change what a service reports.

/** How strongly a term asks for a value: 2 `mandatory`, 1 `recommended`, 0 every other term. */
export type NecessityRank = 0 | 1 | 2;

export function necessityRank(term: string): NecessityRank {
  if (term === 'mandatory') return 2;
  if (term === 'recommended') return 1;
  return 0;
}

/**
 * The stronger of two necessities; `first` on equal rank. Only terms an administrator added (and `optional`) can tie with
 * different words, so whoever calls this puts the one that should win a tie first: the main set, then the sets by name.
 */
export function strongerNecessity(first: string, second: string): string {
  return necessityRank(second) > necessityRank(first) ? second : first;
}
