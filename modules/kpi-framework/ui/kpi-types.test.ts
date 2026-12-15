// The value of the KPI editor and its changes, pure: no change loses a part of the value (the additional sets were once
// dropped by every one of them), and the rules are those the server applies.
import { describe, expect, it } from 'vitest';
import { MAX_ADDITIONAL_SETS } from '../service/limits.ts';
import {
  addExtra,
  canAddSet,
  chooseMain,
  kpisValue,
  removeExtra,
  toggleAdditional,
  type KpisValue,
} from './kpi-types.ts';

const value = (over: Partial<KpisValue> = {}): KpisValue => ({
  setId: 'main',
  additionalSetIds: ['b', 'c'],
  extras: ['x'],
  ...over,
});
const full = Array.from({ length: MAX_ADDITIONAL_SETS }, (_, index) => `s${index}`);

describe('kpisValue', () => {
  it.each<[string, unknown, KpisValue]>([
    ['nothing', undefined, { setId: null, additionalSetIds: [], extras: [] }],
    ['null', null, { setId: null, additionalSetIds: [], extras: [] }],
    ['a text', 'x', { setId: null, additionalSetIds: [], extras: [] }],
    [
      'a value without additional sets',
      { setId: 'a', extras: ['x'] },
      { setId: 'a', additionalSetIds: [], extras: ['x'] },
    ],
    ['a whole value', value(), value()],
    [
      'lists with other things in them',
      { setId: 1, additionalSetIds: ['b', 2], extras: 'x' },
      { setId: null, additionalSetIds: ['b'], extras: [] },
    ],
    ['a proposal, which a person never sends', { ...value(), mainProposed: true }, value()],
  ])('reads %s', (_what, given, expected) => {
    expect(kpisValue(given)).toEqual(expected);
  });
});

describe('chooseMain', () => {
  it.each<[string, KpisValue, string | null, KpisValue]>([
    [
      'changes places with an additional set',
      value(),
      'b',
      value({ setId: 'b', additionalSetIds: ['main', 'c'] }),
    ],
    ['replaces the main set by one the service does not have', value(), 'd', value({ setId: 'd' })],
    [
      'takes the additional sets away with the main one',
      value(),
      null,
      value({ setId: null, additionalSetIds: [] }),
    ],
    ['leaves the same main set as it is', value(), 'main', value()],
    [
      'is the first main set',
      value({ setId: null, additionalSetIds: [] }),
      'a',
      value({ setId: 'a', additionalSetIds: [] }),
    ],
  ])('%s', (_what, given, setId, expected) => {
    expect(chooseMain(given, setId)).toEqual(expected);
  });
});

describe('toggleAdditional', () => {
  it.each<[string, KpisValue, string, boolean, KpisValue]>([
    ['adds a set', value(), 'd', true, value({ additionalSetIds: ['b', 'c', 'd'] })],
    ['takes one away', value(), 'b', false, value({ additionalSetIds: ['c'] })],
    ['adds none twice', value(), 'b', true, value()],
    ['never adds the main set', value(), 'main', true, value()],
    [
      'adds none without a main set',
      value({ setId: null, additionalSetIds: [] }),
      'd',
      true,
      value({ setId: null, additionalSetIds: [] }),
    ],
    [
      'adds none beyond the limit',
      value({ additionalSetIds: full }),
      'd',
      true,
      value({ additionalSetIds: full }),
    ],
  ])('%s', (_what, given, setId, chosen, expected) => {
    expect(toggleAdditional(given, setId, chosen)).toEqual(expected);
  });

  it('may add one while the limit is not reached', () => {
    expect(canAddSet(value({ additionalSetIds: full.slice(1) }))).toBe(true);
    expect(canAddSet(value({ additionalSetIds: full }))).toBe(false);
  });
});

describe('the extras', () => {
  it('are added once and removed, and the sets stay', () => {
    expect(addExtra(value(), 'y')).toEqual(value({ extras: ['x', 'y'] }));
    expect(addExtra(value(), 'x')).toEqual(value());
    expect(removeExtra(value(), 'x')).toEqual(value({ extras: [] }));
  });
});
