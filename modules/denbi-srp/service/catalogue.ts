// Every service of this instance, read through registry.services' trusted reads: the services of every provider (a provider
// is required, so that is every service). `listForPickerAsSystem` returns at most 200, which is not enough here. One query for
// the provider ids and one per provider: a few dozen queries on an instance of a few hundred services.
import { PROVIDER_ROLE, type ServicesPublic } from '@scorpion/registry-services/public';

export interface CatalogueService {
  id: string;
  slug: string;
  name: string;
  stage: string;
  /** The provider's organisation id. */
  providerId: string;
}

export type CatalogueReads = Pick<
  ServicesPublic,
  'listProviderIdsAsSystem' | 'listByOrganisationAsSystem'
>;

/** Every service, once each, in no particular order. **Trusted**: the caller checks the permission. */
export async function readAllServices(services: CatalogueReads): Promise<CatalogueService[]> {
  const byId = new Map<string, CatalogueService>();
  for (const providerId of await services.listProviderIdsAsSystem()) {
    for (const row of await services.listByOrganisationAsSystem(providerId, PROVIDER_ROLE))
      byId.set(row.id, {
        id: row.id,
        slug: row.slug,
        name: row.name,
        stage: row.stage,
        providerId,
      });
  }
  return [...byId.values()];
}
