// The OSIRIS adapter without the network: the id rule and the row parse, and the client over a fake `fetch` for paging until
// `count`, the body's own `status`, the retry on 429 and 5xx, the body cap, an HTML error page and the key that stays in its
// header. The stub over the invented fixture snapshot (docs/osiris-publications-plan.md §3: a real snapshot is still owed).
import { describe, expect, it, vi } from 'vitest';
import { normaliseDoi } from './doi.ts';
import {
  OSIRIS_FIXTURE,
  OSIRIS_FIXTURE_IDS,
  OSIRIS_REAL_IDS,
  OSIRIS_REAL_SNAPSHOT,
} from './fixtures/osiris/index.ts';
import {
  createOsirisClient,
  createStubOsirisClient,
  OSIRIS_INFRASTRUCTURE_PAGE_SIZE,
  OSIRIS_MAX_BODY_BYTES,
  osirisActivityIdOf,
  osirisBaseUrlProblem,
  osirisUrl,
  parseActivityRow,
  type OsirisClientOptions,
} from './osiris.ts';

const KEY = 'osiris-test-key-0123456789';
const BASE = 'https://osiris.example.org';
const A = '6650000000000000000000a1';
const B = '6650000000000000000000b2';

const row = (extra: Record<string, unknown>) => ({
  type: 'publication',
  subtype: 'article',
  year: 2026,
  month: 3,
  day: 1,
  affiliated: true,
  html: '<a>Invented</a>',
  print: 'Invented (2026).',
  search: 'invented',
  ...extra,
});

describe('the id rule', () => {
  it.each([
    ['only _id.$oid (the current release)', { _id: { $oid: A } }, { id: A, idSource: 'oid' }],
    ['only id (the next release)', { id: A }, { id: A, idSource: 'id' }],
    ['both: the id wins', { id: A, _id: { $oid: B } }, { id: A, idSource: 'id' }],
    [
      'upper case hex, stored lower case',
      { _id: { $oid: A.toUpperCase() } },
      { id: A, idSource: 'oid' },
    ],
  ])('reads %s', (_label, raw, expected) => {
    expect(osirisActivityIdOf(raw)).toEqual(expected);
  });

  it.each([
    ['neither', {}],
    ['an id of 23 characters', { id: A.slice(1) }],
    ['an id that is not hex', { _id: { $oid: 'z'.repeat(24) } }],
    ['an id that is a number', { id: 12 }],
    [
      'an id that is wrong next to a good _id (the id is the one read)',
      { id: 'x', _id: { $oid: A } },
    ],
    ['_id as a plain string', { _id: A }],
    ['not an object', 'row'],
  ])('refuses %s', (_label, raw) => {
    expect(osirisActivityIdOf(raw)).toBeUndefined();
  });
});

describe('parseActivityRow', () => {
  it('keeps the fields the import needs and drops the rendered text', () => {
    const parsed = parseActivityRow(row({ _id: { $oid: A } }), 0);
    expect(parsed).toEqual({
      row: {
        id: A,
        idSource: 'oid',
        type: 'publication',
        subtype: 'article',
        year: 2026,
        month: 3,
        day: 1,
        affiliated: true,
      },
    });
  });

  it('reads numbers sent as strings and empty values as null', () => {
    const parsed = parseActivityRow(
      { id: A, type: 'publication', year: '2025', month: '', day: null },
      0,
    );
    expect(parsed).toMatchObject({
      row: { year: 2025, month: null, day: null, subtype: null, affiliated: null },
    });
  });

  it('lists a row without an id as bad-id and a row of another wrong field as bad-row, without values', () => {
    expect(parseActivityRow(row({}), 4)).toEqual({
      invalid: { position: 4, kind: 'bad-id', id: null, problems: [expect.any(String)] },
    });
    const bad = parseActivityRow(row({ id: A, type: '', month: 13, print: KEY }), 2);
    expect(bad).toMatchObject({ invalid: { position: 2, kind: 'bad-row', id: A } });
    const text = JSON.stringify(bad);
    expect(text).toContain('type');
    expect(text).toContain('month');
    expect(text).not.toContain(KEY);
  });
});

describe('osirisBaseUrlProblem and osirisUrl', () => {
  it.each([
    ['https://osiris.example.org', undefined],
    ['https://osiris.example.org/api/', undefined],
    ['http://osiris.example.org', 'must start with https://'],
    ['https://me:pw@osiris.example.org', 'must not contain a user or a password'],
    ['https://osiris.example.org/?apikey=1', 'must not contain a query or a fragment'],
    ['', 'must be an address such as https://osiris.example.org'],
  ])('%s', (value, problem) => {
    expect(osirisBaseUrlProblem(value)).toBe(problem);
  });

  it('keeps a path prefix', () => {
    expect(osirisUrl('https://h.example.org/api/', '/portfolio/infrastructures').href).toBe(
      'https://h.example.org/api/portfolio/infrastructures',
    );
  });
});

// ----- The client over a fake fetch ---------------------------------------------------------------

type Step =
  | { status: number; headers?: Record<string, string>; body?: string }
  | { throws: Error }
  | { hang: true };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Step => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(value),
});
const envelope = (data: unknown[], count = data.length) => ({ status: 200, count, data });

/** A fetch that answers the steps in order and records each URL and its options. */
function scripted(...steps: Step[]) {
  const seen: { url: string; init: RequestInit | undefined }[] = [];
  const fake = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: input instanceof Request ? input.url : input.toString(), init });
    const step = steps.shift();
    if (!step) throw new Error('no more answers');
    if ('throws' in step) return Promise.reject(step.throws);
    if ('hang' in step)
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)),
      );
    return Promise.resolve(
      new Response(step.status >= 300 && step.status < 400 ? null : (step.body ?? ''), {
        status: step.status,
        headers: step.headers ?? {},
      }),
    );
  });
  return { fetch: fake as unknown as typeof fetch, seen };
}

const client = (net: { fetch: typeof fetch }, extra: Partial<OsirisClientOptions> = {}) => {
  const waits: number[] = [];
  const osiris = createOsirisClient({
    baseUrl: BASE,
    apiKey: KEY,
    fetch: net.fetch,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    ...extra,
  });
  return { osiris, waits };
};

const ids = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    _id: { $oid: (from + i).toString(16).padStart(24, '0') },
    type: 'publication',
  }));

describe('createOsirisClient', () => {
  it('pages with limit and offset until count, with the key in the header X-API-Key only', async () => {
    const net = scripted(
      json(envelope(ids(2), 5)),
      json(envelope(ids(2, 2), 5)),
      json(envelope(ids(1, 4), 5)),
    );
    const result = await client(net, { pageSize: 2 }).osiris.listActivities('example-lab');
    expect(result).toMatchObject({ status: 'complete', count: 5, pages: 3, invalid: [] });
    if (result.status !== 'complete') throw new Error('not complete');
    expect(result.rows.map((r) => r.id)).toEqual(ids(5).map((r) => r._id.$oid));
    expect(net.seen.map((s) => s.url)).toEqual([
      `${BASE}/portfolio/infrastructure/example-lab/activities?limit=2&offset=0`,
      `${BASE}/portfolio/infrastructure/example-lab/activities?limit=2&offset=2`,
      `${BASE}/portfolio/infrastructure/example-lab/activities?limit=2&offset=4`,
    ]);
    for (const { url, init } of net.seen) {
      expect(url).not.toContain(KEY);
      expect(init).toMatchObject({ redirect: 'manual', headers: { 'x-api-key': KEY } });
    }
  });

  it('reads an empty list in one request (OSIRIS answers one for an id it does not know)', async () => {
    const net = scripted(json({ status: 200, count: 0, data: [] }));
    expect(await client(net).osiris.listActivities('unknown')).toEqual({
      status: 'complete',
      count: 0,
      pages: 1,
      rows: [],
      invalid: [],
    });
  });

  it('counts a bad row towards count and keeps reading', async () => {
    const net = scripted(json(envelope([{ type: 'publication' }, ...ids(1)])));
    const result = await client(net).osiris.listActivities('x');
    expect(result).toMatchObject({
      status: 'complete',
      count: 2,
      rows: [{ idSource: 'oid' }],
      invalid: [{ position: 0, kind: 'bad-id', id: null }],
    });
  });

  it.each([
    ['a page that ends before count', [json(envelope(ids(2), 5)), json(envelope([], 5))]],
    [
      'a count that changes between pages',
      [json(envelope(ids(2), 5)), json(envelope(ids(2, 2), 4))],
    ],
    ['more rows than count', [json(envelope(ids(3), 2))]],
  ])('reports %s as incomplete', async (_label, steps) => {
    const result = await client(scripted(...steps), { pageSize: 2 }).osiris.listActivities('x');
    expect(result).toMatchObject({ status: 'failed', reason: 'incomplete' });
  });

  it('fails on HTTP 200 with body status 404, and on body status 403 and 500', async () => {
    const notFound = { status: 404, error: 'DataNotFound', msg: 'Activity not found' };
    expect(await client(scripted(json(notFound))).osiris.listActivities('x')).toEqual({
      status: 'failed',
      reason: 'not-found',
      pages: 0,
    });
    const denied = {
      status: 403,
      error: 'PermissionDenied',
      msg: 'You need a valid API key for this request.',
    };
    expect(await client(scripted(json(denied))).osiris.listInfrastructures()).toMatchObject({
      reason: 'unauthorized',
    });
    expect(
      await client(scripted(json({ status: 500 }))).osiris.listInfrastructures(),
    ).toMatchObject({
      reason: 'api-error',
    });
  });

  it('waits as Retry-After says on a 429 and goes on', async () => {
    const net = scripted({ status: 429, headers: { 'retry-after': '2' } }, json(envelope(ids(1))));
    const { osiris, waits } = client(net);
    expect(await osiris.listActivities('x')).toMatchObject({ status: 'complete', count: 1 });
    expect(waits).toEqual([2000]);
  });

  it('backs off on 5xx and gives up after the last attempt', async () => {
    const net = scripted({ status: 502 }, { status: 503 }, { status: 500 });
    const { osiris, waits } = client(net);
    expect(await osiris.listInfrastructures()).toEqual({
      status: 'failed',
      reason: 'unavailable',
      pages: 0,
    });
    expect(waits).toEqual([500, 1000]);
    expect(net.seen).toHaveLength(3);
  });

  it('does not wait for a Retry-After past the cap', async () => {
    const net = scripted({ status: 429, headers: { 'retry-after': '3600' } });
    expect(await client(net).osiris.listInfrastructures()).toMatchObject({ reason: 'unavailable' });
    expect(net.seen).toHaveLength(1);
  });

  it.each([
    [
      'an HTML error page',
      { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>Fatal error</html>' },
      'not-json',
    ],
    [
      'broken JSON',
      { status: 200, headers: { 'content-type': 'application/json' }, body: '{' },
      'not-json',
    ],
    ['an envelope without status', json({ data: [] }), 'unexpected-shape'],
    ['a list without count', json({ status: 200, data: [] }), 'unexpected-shape'],
    ['data that is not a list', json({ status: 200, count: 1, data: {} }), 'unexpected-shape'],
    [
      'a redirect',
      { status: 302, headers: { location: 'https://evil.example.net/' } },
      'redirect-refused',
    ],
    ['HTTP 401', { status: 401 }, 'unauthorized'],
    ['HTTP 404', { status: 404 }, 'not-found'],
    ['HTTP 400', { status: 400 }, 'http-error'],
    [
      'a body declared past the cap',
      {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '5000' },
        body: '{}',
      },
      'too-large',
    ],
  ] as [string, Step, string][])('fails on %s', async (_label, step, reason) => {
    const net = scripted(step);
    const result = await client(net, { maxBodyBytes: 1000 }).osiris.listInfrastructures();
    expect(result).toEqual({ status: 'failed', reason, pages: 0 });
    expect(net.seen).toHaveLength(1);
  });

  it('fails on a body past the cap while reading', async () => {
    const big = { status: 200, count: 0, data: [], padding: 'x'.repeat(5000) };
    const result = await client(scripted(json(big)), {
      maxBodyBytes: 1000,
    }).osiris.listInfrastructures();
    expect(result).toMatchObject({ status: 'failed', reason: 'too-large' });
  });

  it('reads infrastructures that carry their images, in small pages below the body cap', async () => {
    // As de.NBI's OSIRIS answers (2026-12-16): about 112 KB of base64 per row, so 100 rows in one page are past the cap.
    const image = 'A'.repeat(112 * 1024);
    const all = Array.from({ length: 105 }, (_, i) => ({
      id: `infra-${i}`,
      name: `I ${i}`,
      image,
    }));
    expect(JSON.stringify(all.slice(0, 100)).length).toBeGreaterThan(OSIRIS_MAX_BODY_BYTES);
    const limits: (string | null)[] = [];
    const paged = (input: string | URL | Request) => {
      const { searchParams } = new URL(input instanceof Request ? input.url : input);
      const limit = searchParams.get('limit');
      limits.push(limit);
      const offset = Number(searchParams.get('offset'));
      return Promise.resolve(
        Response.json(envelope(all.slice(offset, offset + Number(limit)), all.length)),
      );
    };
    const result = await client({ fetch: paged }).osiris.listInfrastructures();
    expect(result).toMatchObject({ status: 'complete', count: 105, pages: 11, invalid: [] });
    if (result.status !== 'complete') throw new Error('not complete');
    expect(result.rows.map((r) => r.id)).toEqual(all.map((r) => r.id));
    expect(new Set(limits)).toEqual(new Set([String(OSIRIS_INFRASTRUCTURE_PAGE_SIZE)]));
  });

  it('asks for 100 activities per page', async () => {
    const net = scripted(json(envelope(ids(1))));
    await client(net).osiris.listActivities('x');
    expect(net.seen.map((s) => new URL(s.url).searchParams.get('limit'))).toEqual(['100']);
  });

  it('times out a request that does not answer', async () => {
    const result = await client(scripted({ hang: true }), {
      timeoutMs: 20,
      attempts: 1,
    }).osiris.listInfrastructures();
    expect(result).toEqual({ status: 'failed', reason: 'timeout', pages: 0 });
  });

  it('stops after the page limit', async () => {
    const net = scripted(json(envelope(ids(1), 10)), json(envelope(ids(1, 1), 10)));
    const result = await client(net, { pageSize: 1, maxPages: 2 }).osiris.listActivities('x');
    expect(result).toEqual({ status: 'failed', reason: 'too-many-pages', pages: 2 });
  });

  it('asks nothing with a bad base address, an empty key or an id that could change the path', async () => {
    const net = scripted();
    expect(
      await client(net, { baseUrl: 'http://osiris.example.org' }).osiris.listInfrastructures(),
    ).toMatchObject({
      reason: 'invalid-base-url',
    });
    expect(await client(net, { apiKey: ' ' }).osiris.listActivities('x')).toMatchObject({
      reason: 'no-key',
    });
    for (const id of ['..', '.', 'a/b', '', 'a?b', 'x'.repeat(201)])
      expect(await client(net).osiris.listActivities(id), id).toMatchObject({
        reason: 'invalid-id',
      });
    expect(await client(net).osiris.getActivity('../../x')).toEqual({
      status: 'failed',
      reason: 'invalid-id',
    });
    expect(net.seen).toEqual([]);
  });

  it('reads an activity detail without its authors, and HTTP 200 with body status 404 as not-found', async () => {
    const detail = {
      status: 200,
      count: 20,
      data: {
        id: A,
        type: 'publication',
        subtype: 'article',
        year: 2026,
        month: 3,
        doi: '10.5555/x',
        pubmed: 123,
        title: 'Invented',
        authors: [{ id: null, name: 'Invented Author', orcid: '0000-0000-0000-0000' }],
        affiliated: true,
      },
    };
    const net = scripted(
      json(detail),
      json({ status: 404, error: 'DataNotFound', msg: 'Activity not found' }),
    );
    const { osiris } = client(net);
    const got = await osiris.getActivity(A.toUpperCase());
    expect(got).toEqual({
      status: 'ok',
      activity: {
        id: A,
        type: 'publication',
        subtype: 'article',
        year: 2026,
        month: 3,
        doi: '10.5555/x',
        pubmed: '123',
        title: 'Invented',
        affiliated: true,
      },
    });
    expect(JSON.stringify(got)).not.toMatch(/Invented Author|0000-0000/);
    expect(net.seen[0]!.url).toBe(`${BASE}/portfolio/activity/${A}`);
    expect(await osiris.getActivity(B)).toEqual({ status: 'not-found' });
  });

  it('fails a detail of a wrong shape', async () => {
    const net = scripted(json({ status: 200, data: { id: A } }), json({ status: 200, data: [] }));
    expect(await client(net).osiris.getActivity(A)).toEqual({
      status: 'failed',
      reason: 'unexpected-shape',
    });
    expect(await client(net).osiris.getActivity(A)).toEqual({
      status: 'failed',
      reason: 'unexpected-shape',
    });
  });

  it('never puts the key in a result', async () => {
    for (const step of [
      { status: 401 },
      { status: 500 },
      { throws: new Error(KEY) },
      json({ status: 403, msg: `bad key ${KEY}` }),
      { status: 200, headers: { 'content-type': 'text/html' }, body: KEY },
    ] as Step[]) {
      const { osiris } = client(scripted(step, step, step), { attempts: 1 });
      expect(JSON.stringify(await osiris.listInfrastructures())).not.toContain(KEY);
      const { osiris: again } = client(scripted(step, step, step), { attempts: 1 });
      expect(JSON.stringify(await again.getActivity(A))).not.toContain(KEY);
    }
  });
});

describe('createStubOsirisClient', () => {
  it('serves the invented snapshot through the same paging and parse, without the network', async () => {
    const stub = createStubOsirisClient(OSIRIS_FIXTURE);
    const infrastructures = await stub.listInfrastructures();
    expect(infrastructures).toMatchObject({ status: 'complete', count: 3, invalid: [] });
    if (infrastructures.status !== 'complete') throw new Error('not complete');
    expect(infrastructures.rows.map((r) => r.id)).toEqual(Object.values(OSIRIS_FIXTURE_IDS));

    const aligner = await stub.listActivities(OSIRIS_FIXTURE_IDS.aligner);
    if (aligner.status !== 'complete') throw new Error('not complete');
    expect(aligner.count).toBe(5);
    expect(aligner.rows.map(({ id, idSource, type }) => [id, idSource, type])).toEqual([
      ['6650000000000000000000a1', 'oid', 'publication'],
      ['6650000000000000000000a2', 'oid', 'publication'],
      ['6650000000000000000000a3', 'oid', 'lecture'],
      ['6650000000000000000000a4', 'id', 'publication'],
    ]);
    expect(aligner.invalid).toEqual([
      { position: 4, kind: 'bad-id', id: null, problems: [expect.any(String)] },
    ]);
    // The rendered text, which names authors in real data, is not kept.
    expect(JSON.stringify(aligner)).not.toContain('Invented publication');

    expect(await stub.listActivities('not-listed')).toMatchObject({ status: 'complete', count: 0 });
    expect(await stub.getActivity('6650000000000000000000b2')).toEqual({ status: 'not-found' });
    expect(await stub.getActivity('6650000000000000000000b1')).toMatchObject({
      status: 'ok',
      activity: { doi: 'https://doi.org/10.5555/invented.0101', pubmed: null },
    });
    expect(stub.calls).toEqual({
      infrastructures: 1,
      activities: [OSIRIS_FIXTURE_IDS.aligner, 'not-listed'],
      details: ['6650000000000000000000b2', '6650000000000000000000b1'],
    });
  });

  it('pages the snapshot as OSIRIS does', async () => {
    const stub = createStubOsirisClient({
      infrastructures: envelope([]),
      activities: { x: envelope(ids(250)) },
    });
    expect(await stub.listActivities('x')).toMatchObject({
      status: 'complete',
      count: 250,
      pages: 3,
    });
  });

  it('knows nothing by default and answers a failure when given one', async () => {
    expect(await createStubOsirisClient().listInfrastructures()).toMatchObject({
      status: 'complete',
      count: 0,
    });
    const failing = createStubOsirisClient({
      infrastructures: { failed: 'unauthorized' },
      activities: { x: { failed: 'timeout' } },
      details: { [A]: { failed: 'network' } },
    });
    expect(await failing.listInfrastructures()).toEqual({
      status: 'failed',
      reason: 'unauthorized',
      pages: 0,
    });
    expect(await failing.listActivities('x')).toEqual({
      status: 'failed',
      reason: 'timeout',
      pages: 0,
    });
    expect(await failing.getActivity(A)).toEqual({ status: 'failed', reason: 'network' });
  });
});

describe('the real snapshot (de.NBI OSIRIS, 2026-12-10)', () => {
  it('reads every row: five infrastructures, 19 publications by _id.$oid, an empty list without limit and offset', async () => {
    const client = createStubOsirisClient(OSIRIS_REAL_SNAPSHOT);
    const infrastructures = await client.listInfrastructures();
    expect(infrastructures).toMatchObject({ status: 'complete', count: 5, invalid: [] });
    if (infrastructures.status !== 'complete') throw new Error('not complete');
    // Every id is the SRP id of a service: a UUID, not the Mongo id.
    expect(infrastructures.rows.map((r) => r.id)).toContain(OSIRIS_REAL_IDS.cats);
    for (const r of infrastructures.rows)
      expect(r.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const cats = await client.listActivities(OSIRIS_REAL_IDS.cats);
    if (cats.status !== 'complete') throw new Error('not complete');
    expect(cats).toMatchObject({ count: 19, pages: 1, invalid: [] });
    expect(new Set(cats.rows.map((r) => `${r.type} ${r.idSource}`))).toEqual(
      new Set(['publication oid']),
    );
    expect(await client.listActivities(OSIRIS_REAL_IDS.aceseq)).toMatchObject({
      status: 'complete',
      count: 0,
      rows: [],
    });

    // Every detail parses; 18 have a DOI, one has none and no month.
    const dois: string[] = [];
    for (const r of cats.rows) {
      const detail = await client.getActivity(r.id);
      if (detail.status !== 'ok') throw new Error(`detail ${r.id}: ${detail.status}`);
      expect(detail.activity).not.toHaveProperty('authors');
      const doi = detail.activity.doi === null ? undefined : normaliseDoi(detail.activity.doi);
      if (doi?.ok) dois.push(doi.doi);
      else expect(detail.activity).toMatchObject({ doi: null, month: null, year: 2024 });
    }
    expect(dois).toHaveLength(18);
    expect(new Set(dois).size).toBe(18);
  });
});
