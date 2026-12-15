// The HTTP routes of kpi.framework (internal API): indicators, KPI sets, their rows and evaluation, and the value
// types. Thin: Zod parses, one service call, the result is mapped. Every route has a permission and the service
// checks it again (CLAUDE.md, security rules). Writes are audited.
import {
  createRoute,
  listEnvelope,
  paginate,
  z,
  type AppEnv,
  type RouteHandler,
} from '@scorpion/contracts';
import type { RouteRegistrar } from '@scorpion/kernel';
import type { KpiFrameworkService } from './module.ts';
import type { ServiceKpisView } from './service/service-kpis.ts';
import {
  confirmMainSchema,
  createIndicatorSchema,
  createSetSchema,
  evaluationSchema,
  indicatorListQuery,
  serviceKpisSchema,
  setIndicatorsSchema,
  setListQuery,
  updateIndicatorSchema,
  updateSetSchema,
} from './service/input.ts';
import type { IndicatorView, ValueTypeView } from './service/indicators.ts';
import {
  PERMISSION_INDICATOR_MANAGE,
  PERMISSION_INDICATOR_READ,
  PERMISSION_SET_MANAGE,
  PERMISSION_SET_READ,
} from './service/permissions.ts';
import type { EvaluationView, SetSummary, SetView } from './service/sets.ts';

const ok = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  required: true as const,
  content: { 'application/json': { schema } },
});
const idParam = z.object({ id: z.uuid() });

const indicatorSchema = z.object({
  id: z.string(),
  slug: z.string().describe('Never changes; the identifier is built from it.'),
  iri: z
    .string()
    .describe('The identifier of the indicator. It identifies; it does not dereference.'),
  name: z.string(),
  description: z.string().nullable(),
  example: z.string().nullable(),
  qualitative: z.boolean(),
  valueType: z
    .string()
    .describe('A key of the registry `kpi.valueType` (see `GET /kpi/value-types`).'),
  unit: z.string().nullable().describe('A term of the vocabulary `kpi.unit`.'),
  min: z.number().nullable(),
  max: z.number().nullable(),
  thematic: z.string().describe('A term of the vocabulary `thematic-category`.'),
  measuredBy: z.array(z.string()).describe('Terms of the vocabulary `kpi.measured-by`.'),
  canBeAutomatedBy: z.array(z.string()).describe('Terms of the vocabulary `kpi.automation-tool`.'),
  setCount: z.number().int().describe('In how many KPI sets the indicator is a row.'),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
});

const setSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  iri: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rimoCategory: z.string().nullable().describe('A term of the vocabulary `kpi.service-category`.'),
  indicatorCount: z.number().int(),
  necessityCounts: z
    .record(z.string(), z.number().int())
    .describe('Rows per term of the vocabulary `necessity`.'),
  hasEvaluation: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

const evaluationOutSchema = z.object({
  setId: z.string(),
  indicatorId: z.string(),
  aggregate: z.string().describe('A term of the vocabulary `aggregate`.'),
  updatedAt: z.iso.datetime(),
});

const setSchema = setSummarySchema.extend({
  indicators: z.array(
    z.object({
      indicatorId: z.string(),
      slug: z.string(),
      name: z.string(),
      necessity: z.string().describe('A term of the vocabulary `necessity`.'),
      valueType: z.string(),
      unit: z.string().nullable(),
      thematic: z.string(),
      qualitative: z.boolean(),
    }),
  ),
  evaluation: evaluationOutSchema.nullable(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
});

const valueTypeSchema = z.object({
  id: z.string(),
  labels: z.object({ en: z.string(), de: z.string().optional() }),
  numeric: z
    .boolean()
    .describe('Whether the type has an order: only then may an indicator have `min` and `max`.'),
  range: z
    .object({ min: z.number().optional(), max: z.number().optional() })
    .optional()
    .describe('The range the type allows by itself (a percentage is 0 to 100).'),
  input: z
    .object({
      kind: z.enum(['number', 'text']),
      step: z.union([z.number(), z.literal('any')]).optional(),
      pattern: z.string().optional(),
      hint: z.string().optional(),
    })
    .optional()
    .describe(
      'How a form asks for a value: a number input (with its `step`) or a text input (with a `pattern` and a `hint`). Absent: a number input for a numeric type, text otherwise. The server still judges every value.',
    ),
  aggregates: z
    .array(z.string())
    .describe('The terms of `aggregate` that make sense for the type.'),
});

const evaluationReadSchema = z.object({
  evaluation: evaluationOutSchema.nullable().describe('`null` while the set has no headline.'),
});

const R422 = {
  description:
    'Invalid input; `errors` names every bad path (an unknown term, a bound the value type does not allow, …).',
};

// ----- indicators -----------------------------------------------------------------------------------

export const listIndicatorsRoute = createRoute({
  method: 'get',
  path: '/kpi/indicators',
  permission: PERMISSION_INDICATOR_READ,
  request: { query: indicatorListQuery },
  responses: {
    200: ok('Indicators by the sort key, then name, then id.', listEnvelope(indicatorSchema)),
    422: R422,
  },
});

export const createIndicatorRoute = createRoute({
  method: 'post',
  path: '/kpi/indicators',
  permission: PERMISSION_INDICATOR_MANAGE,
  audit: true,
  request: { body: body(createIndicatorSchema) },
  responses: {
    201: ok('The indicator.', indicatorSchema),
    409: { description: 'The name or the slug is taken (the field is named).' },
    422: R422,
  },
});

export const getIndicatorRoute = createRoute({
  method: 'get',
  path: '/kpi/indicators/{id}',
  permission: PERMISSION_INDICATOR_READ,
  request: { params: idParam },
  responses: {
    200: ok('One indicator.', indicatorSchema),
    404: { description: 'No such indicator.' },
  },
});

export const updateIndicatorRoute = createRoute({
  method: 'put',
  path: '/kpi/indicators/{id}',
  permission: PERMISSION_INDICATOR_MANAGE,
  audit: true,
  request: { params: idParam, body: body(updateIndicatorSchema) },
  responses: {
    200: ok(
      'The indicator after the change. A field left out is cleared; the slug never changes.',
      indicatorSchema,
    ),
    404: { description: 'No such indicator.' },
    409: {
      description:
        'The name is taken, or a KPI set uses the indicator as its headline with an aggregate that the new value type does not allow.',
    },
    422: R422,
  },
});

export const deleteIndicatorRoute = createRoute({
  method: 'delete',
  path: '/kpi/indicators/{id}',
  permission: PERMISSION_INDICATOR_MANAGE,
  audit: true,
  request: { params: idParam },
  responses: {
    204: { description: 'Deleted.' },
    404: { description: 'No such indicator.' },
    409: {
      description:
        '`kpi-in-use`: a KPI set (or an evaluation) still uses it. The problem names the module and the count.',
    },
  },
});

export const listValueTypesRoute = createRoute({
  method: 'get',
  path: '/kpi/value-types',
  permission: PERMISSION_INDICATOR_READ,
  responses: {
    200: ok('The registered value types, by id, all on page 0.', listEnvelope(valueTypeSchema)),
  },
});

// ----- KPI sets -------------------------------------------------------------------------------------

export const listSetsRoute = createRoute({
  method: 'get',
  path: '/kpi/sets',
  permission: PERMISSION_SET_READ,
  request: { query: setListQuery },
  responses: {
    200: ok('KPI sets by the sort key, then name, then id.', listEnvelope(setSummarySchema)),
    422: R422,
  },
});

export const createSetRoute = createRoute({
  method: 'post',
  path: '/kpi/sets',
  permission: PERMISSION_SET_MANAGE,
  audit: true,
  request: { body: body(createSetSchema) },
  responses: {
    201: ok('The KPI set, without indicators.', setSchema),
    409: { description: 'The name or the slug is taken (the field is named).' },
    422: R422,
  },
});

export const getSetRoute = createRoute({
  method: 'get',
  path: '/kpi/sets/{id}',
  permission: PERMISSION_SET_READ,
  request: { params: idParam },
  responses: {
    200: ok('One KPI set with its indicators and its evaluation.', setSchema),
    404: { description: 'No such KPI set.' },
  },
});

export const updateSetRoute = createRoute({
  method: 'put',
  path: '/kpi/sets/{id}',
  permission: PERMISSION_SET_MANAGE,
  audit: true,
  request: { params: idParam, body: body(updateSetSchema) },
  responses: {
    200: ok(
      'The KPI set after the change. A field left out is cleared; the slug never changes.',
      setSchema,
    ),
    404: { description: 'No such KPI set.' },
    409: { description: 'The name is taken.' },
    422: R422,
  },
});

export const deleteSetRoute = createRoute({
  method: 'delete',
  path: '/kpi/sets/{id}',
  permission: PERMISSION_SET_MANAGE,
  audit: true,
  request: { params: idParam },
  responses: {
    204: { description: 'Deleted, with its rows and its evaluation.' },
    404: { description: 'No such KPI set.' },
    409: { description: '`kpi-in-use`: a service uses the set, as its main or an additional one.' },
  },
});

export const setIndicatorsRoute = createRoute({
  method: 'put',
  path: '/kpi/sets/{id}/indicators',
  permission: PERMISSION_SET_MANAGE,
  audit: true,
  request: { params: idParam, body: body(setIndicatorsSchema) },
  responses: {
    200: ok(
      'The set after the change. The rows listed replace the rows the set had, in one transaction; an indicator not listed is removed, and the evaluation with it when it was the headline.',
      setSchema,
    ),
    404: { description: 'No such KPI set.' },
    409: { description: 'An indicator of the list was deleted while the request ran.' },
    422: {
      description:
        'An unknown indicator, an indicator listed twice, or a necessity that is not an active term (an empty one included); `errors` names `indicators[i].indicatorId` or `indicators[i].necessity`.',
    },
  },
});

export const getEvaluationRoute = createRoute({
  method: 'get',
  path: '/kpi/sets/{id}/evaluation',
  permission: PERMISSION_SET_READ,
  request: { params: idParam },
  responses: {
    200: ok('The headline of the set.', evaluationReadSchema),
    404: { description: 'No such KPI set.' },
  },
});

export const setEvaluationRoute = createRoute({
  method: 'put',
  path: '/kpi/sets/{id}/evaluation',
  permission: PERMISSION_SET_MANAGE,
  audit: true,
  request: { params: idParam, body: body(evaluationSchema) },
  responses: {
    200: ok('The headline after the change.', evaluationOutSchema),
    404: { description: 'No such KPI set.' },
    422: {
      description:
        'The indicator is not in the set, the aggregate does not fit its value type, or the aggregate is not an active term.',
    },
  },
});

// ----- the mappers: field by field, so a column added to a table later is not exposed by accident ---

const indicatorOut = (v: IndicatorView) => ({
  id: v.id,
  slug: v.slug,
  iri: v.iri,
  name: v.name,
  description: v.description,
  example: v.example,
  qualitative: v.qualitative,
  valueType: v.valueType,
  unit: v.unit,
  min: v.min,
  max: v.max,
  thematic: v.thematic,
  measuredBy: v.measuredBy,
  canBeAutomatedBy: v.canBeAutomatedBy,
  setCount: v.setCount,
  createdAt: v.createdAt.toISOString(),
  updatedAt: v.updatedAt.toISOString(),
  createdBy: v.createdBy,
  updatedBy: v.updatedBy,
});

const setSummaryOut = (v: SetSummary) => ({
  id: v.id,
  slug: v.slug,
  iri: v.iri,
  name: v.name,
  description: v.description,
  rimoCategory: v.rimoCategory,
  indicatorCount: v.indicatorCount,
  necessityCounts: v.necessityCounts,
  hasEvaluation: v.hasEvaluation,
  createdAt: v.createdAt.toISOString(),
  updatedAt: v.updatedAt.toISOString(),
});

const evaluationOut = (v: EvaluationView) => ({
  setId: v.setId,
  indicatorId: v.indicatorId,
  aggregate: v.aggregate,
  updatedAt: v.updatedAt.toISOString(),
});

const setOut = (v: SetView) => ({
  ...setSummaryOut(v),
  indicators: v.indicators.map((row) => ({
    indicatorId: row.indicatorId,
    slug: row.slug,
    name: row.name,
    necessity: row.necessity,
    valueType: row.valueType,
    unit: row.unit,
    thematic: row.thematic,
    qualitative: row.qualitative,
  })),
  evaluation: v.evaluation ? evaluationOut(v.evaluation) : null,
  createdBy: v.createdBy,
  updatedBy: v.updatedBy,
});

const valueTypeOut = (v: ValueTypeView) => ({
  id: v.id,
  labels: v.labels.de === undefined ? { en: v.labels.en } : { en: v.labels.en, de: v.labels.de },
  numeric: v.numeric,
  ...(v.range && { range: v.range }),
  ...(v.input && { input: v.input }),
  aggregates: v.aggregates,
});

// ----- the KPIs of a service -----------------------------------------------------------------------

const effectiveIndicatorSchema = z.object({
  indicatorId: z.string(),
  slug: z.string(),
  name: z.string(),
  valueType: z.string(),
  unit: z.string().nullable().describe('A term of the vocabulary `kpi.unit`.'),
  thematic: z.string(),
  qualitative: z.boolean(),
});

const setOfServiceSchema = z.object({
  id: z.string(),
  slug: z.string(),
  iri: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rimoCategory: z.string().nullable(),
});

const serviceKpisOutSchema = z.object({
  serviceId: z.string(),
  set: setOfServiceSchema
    .nullable()
    .describe('The main KPI set of the service; `null` while it has none.'),
  main: z
    .enum(['proposed', 'confirmed'])
    .nullable()
    .describe(
      'Whether a person confirmed the main set or it is only proposed; `null` while the service has none.',
    ),
  additionalSets: z
    .array(setOfServiceSchema)
    .describe('The KPI sets the service has beyond its main one, by name.'),
  rows: z
    .array(
      effectiveIndicatorSchema.extend({
        necessity: z
          .string()
          .describe(
            'A term of the vocabulary `necessity`: the strongest that a set of the service gives the indicator; `optional` for an extra.',
          ),
        source: z.enum(['set', 'extra']),
        sets: z
          .array(z.object({ setId: z.string(), necessity: z.string() }))
          .describe(
            'The sets of the service that contain the indicator, with the necessity each gives it: the main set first, then by name. Empty for an extra.',
          ),
      }),
    )
    .describe(
      'The effective KPI set: the rows of all sets of the service, each indicator once, then the extras that no set contains.',
    ),
  extras: z
    .array(effectiveIndicatorSchema)
    .describe('The indicators the service chose beyond its sets.'),
  canEdit: z
    .boolean()
    .describe(
      'Whether the caller may change them (Admin, or an approved manager of the provider).',
    ),
});

const serviceIdParam = z.object({ id: z.uuid().describe('The id of the service.') });

export const getServiceKpisRoute = createRoute({
  method: 'get',
  path: '/kpi/services/{id}/kpis',
  permission: PERMISSION_SET_READ,
  request: { params: serviceIdParam },
  responses: {
    200: ok('The KPI sets, the extras and the effective set of the service.', serviceKpisOutSchema),
    404: { description: 'No such service.' },
  },
});

export const setServiceKpisRoute = createRoute({
  method: 'put',
  path: '/kpi/services/{id}/kpis',
  // Delegated (ADR-0034): the route needs only the plain read permission, which every signed-in person holds;
  // the service checks the scoped `kpi.framework.service.kpis.edit` against this service, so a member of the
  // provider passes and a member of another provider does not. The order is 404, 403, 422.
  permission: PERMISSION_SET_READ,
  audit: true,
  request: { params: serviceIdParam, body: body(serviceKpisSchema) },
  responses: {
    200: ok(
      'The KPIs after the change. The sets and the extras are replaced (managers of the provider and administrators only); `additionalSetIds` left out keeps the additional sets; an extra that a set contains is dropped. A different main set is confirmed by this change.',
      serviceKpisOutSchema,
    ),
    403: { description: 'The caller may not change the KPIs of this service.' },
    404: { description: 'No such service.' },
    409: { description: 'The set or an indicator was deleted while the request ran.' },
    422: R422,
  },
});

export const confirmMainSetRoute = createRoute({
  method: 'post',
  path: '/kpi/services/{id}/kpis/main',
  // Delegated (ADR-0034), as `PUT /kpi/services/{id}/kpis`: the service checks the scoped permission, 404, 403, then 422.
  permission: PERMISSION_SET_READ,
  audit: true,
  request: { params: serviceIdParam, body: body(confirmMainSchema) },
  responses: {
    200: ok(
      'The KPIs after the change. The named set is the confirmed main set; when it was an additional one, the two changed places, so the KPIs are the same.',
      serviceKpisOutSchema,
    ),
    403: { description: 'The caller may not change the KPIs of this service.' },
    404: { description: 'No such service.' },
    422: R422,
  },
});

const serviceKpisOut = (v: ServiceKpisView) => ({
  serviceId: v.serviceId,
  set: v.set,
  main: v.main,
  additionalSets: v.additionalSets,
  rows: v.rows.map((row) => ({
    indicatorId: row.indicatorId,
    slug: row.slug,
    name: row.name,
    valueType: row.valueType,
    unit: row.unit,
    thematic: row.thematic,
    qualitative: row.qualitative,
    necessity: row.necessity,
    source: row.source,
    sets: row.sets,
  })),
  extras: v.extras.map((row) => ({
    indicatorId: row.indicatorId,
    slug: row.slug,
    name: row.name,
    valueType: row.valueType,
    unit: row.unit,
    thematic: row.thematic,
    qualitative: row.qualitative,
  })),
  canEdit: v.canEdit,
});

export function registerKpiRoutes(r: RouteRegistrar, service: KpiFrameworkService) {
  r.internal(listIndicatorsRoute, (async (c) => {
    const { page, pageSize, ...filter } = c.req.valid('query');
    const { indicators, total } = await service.indicators.list(c.get('actor'), filter, {
      page,
      pageSize,
    });
    return c.json(paginate({ page, pageSize }, total, indicators.map(indicatorOut)), 200);
  }) satisfies RouteHandler<typeof listIndicatorsRoute, AppEnv>);

  r.internal(listValueTypesRoute, (async (c) => {
    const types = (await service.indicators.valueTypes(c.get('actor'))).map(valueTypeOut);
    return c.json(
      paginate({ page: 0, pageSize: Math.max(types.length, 1) }, types.length, types),
      200,
    );
  }) satisfies RouteHandler<typeof listValueTypesRoute, AppEnv>);

  r.internal(createIndicatorRoute, (async (c) => {
    return c.json(
      indicatorOut(await service.indicators.create(c.get('actor'), c.req.valid('json'))),
      201,
    );
  }) satisfies RouteHandler<typeof createIndicatorRoute, AppEnv>);

  r.internal(getIndicatorRoute, (async (c) => {
    return c.json(
      indicatorOut(await service.indicators.get(c.get('actor'), c.req.valid('param').id)),
      200,
    );
  }) satisfies RouteHandler<typeof getIndicatorRoute, AppEnv>);

  r.internal(updateIndicatorRoute, (async (c) => {
    const updated = await service.indicators.update(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(indicatorOut(updated), 200);
  }) satisfies RouteHandler<typeof updateIndicatorRoute, AppEnv>);

  r.internal(deleteIndicatorRoute, (async (c) => {
    await service.indicators.delete(c.get('actor'), c.req.valid('param').id);
    return c.body(null, 204);
  }) satisfies RouteHandler<typeof deleteIndicatorRoute, AppEnv>);

  r.internal(listSetsRoute, (async (c) => {
    const { page, pageSize, ...filter } = c.req.valid('query');
    const { sets, total } = await service.sets.list(c.get('actor'), filter, { page, pageSize });
    return c.json(paginate({ page, pageSize }, total, sets.map(setSummaryOut)), 200);
  }) satisfies RouteHandler<typeof listSetsRoute, AppEnv>);

  r.internal(createSetRoute, (async (c) => {
    return c.json(setOut(await service.sets.create(c.get('actor'), c.req.valid('json'))), 201);
  }) satisfies RouteHandler<typeof createSetRoute, AppEnv>);

  r.internal(getSetRoute, (async (c) => {
    return c.json(setOut(await service.sets.get(c.get('actor'), c.req.valid('param').id)), 200);
  }) satisfies RouteHandler<typeof getSetRoute, AppEnv>);

  r.internal(updateSetRoute, (async (c) => {
    const updated = await service.sets.update(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(setOut(updated), 200);
  }) satisfies RouteHandler<typeof updateSetRoute, AppEnv>);

  r.internal(deleteSetRoute, (async (c) => {
    await service.sets.delete(c.get('actor'), c.req.valid('param').id);
    return c.body(null, 204);
  }) satisfies RouteHandler<typeof deleteSetRoute, AppEnv>);

  r.internal(setIndicatorsRoute, (async (c) => {
    const updated = await service.sets.setIndicators(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(setOut(updated), 200);
  }) satisfies RouteHandler<typeof setIndicatorsRoute, AppEnv>);

  r.internal(getEvaluationRoute, (async (c) => {
    const current = await service.evaluation.get(c.get('actor'), c.req.valid('param').id);
    return c.json({ evaluation: current ? evaluationOut(current) : null }, 200);
  }) satisfies RouteHandler<typeof getEvaluationRoute, AppEnv>);

  r.internal(setEvaluationRoute, (async (c) => {
    const saved = await service.evaluation.set(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(evaluationOut(saved), 200);
  }) satisfies RouteHandler<typeof setEvaluationRoute, AppEnv>);

  r.internal(getServiceKpisRoute, (async (c) => {
    return c.json(
      serviceKpisOut(await service.serviceKpis.get(c.get('actor'), c.req.valid('param').id)),
      200,
    );
  }) satisfies RouteHandler<typeof getServiceKpisRoute, AppEnv>);

  r.internal(setServiceKpisRoute, (async (c) => {
    const saved = await service.serviceKpis.set(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(serviceKpisOut(saved), 200);
  }) satisfies RouteHandler<typeof setServiceKpisRoute, AppEnv>);

  r.internal(confirmMainSetRoute, (async (c) => {
    const saved = await service.serviceKpis.confirmMain(
      c.get('actor'),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    return c.json(serviceKpisOut(saved), 200);
  }) satisfies RouteHandler<typeof confirmMainSetRoute, AppEnv>);
}
