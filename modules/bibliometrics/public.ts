// The only file other modules may import. It offers the permission ids, the limits, the names of the job, the event, the
// registries and the secret, the route definitions (for their contract tests in apps/server) and the service's type: osiris adds
// and removes publications through it (and reads `findByDoisAsSystem` and `findByIdsAsSystem`), and contributes "From OSIRIS"
// to `biblio.publicationOrigin`. Nothing reads `biblio_*` except through the service.
export {
  PERMISSION_READ,
  PERMISSION_RETRIEVAL,
  PERMISSION_WRITE,
  RESOURCE_SERVICE,
} from './service/permissions.ts';
export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './service/publications.ts';
export { DEMO_PUBLICATIONS } from './service/demo-seed.ts';
export {
  addPublicationRoute,
  datePublicationRoute,
  historyPointSchema,
  listPublicationsRoute,
  publicationHistoryRoute,
  publicationHistorySchema,
  publicationListSchema,
  publicationMetadataSchema,
  publicationSchema,
  refreshAcceptedSchema,
  refreshCitationsRoute,
  removePublicationRoute,
  retrievalStateSchema,
  serviceCitationsSchema,
  setRetrievalRoute,
} from './routes.ts';
export {
  HISTORY_MAX_POINTS,
  MANUAL_COOLDOWN_SECONDS,
  REFRESH_JOB,
  CITATIONS_UPDATED_EVENT,
} from './service/citations.ts';
export { CITATION_SOURCE_REGISTRY, OPENALEX_KEY_SECRET } from './service/sources.ts';
export {
  PUBLICATION_ORIGIN_REGISTRY,
  type OriginText,
  type PublicationOrigin,
  type PublicationOriginEntry,
} from './service/origins.ts';

import type { BibliometricsService } from './module.ts';

export type BibliometricsPublic = BibliometricsService;

declare module '@scorpion/kernel' {
  interface ModuleServices {
    bibliometrics: BibliometricsPublic;
  }
}
