// The SRP adapter without the network: the record parse on the invented fixture snapshot, and the client over a fake `fetch`
// for paging, the `next` rule, the retry on 429 and 5xx, the body cap, the shape check and the status codes.
import { describe, expect, it, vi } from 'vitest';
import { SRP_FIXTURE_PAGES } from './fixtures/srp/index.ts';
import {
  createSrpClient,
  createStubSrpClient,
  parseSubmissionsPage,
  srpBaseUrlProblem,
  srpSubmissionsUrl,
  type SrpClientOptions,
} from './srp.ts';

const [page1, page2] = SRP_FIXTURE_PAGES as [Record<string, unknown>, Record<string, unknown>];
const KEY = 'test-key-0123456789';
const BASE = 'https://srp.example.org';

describe('parseSubmissionsPage', () => {
  it('reads every record of a valid shape and drops the fields the sync does not import', () => {
    const parsed = parseSubmissionsPage(page1)!;
    expect(parsed.count).toBe(11);
    expect(parsed.next).toBe('https://srp.example.org/api/v1/submissions/?page=2');
    expect(parsed.records.map((r) => r.service_name)).toEqual([
      'Fictional Sequence Aligner',
      'Demo Genome Browser',
      'Placeholder Proteomics Portal',
      'Sandbox Workflow Engine',
      'Mock Metadata Hub',
      'Toolbox of Example Tools',
    ]);
    expect(parsed.invalid).toEqual([]);
    const [first] = parsed.records;
    expect(first).toEqual({
      id: 'a0000000-0000-4000-8000-000000000001',
      service_name: 'Fictional Sequence Aligner',
      service_description: expect.stringContaining('**invented**') as unknown,
      website_url: 'https://aligner.example.org',
      public_contact_email: 'helpdesk@aligner.example.org',
      logo_url: 'https://aligner.example.org/logo.png',
      biotools_url: 'https://registry.example.org/tools/fictional-aligner',
      github_url: 'https://code.example.org/fictional/aligner',
      fairsharing_url: null,
      other_registry_url: null,
      licenses: ['MIT'],
      service_categories: [
        { id: 7, name: 'Tools' },
        { id: 3, name: 'Data resources' },
      ],
      host_institute: 'University of Exampleton',
      service_center: {
        id: 'c0000000-0000-4000-8000-000000000001',
        short_name: 'EXC',
        full_name: 'Example Center',
        website: 'https://center.example.org',
      },
      edam_topics: [
        {
          uri: 'http://edamontology.org/topic_0080',
          accession: 'topic_0080',
          label: 'Sequence analysis',
        },
      ],
      edam_operations: [
        {
          uri: 'http://edamontology.org/operation_0292',
          accession: 'operation_0292',
          label: 'Sequence alignment',
        },
      ],
      status: 'approved',
      updated_at: '2026-11-30T10:15:00+01:00',
    });
    // Personal data and the fields the spec leaves out are not in the parsed record.
    const text = JSON.stringify(parsed.records);
    for (const word of [
      'submitter',
      'responsible_pis',
      'Placeholder"',
      'pi@example.org',
      'comments',
    ])
      expect(text).not.toContain(word);
  });

  it('fills missing lists and texts: [] and null', () => {
    const hub = parseSubmissionsPage(page1)!.records.find(
      (r) => r.service_name === 'Mock Metadata Hub',
    )!;
    expect(hub).toMatchObject({
      service_description: null,
      website_url: null,
      licenses: [],
      service_categories: [],
      host_institute: null,
      service_center: null,
      edam_topics: [],
      edam_operations: [],
    });
  });

  it('lets an unknown status through (the status mapping reports it) and lists a record of a wrong shape without its values', () => {
    const parsed = parseSubmissionsPage(page2, 6)!;
    expect(parsed.records.map((r) => r.status)).toEqual([
      'rejected',
      'deprecated',
      'archived',
      'approved',
    ]);
    expect(parsed.invalid).toHaveLength(1);
    const [bad] = parsed.invalid;
    expect(bad).toMatchObject({
      position: 10,
      id: 'a0000000-0000-4000-8000-000000000011',
      name: null,
    });
    expect(bad!.problems.map((p) => p.split(':')[0])).toEqual([
      'service_name',
      'status',
      'updated_at',
    ]);
    expect(JSON.stringify(bad)).not.toContain('yesterday');
  });

  it('drops an EDAM term of another shape instead of the record', () => {
    const record = {
      ...(page1.results as Record<string, unknown>[])[0],
      edam_topics: [
        'topic_0080',
        { uri: 'http://edamontology.org/topic_0091', label: 'Bioinformatics' },
      ],
    };
    const parsed = parseSubmissionsPage({ count: 1, next: null, results: [record] })!;
    expect(parsed.records[0]!.edam_topics).toEqual([
      { uri: 'http://edamontology.org/topic_0091', accession: null, label: 'Bioinformatics' },
    ]);
  });

  it('reads category ids sent as strings of digits', () => {
    const record = {
      ...(page1.results as Record<string, unknown>[])[0],
      service_categories: [{ id: '4', name: 'Four' }],
    };
    expect(
      parseSubmissionsPage({ count: 1, next: null, results: [record] })!.records[0]!
        .service_categories,
    ).toEqual([{ id: 4, name: 'Four' }]);
  });

  it.each([
    ['not an object', 'hello'],
    ['an array', []],
    ['no results', { count: 1, next: null }],
    ['results not a list', { count: 1, next: null, results: {} }],
    ['a negative count', { count: -1, next: null, results: [] }],
    [
      'too many results',
      { count: 2000, next: null, results: Array.from({ length: 1001 }, () => ({})) },
    ],
  ])('refuses a page that is %s', (_label, raw) => {
    expect(parseSubmissionsPage(raw)).toBeUndefined();
  });
});

describe('srpBaseUrlProblem and srpSubmissionsUrl', () => {
  it.each([
    ['https://srp.example.org', undefined],
    ['https://srp.example.org/', undefined],
    ['https://example.org/srp', undefined],
    ['http://srp.example.org', 'must start with https://'],
    ['https://user:pw@srp.example.org', 'must not contain a user or a password'],
    ['https://srp.example.org/?a=1', 'must not contain a query or a fragment'],
    ['https://srp.example.org/#x', 'must not contain a query or a fragment'],
    ['srp.example.org', 'must be an address such as https://srp.example.org'],
  ])('%s → %s', (url, problem) => {
    expect(srpBaseUrlProblem(url)).toBe(problem);
  });

  it.each([
    ['https://srp.example.org', 'https://srp.example.org/api/v1/submissions/'],
    ['https://srp.example.org/', 'https://srp.example.org/api/v1/submissions/'],
    ['https://example.org/srp/', 'https://example.org/srp/api/v1/submissions/'],
  ])('%s lists at %s', (base, url) => {
    expect(srpSubmissionsUrl(base).href).toBe(url);
  });
});

// ----- The client over a fake fetch ---------------------------------------------------------------

type Step =
  | { status: number; headers?: Record<string, string>; body?: string }
  | { throws: Error }
  | { hang: true };
const json = (value: unknown, status = 200): Step => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(value),
});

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

const client = (net: { fetch: typeof fetch }, extra: Partial<SrpClientOptions> = {}) => {
  const waits: number[] = [];
  const srp = createSrpClient({
    baseUrl: BASE,
    apiKey: KEY,
    fetch: net.fetch,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    ...extra,
  });
  return { srp, waits };
};

describe('createSrpClient', () => {
  it('walks both pages with the key in the Authorization header, and follows no redirect', async () => {
    const net = scripted(json(page1), json(page2));
    const result = await client(net).srp.listSubmissions();
    expect(result).toMatchObject({ status: 'ok', count: 11, pages: 2 });
    if (result.status !== 'ok') throw new Error('not ok');
    expect(result.records).toHaveLength(10);
    expect(result.invalid.map((r) => r.position)).toEqual([10]);
    expect(net.seen.map((call) => call.url)).toEqual([
      'https://srp.example.org/api/v1/submissions/',
      'https://srp.example.org/api/v1/submissions/?page=2',
    ]);
    expect(net.seen[0]!.init).toMatchObject({
      redirect: 'manual',
      headers: { accept: 'application/json', authorization: `AdminKey ${KEY}` },
    });
  });

  it('sends the other documented scheme when asked', async () => {
    const net = scripted(json({ count: 0, next: null, results: [] }));
    await client(net, { authScheme: 'ApiKey' }).srp.listSubmissions();
    expect(net.seen[0]!.init).toMatchObject({ headers: { authorization: `ApiKey ${KEY}` } });
  });

  it('waits as Retry-After says on a 429 and goes on', async () => {
    const net = scripted(
      { status: 429, headers: { 'retry-after': '2' } },
      json(page1),
      json(page2),
    );
    const { srp, waits } = client(net);
    expect(await srp.listSubmissions()).toMatchObject({ status: 'ok', pages: 2 });
    expect(waits).toEqual([2000]);
  });

  it('backs off on 5xx and gives up after the last attempt', async () => {
    const net = scripted({ status: 503 }, { status: 502 }, { status: 500 });
    const { srp, waits } = client(net);
    expect(await srp.listSubmissions()).toEqual({
      status: 'failed',
      reason: 'unavailable',
      pages: 0,
    });
    expect(waits).toEqual([500, 1000]);
    expect(net.seen).toHaveLength(3);
  });

  it('does not wait for a Retry-After past the cap', async () => {
    const net = scripted({ status: 429, headers: { 'retry-after': '3600' } });
    const { srp, waits } = client(net);
    expect(await srp.listSubmissions()).toMatchObject({ status: 'failed', reason: 'unavailable' });
    expect(waits).toEqual([]);
  });

  it.each<[string, Step, string]>([
    [
      'an HTML error page',
      { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>oops</html>' },
      'not-json',
    ],
    [
      'broken JSON',
      { status: 200, headers: { 'content-type': 'application/json' }, body: '{' },
      'not-json',
    ],
    ['a page of another shape', json({ detail: 'x' }), 'unexpected-shape'],
    ['401', { status: 401 }, 'unauthorized'],
    ['403', { status: 403 }, 'unauthorized'],
    ['404', { status: 404 }, 'http-error'],
    [
      'a redirect',
      { status: 302, headers: { location: 'https://elsewhere.example.org/' } },
      'redirect-refused',
    ],
    [
      'a body past the cap (declared)',
      {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '999999' },
        body: '{}',
      },
      'too-large',
    ],
    ['a network error', { throws: new TypeError('fetch failed') }, 'network'],
  ])('fails on %s', async (_label, step, reason) => {
    const net = scripted(step);
    const result = await client(net, { maxBodyBytes: 1000 }).srp.listSubmissions();
    expect(result).toEqual({ status: 'failed', reason, pages: 0 });
    expect(net.seen).toHaveLength(1);
  });

  it('fails on a body past the cap while reading', async () => {
    const big = { count: 0, next: null, results: [], padding: 'x'.repeat(5000) };
    const result = await client(scripted(json(big)), { maxBodyBytes: 1000 }).srp.listSubmissions();
    expect(result).toMatchObject({ status: 'failed', reason: 'too-large' });
  });

  it('times out a page that does not answer', async () => {
    const net = scripted({ hang: true });
    const result = await client(net, { timeoutMs: 20, attempts: 1 }).srp.listSubmissions();
    expect(result).toEqual({ status: 'failed', reason: 'timeout', pages: 0 });
  });

  it.each([
    ['another host', 'https://evil.example.net/api/v1/submissions/?page=2'],
    ['another path', 'https://srp.example.org/api/v1/users/?page=2'],
    ['http', 'http://srp.example.org/api/v1/submissions/?page=2'],
    ['a user in the address', 'https://me@srp.example.org/api/v1/submissions/?page=2'],
    ['the same page again', 'https://srp.example.org/api/v1/submissions/'],
  ])('refuses a next link to %s, so the key goes nowhere else', async (_label, next) => {
    const net = scripted(json({ ...page1, next }), json(page2));
    const result = await client(net).srp.listSubmissions();
    expect(result).toEqual({ status: 'failed', reason: 'next-refused', pages: 1 });
    expect(net.seen).toHaveLength(1);
  });

  it('follows a relative next link on the same origin', async () => {
    const net = scripted(json({ ...page1, next: '/api/v1/submissions/?page=2' }), json(page2));
    expect(await client(net).srp.listSubmissions()).toMatchObject({ status: 'ok', pages: 2 });
  });

  it('stops after the page limit', async () => {
    const net = scripted(json(page1), json(page2));
    expect(await client(net, { maxPages: 1 }).srp.listSubmissions()).toEqual({
      status: 'failed',
      reason: 'too-many-pages',
      pages: 1,
    });
  });

  it('asks nothing with a base address that is not https or an empty key', async () => {
    const net = scripted();
    expect(await client(net, { baseUrl: 'http://srp.example.org' }).srp.listSubmissions()).toEqual({
      status: 'failed',
      reason: 'invalid-base-url',
      pages: 0,
    });
    expect(await client(net, { apiKey: ' ' }).srp.listSubmissions()).toEqual({
      status: 'failed',
      reason: 'no-key',
      pages: 0,
    });
    expect(net.seen).toHaveLength(0);
  });

  it('never puts the key in a result', async () => {
    for (const step of [{ status: 401 }, { status: 500 }, { throws: new Error(KEY) }] as Step[]) {
      const result = await client(scripted(step, step, step)).srp.listSubmissions();
      expect(JSON.stringify(result)).not.toContain(KEY);
    }
  });
});

describe('createStubSrpClient', () => {
  it('answers the fixture pages through the same parse, without the network', async () => {
    const stub = createStubSrpClient(SRP_FIXTURE_PAGES);
    const result = await stub.listSubmissions();
    expect(result).toMatchObject({ status: 'ok', count: 11, pages: 2 });
    if (result.status !== 'ok') throw new Error('not ok');
    expect(result.records).toHaveLength(10);
    expect(result.invalid).toHaveLength(1);
    expect(stub.calls).toBe(1);
  });

  it('answers an empty list by default and a failure when given one', async () => {
    expect(await createStubSrpClient().listSubmissions()).toEqual({
      status: 'ok',
      count: 0,
      pages: 0,
      records: [],
      invalid: [],
    });
    expect(await createStubSrpClient({ failed: 'unauthorized' }).listSubmissions()).toEqual({
      status: 'failed',
      reason: 'unauthorized',
      pages: 0,
    });
  });
});
