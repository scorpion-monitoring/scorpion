// The slug of a service the sync creates (spec §5: set at creation only; Scorpion keeps a slug history), pure. Made from the
// SRP name under registry.services' slug rule (`parseSlug`, ADR-0035): lower case, accents dropped, every run of other
// characters "-", at most 64 characters. A slug that is taken gets "-2", "-3", ...
import { MAX_SLUG_LENGTH, parseSlug } from '@scorpion/registry-services/public';

/** The slug a name gives, before the check for a taken one. Never empty, never refused by `parseSlug`. */
export function slugOf(name: string): string {
  let slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, '');
  if (slug === '') slug = 'service';
  if (!parseSlug(slug).ok) slug = `${slug.slice(0, MAX_SLUG_LENGTH - '-service'.length)}-service`;
  return slug;
}

/** `slug`, or `slug-2`, `slug-3`, ... cut to fit, the first one `taken` says is free. `undefined` after `tries`. */
export async function freeSlug(
  slug: string,
  taken: (candidate: string) => Promise<boolean>,
  tries = 50,
): Promise<string | undefined> {
  if (!(await taken(slug))) return slug;
  for (let n = 2; n <= tries; n++) {
    const suffix = `-${n}`;
    const candidate = `${slug.slice(0, MAX_SLUG_LENGTH - suffix.length)}${suffix}`;
    if (parseSlug(candidate).ok && !(await taken(candidate))) return candidate;
  }
  return undefined;
}
