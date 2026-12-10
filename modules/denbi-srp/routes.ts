// The internal routes of denbi.srp (plan §7): the matching page, its reverse list and the run report. Thin: Zod parses and
// bounds the input, one service call, the answer is mapped field by field. Every route needs `denbi.srp.admin`, and the
// service checks it again. Every answer is `no-store`: it is an admin's view. Lists use the envelope with 0-based pages.
import {
  createRoute,
  listEnvelope,
  paginate,
  paginationQuery,
  z,
  type AppEnv,
  type Context,
  type RouteHandler,
} from '@scorpion/contracts';
import type { RouteRegistrar } from '@scorpion/kernel';
import {
  LINK_DECISIONS,
  RECORD_STATES,
  SRP_ID_PATTERN,
  type LinkView,
  type MatchingService,
  type ProblemRow,
  type RecordRow,
  type RunRow,
  type UnlinkedService,
} from './service/matching.ts';
import type { MappingsService, UnmappedView } from './service/mappings.ts';
import { PERMISSION_ADMIN } from './service/permissions.ts';
import { PROBLEM_KINDS } from './service/problems.ts';

const BASE = '/denbi-srp';
const MAX_PAGE_SIZE = 100;

const ok = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

const srpIdParam = z.object({
  srpId: z
    .string()
    .regex(SRP_ID_PATTERN, 'must be an SRP id')
    .describe('The id of the record in the SRP.'),
});

const serviceRefSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  stage: z.string(),
});

export const linkSchema = z.object({
  srpId: z.string(),
  decision: z
    .enum(LINK_DECISIONS)
    .describe(
      '`linked`: the record is the service `serviceId`. `new`: the sync creates a service for it. `ignored`: the sync leaves it alone.',
    ),
  serviceId: z.uuid().nullable().describe('Set for `linked` only.'),
  decidedBy: z.uuid().describe('The user who decided.'),
  decidedAt: z.iso.datetime(),
});

export const recordSchema = z.object({
  srpId: z.string(),
  serviceName: z.string().describe('The name in the SRP, as the last run saw it.'),
  status: z.string().describe('The status in the SRP, as the last run saw it.'),
  action: z
    .string()
    .nullable()
    .describe(
      'What the sync does in this status (the setting `statusActions`); `null` for a status the settings do not list.',
    ),
  srpUpdatedAt: z.iso.datetime(),
  lastSeenRun: z.uuid().describe('The run that saw the record last.'),
  link: linkSchema
    .extend({
      service: serviceRefSchema
        .nullable()
        .describe('The linked service; `null` for `new`, `ignored` or a service that is gone.'),
    })
    .nullable()
    .describe('The decision; `null` while the record is open.'),
  match: z
    .enum(['exact', 'close', 'none'])
    .nullable()
    .describe('For an open record: how good the best suggestion is. `null` once decided.'),
  suggestions: z
    .array(serviceRefSchema.extend({ score: z.number().min(0).max(1) }))
    .max(3)
    .describe(
      'For an open record: the services with the most similar names that no other record links to, best first (at most 3).',
    ),
});

export const recordListSchema = listEnvelope(recordSchema).extend({
  statuses: z
    .array(
      z.object({
        status: z.string(),
        records: z.number().int().min(0),
        open: z.number().int().min(0),
      }),
    )
    .describe(
      'Every status of the records (whatever the filter), with its records and the open ones.',
    ),
});

export const unlinkedServiceSchema = serviceRefSchema.extend({
  provider: z.object({ id: z.uuid(), name: z.string() }).nullable(),
});

export const runSchema = z.object({
  id: z.uuid(),
  mode: z.enum(['dry', 'sync']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  error: z
    .string()
    .nullable()
    .describe("The adapter's reason code when the SRP could not be read."),
  seen: z.number().int().min(0),
  created: z.number().int().min(0),
  updated: z.number().int().min(0),
  kept: z.number().int().min(0),
  terminated: z.number().int().min(0),
  problems: z.number().int().min(0),
});

export const reportLineSchema = z.object({
  id: z.uuid(),
  srpId: z.string().nullable().describe('`null` for a problem of the settings.'),
  serviceName: z.string().nullable(),
  kind: z.string().describe(`One of ${PROBLEM_KINDS.join(', ')} (an older run may hold others).`),
  detail: z.string(),
  action: z.string().describe('What the sync did about it.'),
});

export const reportLineListSchema = listEnvelope(reportLineSchema).extend({
  run: runSchema,
  kinds: z
    .array(z.object({ kind: z.string(), lines: z.number().int().min(0) }))
    .describe('Every kind the run reported (whatever the filter), in the order of the report.'),
});

export const listRecordsRoute = createRoute({
  method: 'get',
  path: `${BASE}/records`,
  permission: PERMISSION_ADMIN,
  summary: 'The SRP records of the matching',
  description:
    'Every SRP record a run has seen, by name (lower case), then SRP id, with its decision or, while it is open, the best name suggestions. Filters: `state` (`open`, the default; `decided`; `all`), `status` and `decision`.',
  request: {
    query: paginationQuery({ defaultPageSize: 25, maxPageSize: MAX_PAGE_SIZE }).extend({
      state: z.enum(RECORD_STATES).default('open'),
      status: z.string().min(1).max(64).optional().describe('The SRP status, exactly.'),
      decision: z.enum(LINK_DECISIONS).optional(),
    }),
  },
  responses: { 200: ok('One page of records.', recordListSchema) },
});

export const decideRoute = createRoute({
  method: 'put',
  path: `${BASE}/records/{srpId}/decision`,
  permission: PERMISSION_ADMIN,
  audit: { body: true },
  summary: 'Decide an SRP record',
  description:
    'Links the record to a service, or marks it to be created (`new`) or `ignored`. A decision replaces the one before; the same decision again changes nothing.',
  request: {
    params: srpIdParam,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.strictObject({
            decision: z.enum(LINK_DECISIONS),
            serviceId: z
              .uuid()
              .optional()
              .describe('Required for `linked`, refused for the other decisions.'),
          }),
        },
      },
    },
  },
  responses: {
    200: ok('The decision.', linkSchema),
    404: { description: 'No run has seen this record, or no service has this id.' },
    409: { description: 'Another SRP record links to this service.' },
  },
});

export const undoRoute = createRoute({
  method: 'delete',
  path: `${BASE}/records/{srpId}/decision`,
  permission: PERMISSION_ADMIN,
  audit: true,
  summary: 'Undo the decision of an SRP record',
  description: 'The record is open again. An open record stays open (204 too).',
  request: { params: srpIdParam },
  responses: {
    204: { description: 'The record is open.' },
    404: { description: 'No run has seen this record.' },
  },
});

export const listUnlinkedRoute = createRoute({
  method: 'get',
  path: `${BASE}/services/unlinked`,
  permission: PERMISSION_ADMIN,
  summary: 'The services no SRP record links to',
  description:
    'The reverse list of the matching: every service of this instance that no SRP record links to, by name, then id. `q` keeps the services whose name contains it (compared without case, accents and punctuation).',
  request: {
    query: paginationQuery({ defaultPageSize: 25, maxPageSize: MAX_PAGE_SIZE }).extend({
      q: z.string().trim().min(1).max(200).optional(),
    }),
  },
  responses: { 200: ok('One page of services.', listEnvelope(unlinkedServiceSchema)) },
});

export const listRunsRoute = createRoute({
  method: 'get',
  path: `${BASE}/runs`,
  permission: PERMISSION_ADMIN,
  summary: 'The stored runs',
  description: 'The runs of the sync and of the dry run with their counts, newest first.',
  request: { query: paginationQuery({ defaultPageSize: 20, maxPageSize: MAX_PAGE_SIZE }) },
  responses: { 200: ok('One page of runs.', listEnvelope(runSchema)) },
});

export const listProblemsRoute = createRoute({
  method: 'get',
  path: `${BASE}/runs/{runId}/problems`,
  permission: PERMISSION_ADMIN,
  summary: 'The problems of one run',
  description:
    'The report lines of one run, by kind (in the order of the report), then service name, then SRP id. `kind` keeps one kind.',
  request: {
    params: z.object({ runId: z.uuid() }),
    query: paginationQuery({ defaultPageSize: 50, maxPageSize: MAX_PAGE_SIZE }).extend({
      kind: z.enum(PROBLEM_KINDS).optional(),
    }),
  },
  responses: {
    200: ok('The run and one page of its problems.', reportLineListSchema),
    404: { description: 'No such run (or it is past the retention).' },
  },
});

const mappingState = z
  .enum(['unmapped', 'invalid'])
  .describe(
    '`unmapped`: no row of the setting names it. `invalid`: its row names an organisation that is gone or of the wrong type, or a KPI set slug that names no set.',
  );

export const unmappedSchema = z.object({
  run: z
    .object({ id: z.uuid(), mode: z.enum(['dry', 'sync']), finishedAt: z.iso.datetime() })
    .nullable()
    .describe(
      'The run the lists come from: the newest that read the SRP. `null` before the first.',
    ),
  institutes: z
    .array(
      z.object({
        label: z.string(),
        records: z.number().int().min(0),
        state: mappingState,
      }),
    )
    .describe('Host institute labels without a provider, most records first.'),
  serviceCenters: z
    .array(
      z.object({
        id: z.string(),
        shortName: z.string().nullable(),
        records: z.number().int().min(0),
        state: mappingState,
      }),
    )
    .describe('Service centers without a consortium, most records first.'),
  categories: z
    .array(
      z.object({
        id: z.number().int(),
        name: z.string(),
        records: z.number().int().min(0),
        state: mappingState,
      }),
    )
    .describe('SRP categories without a KPI set, by id.'),
  warnings: z
    .object({
      newServiceStage: z.number().int().min(1).nullable(),
      contactType: z.number().int().min(1).nullable(),
    })
    .describe(
      'Records of the run that an empty setting would hit: every create fails without `newServiceStage`; every contact address is left out without `contactType`. `null`: set, or nothing hit.',
    ),
});

export const unmappedRoute = createRoute({
  method: 'get',
  path: `${BASE}/mappings/unmapped`,
  permission: PERMISSION_ADMIN,
  summary: 'What the last run saw without a mapping',
  description:
    'The host institute labels, service centers and SRP categories of the newest run that read the SRP, each with its number of records, that the settings do not map (or map to something that does not exist or fit), compared with the settings as they are now. A mapping is written through `PUT /settings/denbi.srp`.',
  responses: { 200: ok('The unmapped values and the warnings.', unmappedSchema) },
});

const iso = (date: Date) => date.toISOString();
const noStore = (c: Context<AppEnv>) => c.header('Cache-Control', 'no-store');

const linkOut = (row: LinkView) => ({
  srpId: row.srpId,
  decision: row.decision,
  serviceId: row.serviceId,
  decidedBy: row.decidedBy,
  decidedAt: iso(row.decidedAt),
});

const recordOut = (row: RecordRow) => ({
  srpId: row.srpId,
  serviceName: row.serviceName,
  status: row.status,
  action: row.action,
  srpUpdatedAt: iso(row.srpUpdatedAt),
  lastSeenRun: row.lastSeenRun,
  link: row.link ? { ...linkOut(row.link), service: row.link.service } : null,
  match: row.match,
  suggestions: row.suggestions,
});

const unlinkedOut = (row: UnlinkedService) => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  stage: row.stage,
  provider: row.provider,
});

const runOut = (row: RunRow) => ({
  ...row,
  startedAt: iso(row.startedAt),
  finishedAt: iso(row.finishedAt),
});

const problemOut = (row: ProblemRow) => ({ ...row });

const unmappedOut = (view: UnmappedView) => ({
  ...view,
  run: view.run ? { ...view.run, finishedAt: iso(view.run.finishedAt) } : null,
});

export function registerRoutes(
  r: RouteRegistrar,
  matching: MatchingService,
  mappings: MappingsService,
) {
  r.internal(unmappedRoute, (async (c) => {
    const view = await mappings.unmapped(c.get('actor'));
    noStore(c);
    return c.json(unmappedOut(view), 200);
  }) satisfies RouteHandler<typeof unmappedRoute, AppEnv>);

  r.internal(listRecordsRoute, (async (c) => {
    const query = c.req.valid('query');
    const page = await matching.listRecords(c.get('actor'), query);
    noStore(c);
    return c.json(
      {
        ...paginate(query, page.totalCount, page.items.map(recordOut)),
        statuses: page.statuses,
      },
      200,
    );
  }) satisfies RouteHandler<typeof listRecordsRoute, AppEnv>);

  r.internal(decideRoute, (async (c) => {
    const { srpId } = c.req.valid('param');
    const { decision, serviceId } = c.req.valid('json');
    const decided = await matching.decide(c.get('actor'), srpId, decision, serviceId);
    noStore(c);
    return c.json(linkOut(decided), 200);
  }) satisfies RouteHandler<typeof decideRoute, AppEnv>);

  r.internal(undoRoute, (async (c) => {
    const { srpId } = c.req.valid('param');
    await matching.undo(c.get('actor'), srpId);
    noStore(c);
    return c.body(null, 204);
  }) satisfies RouteHandler<typeof undoRoute, AppEnv>);

  r.internal(listUnlinkedRoute, (async (c) => {
    const query = c.req.valid('query');
    const page = await matching.listUnlinkedServices(c.get('actor'), query);
    noStore(c);
    return c.json(paginate(query, page.totalCount, page.items.map(unlinkedOut)), 200);
  }) satisfies RouteHandler<typeof listUnlinkedRoute, AppEnv>);

  r.internal(listRunsRoute, (async (c) => {
    const query = c.req.valid('query');
    const page = await matching.listRuns(c.get('actor'), query);
    noStore(c);
    return c.json(paginate(query, page.totalCount, page.items.map(runOut)), 200);
  }) satisfies RouteHandler<typeof listRunsRoute, AppEnv>);

  r.internal(listProblemsRoute, (async (c) => {
    const { runId } = c.req.valid('param');
    const query = c.req.valid('query');
    const page = await matching.listProblems(c.get('actor'), runId, query);
    noStore(c);
    return c.json(
      {
        ...paginate(query, page.totalCount, page.items.map(problemOut)),
        run: runOut(page.run),
        kinds: page.kinds,
      },
      200,
    );
  }) satisfies RouteHandler<typeof listProblemsRoute, AppEnv>);
}
