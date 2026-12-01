// The deleted values of a month, cut into audit entries that each fit the trail (ADR-0021; ADR-0041 "Amended: deleting a month").
// The audit sink stores a payload of at most 8 KiB (`MAX_STORED_BYTES` of core.audit) and replaces a longer one with a preview, so a
// month of 200 values, or one long text, would lose what was deleted. Here the values are packed into as many parts as they need, each
// under a budget that leaves room for the rest of the payload, and a text too long for one part is cut into pieces (numbered from 0, in
// order, never inside a character). Pure: the service writes one entry per part.
//
// The keys are chosen for the sink's redaction: it hides any key that is or ends with `value` or `code`, so a value is stored under
// `numeric` or `text`, the two columns of `kpii_measurement` as stored (the canonical form), which is what a restore writes back.

/** One deleted value as stored: exactly one of the two columns is set. */
export interface DeletedValue {
  indicatorId: string;
  numeric: string | null;
  text: string | null;
}

/** One value (or one piece of a long text) in an audit entry. */
export interface AuditValue {
  indicatorId: string;
  numeric?: string;
  text?: string;
  /** Set only on a text cut into pieces: its position, from 0. The pieces joined in order are the text. */
  piece?: number;
}

/**
 * The bytes of JSON one part's `values` may take. The sink keeps 8 192 bytes; the rest of the payload (`serviceId`, `period`, `count`,
 * `part`, `parts` and the keys) is under 160.
 */
export const AUDIT_VALUES_BUDGET = 7 * 1024;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
/** What one character adds to a JSON string: 1 to 4 bytes of UTF-8, or an escape such as `\"` or `\u0000`. */
const charBytes = (char: string) => bytes(char) - 2;

/** One value as an entry of the trail; a text that alone is over `budget` becomes several pieces. */
function toAuditValues(value: DeletedValue, budget: number): AuditValue[] {
  if (value.numeric !== null) return [{ indicatorId: value.indicatorId, numeric: value.numeric }];
  const text = value.text ?? '';
  const whole: AuditValue = { indicatorId: value.indicatorId, text };
  if (bytes(whole) <= budget) return [whole];
  // The room a piece's text has: the budget less the item around it (with a piece number of up to 4 digits). Per character, not per
  // byte, so a piece never ends inside one.
  const room = budget - bytes({ indicatorId: value.indicatorId, text: '', piece: 9999 });
  const pieces: AuditValue[] = [];
  let current = '';
  let used = 0;
  for (const char of text) {
    const cost = charBytes(char);
    if (used + cost > room && current !== '') {
      pieces.push({ indicatorId: value.indicatorId, text: current, piece: pieces.length });
      current = '';
      used = 0;
    }
    current += char;
    used += cost;
  }
  pieces.push({ indicatorId: value.indicatorId, text: current, piece: pieces.length });
  return pieces;
}

/**
 * The values, by indicator id, packed in order into parts whose JSON is at most `budget` bytes each. No values give no part (a month
 * with nothing deleted writes no entry).
 */
export function auditParts(
  values: readonly DeletedValue[],
  budget = AUDIT_VALUES_BUDGET,
): AuditValue[][] {
  const items = [...values]
    .sort((a, b) => (a.indicatorId < b.indicatorId ? -1 : a.indicatorId > b.indicatorId ? 1 : 0))
    .flatMap((value) => toAuditValues(value, budget));
  const parts: AuditValue[][] = [];
  let current: AuditValue[] = [];
  // `[]` and the commas: an array of n items is the items' bytes plus n + 1.
  let used = 2;
  for (const item of items) {
    const size = bytes(item);
    if (current.length > 0 && used + 1 + size > budget) {
      parts.push(current);
      current = [];
      used = 2;
    }
    used += size + (current.length > 0 ? 1 : 0);
    current.push(item);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/** The deleted values back from the parts, in the order of the parts: what a restore would write (the inverse of `auditParts`). */
export function joinAuditParts(parts: readonly (readonly AuditValue[])[]): DeletedValue[] {
  const out: DeletedValue[] = [];
  for (const item of parts.flat()) {
    const last = out.at(-1);
    if (item.piece !== undefined && item.piece > 0 && last?.indicatorId === item.indicatorId)
      last.text = (last.text ?? '') + (item.text ?? '');
    else
      out.push({
        indicatorId: item.indicatorId,
        numeric: item.numeric ?? null,
        text: item.numeric === undefined ? (item.text ?? '') : null,
      });
  }
  return out;
}
