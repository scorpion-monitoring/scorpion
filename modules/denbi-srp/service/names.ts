// Name matching for the dry run and the matching page (spec §4), pure. The services already in Scorpion came from the legacy
// import without SRP ids, so the name is the only key, and only a suggestion: an admin confirms every link (sprint 2).
//
// Names are normalised (no accents, lower case, punctuation as spaces, whitespace collapsed) and compared by the Dice
// coefficient of their character bigrams: 1 for equal names, 0 for names that share no pair of letters.

/** At or above this a suggestion counts as a close match. */
export const CLOSE_MATCH = 0.7;
/** Below this a service is not suggested at all. */
export const MIN_SUGGESTION = 0.4;
export const MAX_SUGGESTIONS = 3;

export function normaliseName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function bigrams(text: string): Map<string, number> {
  const pairs = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) {
    const pair = text.slice(i, i + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  return pairs;
}

/** The similarity of two names, from 0 to 1, after normalisation. */
export function similarity(a: string, b: string): number {
  const x = normaliseName(a);
  const y = normaliseName(b);
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const left = bigrams(x);
  const right = bigrams(y);
  let shared = 0;
  for (const [pair, count] of left) shared += Math.min(count, right.get(pair) ?? 0);
  return (2 * shared) / (x.length - 1 + (y.length - 1));
}

export type MatchClass = 'exact' | 'close' | 'none';

export interface Suggestion<T> {
  candidate: T;
  score: number;
}

/** The best candidates for a name, best first (then by name, then by id), at most `MAX_SUGGESTIONS`. */
export function suggest<T extends { id: string; name: string }>(
  name: string,
  candidates: readonly T[],
): Suggestion<T>[] {
  return candidates
    .map((candidate) => ({ candidate, score: similarity(name, candidate.name) }))
    .filter((row) => row.score >= MIN_SUGGESTION)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.candidate.name.localeCompare(b.candidate.name) ||
        a.candidate.id.localeCompare(b.candidate.id),
    )
    .slice(0, MAX_SUGGESTIONS);
}

/** How good the best suggestion is: equal after normalisation, close, or none. */
export function classify(best: number | undefined): MatchClass {
  if (best === 1) return 'exact';
  if (best !== undefined && best >= CLOSE_MATCH) return 'close';
  return 'none';
}
