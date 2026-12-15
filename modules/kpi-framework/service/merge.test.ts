// The rule of the effective KPI set, pure: the union of the service's sets with the strongest necessity of each indicator, plus
// the extras that no set contains as `optional`; no duplicate, the sets' rows never removed or changed by an extra, a stable
// order whatever the order of the input. The cases written before a service could have several sets run unchanged, through
// `mergeOne` (one main set, no additional ones): that is the proof that a service with one set sees no change (M16d).
// Table-driven cases first, then properties over generated data (a seeded generator, so a failure reproduces).
import { describe, expect, it } from 'vitest';
import {
  compareIndicators,
  compareSets,
  EXTRA_NECESSITY,
  mergeEffective,
  type NamedIndicator,
  type SetRows,
} from './merge.ts';
import { necessityRank } from './necessity.ts';

type TestRow = NamedIndicator & { necessity: string };

/** The list of a service with one set: what `mergeEffective(setRows, extras)` was before there were several. */
const mergeOne = <S extends TestRow, E extends NamedIndicator>(
  rows: readonly S[],
  extras: readonly E[],
) => mergeEffective({ main: { setId: 'main', setName: 'Main', rows }, additional: [] }, extras);

const row = (indicatorId: string, necessity = 'mandatory', name = `Name ${indicatorId}`) => ({
  indicatorId,
  necessity,
  name,
});
const extra = (indicatorId: string, name = `Name ${indicatorId}`) => ({ indicatorId, name });
const summary = (rows: ReturnType<typeof mergeEffective>) =>
  rows.map((entry) => `${entry.indicatorId}:${entry.necessity}:${entry.source}`);

describe('mergeEffective for one set', () => {
  it.each([
    ['nothing', [], [], []],
    [
      'a set only',
      [row('a', 'mandatory'), row('b', 'optional')],
      [],
      ['a:mandatory:set', 'b:optional:set'],
    ],
    ['extras only', [], [extra('a'), extra('b')], ['a:optional:extra', 'b:optional:extra']],
    [
      'an extra the set contains is dropped, the row keeps its necessity',
      [row('a', 'mandatory')],
      [extra('a'), extra('b')],
      ['a:mandatory:set', 'b:optional:extra'],
    ],
    [
      'the set first, then the extras',
      [row('z', 'recommended')],
      [extra('a')],
      ['z:recommended:set', 'a:optional:extra'],
    ],
    ['an extra listed twice counts once', [], [extra('a'), extra('a')], ['a:optional:extra']],
    [
      'a row listed twice counts once',
      [row('a', 'optional'), row('a', 'optional')],
      [],
      ['a:optional:set'],
    ],
  ])('%s', (_what, setRows, extras, expected) => {
    expect(summary(mergeOne(setRows, extras))).toEqual(expected);
  });

  it('gives an extra the necessity `optional`', () => {
    expect(EXTRA_NECESSITY).toBe('optional');
    expect(mergeOne([], [extra('a')])[0]?.necessity).toBe('optional');
  });

  it('orders by name without case, then name, then id, in each group', () => {
    const rows = mergeOne(
      [
        row('3', 'mandatory', 'beta'),
        row('2', 'mandatory', 'Alpha'),
        row('1', 'mandatory', 'alpha'),
      ],
      [extra('6', 'delta'), extra('5', 'Charlie')],
    );
    expect(rows.map((entry) => entry.indicatorId)).toEqual(['2', '1', '3', '5', '6']);
  });

  it('compares equal names by id', () => {
    expect(compareIndicators(extra('1', 'same'), extra('2', 'same'))).toBeLessThan(0);
    expect(compareIndicators(extra('2', 'same'), extra('2', 'same'))).toBe(0);
  });

  it('keeps the other fields of a row', () => {
    const [first] = mergeOne([{ ...row('a'), unit: 'count' }], []);
    expect(first).toMatchObject({ unit: 'count', source: 'set' });
  });
});

// A small seeded generator (mulberry32): no dependency, and a failing run can be repeated by its seed.
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('mergeEffective for one set, over generated data', () => {
  const NECESSITIES = ['mandatory', 'recommended', 'optional'];
  const names = ['alpha', 'Alpha', 'beta', 'Beta', 'gamma', 'delta'];

  function generate(seed: number) {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const ids = Array.from({ length: 12 }, (_, index) => `id-${index}`);
    const nameOf = new Map(ids.map((id) => [id, pick(names)]));
    const setRows = ids
      .filter(() => next() < 0.4)
      .map((id) => ({ indicatorId: id, name: nameOf.get(id)!, necessity: pick(NECESSITIES) }));
    // Extras may repeat and may overlap the set.
    const extras = Array.from({ length: Math.floor(next() * 10) }, () => {
      const id = pick(ids);
      return { indicatorId: id, name: nameOf.get(id)! };
    });
    return { setRows, extras, next };
  }

  const seeds = Array.from({ length: 200 }, (_, index) => index + 1);

  it.each(seeds)(
    'seed %i: no duplicate, and every indicator of the input is there once',
    (seed) => {
      const { setRows, extras } = generate(seed);
      const merged = mergeOne(setRows, extras);
      const ids = merged.map((entry) => entry.indicatorId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(ids)).toEqual(
        new Set([...setRows, ...extras].map((entry) => entry.indicatorId)),
      );
    },
  );

  it.each(seeds)(
    'seed %i: the rows of the set are never removed or changed by an extra',
    (seed) => {
      const { setRows, extras } = generate(seed);
      const merged = mergeOne(setRows, extras);
      for (const original of setRows) {
        const found = merged.find((entry) => entry.indicatorId === original.indicatorId);
        expect(found).toMatchObject({ necessity: original.necessity, source: 'set' });
      }
      // An extra that is not in the set is `optional`, and an indicator in the set is never an extra.
      const inSet = new Set(setRows.map((entry) => entry.indicatorId));
      for (const entry of merged)
        expect(entry.source === 'extra').toBe(!inSet.has(entry.indicatorId));
      for (const entry of merged.filter((candidate) => candidate.source === 'extra'))
        expect(entry.necessity).toBe(EXTRA_NECESSITY);
    },
  );

  it.each(seeds)('seed %i: the order does not depend on the order of the input', (seed) => {
    const { setRows, extras, next } = generate(seed);
    const shuffle = <T>(list: readonly T[]) =>
      list
        .map((entry) => ({ entry, key: next() }))
        .sort((a, b) => a.key - b.key)
        .map(({ entry }) => entry);
    // Rows of one indicator repeat with the same data only, so every order gives the same result.
    expect(summary(mergeOne(shuffle(setRows), shuffle(extras)))).toEqual(
      summary(mergeOne(setRows, extras)),
    );
  });

  it('is stable: merging the merged rows again changes nothing', () => {
    const { setRows, extras } = generate(7);
    const once = mergeOne(setRows, extras);
    const again = mergeOne(
      once.filter((entry) => entry.source === 'set'),
      once.filter((entry) => entry.source === 'extra'),
    );
    expect(summary(again)).toEqual(summary(once));
  });
});

describe('mergeEffective over several sets (ADR-0063)', () => {
  const set = (setId: string, rows: TestRow[], setName = `Set ${setId}`): SetRows<TestRow> => ({
    setId,
    setName,
    rows,
  });
  /** `a:mandatory:set[db=mandatory,web=optional]` */
  const full = (rows: ReturnType<typeof mergeEffective>) =>
    rows.map(
      (entry) =>
        `${entry.indicatorId}:${entry.necessity}:${entry.source}[${entry.sets
          .map((holder) => `${holder.setId}=${holder.necessity}`)
          .join(',')}]`,
    );
  const database = set('db', [row('a', 'mandatory')]);
  const web = set('web', [row('a', 'optional'), row('b', 'recommended')]);

  it.each<[string, SetRows<TestRow> | null, SetRows<TestRow>[], string[], string[]]>([
    ['no set at all', null, [], ['x'], ['x:optional:extra[]']],
    [
      'the union, the strongest necessity from the main set',
      database,
      [web],
      [],
      ['a:mandatory:set[db=mandatory,web=optional]', 'b:recommended:set[web=recommended]'],
    ],
    [
      'the same sets the other way round: the same list, the main set named first',
      web,
      [database],
      [],
      ['a:mandatory:set[web=optional,db=mandatory]', 'b:recommended:set[web=recommended]'],
    ],
    [
      'a set listed twice counts once, also when it is the main set',
      database,
      [web, database, web],
      [],
      ['a:mandatory:set[db=mandatory,web=optional]', 'b:recommended:set[web=recommended]'],
    ],
    [
      'an extra that an additional set holds is dropped',
      database,
      [web],
      ['b', 'c'],
      [
        'a:mandatory:set[db=mandatory,web=optional]',
        'b:recommended:set[web=recommended]',
        'c:optional:extra[]',
      ],
    ],
    [
      'the additional sets are named by name without case, not in the order given',
      set('m', []),
      [
        set('3', [row('a', 'optional')], 'beta'),
        set('2', [row('a', 'optional')], 'Alpha'),
        set('1', [row('a', 'optional')], 'alpha'),
      ],
      [],
      ['a:optional:set[2=optional,1=optional,3=optional]'],
    ],
    [
      'equal rank, other words: the main set has it, so its term stays',
      set('z', [row('a', 'desirable')], 'Zulu'),
      [set('b', [row('a', 'optional')], 'Bravo')],
      [],
      ['a:desirable:set[z=desirable,b=optional]'],
    ],
    [
      'equal rank, other words: the main set has it not, so the first set by name decides',
      set('z', [], 'Zulu'),
      [set('c', [row('a', 'desirable')], 'Charlie'), set('b', [row('a', 'optional')], 'bravo')],
      [],
      ['a:optional:set[b=optional,c=desirable]'],
    ],
    [
      'a stronger term of an additional set beats the tie rule',
      set('z', [row('a', 'desirable')], 'Zulu'),
      [set('b', [row('a', 'recommended')], 'Bravo')],
      [],
      ['a:recommended:set[z=desirable,b=recommended]'],
    ],
  ])('%s', (_what, main, additional, extras, expected) => {
    const merged = mergeEffective(
      { main, additional },
      extras.map((id) => extra(id)),
    );
    expect(full(merged)).toEqual(expected);
  });

  it('changes neither the sets nor the rows it is given', () => {
    const input = { main: database, additional: [web] };
    const before = structuredClone(input);
    mergeEffective(input, [extra('b')]);
    expect(input).toEqual(before);
  });

  it('compares sets of the same name by id', () => {
    expect(compareSets({ setId: '1', setName: 's' }, { setId: '2', setName: 's' })).toBe(-1);
    expect(compareSets({ setId: '1', setName: 's' }, { setId: '1', setName: 's' })).toBe(0);
  });

  it.each(Array.from({ length: 200 }, (_, index) => index + 1))(
    'seed %i: nothing is lost or weakened, and neither the order of the input nor which set is the main one changes a rank',
    (seed) => {
      const next = random(seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
      const terms = ['mandatory', 'recommended', 'optional', 'desirable'];
      const ids = Array.from({ length: 8 }, (_, index) => `id-${index}`);
      const sets = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, index) =>
        set(
          `set-${index}`,
          ids.filter(() => next() < 0.5).map((id) => row(id, pick(terms))),
          pick(['one', 'One', 'two', 'three']),
        ),
      );
      const extras = ids.filter(() => next() < 0.3).map((id) => extra(id));
      const shuffle = <T>(list: readonly T[]) =>
        list
          .map((entry) => ({ entry, key: next() }))
          .sort((a, b) => a.key - b.key)
          .map(({ entry }) => entry);
      const [main, ...additional] = sets;
      const merged = mergeEffective({ main: main!, additional }, extras);

      for (const entry of merged) {
        const given = sets.flatMap((s) =>
          s.rows.filter((r) => r.indicatorId === entry.indicatorId),
        );
        expect(entry.sets).toHaveLength(given.length);
        expect(entry.source).toBe(given.length > 0 ? 'set' : 'extra');
        if (given.length > 0)
          expect(necessityRank(entry.necessity)).toBe(
            Math.max(...given.map((r) => necessityRank(r.necessity))),
          );
      }
      expect(new Set(merged.map((entry) => entry.indicatorId))).toEqual(
        new Set([...sets.flatMap((s) => s.rows), ...extras].map((entry) => entry.indicatorId)),
      );

      const shuffled = mergeEffective(
        {
          main: { ...main!, rows: shuffle(main!.rows) },
          additional: shuffle(additional).map((s) => ({ ...s, rows: shuffle(s.rows) })),
        },
        shuffle(extras),
      );
      expect(full(shuffled)).toEqual(full(merged));

      const [otherMain, ...others] = shuffle(sets);
      const swapped = mergeEffective({ main: otherMain!, additional: others }, extras);
      const ranks = (rows: typeof merged) =>
        rows.map((entry) => [entry.indicatorId, necessityRank(entry.necessity), entry.source]);
      expect(ranks(swapped)).toEqual(ranks(merged));
    },
  );
});
