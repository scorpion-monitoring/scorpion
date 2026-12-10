// The contract test of the routes of denbi.srp (the SRP matching and the run report, docs/srp-sync-plan.md sprint 2) through
// the whole pipeline: every answer matches the schema its route declares, every status is one the route documents, errors are
// problem details, lists use the envelope with 0-based pages, and nothing is cached. Real Postgres, the real authoriser, and
// the stubbed SRP with the invented fixture snapshot (no network).
//
// The routes and their schemas are taken from the kernel's route table, which is what the OpenAPI document is generated from
// (written when denbi.srp was in the `denbi` profile only and no dependency of this package; it is in `full` since 2026-12-09).
import { randomUUID } from 'node:crypto';
import { PROBLEM_CONTENT_TYPE, problemSchema, type AppRoute, type z } from '@scorpion/contracts';
import { createStubSrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import { makeOrganisation, makeSecret, makeService } from '@scorpion/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp, type Reply } from './testing/identity-app.ts';

const app = useIdentityApp({ shared: true });
let started: Awaited<ReturnType<typeof app.start>>;
type Who = { cookie: string; csrf: string };
let admin: Who;
let plain: Who;
let runId: string;
const services: { id: string }[] = [];

const ALIGNER = 'a0000000-0000-4000-8000-000000000001';
const BROWSER = 'a0000000-0000-4000-8000-000000000002';
const TOOLBOX = 'a0000000-0000-4000-8000-000000000006';
const suffix = Math.random().toString(36).slice(2, 8);
const session = (who: Who) => ({ cookie: who.cookie, csrf: who.csrf });
const decision = (srpId: string) => `/denbi-srp/records/${srpId}/decision`;

/** The route of denbi.srp with this method and path, as the kernel registered it. */
function route(method: string, path: string): AppRoute {
  const found = started.kernel.routes.find(
    (entry) =>
      entry.module === 'denbi.srp' && entry.route.method === method && entry.route.path === path,
  );
  if (!found) throw new Error(`denbi.srp registers no ${method} ${path}`);
  return found.route;
}

/** The JSON schema of a status of a route. */
function schemaOf(of: AppRoute, status: number): z.ZodType {
  const response = (
    of.responses as Record<string, { content?: Record<string, { schema: z.ZodType }> }>
  )[String(status)];
  const schema = response?.content?.['application/json']?.schema;
  if (!schema) throw new Error(`${of.method} ${of.path} declares no JSON for ${status}`);
  return schema;
}

let listRecordsRoute: AppRoute;
let decideRoute: AppRoute;
let undoRoute: AppRoute;
let listUnlinkedRoute: AppRoute;
let listRunsRoute: AppRoute;
let listProblemsRoute: AppRoute;
let unmappedRoute: AppRoute;

beforeAll(async () => {
  started = await app.start({
    srp: { client: () => createStubSrpClient(SRP_FIXTURE_PAGES) },
  });
  const pool = started.kernel.pool;
  const provider = await makeOrganisation(pool, { type: 'provider', name: 'Contract Provider' });
  for (const name of ['Fictional Sequence Aligner', 'Demo Genome Browsr', 'Contract Spare'])
    services.push(await makeService(pool, { name, provider: provider.id }));
  // The dry run needs a stored key; the stub never looks at it.
  await makeSecret(pool, {
    name: 'denbi.srp.api-key',
    value: 'contract-key-not-real',
    key: started.secretsKey,
  });
  // The dry run's own method, not `runCommand`: a command builds every module's services again, so the routes registered at the
  // start would keep the first core.settings (and its cache) while the modules read through the second.
  const dry = await (
    started.kernel.services.get('denbi.srp') as {
      runs: { dryRunAsSystem(): Promise<{ status: string }> };
    }
  ).runs.dryRunAsSystem();
  expect(dry.status).toBe('ok');
  const { rows } = await pool.query<{ id: string }>('select id from denbi_srp_run');
  runId = rows[0]!.id;
  listRecordsRoute = route('get', '/denbi-srp/records');
  decideRoute = route('put', '/denbi-srp/records/{srpId}/decision');
  undoRoute = route('delete', '/denbi-srp/records/{srpId}/decision');
  listUnlinkedRoute = route('get', '/denbi-srp/services/unlinked');
  listRunsRoute = route('get', '/denbi-srp/runs');
  listProblemsRoute = route('get', '/denbi-srp/runs/{runId}/problems');
  unmappedRoute = route('get', '/denbi-srp/mappings/unmapped');
  admin = await started.signedIn(`srp-admin-${suffix}`, { roles: ['admin'] });
  plain = await started.signedIn(`srp-plain-${suffix}`);
});

/** The body of a reply, parsed with the schema the route declares for that status (it throws when it does not match). */
const parse = <T>(of: AppRoute, status: number, reply: Reply): T =>
  schemaOf(of, status).parse(reply.body) as T;

interface Page<T> {
  metadata: { currentPage: number; pageSize: number; totalCount: number; totalPages: number };
  result: T[];
}
interface Link {
  srpId: string;
  decision: string;
  serviceId: string | null;
}

/** The status is one the route documents (or the pipeline's 401, 403, 422), and an error is a problem document. */
function documented(route: { responses: Record<string | number, unknown> }, reply: Reply) {
  if (![401, 403, 422].includes(reply.status))
    expect(Object.keys(route.responses), `status ${reply.status}`).toContain(String(reply.status));
  if (reply.status >= 400) {
    expect(reply.res.headers.get('content-type')).toContain(PROBLEM_CONTENT_TYPE);
    expect(problemSchema.safeParse(reply.body).success).toBe(true);
  } else {
    expect(reply.res.headers.get('cache-control')).toBe('no-store');
  }
}

describe('GET /denbi-srp/records', () => {
  it('answers the envelope with 0-based pages and the status counts, never cached', async () => {
    const reply = await started.get('/denbi-srp/records?state=all&pageSize=4', session(admin));
    expect(reply.status).toBe(200);
    documented(listRecordsRoute, reply);
    const body = parse<Page<unknown> & { statuses: { status: string; records: number }[] }>(
      listRecordsRoute,
      200,
      reply,
    );
    expect(body.metadata).toEqual({ currentPage: 0, pageSize: 4, totalCount: 10, totalPages: 3 });
    expect(body.result).toHaveLength(4);
    expect(body.statuses.find((row) => row.status === 'approved')).toMatchObject({ records: 4 });
    const last = await started.get(
      '/denbi-srp/records?state=all&pageSize=4&page=2',
      session(admin),
    );
    expect(parse<Page<unknown>>(listRecordsRoute, 200, last).result).toHaveLength(2);
  });

  it.each([
    ['anonymous', 401, '/denbi-srp/records', undefined],
    ['a plain User', 403, '/denbi-srp/records', 'plain'],
    ['an unknown state', 422, '/denbi-srp/records?state=closed', 'admin'],
    ['an unknown decision', 422, '/denbi-srp/records?decision=maybe', 'admin'],
    ['a status over 64 characters', 422, `/denbi-srp/records?status=${'x'.repeat(65)}`, 'admin'],
    ['a page size over 100', 422, '/denbi-srp/records?pageSize=101', 'admin'],
    ['an unknown parameter', 422, '/denbi-srp/records?sort=name', 'admin'],
  ] as const)('answers %s with %i', async (_label, status, path, who) => {
    const reply = await started.get(path, who ? session(who === 'admin' ? admin : plain) : {});
    documented(listRecordsRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('PUT and DELETE /denbi-srp/records/{srpId}/decision', () => {
  it('decides, replaces, refuses a taken service with 409, and undoes', async () => {
    const put = (srpId: string, body: unknown, who: Who = admin) =>
      started.call('PUT', decision(srpId), { ...session(who), body });

    const linked = await put(ALIGNER, { decision: 'linked', serviceId: services[0]!.id });
    expect(linked.status).toBe(200);
    documented(decideRoute, linked);
    expect(parse<Link>(decideRoute, 200, linked)).toMatchObject({
      srpId: ALIGNER,
      decision: 'linked',
      serviceId: services[0]!.id,
    });

    const taken = await put(BROWSER, { decision: 'linked', serviceId: services[0]!.id });
    expect(taken.status).toBe(409);
    documented(decideRoute, taken);

    const ignored = await put(TOOLBOX, { decision: 'ignored' });
    expect(parse<Link>(decideRoute, 200, ignored)).toMatchObject({
      decision: 'ignored',
      serviceId: null,
    });

    const undone = await started.call('DELETE', decision(ALIGNER), session(admin));
    expect(undone.status).toBe(204);
    documented(undoRoute, undone);
    const again = await started.call('DELETE', decision(ALIGNER), session(admin));
    expect(again.status).toBe(204);
  });

  it.each([
    ['anonymous', 401, ALIGNER, { decision: 'new' }, undefined],
    ['a plain User', 403, ALIGNER, { decision: 'new' }, 'plain'],
    [
      'an SRP id no run has seen',
      404,
      'a0000000-0000-4000-8000-00000000ffff',
      { decision: 'new' },
      'admin',
    ],
    [
      'a service that does not exist',
      404,
      BROWSER,
      { decision: 'linked', serviceId: '99999999-9999-4999-8999-999999999999' },
      'admin',
    ],
    ['an SRP id of a wrong form', 422, 'a%20b', { decision: 'new' }, 'admin'],
    ['an unknown decision', 422, BROWSER, { decision: 'maybe' }, 'admin'],
    ['linked without a service', 422, BROWSER, { decision: 'linked' }, 'admin'],
    [
      'new with a service',
      422,
      BROWSER,
      { decision: 'new', serviceId: '99999999-9999-4999-8999-999999999999' },
      'admin',
    ],
    ['a service id that is no uuid', 422, BROWSER, { decision: 'linked', serviceId: 'x' }, 'admin'],
    ['an unknown field', 422, BROWSER, { decision: 'new', note: 'x' }, 'admin'],
  ] as const)('answers a decision by %s with %i', async (_label, status, srpId, body, who) => {
    const reply = await started.call('PUT', decision(srpId), {
      ...(who ? session(who === 'admin' ? admin : plain) : {}),
      body,
    });
    documented(decideRoute, reply);
    expect(reply.status).toBe(status);
  });

  it.each([
    ['anonymous', 401, ALIGNER, undefined],
    ['a plain User', 403, ALIGNER, 'plain'],
    ['an SRP id no run has seen', 404, 'a0000000-0000-4000-8000-00000000ffff', 'admin'],
  ] as const)('answers an undo by %s with %i', async (_label, status, srpId, who) => {
    const reply = await started.call(
      'DELETE',
      decision(srpId),
      who ? session(who === 'admin' ? admin : plain) : {},
    );
    documented(undoRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /denbi-srp/services/unlinked', () => {
  it('answers the services no record links to, searchable, in the envelope', async () => {
    const reply = await started.get(
      '/denbi-srp/services/unlinked?q=contract%20spare',
      session(admin),
    );
    expect(reply.status).toBe(200);
    documented(listUnlinkedRoute, reply);
    const body = parse<Page<{ name: string; provider: { name: string } | null }>>(
      listUnlinkedRoute,
      200,
      reply,
    );
    expect(body.result.map((row) => row.name)).toEqual(['Contract Spare']);
    expect(body.result[0]!.provider).toMatchObject({ name: 'Contract Provider' });
  });

  it.each([
    ['anonymous', 401, '/denbi-srp/services/unlinked', undefined],
    ['a plain User', 403, '/denbi-srp/services/unlinked', 'plain'],
    [
      'a search over 200 characters',
      422,
      `/denbi-srp/services/unlinked?q=${'x'.repeat(201)}`,
      'admin',
    ],
    ['a negative page', 422, '/denbi-srp/services/unlinked?page=-1', 'admin'],
  ] as const)('answers %s with %i', async (_label, status, path, who) => {
    const reply = await started.get(path, who ? session(who === 'admin' ? admin : plain) : {});
    documented(listUnlinkedRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /denbi-srp/runs', () => {
  it('answers the runs newest first in the envelope', async () => {
    const reply = await started.get('/denbi-srp/runs', session(admin));
    expect(reply.status).toBe(200);
    documented(listRunsRoute, reply);
    const body = parse<Page<{ id: string }>>(listRunsRoute, 200, reply);
    expect(body.result[0]).toMatchObject({ id: runId, mode: 'dry', seen: 11 });
  });

  it.each([
    ['anonymous', 401, '/denbi-srp/runs', undefined],
    ['a plain User', 403, '/denbi-srp/runs', 'plain'],
    ['a page size of 0', 422, '/denbi-srp/runs?pageSize=0', 'admin'],
  ] as const)('answers %s with %i', async (_label, status, path, who) => {
    const reply = await started.get(path, who ? session(who === 'admin' ? admin : plain) : {});
    documented(listRunsRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /denbi-srp/runs/{runId}/problems', () => {
  it('answers the run, its kinds and one page of its lines', async () => {
    const reply = await started.get(
      `/denbi-srp/runs/${runId}/problems?kind=waiting-for-matching`,
      session(admin),
    );
    expect(reply.status).toBe(200);
    documented(listProblemsRoute, reply);
    const body = parse<Page<{ kind: string }> & { run: { id: string }; kinds: unknown[] }>(
      listProblemsRoute,
      200,
      reply,
    );
    expect(body.run.id).toBe(runId);
    expect(body.result.every((row) => row.kind === 'waiting-for-matching')).toBe(true);
    expect(body.kinds.length).toBeGreaterThan(1);
  });

  it.each([
    ['anonymous', 401, (): string => `/denbi-srp/runs/${runId}/problems`, undefined],
    ['a plain User', 403, (): string => `/denbi-srp/runs/${runId}/problems`, 'plain'],
    [
      'a run that is not stored',
      404,
      (): string => `/denbi-srp/runs/${randomUUID()}/problems`,
      'admin',
    ],
    ['a run id that is no uuid', 422, (): string => '/denbi-srp/runs/x/problems', 'admin'],
    ['an unknown kind', 422, (): string => `/denbi-srp/runs/${runId}/problems?kind=other`, 'admin'],
  ] as const)('answers %s with %i', async (_label, status, path, who) => {
    const reply = await started.get(path(), who ? session(who === 'admin' ? admin : plain) : {});
    documented(listProblemsRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /denbi-srp/mappings/unmapped', () => {
  it('answers what the last run saw without a mapping, never cached', async () => {
    const reply = await started.get('/denbi-srp/mappings/unmapped', session(admin));
    expect(reply.status).toBe(200);
    documented(unmappedRoute, reply);
    const body = parse<{
      run: { id: string; mode: string } | null;
      institutes: { label: string; records: number; state: string }[];
      categories: { id: number }[];
    }>(unmappedRoute, 200, reply);
    expect(body.run).toMatchObject({ id: runId, mode: 'dry' });
    expect(body.institutes).toContainEqual({
      label: 'University of Exampleton',
      records: 4,
      state: 'unmapped',
    });
    expect(body.categories.map((row) => row.id)).toEqual([3, 5, 7, 12]);
  });

  it.each([
    ['anonymous', 401, undefined],
    ['a plain User', 403, 'plain'],
  ] as const)('answers %s with %i', async (_label, status, who) => {
    const reply = await started.get('/denbi-srp/mappings/unmapped', who ? session(plain) : {});
    documented(unmappedRoute, reply);
    expect(reply.status).toBe(status);
  });
});

// The pickers of the mappings page save through core.settings' own route with the version they read; denbi.srp's settings
// check (ADR-0057) refuses an organisation of the wrong type, or one that does not exist, at its row.
describe('PUT /settings/denbi.srp from the mappings page', () => {
  const read = async () =>
    (await started.get('/settings/denbi.srp', session(admin))).body as {
      version: number;
      values: Record<string, unknown>;
    };
  const put = (body: unknown, who: Who = admin) =>
    started.call('PUT', '/settings/denbi.srp', { ...session(who), body });

  it('writes a provider for a label and a consortium for a center, and refuses a stale version with 409', async () => {
    const pool = started.kernel.pool;
    const provider = await makeOrganisation(pool, { type: 'provider', name: `Picker P ${suffix}` });
    const consortium = await makeOrganisation(pool, {
      type: 'consortium',
      name: `Picker C ${suffix}`,
    });
    const now = await read();
    const values = {
      ...now.values,
      institutes: [{ label: 'University of Exampleton', organisationId: provider.id }],
      serviceCenters: [{ serviceCenterId: 'c-exc', organisationId: consortium.id }],
    };
    const saved = await put({ version: now.version, values });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ version: now.version + 1, values });
    const listed = await started.get('/denbi-srp/mappings/unmapped', session(admin));
    expect(
      (listed.body as { institutes: { label: string }[] }).institutes.map((row) => row.label),
    ).not.toContain('University of Exampleton');

    const stale = await put({ version: now.version, values: { ...values, contactType: 'x' } });
    expect(stale.status).toBe(409);
    expect(stale.res.headers.get('content-type')).toContain(PROBLEM_CONTENT_TYPE);
    expect((await read()).version).toBe(now.version + 1);
  });

  it.each([
    ['a consortium for an institute', 'institutes', 'consortium', 'is not a provider'],
    ['a provider for a service center', 'serviceCenters', 'provider', 'is not a consortium'],
    ['an organisation that does not exist', 'institutes', 'none', 'names no organisation'],
  ] as const)('refuses %s with 422 at its row', async (_label, list, type, message) => {
    const organisationId =
      type === 'none'
        ? randomUUID()
        : (
            await makeOrganisation(started.kernel.pool, {
              type,
              name: `Picker ${type} ${randomUUID().slice(0, 6)}`,
            })
          ).id;
    const now = await read();
    const row =
      list === 'institutes'
        ? { label: `Label ${suffix}`, organisationId }
        : { serviceCenterId: `center-${suffix}`, organisationId };
    const reply = await put({
      version: now.version,
      values: { ...now.values, [list]: [...(now.values[list] as unknown[]), row] },
    });
    expect(reply.status).toBe(422);
    const problem = reply.body as { errors: { path: string; message: string }[] };
    expect(problem.errors).toContainEqual(
      expect.objectContaining({
        path: `values.${list}.${(now.values[list] as unknown[]).length}.organisationId`,
        message,
      }),
    );
    expect((await read()).version).toBe(now.version);
  });

  it('refuses a plain User with 403 and writes nothing', async () => {
    const now = await read();
    const reply = await put({ version: now.version, values: now.values }, plain);
    expect(reply.status).toBe(403);
    expect((await read()).version).toBe(now.version);
  });
});
