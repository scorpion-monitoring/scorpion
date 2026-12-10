// The EDAM topics of a synced service in its Schema.org profile (spec §5.4, plan §9 item 2): this module's one entry of
// registry.services' `service.profileContributor`. It builds the whole `category` value (no configured field and no other
// module sets it) from the topics the sync stored (`denbi_srp_edam_term`, kind `topic`).
//
// Each topic is its EDAM URI as a string (`http://edamontology.org/topic_0080`): Schema.org's `category` takes a URL, and the
// builder (registry.services' `propertyValue`) and the public v1 schema.org route accept a string or a list of strings only. A
// `DefinedTerm` with the label would widen that response's type, which the OpenAPI diff counts as breaking (a v2 question, in the
// backlog). The labels stay in the module's table. EDAM operations are stored and never exposed (spec §5.4, plan §12).
import type { ProfileContributorEntry } from '@scorpion/registry-services/public';
import { and, asc, eq, sql } from 'drizzle-orm';
import { edamTerm } from '../db/schema.ts';

/** The contributor's id (registry.services reports a dropped property under it). */
export const EDAM_CONTRIBUTOR_ID = 'denbi-srp-edam';

/** The most items one property may hold (registry.services' `MAX_PROPERTY_ITEMS`): more, and the builder drops the property. */
export const MAX_TOPICS = 50;

export const edamContributor: ProfileContributorEntry = {
  id: EDAM_CONTRIBUTOR_ID,
  async contribute(service, { db }) {
    const rows = await db
      .select({ uri: edamTerm.uri })
      .from(edamTerm)
      .where(
        and(
          eq(edamTerm.serviceId, service.id),
          eq(edamTerm.kind, 'topic'),
          // A URI is data of another system: only a web address goes into the public profile.
          sql`${edamTerm.uri} ~* '^https?://[^[:space:]]+$'`,
        ),
      )
      .orderBy(asc(edamTerm.uri))
      .limit(MAX_TOPICS);
    // No topic: no property at all, never an empty list.
    return rows.length === 0 ? {} : { category: rows.map((row) => row.uri) };
  },
};
