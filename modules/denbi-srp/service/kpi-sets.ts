// The KPI sets of kpi.framework by slug, read page by page as the caller (the sync's account, or the admin on the mappings page).
import type { Actor } from '@scorpion/contracts';
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';

const PAGE_SIZE = 100;

/** Every KPI set's id by its slug in lower case (slugs are compared without case, as the setting is). */
export async function setIdsBySlug(
  sets: Pick<KpiFrameworkPublic['sets'], 'list'>,
  actor: Actor,
): Promise<Map<string, string>> {
  const bySlug = new Map<string, string>();
  for (let page = 0; ; page++) {
    const { sets: found, total } = await sets.list(actor, {}, { page, pageSize: PAGE_SIZE });
    for (const set of found) bySlug.set(set.slug.toLowerCase(), set.id);
    if (found.length === 0 || (page + 1) * PAGE_SIZE >= total) break;
  }
  return bySlug;
}
