// The contract test of the routes of osiris (the run report and the decisions on held removals, docs/osiris-publications-plan.md
// §10) through the whole pipeline: every answer matches the schema its route declares, every status is one the route documents,
// errors are problem details, lists use the envelope with 0-based pages, and nothing is cached. And "From OSIRIS" through
// bibliometrics' list route (`biblio.publicationOrigin`). Real Postgres, the real authoriser, bibliometrics with the stub DOI
// resolver, denbi.srp for the identifier scheme `denbi`, and the stubbed OSIRIS with the invented fixture snapshot (no network).
import { randomUUID } from 'node:crypto';
import { publicationListSchema } from '@scorpion/bibliometrics/public';
import { PROBLEM_CONTENT_TYPE, problemSchema, type AppRoute, type z } from '@scorpion/contracts';
import { createStubOsirisClient } from '@scorpion/integrations';
import { OSIRIS_FIXTURE, OSIRIS_FIXTURE_IDS } from '@scorpion/integrations/fixtures/osiris';
import {
  dismissHeldRoute,
  heldOutcomeSchema,
  listHeldRoute,
  listProblemsRoute,
  listRunsRoute,
  problemListSchema,
  releaseHeldRoute,
} from '@scorpion/osiris/public';
import {
  makeOrganisation,
  makeOsirisHeldRemoval,
  makeOsirisRun,
  makeSecret,
  makeService,
  makeSetting,
} from '@scorpion/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp, type Reply } from './testing/identity-app.ts';

const app = useIdentityApp({ shared: true });
let started: Awaited<ReturnType<typeof app.start>>;
type Who = { cookie: string; csrf: string };
let admin: Who;
let plain: Who;
let importRun: string;
let heldRun: string;
const services: Record<'aligner' | 'browser' | 'released' | 'dismissed', { id: string }> =
  {} as never;
const suffix = Math.random().toString(36).slice(2, 8);
const session = (who: Who) => ({ cookie: who.cookie, csrf: who.csrf });

/** The route of osiris with this method and path, as the kernel registered it. */
function route(method: string, path: string): AppRoute {
  const found = started.kernel.routes.find(
    (entry) =>
      entry.module === 'osiris' && entry.route.method === method && entry.route.path === path,
  );
  if (!found) throw new Error(`osiris registers no ${method} ${path}`);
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

const parse = <T>(of: AppRoute, status: number, reply: Reply): T =>
  schemaOf(of, status).parse(reply.body) as T;

/** The status is one the route documents (or the pipeline's 401, 403, 422), and an error is a problem document. */
function documented(of: { responses: Record<string | number, unknown> }, reply: Reply) {
  if (![401, 403, 422].includes(reply.status))
    expect(Object.keys(of.responses), `status ${reply.status}`).toContain(String(reply.status));
  if (reply.status >= 400) {
    expect(reply.res.headers.get('content-type')).toContain(PROBLEM_CONTENT_TYPE);
    expect(problemSchema.safeParse(reply.body).success).toBe(true);
  } else {
    expect(reply.res.headers.get('cache-control')).toBe('no-store');
  }
}

interface Page<T> {
  metadata: { currentPage: number; pageSize: number; totalCount: number; totalPages: number };
  result: T[];
}

beforeAll(async () => {
  started = await app.start({
    kpi: true,
    ingestion: true,
    bibliometrics: true,
    srp: true,
    osiris: { client: () => createStubOsirisClient(OSIRIS_FIXTURE) },
  });
  const pool = started.kernel.pool;
  const provider = await makeOrganisation(pool, { type: 'provider', name: 'Contract Provider' });
  services.aligner = await makeService(pool, {
    provider: provider.id,
    name: `Contract Aligner ${suffix}`,
    identifiers: { denbi: OSIRIS_FIXTURE_IDS.aligner },
  });
  services.browser = await makeService(pool, {
    provider: provider.id,
    name: `Contract Browser ${suffix}`,
    identifiers: { denbi: OSIRIS_FIXTURE_IDS.browser },
  });
  services.released = await makeService(pool, { provider: provider.id, name: 'Held A' });
  services.dismissed = await makeService(pool, { provider: provider.id, name: 'Held B' });
  await makeSetting(pool, 'osiris', { baseUrl: 'https://osiris.example.org' });
  await makeSecret(pool, {
    name: 'osiris.api-key',
    value: 'contract-key-not-real',
    key: started.secretsKey,
  });
  // The import's own methods, not `runCommand`: a command builds every module's services again (see srp.contract.test.ts).
  const osiris = started.kernel.services.get('osiris') as {
    account: { ensureAccountAsSystem(): Promise<unknown> };
    imports: { importAsSystem(): Promise<{ status: string; runId?: string }> };
  };
  await osiris.account.ensureAccountAsSystem();
  const report = await osiris.imports.importAsSystem();
  expect(report.status).toBe('ok');
  importRun = report.runId!;
  // A run that held removals of two services, to read and decide.
  heldRun = (await makeOsirisRun(pool, { held: 2 })).id;
  await makeOsirisHeldRemoval(pool, { runId: heldRun, serviceId: services.released.id });
  await makeOsirisHeldRemoval(pool, { runId: heldRun, serviceId: services.dismissed.id });
  admin = await started.signedIn(`osiris-admin-${suffix}`, { roles: ['admin'] });
  plain = await started.signedIn(`osiris-plain-${suffix}`);
});

const who = (name: 'admin' | 'plain' | undefined) =>
  name === undefined ? {} : session(name === 'admin' ? admin : plain);

describe('GET /osiris/runs', () => {
  it('answers the envelope with 0-based pages, newest first, never cached', async () => {
    const reply = await started.get('/osiris/runs?pageSize=1', session(admin));
    expect(reply.status).toBe(200);
    documented(listRunsRoute, reply);
    const body = parse<Page<{ id: string; heldOpen: number }>>(
      route('get', '/osiris/runs'),
      200,
      reply,
    );
    expect(body.metadata).toEqual({ currentPage: 0, pageSize: 1, totalCount: 2, totalPages: 2 });
    expect(body.result.map((run) => run.id)).toEqual([heldRun]);
    const second = await started.get('/osiris/runs?pageSize=1&page=1', session(admin));
    expect(parse<Page<{ id: string }>>(listRunsRoute, 200, second).result[0]!.id).toBe(importRun);
  });

  it.each([
    ['anonymous', 401, '/osiris/runs', undefined],
    ['a plain User', 403, '/osiris/runs', 'plain'],
    ['a page size of 0', 422, '/osiris/runs?pageSize=0', 'admin'],
    ['a page size over 100', 422, '/osiris/runs?pageSize=101', 'admin'],
    ['an unknown parameter', 422, '/osiris/runs?sort=mode', 'admin'],
  ] as const)('answers %s with %i [ASVS-8.2.1]', async (_label, status, path, name) => {
    const reply = await started.get(path, who(name));
    documented(listRunsRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /osiris/runs/{runId}/problems', () => {
  it('answers the run, the kinds and one page of lines with the services’ names; a kind filters', async () => {
    const reply = await started.get(`/osiris/runs/${importRun}/problems`, session(admin));
    expect(reply.status).toBe(200);
    documented(listProblemsRoute, reply);
    const body = problemListSchema.parse(parse(route('get', listProblemsRoute.path), 200, reply));
    expect(body.run).toMatchObject({ id: importRun, mode: 'import', heldOpen: 0 });
    expect(body.kinds.map((row) => row.kind)).toEqual(
      expect.arrayContaining(['fetch-failed', 'bad-id', 'no-doi']),
    );
    const named = body.result.find((line) => line.serviceId === services.aligner.id);
    expect(named?.service).toMatchObject({ name: `Contract Aligner ${suffix}` });
    const filtered = problemListSchema.parse(
      (await started.get(`/osiris/runs/${importRun}/problems?kind=no-doi`, session(admin))).body,
    );
    expect(new Set(filtered.result.map((line) => line.kind))).toEqual(new Set(['no-doi']));
  });

  it.each([
    ['anonymous', 401, (): string => `/osiris/runs/${importRun}/problems`, undefined],
    ['a plain User', 403, (): string => `/osiris/runs/${importRun}/problems`, 'plain'],
    ['an unknown run', 404, (): string => `/osiris/runs/${randomUUID()}/problems`, 'admin'],
    ['a run id that is no uuid', 422, (): string => '/osiris/runs/x/problems', 'admin'],
    [
      'an unknown kind',
      422,
      (): string => `/osiris/runs/${importRun}/problems?kind=other`,
      'admin',
    ],
  ] as const)('answers %s with %i [ASVS-8.2.1]', async (_label, status, path, name) => {
    const reply = await started.get(path(), who(name));
    documented(listProblemsRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('GET /osiris/runs/{runId}/held', () => {
  it('answers one item per service, by name, with the publications and no decision yet', async () => {
    const reply = await started.get(`/osiris/runs/${heldRun}/held`, session(admin));
    expect(reply.status).toBe(200);
    documented(listHeldRoute, reply);
    const body = parse<
      Page<{ serviceId: string; service: { name: string } | null; decision: string | null }>
    >(route('get', listHeldRoute.path), 200, reply);
    expect(body.metadata).toMatchObject({ currentPage: 0, totalCount: 2 });
    expect(body.result.map((set) => [set.service?.name, set.decision])).toEqual([
      ['Held A', null],
      ['Held B', null],
    ]);
  });

  it.each([
    ['anonymous', 401, (): string => `/osiris/runs/${heldRun}/held`, undefined],
    ['a plain User', 403, (): string => `/osiris/runs/${heldRun}/held`, 'plain'],
    ['an unknown run', 404, (): string => `/osiris/runs/${randomUUID()}/held`, 'admin'],
    ['a run id that is no uuid', 422, (): string => '/osiris/runs/x/held', 'admin'],
    [
      'a page size over 100',
      422,
      (): string => `/osiris/runs/${heldRun}/held?pageSize=101`,
      'admin',
    ],
  ] as const)('answers %s with %i [ASVS-8.2.1]', async (_label, status, path, name) => {
    const reply = await started.get(path(), who(name));
    documented(listHeldRoute, reply);
    expect(reply.status).toBe(status);
  });
});

describe('POST /osiris/runs/{runId}/held/{serviceId}/release and /dismiss', () => {
  const decide = (action: 'release' | 'dismiss', runId: string, serviceId: string, as?: Who) =>
    started.call(
      'POST',
      `/osiris/runs/${runId}/held/${serviceId}/${action}`,
      as ? session(as) : {},
    );

  it.each([
    ['anonymous', 401, undefined],
    ['a plain User', 403, 'plain'],
  ] as const)(
    'answers %s with %i and decides nothing [ASVS-8.2.1] [ASVS-8.3.1]',
    async (_label, status, name) => {
      for (const action of ['release', 'dismiss'] as const) {
        const reply = await decide(
          action,
          heldRun,
          services.released.id,
          name === undefined ? undefined : plain,
        );
        documented(action === 'release' ? releaseHeldRoute : dismissHeldRoute, reply);
        expect(reply.status).toBe(status);
      }
      const held = parse<Page<{ decision: string | null }>>(
        listHeldRoute,
        200,
        await started.get(`/osiris/runs/${heldRun}/held`, session(admin)),
      );
      expect(held.result.map((set) => set.decision)).toEqual([null, null]);
    },
  );

  it.each([
    ['a run id that is no uuid', 422, 'x', (): string => services.released.id],
    ['a service id that is no uuid', 422, undefined, (): string => 'x'],
    ['a run that held nothing of the service', 404, undefined, (): string => services.aligner.id],
    ['an unknown run', 404, randomUUID(), (): string => services.released.id],
  ] as const)('answers %s with %i', async (_label, status, runId, serviceId) => {
    for (const action of ['release', 'dismiss'] as const) {
      const reply = await decide(action, runId ?? heldRun, serviceId(), admin);
      documented(action === 'release' ? releaseHeldRoute : dismissHeldRoute, reply);
      expect(reply.status).toBe(status);
    }
  });

  it('answers what a decision did, never cached, and 409 for a second decision', async () => {
    const released = await decide('release', heldRun, services.released.id, admin);
    expect(released.status).toBe(200);
    documented(releaseHeldRoute, released);
    // The seeded removal has no import row: left alone.
    expect(
      heldOutcomeSchema.parse(parse(route('post', releaseHeldRoute.path), 200, released)),
    ).toEqual({ removed: 0, kept: 0, gone: 0, stale: 1 });
    const dismissed = await decide('dismiss', heldRun, services.dismissed.id, admin);
    expect(dismissed.status).toBe(200);
    documented(dismissHeldRoute, dismissed);
    expect(parse(route('post', dismissHeldRoute.path), 200, dismissed)).toEqual({
      removed: 0,
      kept: 0,
      gone: 0,
      stale: 1,
    });
    for (const [action, service] of [
      ['dismiss', services.released],
      ['release', services.dismissed],
    ] as const) {
      const again = await decide(action, heldRun, service.id, admin);
      documented(action === 'release' ? releaseHeldRoute : dismissHeldRoute, again);
      expect(again.status).toBe(409);
    }
    const held = parse<Page<{ decision: string | null }>>(
      listHeldRoute,
      200,
      await started.get(`/osiris/runs/${heldRun}/held`, session(admin)),
    );
    expect(held.result.map((set) => set.decision)).toEqual(['released', 'dismissed']);
  });

  it('audits every call, the refused ones too', () => {
    expect(releaseHeldRoute.audit).toBe(true);
    expect(dismissHeldRoute.audit).toBe(true);
  });
});

describe('"From OSIRIS" through the publications list of bibliometrics', () => {
  it('labels the publications the import added, for a plain User too, and only those', async () => {
    const reply = await started.get(
      `/bibliometrics/services/${services.aligner.id}/publications?pageSize=50`,
      session(plain),
    );
    expect(reply.status).toBe(200);
    const body = publicationListSchema.parse(reply.body);
    expect(body.result.length).toBeGreaterThan(0);
    for (const row of body.result)
      expect(row.origins, row.doi).toEqual([
        {
          source: 'osiris',
          label: { en: 'From OSIRIS', de: 'Aus OSIRIS' },
          hint: {
            en: 'Change this publication in OSIRIS; it comes back at the next import otherwise.',
            de: 'Ändern Sie diese Publikation in OSIRIS; sonst kommt sie beim nächsten Import zurück.',
          },
        },
      ]);
    // A service the import never wrote to: nothing.
    const other = publicationListSchema.parse(
      (
        await started.get(
          `/bibliometrics/services/${services.released.id}/publications`,
          session(plain),
        )
      ).body,
    );
    expect(other.result).toEqual([]);
  });
});
