// The deleted values cut into audit entries (pure). Every part fits the budget, nothing is lost or reordered, a long text is cut into
// pieces that join back, a character is never cut in half, and no key is one the trail redacts.
import { describe, expect, it } from 'vitest';
import {
  AUDIT_VALUES_BUDGET,
  auditParts,
  joinAuditParts,
  type DeletedValue,
} from './audit-parts.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const num = (n: number, numeric = String(n)): DeletedValue => ({
  indicatorId: id(n),
  numeric,
  text: null,
});
const txt = (n: number, text: string): DeletedValue => ({
  indicatorId: id(n),
  numeric: null,
  text,
});
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const byId = (values: DeletedValue[]) =>
  [...values].sort((a, b) => (a.indicatorId < b.indicatorId ? -1 : 1));

describe('auditParts', () => {
  const cases: { name: string; values: DeletedValue[]; budget?: number; parts: number }[] = [
    { name: 'nothing', values: [], parts: 0 },
    { name: 'one number', values: [num(1)], parts: 1 },
    {
      name: 'a month of 14 values',
      values: Array.from({ length: 14 }, (_, i) => num(i)),
      parts: 1,
    },
    {
      name: '200 numbers with long decimals (the most indicators a batch holds per month)',
      values: Array.from({ length: 200 }, (_, i) => num(i, `${i}123456789.123456789`)),
      parts: 3,
    },
    { name: 'one text of 4 000 ASCII characters', values: [txt(1, 'a'.repeat(4000))], parts: 1 },
    {
      name: 'one text of 4 000 four-byte characters (16 000 bytes)',
      values: [txt(1, '🦂'.repeat(4000))],
      parts: 3,
    },
    {
      name: 'a text of quotes and control characters, which JSON escapes',
      values: [txt(1, '"\\\u0001'.repeat(1300))],
      parts: 2,
    },
    // one item is about 70 bytes: two do not fit in 120
    { name: 'a small budget', values: [num(1), num(2), num(3)], budget: 120, parts: 3 },
  ];

  it.each(cases)(
    '$name: $parts parts, each within the budget, joining back to the values',
    ({ values, budget, parts }) => {
      const out = auditParts(values, budget);
      expect(out).toHaveLength(parts);
      for (const part of out) {
        expect(part.length).toBeGreaterThan(0);
        expect(bytes(part)).toBeLessThanOrEqual(budget ?? AUDIT_VALUES_BUDGET);
      }
      expect(joinAuditParts(out)).toEqual(byId(values));
    },
  );

  it('orders by indicator id whatever order it is given', () => {
    const out = auditParts([num(3), num(1), num(2)]);
    expect(out.flat().map((item) => item.indicatorId)).toEqual([id(1), id(2), id(3)]);
  });

  it('numbers the pieces of a cut text from 0, never cuts inside a character, and leaves a text that fits uncut', () => {
    const out = auditParts([txt(1, '🦂'.repeat(4000)), txt(2, 'short')]).flat();
    const pieces = out.filter((item) => item.indicatorId === id(1));
    expect(pieces.map((item) => item.piece)).toEqual(pieces.map((_, index) => index));
    for (const piece of pieces) expect(piece.text).toMatch(/^(🦂)+$/u);
    expect(out.find((item) => item.indicatorId === id(2))).toEqual({
      indicatorId: id(2),
      text: 'short',
    });
  });

  it('uses no key the audit trail redacts (`value` and `code`, or a key that ends with one)', () => {
    const keys = new Set(
      auditParts([num(1), txt(2, 'x'.repeat(9000))])
        .flat()
        .flatMap((item) => Object.keys(item)),
    );
    expect([...keys].sort()).toEqual(['indicatorId', 'numeric', 'piece', 'text']);
    for (const key of keys) expect(key.toLowerCase()).not.toMatch(/(value|code)$/);
  });
});
