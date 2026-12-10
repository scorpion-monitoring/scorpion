// "From OSIRIS" on the publications list (docs/osiris-publications-plan.md §10 item 2, decision D4): this module's entry of
// bibliometrics' registry `biblio.publicationOrigin`. bibliometrics asks it with a service's id and the ids of one page of its
// publications; it answers from `osiris_import` only (a trusted read of this module's own table, no caller, no OSIRIS request).
//
// - A publication the import added (an `owned` row) is **"From OSIRIS"**: the import mirrors it, so a change made here is
//   undone at the next import; it is changed in OSIRIS.
// - A publication a person added that OSIRIS lists too (a row made from a 409, not owned) is **"Also in OSIRIS"**: the import
//   never removes it, but if a person removes it here while OSIRIS still lists it, the next import adds it again (and then owns
//   it). The hint of "From OSIRIS" would be half wrong for it ("change it in OSIRIS" does not remove it), so it has its own.
// - A not-owned row whose held removal an admin kept ("dismissed") stands for an activity OSIRIS no longer lists: no label. The
//   next import deletes that row.
//
// When two activities stand for one publication, an owned row wins.
import type { PublicationOrigin } from '@scorpion/bibliometrics/public';
import type { ModuleContext } from '@scorpion/kernel';
import { and, eq, inArray } from 'drizzle-orm';
import { heldRemoval, importRow } from '../db/schema.ts';

/** The id of the entry (and the `source` the list names). */
export const ORIGIN_SOURCE = 'osiris';

export const FROM_OSIRIS = {
  label: { en: 'From OSIRIS', de: 'Aus OSIRIS' },
  hint: {
    en: 'Change this publication in OSIRIS; it comes back at the next import otherwise.',
    de: 'Ändern Sie diese Publikation in OSIRIS; sonst kommt sie beim nächsten Import zurück.',
  },
} as const;

export const ALSO_IN_OSIRIS = {
  label: { en: 'Also in OSIRIS', de: 'Auch in OSIRIS' },
  hint: {
    en: 'Added here, and OSIRIS lists it too: removed here, it comes back at the next import while OSIRIS lists it.',
    de: 'Hier hinzugefügt und auch in OSIRIS verzeichnet: Hier entfernt, kommt sie beim nächsten Import zurück, solange OSIRIS sie führt.',
  },
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The origins of these publications of the service: what `biblio.publicationOrigin` asks. */
export async function originsOf(
  ctx: Pick<ModuleContext, 'db'>,
  serviceId: string,
  publicationIds: readonly string[],
): Promise<PublicationOrigin[]> {
  if (!UUID.test(serviceId)) return [];
  const wanted = [
    ...new Set(publicationIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase())),
  ];
  if (wanted.length === 0) return [];
  const service = serviceId.toLowerCase();
  const rows = await ctx.db
    .select({
      publicationId: importRow.publicationId,
      activityId: importRow.activityId,
      owned: importRow.owned,
    })
    .from(importRow)
    .where(and(eq(importRow.serviceId, service), inArray(importRow.publicationId, wanted)));
  if (rows.length === 0) return [];
  const kept = new Set(
    (
      await ctx.db
        .select({ activityId: heldRemoval.activityId, publicationId: heldRemoval.publicationId })
        .from(heldRemoval)
        .where(
          and(
            eq(heldRemoval.serviceId, service),
            eq(heldRemoval.decision, 'dismissed'),
            inArray(heldRemoval.publicationId, wanted),
          ),
        )
    ).map((row) => `${row.publicationId}/${row.activityId}`),
  );
  const owned = new Map<string, boolean>();
  for (const row of rows) {
    if (row.publicationId === null) continue;
    if (!row.owned && kept.has(`${row.publicationId}/${row.activityId}`)) continue;
    owned.set(row.publicationId, (owned.get(row.publicationId) ?? false) || row.owned);
  }
  return [...owned].map(([publicationId, isOwned]) => ({
    publicationId,
    ...(isOwned ? FROM_OSIRIS : ALSO_IN_OSIRIS),
  }));
}
