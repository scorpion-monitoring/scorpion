// Spec §5.1, table-driven: the mapped category with the lowest SRP id gives the KPI set, the other mapped categories give
// extras, whatever the order of the array.
import { describe, expect, it } from 'vitest';
import { categorySets, extraIndicators, type CategorySets } from './category.ts';

const MAPPING = [
  { categoryId: 3, kpiSet: 'data' },
  { categoryId: 5, kpiSet: 'training' },
  { categoryId: 7, kpiSet: 'tools' },
  { categoryId: 9, kpiSet: 'tools' },
];
const ids = (...values: number[]) => values.map((id) => ({ id }));
const none = { kpiSet: undefined, categoryId: undefined, extraSets: [], extraCategoryIds: [] };

describe('categorySets', () => {
  it.each<[string, { id: number }[], CategorySets]>([
    ['one mapped', ids(7), { kpiSet: 'tools', categoryId: 7, extraSets: [], extraCategoryIds: [] }],
    [
      '7 and 3',
      ids(7, 3),
      { kpiSet: 'data', categoryId: 3, extraSets: ['tools'], extraCategoryIds: [7] },
    ],
    [
      '3 and 7',
      ids(3, 7),
      { kpiSet: 'data', categoryId: 3, extraSets: ['tools'], extraCategoryIds: [7] },
    ],
    [
      'Toolbox (12) and 5',
      ids(12, 5),
      { kpiSet: 'training', categoryId: 5, extraSets: [], extraCategoryIds: [] },
    ],
    ['only Toolbox (12)', ids(12), none],
    ['none', [], none],
    [
      'the same id twice',
      ids(5, 5),
      { kpiSet: 'training', categoryId: 5, extraSets: [], extraCategoryIds: [] },
    ],
    [
      'three mapped',
      ids(7, 5, 3),
      { kpiSet: 'data', categoryId: 3, extraSets: ['training', 'tools'], extraCategoryIds: [5, 7] },
    ],
    [
      'two categories of one set',
      ids(9, 7),
      { kpiSet: 'tools', categoryId: 7, extraSets: [], extraCategoryIds: [9] },
    ],
    [
      'two extra categories of one set',
      ids(9, 7, 5),
      { kpiSet: 'training', categoryId: 5, extraSets: ['tools'], extraCategoryIds: [7, 9] },
    ],
  ])('%s', (_label, categories, expected) => {
    expect(categorySets(categories, MAPPING)).toEqual(expected);
  });

  it('gives the same set and extras for every order of the same categories', () => {
    const orders = [ids(7, 3, 12, 5), ids(12, 5, 7, 3), ids(3, 12, 7, 5)];
    expect(new Set(orders.map((order) => JSON.stringify(categorySets(order, MAPPING))))).toEqual(
      new Set([JSON.stringify(categorySets(ids(3, 5, 7), MAPPING))]),
    );
  });

  it('maps nothing without a mapping', () => {
    expect(categorySets(ids(3, 7), [])).toEqual(none);
  });
});

describe('extraIndicators', () => {
  it.each<[string, string[], string[][], string[]]>([
    ['no extra set', ['a', 'b'], [], []],
    ['what the set lacks', ['a', 'b'], [['b', 'c']], ['c']],
    [
      'two sets, each indicator once, sorted',
      ['a'],
      [
        ['d', 'c'],
        ['c', 'b', 'a'],
      ],
      ['b', 'c', 'd'],
    ],
    ['an extra set inside the primary one', ['a', 'b', 'c'], [['a', 'c']], []],
    ['no primary set', [], [['b', 'a']], ['a', 'b']],
  ])('%s', (_label, primary, extraSets, expected) => {
    expect(extraIndicators(primary, extraSets)).toEqual(expected);
  });

  it('gives the same list whatever the order of the sets', () => {
    expect(extraIndicators(['x'], [['c', 'a'], ['b']])).toEqual(
      extraIndicators(['x'], [['b'], ['a', 'c']]),
    );
  });
});
