// Spec §4, table-driven: the name normalisation, the similarity, the suggestions and their classes.
import { describe, expect, it } from 'vitest';
import { classify, CLOSE_MATCH, normaliseName, similarity, suggest } from './names.ts';

describe('normaliseName', () => {
  it.each([
    ['Fictional Sequence Aligner', 'fictional sequence aligner'],
    ['  Demo   Genome\tBrowser ', 'demo genome browser'],
    ['Example.Tool-Suite (v2)', 'example tool suite v2'],
    ['Über Analyse', 'uber analyse'],
    ['Ångström Café', 'angstrom cafe'],
    ['A/B & C', 'a b c'],
    ['', ''],
    ['---', ''],
  ])('%j → %j', (input, expected) => {
    expect(normaliseName(input)).toBe(expected);
  });
});

describe('similarity', () => {
  it.each([
    ['equal', 'Demo Genome Browser', 'Demo Genome Browser', 1],
    ['equal after normalisation', 'Demo-Genome Browser', 'demo genome  browser', 1],
    ['nothing shared', 'abc', 'xyz', 0],
    ['one character each', 'a', 'b', 0],
    ['empty', '', 'Demo', 0],
  ])('%s', (_label, a, b, expected) => {
    expect(similarity(a, b)).toBe(expected);
  });

  it('is symmetric and between 0 and 1', () => {
    const pairs = [
      ['Fictional Sequence Aligner', 'Fictional Aligner'],
      ['Demo Genome Browser', 'Genome Browser Demo'],
      ['BLAST', 'Example Sequence Search'],
    ];
    for (const [a, b] of pairs) {
      const score = similarity(a!, b!);
      expect(score).toBe(similarity(b!, a!));
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  });

  it('ranks a small edit above an unrelated name', () => {
    expect(
      similarity('Fictional Sequence Aligner', 'Fictional Sequence Aligner 2'),
    ).toBeGreaterThan(CLOSE_MATCH);
    expect(similarity('Fictional Sequence Aligner', 'Demo Genome Browser')).toBeLessThan(0.4);
  });
});

describe('suggest and classify', () => {
  const services = [
    { id: '3', name: 'Demo Genome Browser' },
    { id: '1', name: 'Fictional Sequence Aligner' },
    { id: '2', name: 'Fictional Sequence Aligner Pro' },
    { id: '4', name: 'Unrelated Thing' },
    { id: '5', name: 'Fictional Aligner' },
  ];

  it('suggests the best three, best first, and none below the floor', () => {
    const found = suggest('Fictional Sequence Aligner', services);
    expect(found.map((row) => row.candidate.id)).toEqual(['1', '2', '5']);
    expect(found[0]!.score).toBe(1);
    expect(suggest('Quite Different', services)).toEqual([]);
  });

  it('breaks a tie by name, then by id', () => {
    const twins = [
      { id: 'b', name: 'Same Name' },
      { id: 'a', name: 'Same Name' },
    ];
    expect(suggest('Same Name', twins).map((row) => row.candidate.id)).toEqual(['a', 'b']);
  });

  it.each([
    [1, 'exact'],
    [0.95, 'close'],
    [CLOSE_MATCH, 'close'],
    [0.5, 'none'],
    [undefined, 'none'],
  ] as const)('classifies %j as %s', (score, expected) => {
    expect(classify(score)).toBe(expected);
  });
});
