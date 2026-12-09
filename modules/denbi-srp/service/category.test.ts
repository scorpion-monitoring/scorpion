// Spec §5.1, table-driven: the mapped category with the lowest SRP id, whatever the order of the array.
import { describe, expect, it } from 'vitest';
import { firstCategory, type FirstCategory } from './category.ts';

const MAPPING = [
  { categoryId: 3, kpiSet: 'data' },
  { categoryId: 5, kpiSet: 'training' },
  { categoryId: 7, kpiSet: 'tools' },
];
const ids = (...values: number[]) => values.map((id) => ({ id }));

describe('firstCategory', () => {
  it.each<[string, { id: number }[], FirstCategory]>([
    ['one mapped', ids(7), { kpiSet: 'tools', categoryId: 7, several: false }],
    ['7 and 3', ids(7, 3), { kpiSet: 'data', categoryId: 3, several: true }],
    ['3 and 7', ids(3, 7), { kpiSet: 'data', categoryId: 3, several: true }],
    ['Toolbox (12) and 5', ids(12, 5), { kpiSet: 'training', categoryId: 5, several: false }],
    ['only Toolbox (12)', ids(12), { kpiSet: undefined, categoryId: undefined, several: false }],
    ['none', [], { kpiSet: undefined, categoryId: undefined, several: false }],
    ['the same id twice', ids(5, 5), { kpiSet: 'training', categoryId: 5, several: false }],
    ['three mapped', ids(7, 5, 3), { kpiSet: 'data', categoryId: 3, several: true }],
  ])('%s', (_label, categories, expected) => {
    expect(firstCategory(categories, MAPPING)).toEqual(expected);
  });

  it('gives the same set for every order of the same categories', () => {
    const orders = [ids(7, 3, 12), ids(12, 7, 3), ids(3, 12, 7)];
    expect(new Set(orders.map((order) => firstCategory(order, MAPPING).kpiSet))).toEqual(
      new Set(['data']),
    );
  });

  it('maps nothing without a mapping', () => {
    expect(firstCategory(ids(3, 7), []).kpiSet).toBeUndefined();
  });
});
