// The registry `biblio.publicationOrigin` (docs/osiris-publications-plan.md §10 item 2): where a publication of a service came
// from, when another module put it there. The list of a service's publications asks every entry about the publications of its
// page and shows what each answers as a label with a hint ("From OSIRIS": change it there, or it comes back). This module learns
// nothing about the modules that contribute: it never branches on an entry's id, and it stores nothing of their answers.
//
// What a contribution sees: the service's id and the ids of the publications of one page, nothing else (no caller, no DOI); it
// is a trusted read of the contributing module's own tables. What it answers is checked: a publication that was not asked about,
// a second origin of one entry for one publication, or an answer of a wrong shape is dropped, and an entry that throws is
// logged and shown for none. The list never fails because of an entry. Two entries may both answer for one publication: the
// publication then shows both labels, in the order of the registry.
import { z } from '@scorpion/contracts';
import type { Logger } from '@scorpion/kernel';

export const PUBLICATION_ORIGIN_REGISTRY = 'biblio.publicationOrigin';

/** A text in English, and in German when the contribution has one (the page falls back to English). */
export const originTextSchema = z.strictObject({
  en: z.string().trim().min(1).max(200),
  de: z.string().trim().min(1).max(200).optional(),
});
export type OriginText = z.output<typeof originTextSchema>;

/** What an entry answers for one publication. */
export const publicationOriginSchema = z.strictObject({
  publicationId: z.uuid(),
  /** Short: shown as a badge next to the publication ("From OSIRIS"). */
  label: originTextSchema,
  /** One sentence: what a person should know before changing the publication here. */
  hint: z.strictObject({
    en: z.string().trim().min(1).max(500),
    de: z.string().trim().min(1).max(500).optional(),
  }),
});
export type PublicationOrigin = z.output<typeof publicationOriginSchema>;

const fn = <T>() =>
  z.custom<T>((value) => typeof value === 'function', { message: 'expected a function' });

/** The entry of the registry; validated at start, so a bad contribution stops the start. */
export const publicationOriginEntrySchema = z.strictObject({
  /** The contributing source, lower case, at most 32 characters; the list names it with each origin. */
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/, 'must be a lower-case key of at most 32 characters'),
  /**
   * The origins of some of these publications of the service (at most one page of the list). A trusted read: no caller, no
   * permission. A publication the entry knows nothing about is left out.
   */
  origins:
    fn<
      (
        serviceId: string,
        publicationIds: readonly string[],
      ) => Promise<readonly PublicationOrigin[]>
    >(),
});
export type PublicationOriginEntry = z.output<typeof publicationOriginEntrySchema>;

/** One origin of a publication as the list shows it: the entry's id, its label and its hint. */
export interface OriginView {
  source: string;
  label: OriginText;
  hint: OriginText;
}

/** The entries in registry order; two with the same id stop the start. */
export function indexOrigins(entries: readonly PublicationOriginEntry[]): PublicationOriginEntry[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id))
      throw new Error(`bibliometrics: two publication origins have the id "${entry.id}"`);
    seen.add(entry.id);
  }
  return [...entries];
}

/**
 * Asks every entry about these publications of the service. The answer holds, for each publication, the origins in registry
 * order, at most one per entry; what was not asked about or is of a wrong shape is dropped, and an entry that throws counts as
 * one that answered nothing.
 */
export async function originsOf(
  entries: readonly PublicationOriginEntry[],
  serviceId: string,
  publicationIds: readonly string[],
  log: Pick<Logger, 'warn'>,
): Promise<Map<string, OriginView[]>> {
  const out = new Map<string, OriginView[]>();
  if (publicationIds.length === 0 || entries.length === 0) return out;
  const asked = new Set(publicationIds);
  const answers = await Promise.all(
    entries.map(async (entry) => {
      try {
        return { entry, origins: await entry.origins(serviceId, [...asked]) };
      } catch (error) {
        log.warn(
          { source: entry.id, serviceId, err: error },
          'bibliometrics: a publication origin could not be read',
        );
        return { entry, origins: [] as readonly PublicationOrigin[] };
      }
    }),
  );
  for (const { entry, origins } of answers) {
    const done = new Set<string>();
    for (const raw of Array.isArray(origins) ? origins : []) {
      const parsed = publicationOriginSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { publicationId, label, hint } = parsed.data;
      const id = publicationId.toLowerCase();
      if (!asked.has(id) || done.has(id)) continue;
      done.add(id);
      const list = out.get(id) ?? [];
      list.push({ source: entry.id, label, hint });
      out.set(id, list);
    }
  }
  return out;
}
