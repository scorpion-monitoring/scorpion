// The SRP id's step per record and per decision, table-driven (pure).
import { describe, expect, it } from 'vitest';
import {
  applyStep,
  decisionStep,
  heldIds,
  identifierStep,
  SRP_ID_FORM,
  SRP_ID_SCHEME_ENTRY,
  type IdentifierStep,
} from './identifier.ts';
import type { Outcome } from './status.ts';

const ID = 'a0000000-0000-4000-8000-000000000001';
const OTHER = 'a0000000-0000-4000-8000-000000000002';
const S1 = 's1';
const S2 = 's2';

describe('identifierStep', () => {
  const cases: [string, Outcome, string | null, [string, string][], IdentifierStep][] = [
    ['update: sets the id on the linked service', 'update', S1, [], { kind: 'set', serviceId: S1 }],
    [
      'create: sets the id on the created service',
      'create',
      S1,
      [],
      { kind: 'set', serviceId: S1 },
    ],
    ['update: nothing when the service holds it', 'update', S1, [[S1, ID]], { kind: 'none' }],
    [
      'update: moves it from the service that holds it',
      'update',
      S2,
      [[S1, ID]],
      { kind: 'set', serviceId: S2, from: S1 },
    ],
    [
      'update: replaces another id the service holds',
      'update',
      S1,
      [[S1, OTHER]],
      { kind: 'set', serviceId: S1 },
    ],
    ['terminate: removes it', 'terminate', S1, [[S1, ID]], { kind: 'remove', serviceId: S1 }],
    [
      'terminate: removes it from whichever service holds it',
      'terminate',
      S1,
      [[S2, ID]],
      { kind: 'remove', serviceId: S2 },
    ],
    ['terminate: nothing when nobody holds it', 'terminate', S1, [[S1, OTHER]], { kind: 'none' }],
    ['keep (hold, report, unknown): keeps it', 'keep', S1, [[S1, ID]], { kind: 'none' }],
    ['keep: never sets it', 'keep', S1, [], { kind: 'none' }],
    ['wait: nothing', 'wait', null, [], { kind: 'none' }],
    ['skip: nothing', 'skip', null, [[S1, ID]], { kind: 'none' }],
    ['update without a service: nothing', 'update', null, [], { kind: 'none' }],
  ];
  it.each(cases)('%s', (_what, outcome, serviceId, rows, expected) => {
    const held = heldIds(rows.map(([s, value]) => ({ serviceId: s, value })));
    expect(identifierStep(ID, outcome, serviceId, held)).toEqual(expected);
  });

  it('writes nothing the second time once a step is applied', () => {
    const held = heldIds([
      { serviceId: S1, value: ID },
      { serviceId: S2, value: OTHER },
    ]);
    const step = identifierStep(ID, 'update', S2, held);
    applyStep(held, ID, step);
    expect([...held.byService]).toEqual([[S2, ID]]);
    expect([...held.byValue]).toEqual([[ID, S2]]);
    expect(identifierStep(ID, 'update', S2, held)).toEqual({ kind: 'none' });
    applyStep(held, ID, identifierStep(ID, 'terminate', S2, held));
    expect(held.byService.size + held.byValue.size).toBe(0);
  });
});

describe('decisionStep', () => {
  const cases: [string, string | null, string | null, string | undefined, object][] = [
    ['undo: removes the id from the old service', S1, null, S1, { remove: S1 }],
    ['relink: moves the id', S1, S2, S1, { remove: S1, set: S2 }],
    ['the same service again: nothing', S1, S1, S1, {}],
    ['the old service does not hold it: nothing', S1, S2, undefined, {}],
    ['another service holds it: nothing', S1, null, S2, {}],
    ['a first link: nothing (the sync sets it)', null, S2, undefined, {}],
  ];
  it.each(cases)('%s', (_what, before, after, holder, expected) => {
    expect(decisionStep(before, after, holder)).toEqual(expected);
  });
});

describe('the scheme', () => {
  // The registry's own schema checks the entry when the kernel starts (every integration test of this module starts it).
  it('is fixed and without a link', () => {
    expect(SRP_ID_SCHEME_ENTRY).toMatchObject({ id: 'denbi', label: 'SRP id', editable: false });
    expect(SRP_ID_SCHEME_ENTRY.url).toBeUndefined();
  });

  it.each([
    [ID, true],
    ['8B0024A4-A0B0-4054-A324-5A9787EADEDE', true],
    ['12', false],
    [`tag-${ID}`, false],
    [`${ID} `, false],
    ['', false],
  ])('takes %j as an SRP id: %s', (value, ok) => {
    expect(SRP_ID_FORM.test(value)).toBe(ok);
  });
});
