// The OSIRIS adapter: the Portfolio API of an OSIRIS instance (https://wiki.osiris-app.de/api/portfolio/), read for the module
// `osiris` (docs/osiris-publications-plan.md §1, §5, sprint 2). It follows ADR-0056 decision 6 as the SRP adapter does: a timeout
// per request, a capped retry with backoff on 429 and 5xx honouring `Retry-After`, a maximum body size, a shape check (an HTML
// page is a failure, not data), and a stub for tests. No dependency beyond Zod: it uses Node's `fetch`.
//
// The key is passed in by the caller (it comes from the secrets store) and goes only into the header `X-API-Key`, never into the
// query (OSIRIS accepts both; a query would put the key into URLs and logs). The adapter follows no redirect. Nothing here logs: a
// failure is a fixed `reason` code, never a URL, a header or a body.
//
// OSIRIS puts its own status into the body (`{ status, count, data }`, `msg` on errors): a missing record can be HTTP 200 with
// `status: 404`. The body's `status` is checked on every answer, not only the HTTP status.
//
// **The id rule lives here only** (plan §2 item 5): an activity row's id is its `id`, else its `_id.$oid` (the infrastructure
// activity list has only `_id` today). `id` wins when both are there; a row with neither, or whose id is not 24 hex characters,
// is a bad row. Callers get `{ id, idSource }` and count the fallback; they never look at `_id`.
//
// Each row is checked on its own: a row of a wrong shape is listed in `invalid` (its position, its id when it has a readable one,
// and the paths that failed, never a value) and the others are returned. Fields the import does not use are dropped by the
// parse, personal data among them (`authors`, and the rendered `html`, `print` and `search`, which name the authors).
import { z } from 'zod';
import { BodyTooLarge, readCapped, retryableStatus, retryAfterMs } from './http.ts';

export const OSIRIS_TIMEOUT_MS = 10_000;
export const OSIRIS_ATTEMPTS = 3;
export const OSIRIS_BACKOFF_MS = 500;
/** A `Retry-After` longer than this is not waited for: the request fails as `unavailable`. */
export const OSIRIS_MAX_RETRY_AFTER_MS = 30_000;
/** One page of activity rows with their rendered HTML is far below this. */
export const OSIRIS_MAX_BODY_BYTES = 5 * 1024 * 1024;
/** Rows asked for per page (`limit`). */
export const OSIRIS_PAGE_SIZE = 100;
/**
 * Rows asked for per page of the infrastructure list. OSIRIS puts each row's `image` and `logo` into it as base64: 100 rows of
 * de.NBI's OSIRIS were 11.2 MB (2026-12-16), past `OSIRIS_MAX_BODY_BYTES`; 10 rows are about 1.1 MB.
 */
export const OSIRIS_INFRASTRUCTURE_PAGE_SIZE = 10;
/** A loop guard: 200 pages (20,000 activities, 2,000 infrastructures). */
export const OSIRIS_MAX_PAGES = 200;
/** The most rows one page may carry, whatever `limit` asked for. */
export const OSIRIS_MAX_ROWS_PER_PAGE = 1000;

/** Bounds of the parsed fields. */
export const OSIRIS_MAX_INFRASTRUCTURE_ID = 200;
export const OSIRIS_MAX_NAME = 500;
export const OSIRIS_MAX_TITLE = 2000;
export const OSIRIS_MAX_TEXT = 64;

/** An OSIRIS activity id: a MongoDB ObjectID, 24 hex characters (stored lower case). */
export const OSIRIS_ACTIVITY_ID = /^[0-9a-fA-F]{24}$/;
/**
 * An infrastructure id as this adapter accepts it in a path: OSIRIS stores a free identifier (its docs show `example-lab`; the
 * import expects the service's SRP id, a UUID). Letters, digits and `._:~-`, and never `.` or `..` alone, so the id cannot
 * change the path.
 */
export const OSIRIS_INFRASTRUCTURE_ID = /^(?!\.{1,2}$)[A-Za-z0-9._:~-]{1,200}$/;

// ----- The rows --------------------------------------------------------------------------------

/** A text that may be missing, `null` or empty: trimmed, and `null` when there is nothing. */
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => {
      const text = value?.trim() ?? '';
      return text === '' ? null : text;
    });

/** An integer that OSIRIS may send as a number or a string of digits; `null` when missing or empty. */
const optionalInteger = (min: number, max: number) =>
  z
    .union([
      z.number().int(),
      z
        .string()
        .regex(/^\d{1,4}$/)
        .transform(Number),
      z.literal(''),
    ])
    .nullish()
    .transform((value) => (value === '' || value === undefined ? null : value))
    .pipe(z.number().int().min(min).max(max).nullable());

const optionalBoolean = z
  .boolean()
  .nullish()
  .transform((value) => value ?? null);

/** Where an activity's id came from: its `id`, or the fallback `_id.$oid` (counted by the caller). */
export type OsirisIdSource = 'id' | 'oid';

/**
 * The id of an activity row (the rule of plan §2 item 5): `id` when the row has one (it wins over `_id`), else `_id.$oid`.
 * `undefined` when the row has neither, or when the one it has is not 24 hex characters.
 */
export function osirisActivityIdOf(
  raw: unknown,
): { id: string; idSource: OsirisIdSource } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { id, _id: mongo } = raw as Record<string, unknown>;
  if (id !== undefined && id !== null)
    return typeof id === 'string' && OSIRIS_ACTIVITY_ID.test(id)
      ? { id: id.toLowerCase(), idSource: 'id' }
      : undefined;
  if (typeof mongo === 'object' && mongo !== null) {
    const oid = (mongo as Record<string, unknown>).$oid;
    if (typeof oid === 'string' && OSIRIS_ACTIVITY_ID.test(oid))
      return { id: oid.toLowerCase(), idSource: 'oid' };
  }
  return undefined;
}

const infrastructureSchema = z.object({
  id: z.string().trim().min(1).max(OSIRIS_MAX_INFRASTRUCTURE_ID),
  name: optionalText(OSIRIS_MAX_NAME),
});
/** One infrastructure of `/portfolio/infrastructures`: its stored id (not the Mongo id) and its name. */
export type OsirisInfrastructure = z.output<typeof infrastructureSchema>;

const activityFields = z.object({
  type: z.string().trim().min(1).max(OSIRIS_MAX_TEXT),
  subtype: optionalText(OSIRIS_MAX_TEXT),
  year: optionalInteger(0, 9999),
  month: optionalInteger(1, 12),
  day: optionalInteger(1, 31),
  affiliated: optionalBoolean,
});

/** One row of `/portfolio/infrastructure/{id}/activities`: any type (publications, lectures, events…). */
export type OsirisActivityRow = z.output<typeof activityFields> & {
  id: string;
  idSource: OsirisIdSource;
};

const detailFields = z.object({
  type: z.string().trim().min(1).max(OSIRIS_MAX_TEXT),
  subtype: optionalText(OSIRIS_MAX_TEXT),
  year: optionalInteger(0, 9999),
  month: optionalInteger(1, 12),
  /** As OSIRIS stores it: normalised by the caller (`normaliseDoi`), which also refuses what is not a DOI. */
  doi: optionalText(512),
  pubmed: z
    .union([z.string().max(OSIRIS_MAX_TEXT), z.number().int().nonnegative()])
    .nullish()
    .transform((value) =>
      value === undefined || value === null || value === '' ? null : String(value).trim() || null,
    ),
  title: optionalText(OSIRIS_MAX_TITLE),
  affiliated: optionalBoolean,
});

/** The detail of one activity (`/portfolio/activity/{id}`), without its authors. `id` is the id asked for. */
export type OsirisActivity = z.output<typeof detailFields> & { id: string };

/** A row that failed the shape check: where it was, its id when it has a readable one, and the paths that failed. */
export interface OsirisInvalidRow {
  /** Its position in the whole list, from 0. */
  position: number;
  /** `bad-id`: no readable id (neither `id` nor `_id.$oid`, or not 24 hex); `bad-row`: an id, but another field is wrong. */
  kind: 'bad-id' | 'bad-row';
  /** The activity's id (`bad-row`), or the infrastructure's; `null` for `bad-id`. */
  id: string | null;
  problems: string[];
}

const issuesOf = (error: z.ZodError) =>
  // The path and Zod's message, which names the expected type, never the value.
  error.issues.map((issue) => `${issue.path.map(String).join('.') || '(row)'}: ${issue.message}`);

/** Checks one activity row. Exported for the tests and the stub. */
export function parseActivityRow(
  raw: unknown,
  position: number,
): { row: OsirisActivityRow } | { invalid: OsirisInvalidRow } {
  const id = osirisActivityIdOf(raw);
  if (!id)
    return {
      invalid: {
        position,
        kind: 'bad-id',
        id: null,
        problems: ['id: neither id nor _id.$oid of 24 hex characters'],
      },
    };
  const parsed = activityFields.safeParse(raw);
  if (!parsed.success)
    return { invalid: { position, kind: 'bad-row', id: id.id, problems: issuesOf(parsed.error) } };
  return { row: { ...id, ...parsed.data } };
}

function parseInfrastructureRow(
  raw: unknown,
  position: number,
): { row: OsirisInfrastructure } | { invalid: OsirisInvalidRow } {
  const parsed = infrastructureSchema.safeParse(raw);
  if (parsed.success) return { row: parsed.data };
  const id = (raw as { id?: unknown } | null)?.id;
  return {
    invalid: {
      position,
      kind: 'bad-row',
      id: typeof id === 'string' ? id.slice(0, OSIRIS_MAX_INFRASTRUCTURE_ID) : null,
      problems: issuesOf(parsed.error),
    },
  };
}

// ----- The envelope ----------------------------------------------------------------------------

const envelopeSchema = z.object({
  status: z.number().int(),
  count: z.number().int().nonnegative().optional(),
  data: z.unknown().optional(),
});

const listDataSchema = z.array(z.unknown()).max(OSIRIS_MAX_ROWS_PER_PAGE);

// ----- The client ------------------------------------------------------------------------------

/** Why a read failed or stopped. A fixed code, safe to log and store; never a URL, a key or a body. */
export type OsirisFailure =
  | 'invalid-base-url'
  | 'invalid-id'
  | 'no-key'
  | 'timeout'
  | 'network'
  | 'redirect-refused'
  | 'unauthorized'
  | 'too-large'
  | 'not-json'
  | 'unexpected-shape'
  /** The body said `status: 404` (or the HTTP status was 404) where a list was expected. */
  | 'not-found'
  /** The body's `status` was an error other than 403 or 404. */
  | 'api-error'
  /** The pages ended before `count` was reached, or `count` changed between pages. */
  | 'incomplete'
  | 'too-many-pages'
  | 'unavailable'
  | 'http-error';

/**
 * A list read: `complete` only when every page was read, each with body `status` 200, and the rows reached the `count` of the
 * first page without it changing (the complete-read rule of plan §4: removals in sprint 3 need it). Rows of a wrong shape do
 * not make it incomplete; they are listed in `invalid`. `failed` carries nothing of the pages read.
 */
export type OsirisListResult<T> =
  | { status: 'complete'; count: number; pages: number; rows: T[]; invalid: OsirisInvalidRow[] }
  | { status: 'failed'; reason: OsirisFailure; pages: number };

/** An activity's detail: read, not listed for the portfolio (hidden, or a subtype not enabled), or failed. */
export type OsirisActivityResult =
  | { status: 'ok'; activity: OsirisActivity }
  | { status: 'not-found' }
  | { status: 'failed'; reason: OsirisFailure };

export interface OsirisClient {
  /** Every page of `/portfolio/infrastructures` (the public infrastructures). Never throws. */
  listInfrastructures(options?: {
    signal?: AbortSignal;
  }): Promise<OsirisListResult<OsirisInfrastructure>>;
  /**
   * Every page of `/portfolio/infrastructure/{id}/activities`: every non-hidden activity of any type that names the
   * infrastructure. OSIRIS answers an empty list for an id it does not know. Never throws.
   */
  listActivities(
    infrastructureId: string,
    options?: { signal?: AbortSignal },
  ): Promise<OsirisListResult<OsirisActivityRow>>;
  /** `/portfolio/activity/{id}`, `id` 24 hex characters. Never throws. */
  getActivity(id: string, options?: { signal?: AbortSignal }): Promise<OsirisActivityResult>;
}

export interface OsirisClientOptions {
  /** `https://host[/prefix]`: https only, no user, query or fragment. The paths `/portfolio/…` are added to it. */
  baseUrl: string;
  /** The Portfolio API key, from the secrets store. Never logged. */
  apiKey: string;
  fetch?: typeof fetch;
  /** The deadline of one request (each attempt has its own). */
  timeoutMs?: number;
  attempts?: number;
  backoffMs?: number;
  maxRetryAfterMs?: number;
  maxBodyBytes?: number;
  /** Rows asked for per page of every list. Default: `OSIRIS_PAGE_SIZE`, and `OSIRIS_INFRASTRUCTURE_PAGE_SIZE` for the infrastructures. */
  pageSize?: number;
  maxPages?: number;
  /** For tests: replaces the wait between attempts. */
  sleep?: (ms: number) => Promise<void>;
}

/** Why a base address is refused, or `undefined` for a good one. Checked by the module's settings too. */
export function osirisBaseUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'must be an address such as https://osiris.example.org';
  }
  if (url.protocol !== 'https:') return 'must start with https://';
  if (url.username !== '' || url.password !== '') return 'must not contain a user or a password';
  if (url.search !== '' || url.hash !== '') return 'must not contain a query or a fragment';
  return undefined;
}

/** The address of a Portfolio path under the base address (any path prefix kept). `path` starts with `/portfolio/`. */
export function osirisUrl(baseUrl: string, path: string): URL {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, '');
  return new URL(`${base.origin}${prefix}${path}`);
}

class Failed extends Error {
  readonly reason: OsirisFailure;
  constructor(reason: OsirisFailure) {
    super(reason);
    this.reason = reason;
  }
}

const isJson = (contentType: string | null) =>
  contentType !== null && /^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType);

/** The body's own status mapped to a failure, for a body that is not `status: 200`. */
const bodyFailure = (status: number): OsirisFailure =>
  status === 404 ? 'not-found' : status === 401 || status === 403 ? 'unauthorized' : 'api-error';

export function createOsirisClient(options: OsirisClientOptions): OsirisClient {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? OSIRIS_TIMEOUT_MS;
  const attempts = Math.max(options.attempts ?? OSIRIS_ATTEMPTS, 1);
  const backoff = options.backoffMs ?? OSIRIS_BACKOFF_MS;
  const maxRetryAfter = options.maxRetryAfterMs ?? OSIRIS_MAX_RETRY_AFTER_MS;
  const maxBody = options.maxBodyBytes ?? OSIRIS_MAX_BODY_BYTES;
  const maxPages = options.maxPages ?? OSIRIS_MAX_PAGES;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  /** One attempt. `retry` carries the wait a 429 or 5xx asked for. */
  async function attempt(
    url: URL,
    signal: AbortSignal,
  ): Promise<{ body: unknown } | { retry: number | undefined }> {
    const response = await doFetch(url, {
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        'x-api-key': options.apiKey,
        'user-agent': 'osiris-sync',
      },
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Failed('redirect-refused');
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new Failed('unauthorized');
    }
    if (retryableStatus(response.status)) {
      await response.body?.cancel();
      return { retry: retryAfterMs(response.headers.get('retry-after')) };
    }
    if (response.status === 404) {
      await response.body?.cancel();
      throw new Failed('not-found');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Failed('http-error');
    }
    // An HTML error page (OSIRIS answers one for some errors) is a failure, not data.
    if (!isJson(response.headers.get('content-type'))) {
      await response.body?.cancel();
      throw new Failed('not-json');
    }
    let text: string;
    try {
      text = await readCapped(response, maxBody);
    } catch (error) {
      if (error instanceof BodyTooLarge) throw new Failed('too-large');
      throw error;
    }
    try {
      return { body: JSON.parse(text) as unknown };
    } catch {
      throw new Failed('not-json');
    }
  }

  /** One request with its retries, answering the envelope with body `status` 200. */
  async function request(url: URL, outer: AbortSignal | undefined) {
    for (let n = 0; n < attempts; n++) {
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = outer ? AbortSignal.any([deadline, outer]) : deadline;
      let answer: { body: unknown } | { retry: number | undefined };
      try {
        answer = await attempt(url, signal);
      } catch (error) {
        if (error instanceof Failed) throw error;
        if (deadline.aborted) throw new Failed('timeout');
        throw new Failed('network');
      }
      if ('body' in answer) {
        const envelope = envelopeSchema.safeParse(answer.body);
        if (!envelope.success) throw new Failed('unexpected-shape');
        if (envelope.data.status !== 200) throw new Failed(bodyFailure(envelope.data.status));
        return envelope.data;
      }
      if (n + 1 >= attempts) break;
      const wait = answer.retry ?? backoff * 2 ** n;
      if (wait > maxRetryAfter) break;
      await sleep(wait);
    }
    throw new Failed('unavailable');
  }

  /** Every page of a list, with `limit` and `offset`, until the first page's `count` is reached. */
  async function list<T>(
    path: string,
    defaultPageSize: number,
    parse: (raw: unknown, position: number) => { row: T } | { invalid: OsirisInvalidRow },
    signal: AbortSignal | undefined,
  ): Promise<OsirisListResult<T>> {
    if (osirisBaseUrlProblem(options.baseUrl) !== undefined)
      return { status: 'failed', reason: 'invalid-base-url', pages: 0 };
    if (options.apiKey.trim() === '') return { status: 'failed', reason: 'no-key', pages: 0 };
    const pageSize = Math.max(options.pageSize ?? defaultPageSize, 1);
    const rows: T[] = [];
    const invalid: OsirisInvalidRow[] = [];
    let count: number | undefined;
    let pages = 0;
    try {
      while (count === undefined || rows.length + invalid.length < count) {
        if (pages >= maxPages) throw new Failed('too-many-pages');
        const url = osirisUrl(options.baseUrl, path);
        url.searchParams.set('limit', String(pageSize));
        url.searchParams.set('offset', String(rows.length + invalid.length));
        const envelope = await request(url, signal);
        const data = listDataSchema.safeParse(envelope.data ?? []);
        if (!data.success || envelope.count === undefined) throw new Failed('unexpected-shape');
        pages += 1;
        if (count === undefined) count = envelope.count;
        else if (envelope.count !== count) throw new Failed('incomplete');
        // A page past what was read so far that holds nothing, or more than `count`: the list moved or ended early.
        if (data.data.length === 0 && rows.length + invalid.length < count)
          throw new Failed('incomplete');
        for (const raw of data.data) {
          const parsed = parse(raw, rows.length + invalid.length);
          if ('row' in parsed) rows.push(parsed.row);
          else invalid.push(parsed.invalid);
        }
        if (rows.length + invalid.length > count) throw new Failed('incomplete');
      }
    } catch (error) {
      if (error instanceof Failed) return { status: 'failed', reason: error.reason, pages };
      return { status: 'failed', reason: 'network', pages };
    }
    return { status: 'complete', count, pages, rows, invalid };
  }

  return {
    listInfrastructures(listOptions) {
      return list(
        '/portfolio/infrastructures',
        OSIRIS_INFRASTRUCTURE_PAGE_SIZE,
        parseInfrastructureRow,
        listOptions?.signal,
      );
    },

    listActivities(infrastructureId, listOptions) {
      if (!OSIRIS_INFRASTRUCTURE_ID.test(infrastructureId))
        return Promise.resolve({ status: 'failed', reason: 'invalid-id', pages: 0 });
      return list(
        `/portfolio/infrastructure/${encodeURIComponent(infrastructureId)}/activities`,
        OSIRIS_PAGE_SIZE,
        parseActivityRow,
        listOptions?.signal,
      );
    },

    async getActivity(id, getOptions) {
      if (!OSIRIS_ACTIVITY_ID.test(id)) return { status: 'failed', reason: 'invalid-id' };
      if (osirisBaseUrlProblem(options.baseUrl) !== undefined)
        return { status: 'failed', reason: 'invalid-base-url' };
      if (options.apiKey.trim() === '') return { status: 'failed', reason: 'no-key' };
      try {
        const envelope = await request(
          osirisUrl(options.baseUrl, `/portfolio/activity/${id.toLowerCase()}`),
          getOptions?.signal,
        );
        // The detail is one object; an array of one is taken as well.
        const data: unknown = envelope.data;
        const raw: unknown =
          Array.isArray(data) && data.length === 1 ? (data as unknown[])[0] : data;
        const parsed = detailFields.safeParse(raw);
        if (!parsed.success || typeof raw !== 'object' || raw === null)
          return { status: 'failed', reason: 'unexpected-shape' };
        return { status: 'ok', activity: { id: id.toLowerCase(), ...parsed.data } };
      } catch (error) {
        if (error instanceof Failed)
          return error.reason === 'not-found'
            ? { status: 'not-found' }
            : { status: 'failed', reason: error.reason };
        return { status: 'failed', reason: 'network' };
      }
    },
  };
}

// ----- The stub --------------------------------------------------------------------------------

/**
 * What the stub serves: the response bodies of OSIRIS as they come (the envelopes), or a failure. `activities` by
 * infrastructure id: an id it does not name answers an empty list (as OSIRIS does). `details` by activity id: an id it does
 * not name answers body `status: 404` (as OSIRIS does for a hidden activity).
 */
export interface OsirisFixture {
  /** An envelope, or `{ failed: OsirisFailure }`. */
  infrastructures: unknown;
  /** Each an envelope, or `{ failed: OsirisFailure }`. */
  activities?: Readonly<Record<string, unknown>>;
  /** Each an envelope, or `{ failed: OsirisFailure }`. */
  details?: Readonly<Record<string, unknown>>;
}

export interface StubOsirisClient extends OsirisClient {
  /** How often each method was called, and with which ids. Tests only. */
  readonly calls: { infrastructures: number; activities: string[]; details: string[] };
}

const failedOf = (value: unknown): OsirisFailure | undefined =>
  typeof value === 'object' && value !== null && 'failed' in value
    ? (value as { failed: OsirisFailure }).failed
    : undefined;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/**
 * The client for tests and for `NODE_ENV=test`: the real client over a `fetch` that serves the fixture (paged by `limit` and
 * `offset` as OSIRIS pages), so the stub reads through the same envelope check, paging and row parse. Never touches the
 * network. With no fixture it knows no infrastructure.
 */
export function createStubOsirisClient(
  fixture: OsirisFixture = { infrastructures: { status: 200, count: 0, data: [] } },
): StubOsirisClient {
  const calls = { infrastructures: 0, activities: [] as string[], details: [] as string[] };
  const page = (body: unknown, url: URL) => {
    const envelope = body as { data?: unknown };
    const limit = Number(url.searchParams.get('limit'));
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (!Array.isArray(envelope?.data) || !(limit > 0)) return json(body);
    return json({ ...envelope, data: envelope.data.slice(offset, offset + limit), limit, offset });
  };
  const fakeFetch = (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = decodeURIComponent(url.pathname);
    let match: RegExpMatchArray | null;
    if (path === '/portfolio/infrastructures')
      return Promise.resolve(page(fixture.infrastructures, url));
    if ((match = /^\/portfolio\/infrastructure\/(.+)\/activities$/.exec(path)))
      return Promise.resolve(
        page(fixture.activities?.[match[1]!] ?? { status: 200, count: 0, data: [] }, url),
      );
    if ((match = /^\/portfolio\/activity\/([0-9a-f]{24})$/.exec(path)))
      return Promise.resolve(
        json(
          fixture.details?.[match[1]!] ?? {
            status: 404,
            error: 'DataNotFound',
            msg: 'Activity not found',
          },
        ),
      );
    return Promise.resolve(json({ status: 400, error: 'WrongCall', msg: 'unknown path' }));
  };
  const real = createOsirisClient({
    baseUrl: 'https://osiris.invalid',
    apiKey: 'stub',
    fetch: fakeFetch,
    sleep: () => Promise.resolve(),
  });
  return {
    calls,
    listInfrastructures(options) {
      calls.infrastructures += 1;
      const failed = failedOf(fixture.infrastructures);
      if (failed) return Promise.resolve({ status: 'failed', reason: failed, pages: 0 });
      return real.listInfrastructures(options);
    },
    listActivities(id, options) {
      calls.activities.push(id);
      const failed = failedOf(fixture.activities?.[id]);
      if (failed) return Promise.resolve({ status: 'failed', reason: failed, pages: 0 });
      return real.listActivities(id, options);
    },
    getActivity(id, options) {
      calls.details.push(id);
      const failed = failedOf(fixture.details?.[id]);
      if (failed) return Promise.resolve({ status: 'failed', reason: failed });
      return real.getActivity(id, options);
    },
  };
}
