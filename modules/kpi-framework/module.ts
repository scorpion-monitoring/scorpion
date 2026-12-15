import { z } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import { defineModule, type Db } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import {
  FACET_REGISTRY,
  FIELD_TYPE_REGISTRY,
  WIZARD_STEP_REGISTRY,
} from '@scorpion/registry-services/public';
import { registerKpiRoutes } from './routes.ts';
import { registerRdfRoutes } from './routes-rdf.ts';
import { registerV1Routes } from './routes-v1.ts';
import {
  INDICATOR_USAGE_REGISTRY,
  indicatorUsageEntrySchema,
  type IndicatorUsageEntry,
} from './service/indicator-usage.ts';
import { kpisInPeriod, type KpisInPeriod } from './service/history.ts';
import {
  effectiveIndicatorsAsSystem,
  evaluationOfServiceAsSystem,
  indicatorsByIdAsSystem,
  mainStateAsSystem,
  servicesOfSetAsSystem,
  type EffectiveIndicatorRow,
  type EvaluationOfService,
  type IndicatorRowAsSystem,
  type MainStateAsSystem,
} from './service/trusted.ts';
import { iriBaseOf } from './service/shared.ts';
import { createEvaluationService, type EvaluationService } from './service/evaluation.ts';
import { createIndicatorsService, type IndicatorsService } from './service/indicators.ts';
import {
  PERMISSION_INDICATOR_MANAGE,
  PERMISSION_INDICATOR_READ,
  PERMISSION_SERVICE_KPIS_EDIT,
  PERMISSION_SET_MANAGE,
  PERMISSION_SET_READ,
  PERMISSION_V1_READ,
  RESOURCE_SERVICE,
} from './service/permissions.ts';
import { createRdfService, type RdfService } from './service/rdf-model.ts';
import { createV1Service, type V1Service } from './service/v1.ts';
import { createSetsService, type SetsService } from './service/sets.ts';
import {
  kpiMainFacet,
  kpiPolicy,
  kpiSetFacet,
  kpiSetFieldType,
  kpiSetStep,
} from './service/contributions.ts';
import {
  createKpisWriter,
  createServiceKpisService,
  type KpisWriter,
  type ServiceKpisService,
} from './service/service-kpis.ts';
import { settingsSchema, type KpiFrameworkSettings } from './settings-schema.ts';
import { KPI_NAV, KPI_ROUTES } from './ui/routes.ts';
import {
  SEED_VALUE_TYPES,
  VALUE_TYPE_REGISTRY,
  valueTypeEntrySchema,
  type ValueTypeEntry,
} from './service/value-types.ts';
import { createDemoSeed, type FrameworkDemoDeps } from './service/demo-seed.ts';
import {
  createUsageChecks,
  VOCABULARY_REGISTRY,
  vocabularyContributions,
  type UsageChecks,
} from './service/vocabularies.ts';

export { settingsSchema, type KpiFrameworkSettings } from './settings-schema.ts';

export type { IndicatorsService } from './service/indicators.ts';
export type { SetsService } from './service/sets.ts';
export type { EvaluationService } from './service/evaluation.ts';
export type { ServiceKpisService } from './service/service-kpis.ts';

/** What the module registers as its service: the services and the value types. */
export interface KpiFrameworkService {
  indicators: IndicatorsService;
  sets: SetsService;
  evaluation: EvaluationService;
  /** The KPI sets (main and additional) and the extra indicators of a service. */
  serviceKpis: ServiceKpisService;
  /** The reads of the public API. */
  v1: V1Service;
  /** The indicators and KPI sets as RIMO-shaped Turtle and JSON-LD. */
  rdf: RdfService;
  /** The registered value types (this module's five and any a module contributed), by id. */
  listValueTypes(): readonly ValueTypeEntry[];
  findValueType(id: string): ValueTypeEntry | undefined;
  /**
   * The KPIs a service had in a month (`YYYY-MM` or `YYYY-MM-DD`), as the history records them: the state at the **end** of that
   * month, or `null` when the history holds none for it (ADR-0041 Decision 3). A trusted read for other modules (M11, M12): it
   * checks no permission and names no caller; the caller checks its own.
   */
  kpisInPeriod(serviceId: string, period: string): Promise<KpisInPeriod | null>;
  /**
   * The effective KPI set of a service with the value type, unit and bounds of each indicator (M10 sprint 2, ADR-0041). A trusted
   * read: it checks no permission and names no caller, so a writer of values (`kpi.ingestion`) calls it after its own scoped
   * check and a token needs no scope of the reads of this module. `[]` for a service without KPIs or one that does not exist.
   */
  effectiveIndicatorsAsSystem(serviceId: string): Promise<EffectiveIndicatorRow[]>;
  /**
   * Indicators by id with their name, IRI, value type and unit, for the reads of measurements, which show a value of an indicator
   * the service has since dropped (M10 sprint 2, ADR-0041 "Amended in sprint 2"). A trusted read like the one above.
   */
  indicatorsByIdAsSystem(ids: readonly string[]): Promise<IndicatorRowAsSystem[]>;
  /**
   * The main set a service has now and the evaluation of that set (M12 sprint 2): `null` for a service with no set, `headline: null` for a set with no
   * evaluation. The current evaluation, whatever year the caller asks about. A trusted read like the ones above.
   */
  evaluationOfServiceAsSystem(serviceId: string): Promise<EvaluationOfService | null>;
  /**
   * The ids of the services that have a set as their main or an additional set, each once, by id, at most 5 000 (M12 sprint 2; both
   * kinds since M16d, the rule of the facet `kpi-set`). A trusted read: no permission, ids only.
   */
  servicesOfSetAsSystem(setId: string): Promise<string[]>;
  /**
   * Whether the main set of a service is confirmed, by whom, and who last changed it (M16d); `null` without a main set. A trusted
   * read like the ones above, for `denbi.srp`, which must tell a main set it wrote from one a person chose.
   */
  mainStateAsSystem(serviceId: string): Promise<MainStateAsSystem | null>;
}

// The service types of the dependencies shape `ctx.deps`.
export type KpiFrameworkDependencies = [AuthzService, SettingsService, ServicesPublic];

const uuid = z.uuid();
const actorId = z.uuid().nullable();
const fieldNames = z.array(z.string().min(1).max(64)).max(30);

/** Builds the manifest. The default export is the one a profile uses. */
export function createKpiFrameworkModule() {
  // The `usage` checks need the database, which exists only once the module starts; the manifest's
  // contribution reaches them through this closure (the pattern of registry.services' `stage`).
  let usage: UsageChecks | undefined;
  // The same for what the contributions to registry.services need: the database, the writer of the KPIs and
  // the question "is this user a member of the service's provider" (answered by registry.services).
  let database: Db | undefined;
  let writer: KpisWriter | undefined;
  let isProviderManager: ServicesPublic['isProviderManagerAsSystem'] | undefined;
  // What the demo seed calls, set when the services are built.
  let demoParts: FrameworkDemoDeps | undefined;
  const need = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('kpi.framework: asked before start');
    return value;
  };

  return defineModule<
    KpiFrameworkService,
    'core.authz' | 'core.settings' | 'registry.services',
    never,
    KpiFrameworkSettings
  >({
    id: 'kpi.framework',
    displayName: 'KPI framework',
    version: '0.1.0',
    // `kpif_indicator`, not `kpi_framework_indicator`; `kpi.ingestion` uses `kpii_` (ADR 0004, ADR-0040).
    tablePrefix: 'kpif_',

    permissions: {
      [PERMISSION_INDICATOR_READ]: {
        description: 'Read indicators and the registered value types',
      },
      [PERMISSION_INDICATOR_MANAGE]: {
        description: 'Create, change and delete indicators',
      },
      [PERMISSION_SET_READ]: {
        description: 'Read KPI sets, their indicators and their evaluation',
      },
      [PERMISSION_SET_MANAGE]: {
        description:
          'Create, change and delete KPI sets, replace their indicators and set their evaluation',
      },
      [PERMISSION_SERVICE_KPIS_EDIT]: {
        scope: RESOURCE_SERVICE,
        description:
          'Change the KPI sets and the extra indicators of a service after it was created, and confirm its main KPI set (Admin, and the approved managers of the service provider through the policy `service.member`)',
      },
      [PERMISSION_V1_READ]: {
        description:
          'Read the KPI sets (`GET /api/v1/categories`), the indicators (`GET /api/v1/indicators`) and the RDF of both (`GET /api/v1/kpi/rimo.ttl` and `.jsonld`) through the public API, with a token that holds this scope',
      },
    },

    settings: settingsSchema,

    schema: () => import('./db/schema.ts'),
    migrations: new URL('./migrations', import.meta.url),

    events: {
      // Ids and the names of the changed fields, never a name, a description or a value (a test checks it).
      emits: {
        'kpi.indicator.changed@1': z.strictObject({
          indicatorId: uuid,
          change: z.enum(['created', 'updated', 'deleted']),
          fields: fieldNames,
          actorId,
        }),
        // `fields` names `indicators` when the rows of the set changed and `evaluation` when its headline did.
        'kpi.set.changed@1': z.strictObject({
          setId: uuid,
          change: z.enum(['created', 'updated', 'deleted']),
          fields: fieldNames,
          actorId,
        }),
        // `setId` is the main set. `fields` names `set`, `additionalSets`, `extras` and `main` (the main set was confirmed or
        // proposed); the ids of the additional sets and the extras are not in the payload.
        'kpi.serviceSet.changed@1': z.strictObject({
          serviceId: uuid,
          setId: uuid.nullable(),
          fields: fieldNames,
          actorId,
        }),
      },
    },

    // Other modules contribute a value type (a rating, a currency) without a change here.
    registries: {
      [VALUE_TYPE_REGISTRY]: valueTypeEntrySchema,
      // A module that keeps rows about an indicator says how many, so the delete of an indicator can refuse (409).
      [INDICATOR_USAGE_REGISTRY]: indicatorUsageEntrySchema,
    },

    // The pages (Svelte) are loaded by the web app only; the manifest names the part a server can read (the routes and texts, ui/pages.ts).
    ui: () => import('./ui/pages.ts'),

    contributes: {
      [VALUE_TYPE_REGISTRY]: SEED_VALUE_TYPES,
      [VOCABULARY_REGISTRY]: vocabularyContributions(() => usage),
      // The pages and their links; entries for registries of core.ui-shell, an optional peer.
      'ui.routes': KPI_ROUTES,
      'ui.nav': KPI_NAV,
      // Every signed-in person may read indicators and sets; `manage` stays with Admin, who holds every
      // declared permission without a grant (core.authz).
      'authz.defaultRole': [
        {
          role: 'user',
          permissions: [PERMISSION_INDICATOR_READ, PERMISSION_SET_READ, PERMISSION_V1_READ],
        },
      ],
      // The wizard step and its field type, the facet and the policy of the scoped permission (ADR-0040 addendum).
      [FIELD_TYPE_REGISTRY]: [
        kpiSetFieldType({ db: () => need(database), writer: () => need(writer) }),
      ],
      [WIZARD_STEP_REGISTRY]: [kpiSetStep],
      [FACET_REGISTRY]: [kpiSetFacet({ db: () => need(database) }), kpiMainFacet()],
      'authz.resourcePolicy': [
        kpiPolicy({
          isProviderManager: () => (userId, serviceId) =>
            need(isProviderManager)(userId, serviceId),
        }),
      ],
    },

    // `scorpion seed --demo`: example indicators, a KPI set and the set on the demo services (ADR-0046).
    demoSeed: (ctx, demo) => createDemoSeed(() => need(demoParts))(ctx, demo),

    services: (ctx) => {
      usage = createUsageChecks(ctx.db);
      database = ctx.db;
      writer = createKpisWriter(ctx);
      isProviderManager = ctx.deps['registry.services'].isProviderManagerAsSystem;
      const types = ctx.registry(VALUE_TYPE_REGISTRY) as ValueTypeEntry[];
      const byId = new Map<string, ValueTypeEntry>();
      for (const entry of types) {
        if (byId.has(entry.id))
          throw new Error(`kpi.framework: the value type "${entry.id}" is contributed twice`);
        byId.set(entry.id, entry);
      }
      const all = [...byId.values()];
      const authz = ctx.deps['core.authz'];
      const settings = ctx.deps['core.settings'];
      const valueTypes = () => all;
      const indicators = createIndicatorsService(ctx, {
        authz,
        settings,
        valueTypes,
        usage: () => usageEntries,
      });
      const sets = createSetsService(ctx, { authz, settings });
      const serviceKpis = createServiceKpisService(
        ctx,
        { authz, services: ctx.deps['registry.services'] },
        writer,
      );
      demoParts = { indicators, sets, serviceKpis, services: ctx.deps['registry.services'] };
      const usageEntries = ctx.registry(INDICATOR_USAGE_REGISTRY) as IndicatorUsageEntry[];
      return {
        indicators,
        sets,
        evaluation: createEvaluationService(ctx, { authz, settings, valueTypes }),
        v1: createV1Service(ctx, { authz, services: ctx.deps['registry.services'] }),
        rdf: createRdfService(ctx, { authz }),
        serviceKpis,
        listValueTypes: valueTypes,
        findValueType: (id) => byId.get(id),
        kpisInPeriod: (serviceId, period) => kpisInPeriod(ctx.db, serviceId, period),
        effectiveIndicatorsAsSystem: (serviceId) => effectiveIndicatorsAsSystem(ctx.db, serviceId),
        indicatorsByIdAsSystem: (ids) => indicatorsByIdAsSystem(ctx.db, iriBaseOf(ctx), ids),
        evaluationOfServiceAsSystem: (serviceId) => evaluationOfServiceAsSystem(ctx.db, serviceId),
        servicesOfSetAsSystem: (setId) => servicesOfSetAsSystem(ctx.db, setId),
        mainStateAsSystem: (serviceId) => mainStateAsSystem(ctx.db, serviceId),
      };
    },

    routes: (r) => {
      registerKpiRoutes(r, r.service<KpiFrameworkService>());
      registerV1Routes(r, r.service<KpiFrameworkService>().v1);
      registerRdfRoutes(r, r.service<KpiFrameworkService>().rdf);
    },
  });
}

export default createKpiFrameworkModule();
