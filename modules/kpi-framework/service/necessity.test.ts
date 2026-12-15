// The order of the necessities (ADR-0063 decision 3), table-driven: RIMO's two terms, the seeded `optional`, the terms an
// administrator adds, and the ties between them.
import { describe, expect, it } from 'vitest';
import { necessityRank, strongerNecessity } from './necessity.ts';

describe('necessityRank', () => {
  it.each([
    ['mandatory', 2],
    ['recommended', 1],
    ['optional', 0],
    // A term an administrator added, whatever it is called: RIMO has no property for it.
    ['desirable', 0],
    ['very-mandatory', 0],
    // Keys are compared as they are: the vocabulary knows no other spelling of them.
    ['Mandatory', 0],
    ['', 0],
  ])('ranks %j as %i', (term, rank) => {
    expect(necessityRank(term)).toBe(rank);
  });
});

describe('strongerNecessity', () => {
  it.each([
    ['mandatory', 'recommended', 'mandatory'],
    ['recommended', 'mandatory', 'mandatory'],
    ['optional', 'recommended', 'recommended'],
    ['mandatory', 'optional', 'mandatory'],
    ['desirable', 'recommended', 'recommended'],
    ['mandatory', 'mandatory', 'mandatory'],
    // Equal rank with different words: the first one, which is the main set's when it has the indicator.
    ['optional', 'desirable', 'optional'],
    ['desirable', 'optional', 'desirable'],
  ])('of %s and %s is %s', (first, second, expected) => {
    expect(strongerNecessity(first, second)).toBe(expected);
  });
});
