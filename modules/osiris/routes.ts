// The internal routes of osiris (docs/osiris-publications-plan.md §10 item 1): the run report and the decisions on held
// removals. Thin: Zod parses and bounds the input, one service call, the answer is mapped field by field. Every route needs
// `osiris.admin` (Admin only), and the service checks it again. Every answer is `no-store`: it is an admin's view. Lists use
// the envelope with 0-based pages and a stable order.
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
import type { HeldOutcome, HeldService } from './service/held.ts';
import { HELD_DECISIONS, PROBLEM_KINDS, RUN_MODES } from './service/kinds.ts';
import { PERMISSION_ADMIN } from './service/permissions.ts';
import type { HeldSet, ProblemRow, RunRow, RunsService } from './service/runs.ts';

const BASE = '/osiris';
const MAX_PAGE_SIZE = 100;

const ok = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

const runIdParam = z.object({ runId: z.uuid().describe('The id of a run.') });
const heldParams = runIdParam.extend({
  serviceId: z.uuid().describe('The id of a service whose removals the run held.'),
});

const count = () => z.number().int().min(0);

export const runSchema = z.object({
  id: z.uuid(),
  mode: z
    .enum(RUN_MODES)
    .describe('`dry`: read and reported only. `import`: also wrote publications.'),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  error: z
    .string()
    .nullable()
    .describe(
      'Why the run stopped before it read the services: its account (`no-account`, `account-inactive`, `account-without-admin`) or the adapter’s reason code for the infrastructure list.',
    ),
  services: count().describe('Services with an identifier of the scheme.'),
  found: count().describe('Of them, those OSIRIS lists.'),
  skipped: count().describe('Of them, those whose activity list could not be read completely.'),
  activities: count(),
  publications: count(),
  withoutDoi: count(),
  added: count(),
  removed: count(),
  held: count().describe('Removals the hold limit kept back for an admin.'),
  idFallbacks: count().describe('Activity rows whose id was read from `_id.$oid`.'),
  problems: count(),
  heldOpen: count().describe(
    'Held removals of this run that wait for a decision. A later import that reads the service again replaces them.',
  ),
});

const serviceRefSchema = z
  .object({ id: z.uuid(), slug: z.string(), name: z.string() })
  .nullable()
  .describe('`null` when the service no longer exists.');

export const problemLineSchema = z.object({
  id: z.uuid(),
  serviceId: z.uuid().nullable().describe('`null` for a line about the infrastructure list.'),
  service: serviceRefSchema,
  infrastructureId: z.string().nullable(),
  activityId: z.string().nullable(),
  kind: z.string().describe(`One of ${PROBLEM_KINDS.join(', ')} (an older run may hold others).`),
  detail: z.string(),
});

export const problemListSchema = listEnvelope(problemLineSchema).extend({
  run: runSchema,
  kinds: z
    .array(z.object({ kind: z.string(), lines: count() }))
    .describe('Every kind the run reported (whatever the filter), in the order of the report.'),
});

export const heldSetSchema = z.object({
  serviceId: z.uuid(),
  service: serviceRefSchema,
  decision: z
    .enum(HELD_DECISIONS)
    .nullable()
    .describe(
      '`released`: removed. `dismissed`: kept, and the import no longer removes them. `null`: waiting.',
    ),
  decidedAt: z.iso.datetime().nullable(),
  decidedBy: z.uuid().nullable().describe('The admin who decided.'),
  publications: z.array(
    z.object({
      publicationId: z.uuid(),
      activityId: z.string(),
      doi: z.string().nullable().describe('`null` when the publication is gone.'),
      title: z.string().nullable(),
    }),
  ),
});

export const heldOutcomeSchema = z.object({
  removed: count().describe('Publications removed (release).'),
  kept: count().describe('Publications kept; the import no longer removes them (dismiss).'),
  gone: count().describe('Publications a person had removed already.'),
  stale: count().describe(
    'Left alone: a later run saw the activity again, or the import row changed since the run held it.',
  ),
});

export const listRunsRoute = createRoute({
  method: 'get',
  path: `${BASE}/runs`,
  permission: PERMISSION_ADMIN,
  summary: 'The stored runs of the OSIRIS import',
  description:
    'The runs of the import and of the dry run with their counts, newest first (then by id). Runs older than the setting `runRetentionDays` are gone.',
  request: { query: paginationQuery({ defaultPageSize: 20, maxPageSize: MAX_PAGE_SIZE }) },
  responses: { 200: ok('One page of runs.', listEnvelope(runSchema)) },
});

export const listProblemsRoute = createRoute({
  method: 'get',
  path: `${BASE}/runs/{runId}/problems`,
  permission: PERMISSION_ADMIN,
  summary: 'The problems of one run',
  description:
    'The run with its counts, and its problem lines by kind (in the order of the report), then service id, activity id and id. `kind` keeps one kind.',
  request: {
    params: runIdParam,
    query: paginationQuery({ defaultPageSize: 50, maxPageSize: MAX_PAGE_SIZE }).extend({
      kind: z.enum(PROBLEM_KINDS).optional(),
    }),
  },
  responses: {
    200: ok('The run and one page of its problems.', problemListSchema),
    404: { description: 'No such run (or it is past the retention).' },
  },
});

export const listHeldRoute = createRoute({
  method: 'get',
  path: `${BASE}/runs/{runId}/held`,
  permission: PERMISSION_ADMIN,
  summary: 'The removals one run held',
  description:
    'One item per service whose removals the run held over the hold limit, by service name then id, with the publications and what was decided. Only the newest undecided set of a service is kept: a later import that read the service again replaced older ones.',
  request: {
    params: runIdParam,
    query: paginationQuery({ defaultPageSize: 20, maxPageSize: MAX_PAGE_SIZE }),
  },
  responses: {
    200: ok('One page of held sets.', listEnvelope(heldSetSchema)),
    404: { description: 'No such run (or it is past the retention).' },
  },
});

const decisionResponses = {
  200: ok('What the decision did.', heldOutcomeSchema),
  404: { description: 'The run held no removal of this service (or a later run replaced them).' },
  409: { description: 'These held removals were decided already.' },
};

export const releaseHeldRoute = createRoute({
  method: 'post',
  path: `${BASE}/runs/{runId}/held/{serviceId}/release`,
  permission: PERMISSION_ADMIN,
  audit: true,
  summary: 'Remove the publications a run held',
  description:
    'Removes the publications the run held for the service, as the caller (the audit names them). A held removal a later run made moot is left alone (`stale`). One transaction.',
  request: { params: heldParams },
  responses: decisionResponses,
});

export const dismissHeldRoute = createRoute({
  method: 'post',
  path: `${BASE}/runs/{runId}/held/{serviceId}/dismiss`,
  permission: PERMISSION_ADMIN,
  audit: true,
  summary: 'Keep the publications a run held',
  description:
    'Keeps the publications the run held for the service; the import no longer owns them and never removes them. One transaction.',
  request: { params: heldParams },
  responses: decisionResponses,
});

const iso = (date: Date) => date.toISOString();
const noStore = (c: Context<AppEnv>) => c.header('Cache-Control', 'no-store');

const runOut = (row: RunRow) => ({
  ...row,
  startedAt: iso(row.startedAt),
  finishedAt: iso(row.finishedAt),
});

const problemOut = (row: ProblemRow) => ({
  id: row.id,
  serviceId: row.serviceId,
  service: row.service,
  infrastructureId: row.infrastructureId,
  activityId: row.activityId,
  kind: row.kind,
  detail: row.detail,
});

const heldOut = (set: HeldSet) => ({
  serviceId: set.serviceId,
  service: set.service,
  decision: set.decision,
  decidedAt: set.decidedAt === null ? null : iso(set.decidedAt),
  decidedBy: set.decidedBy,
  publications: set.publications.map((p) => ({ ...p })),
});

const outcomeOut = (outcome: HeldOutcome) => ({
  removed: outcome.removed,
  kept: outcome.kept,
  gone: outcome.gone,
  stale: outcome.stale,
});

export function registerRoutes(r: RouteRegistrar, runs: RunsService, held: HeldService) {
  r.internal(listRunsRoute, (async (c) => {
    const query = c.req.valid('query');
    const page = await runs.listRuns(c.get('actor'), query);
    noStore(c);
    return c.json(paginate(query, page.totalCount, page.items.map(runOut)), 200);
  }) satisfies RouteHandler<typeof listRunsRoute, AppEnv>);

  r.internal(listProblemsRoute, (async (c) => {
    const { runId } = c.req.valid('param');
    const query = c.req.valid('query');
    const page = await runs.listProblems(c.get('actor'), runId, query);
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

  r.internal(listHeldRoute, (async (c) => {
    const { runId } = c.req.valid('param');
    const query = c.req.valid('query');
    const page = await runs.listHeld(c.get('actor'), runId, query);
    noStore(c);
    return c.json(paginate(query, page.totalCount, page.items.map(heldOut)), 200);
  }) satisfies RouteHandler<typeof listHeldRoute, AppEnv>);

  r.internal(releaseHeldRoute, (async (c) => {
    const { runId, serviceId } = c.req.valid('param');
    const outcome = await held.releaseHeld(c.get('actor'), runId, serviceId);
    noStore(c);
    return c.json(outcomeOut(outcome), 200);
  }) satisfies RouteHandler<typeof releaseHeldRoute, AppEnv>);

  r.internal(dismissHeldRoute, (async (c) => {
    const { runId, serviceId } = c.req.valid('param');
    const outcome = await held.dismissHeld(c.get('actor'), runId, serviceId);
    noStore(c);
    return c.json(outcomeOut(outcome), 200);
  }) satisfies RouteHandler<typeof dismissHeldRoute, AppEnv>);
}
