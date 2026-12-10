// The slug of a created service, table-driven: made from the SRP name under the slug rule, then the first free one.
import { parseSlug } from '@scorpion/registry-services/public';
import { describe, expect, it } from 'vitest';
import { freeSlug, slugOf } from './slug.ts';

describe('slugOf', () => {
  it.each([
    ['Fictional Sequence Aligner', 'fictional-sequence-aligner'],
    ['Über-Tool (v2)', 'uber-tool-v2'],
    ['  --Leading and trailing!!  ', 'leading-and-trailing'],
    ['ÅÇÉ', 'ace'],
    ['…', 'service'],
    ['新しい', 'service'],
    ['new', 'new-service'],
    ['a'.repeat(80), 'a'.repeat(64)],
    [`${'b'.repeat(63)} c`, 'b'.repeat(63)],
    ['0192f7b2-1c3d-7e4f-8a5b-6c7d8e9f0a1b', '0192f7b2-1c3d-7e4f-8a5b-6c7d8e9f0a1b-service'],
  ])('%j gives %j', (name, slug) => {
    expect(slugOf(name)).toBe(slug.slice(0, 64));
    expect(parseSlug(slugOf(name)).ok).toBe(true);
  });
});

describe('freeSlug', () => {
  const takenOf = (taken: string[]) => (candidate: string) =>
    Promise.resolve(taken.includes(candidate));

  it.each([
    ['tool', [], 'tool'],
    ['tool', ['tool'], 'tool-2'],
    ['tool', ['tool', 'tool-2', 'tool-3'], 'tool-4'],
    ['a'.repeat(64), ['a'.repeat(64)], `${'a'.repeat(62)}-2`],
  ])('%s with %j taken gives %s', async (slug, taken, free) => {
    expect(await freeSlug(slug, takenOf(taken))).toBe(free);
  });

  it('gives up after the last try', async () => {
    expect(await freeSlug('tool', () => Promise.resolve(true), 5)).toBeUndefined();
  });
});
