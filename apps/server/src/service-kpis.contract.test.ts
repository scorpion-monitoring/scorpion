// The contract test of the three routes of the KPIs of a service (M16d, ADR-0063) through the whole pipeline: every answer is
// exactly what the schema of its route declares (parsing it takes nothing away), every status is one the route documents, errors
// are problem details, the order of the refusals is 404, 403, 422, and no route lets a request say that a main set is only
// proposed. The routes come from the kernel's table, which is what the OpenAPI document is generated from. Real Postgres.
import { PROBLEM_CONTENT_TYPE, problemSchema, type AppRoute, type z } from '@scorpion/contracts';
import {
  makeIndicator,
  makeKpiSet,
  makeMembership,
  makeOrganisation,
  makeService,
  makeServiceKpis,
} from '@scorpion/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp, type Reply } from './testing/identity-app.ts';

const app = useIdentityApp({ shared: true });
let started: Awaited<ReturnType<typeof app.start>>;
type Who = { user: { id: string }; cookie: string; csrf: string };
let manager: Who;
let member: Who;
let stranger: Who;
let database: { id: string };
let web: { id: string };
let unused: { id: string };
let shared: { id: string; name: string };
let provider: { id: string };

const ABSENT = '018f3b7e-0000-7000-8000-000000000000';
const KPIS = '/kpi/services/{id}/kpis';
const MAIN = '/kpi/services/{id}/kpis/main';
const session = (who: Who) => ({ cookie: who.cookie, csrf: who.csrf });

function route(method: string, path: string): AppRoute {
  const found = started.kernel.routes.find(
    (entry) => entry.route.method === method && entry.route.path === path,
  );
  if (!found) throw new Error(`no ${method} ${path} is registered`);
  return found.route;
}

interface View {
  set: { id: string } | null;
  main: string | null;
  additionalSets: { id: string }[];
  rows: {
    indicatorId: string;
    necessity: string;
    sets: { setId: string; necessity: string }[];
  }[];
}

/** The answer as its route declares it: nothing missing, and nothing the schema does not know. */
function conforms(method: string, path: string, reply: Reply): View {
  const declared = route(method, path).responses as Record<
    string,
    { content?: Record<string, { schema: z.ZodType }> }
  >;
  const schema = declared[String(reply.status)]?.content?.['application/json']?.schema;
  if (!schema) throw new Error(`${method} ${path} declares no JSON for ${reply.status}`);
  expect(schema.parse(reply.body)).toEqual(reply.body);
  return reply.body as View;
}

function refused(method: string, path: string, reply: Reply, status: number) {
  expect(reply.status, JSON.stringify(reply.body)).toBe(status);
  expect(reply.res.headers.get('content-type')).toContain(PROBLEM_CONTENT_TYPE);
  expect(problemSchema.safeParse(reply.body).success).toBe(true);
  if (status !== 401) expect(Object.keys(route(method, path).responses)).toContain(String(status));
  return ((reply.body as { errors?: { path: string }[] }).errors ?? []).map((e) => e.path);
}

/** A service of the provider with _database_ as its proposed main set and _web_ as an additional one. */
async function serviceWithTwoSets() {
  const pool = started.kernel.pool;
  const service = await makeService(pool, { provider: provider.id });
  await makeServiceKpis(pool, {
    serviceId: service.id,
    setId: database.id,
    mainProposed: true,
    additionalSetIds: [web.id],
  });
  return service.id;
}
const confirm = (who: Who | undefined, id: string, body: unknown) =>
  started.call('POST', `/kpi/services/${id}/kpis/main`, { ...(who && session(who)), body });
const put = (who: Who, id: string, body: unknown) =>
  started.call('PUT', `/kpi/services/${id}/kpis`, { ...session(who), body });

beforeAll(async () => {
  started = await app.start({ kpi: true });
  const pool = started.kernel.pool;
  provider = await makeOrganisation(pool, { type: 'provider' });
  const other = await makeOrganisation(pool, { type: 'provider' });
  [manager, member, stranger] = await Promise.all([
    started.signedIn('kpi-manager'),
    started.signedIn('kpi-member'),
    started.signedIn('kpi-stranger'),
  ]);
  const join = (who: Who, organisationId: string, role: 'manager' | 'member') =>
    makeMembership(pool, { organisationId, userId: who.user.id, role });
  await join(manager, provider.id, 'manager');
  await join(member, provider.id, 'member');
  await join(stranger, other.id, 'manager');
  shared = await makeIndicator(pool, { name: 'Contract shared' });
  database = await makeKpiSet(pool, {
    name: 'Contract database',
    indicators: [{ indicatorId: shared.id, necessity: 'mandatory' }],
  });
  web = await makeKpiSet(pool, {
    name: 'Contract web',
    indicators: [{ indicatorId: shared.id, necessity: 'optional' }],
  });
  unused = await makeKpiSet(pool, { name: 'Contract unused' });
});

describe('GET and PUT /kpi/services/{id}/kpis', () => {
  it('answer the main set with its state, the additional sets and the sets of each row', async () => {
    const id = await serviceWithTwoSets();
    const reply = await started.get(`/kpi/services/${id}/kpis`, session(stranger));
    const view = conforms('get', KPIS, reply);
    expect(view).toMatchObject({
      set: { id: database.id },
      main: 'proposed',
      additionalSets: [{ id: web.id }],
    });
    expect(view.rows).toEqual([
      expect.objectContaining({
        indicatorId: shared.id,
        necessity: 'mandatory',
        sets: [
          { setId: database.id, necessity: 'mandatory' },
          { setId: web.id, necessity: 'optional' },
        ],
      }),
    ]);
    const saved = await put(manager, id, { setId: web.id, additionalSetIds: [], extras: [] });
    expect(conforms('put', KPIS, saved)).toMatchObject({
      set: { id: web.id },
      main: 'confirmed',
      additionalSets: [],
    });
  });

  it('answer a service without KPIs', async () => {
    const service = await makeService(started.kernel.pool, { provider: provider.id });
    const reply = await started.get(`/kpi/services/${service.id}/kpis`, session(member));
    expect(conforms('get', KPIS, reply)).toMatchObject({
      set: null,
      main: null,
      additionalSets: [],
      rows: [],
    });
  });

  it('PUT names the additional set that does not exist, and takes no `mainProposed`', async () => {
    const id = await serviceWithTwoSets();
    expect(
      refused(
        'put',
        KPIS,
        await put(manager, id, {
          setId: database.id,
          additionalSetIds: [ABSENT],
          extras: [],
        }),
        422,
      ),
    ).toEqual(['additionalSetIds[0]']);
    refused(
      'put',
      KPIS,
      await put(manager, id, { setId: database.id, extras: [], mainProposed: true }),
      422,
    );
  });
});

describe('POST /kpi/services/{id}/kpis/main', () => {
  it('confirms the main set, and swaps it with an additional one, each answer matching the schema', async () => {
    const id = await serviceWithTwoSets();
    const same = conforms('post', MAIN, await confirm(manager, id, { setId: database.id }));
    expect(same).toMatchObject({ set: { id: database.id }, main: 'confirmed' });
    const swapped = conforms('post', MAIN, await confirm(manager, id, { setId: web.id }));
    expect(swapped).toMatchObject({
      set: { id: web.id },
      main: 'confirmed',
      additionalSets: [{ id: database.id }],
    });
    expect(swapped.rows.map((row) => row.necessity)).toEqual(same.rows.map((row) => row.necessity));
  });

  it('refuses in the order 404, 403, 422, and 401 without a session [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const id = await serviceWithTwoSets();
    // A stranger who names a set that is not the service's: the service is looked up first, then the access, then the set.
    refused('post', MAIN, await confirm(stranger, ABSENT, { setId: unused.id }), 404);
    for (const who of [stranger, member])
      refused('post', MAIN, await confirm(who, id, { setId: unused.id }), 403);
    expect(refused('post', MAIN, await confirm(manager, id, { setId: unused.id }), 422)).toEqual([
      'setId',
    ]);
    refused('post', MAIN, await confirm(undefined, id, { setId: web.id }), 401);
  });

  it.each([
    ['no body field', {}],
    ['an id that is none', { setId: 'web' }],
    ['null', { setId: null }],
    ['a state', { setId: ABSENT, mainProposed: true }],
    ['extras', { setId: ABSENT, extras: [] }],
  ])('is 422 for %s, never 500', async (_what, body) => {
    const id = await serviceWithTwoSets();
    refused('post', MAIN, await confirm(manager, id, body), 422);
  });

  it('is audited like the PUT: the request, and one event with `main`', async () => {
    const id = await serviceWithTwoSets();
    expect(route('post', MAIN).audit).toBe(true);
    expect((await confirm(manager, id, { setId: database.id })).status).toBe(200);
    const { rows } = await started.kernel.pool.query<{ payload: { fields: string[] } }>(
      `select payload from kernel_outbox
        where name = 'kpi.serviceSet.changed@1' and payload->>'serviceId' = $1`,
      [id],
    );
    expect(rows.map((row) => row.payload.fields)).toEqual([['main']]);
  });
});
