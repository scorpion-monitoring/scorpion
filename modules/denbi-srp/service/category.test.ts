// docs/kpi-multi-set-spec.md §5.1, table-driven: every mapped category gives its KPI set, in the SRP's order; the main set is the
// one the service has while a category still gives it, else the first mapped one as a proposal.
import { describe, expect, it } from 'vitest';
import { categorySets, mainSetOf, type MainSet } from './category.ts';

const MAPPING = [
  { categoryId: 3, kpiSet: 'data' },
  { categoryId: 5, kpiSet: 'training' },
  { categoryId: 7, kpiSet: 'tools' },
  { categoryId: 9, kpiSet: 'tools' },
];
const ids = (...values: number[]) => values.map((id) => ({ id }));

describe('categorySets', () => {
  it.each<[string, { id: number }[], string[]]>([
    ['one mapped', ids(7), ['tools']],
    ['7 and 3, in that order', ids(7, 3), ['tools', 'data']],
    ['3 and 7, in that order', ids(3, 7), ['data', 'tools']],
    ['three mapped', ids(7, 5, 3), ['tools', 'training', 'data']],
    ['Toolbox (12) ignored', ids(12, 5), ['training']],
    ['Toolbox (12) ignored between two', ids(7, 12, 3), ['tools', 'data']],
    ['only Toolbox (12)', ids(12), []],
    ['none', [], []],
    ['the same id twice', ids(5, 5), ['training']],
    ['two categories of one set, once, at the first place', ids(9, 3, 7), ['tools', 'data']],
  ])('%s', (_label, categories, mapped) => {
    expect(categorySets(categories, MAPPING)).toEqual({ mapped });
  });

  it('maps nothing without a mapping', () => {
    expect(categorySets(ids(3, 7), [])).toEqual({ mapped: [] });
  });
});

describe('mainSetOf', () => {
  it.each<[string, string[], string | null, MainSet | undefined]>([
    ['proposes the first of a service without one', ['b', 'a'], null, { set: 'b', proposed: true }],
    ['keeps the one it has, listed first', ['a', 'b'], 'a', { set: 'a', proposed: false }],
    ['keeps the one it has, listed last', ['b', 'c', 'a'], 'a', { set: 'a', proposed: false }],
    ['proposes the first when its own is gone', ['b', 'c'], 'a', { set: 'b', proposed: true }],
    ['chooses none without a mapped set', [], 'a', undefined],
    ['chooses none for a service without one', [], null, undefined],
  ])('%s', (_label, mapped, current, expected) => {
    expect(mainSetOf(mapped, current)).toEqual(expected);
  });
});
