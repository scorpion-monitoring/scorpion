// The SRP adapter: the submissions of the Service Registration Platform (`GET /api/v1/submissions/`), page by page, for the
// module `denbi.srp` (docs/srp-sync-spec.md §2, plan §6). It follows ADR-0056 decision 6: a timeout per page, a capped retry
// with backoff on 429 and 5xx honouring `Retry-After`, a maximum body size, a shape check (an HTML page is a failure, not
// data), and a stub for tests. No dependency beyond Zod: it uses Node's `fetch`.
//
// The key is passed in by the caller (it comes from the secrets store) and goes only into the `Authorization` header. The
// adapter follows a `next` link only to the same origin and path as the base address, so the key never reaches another host,
// and it follows no redirect. Nothing here logs: a failure is a fixed `reason` code, never a URL, a header or a body.
//
// Each record is checked on its own: a record of a wrong shape is listed in `invalid` (its id, its name and the paths that
// failed, never a value) and the others are returned. The record schema follows the field list of the spec (§5), which was
// read from real responses; the SRP's OpenAPI document is partly outdated. Fields the sync does not import, personal data
// among them (`submitter_*`, `responsible_pis`), are dropped by the parse.
import { z } from 'zod';
import { BodyTooLarge, readCapped, retryableStatus, retryAfterMs } from './http.ts';

export const SRP_SUBMISSIONS_PATH = '/api/v1/submissions/';
export const SRP_TIMEOUT_MS = 10_000;
export const SRP_ATTEMPTS = 3;
export const SRP_BACKOFF_MS = 500;
/** A `Retry-After` longer than this is not waited for: the page fails as `unavailable`. */
export const SRP_MAX_RETRY_AFTER_MS = 30_000;
/** One page of submissions with long Markdown descriptions is far below this. */
export const SRP_MAX_BODY_BYTES = 5 * 1024 * 1024;
/** A loop guard: the SRP holds a few hundred submissions, a page has dozens. */
export const SRP_MAX_PAGES = 200;
/** The SRP documents both; which one its admin keys take is open question Q1 of the spec. */
export const SRP_AUTH_SCHEMES = ['AdminKey', 'ApiKey'] as const;
export type SrpAuthScheme = (typeof SRP_AUTH_SCHEMES)[number];

/** Bounds of the parsed fields. */
export const SRP_MAX_NAME = 500;
export const SRP_MAX_DESCRIPTION = 100_000;
export const SRP_MAX_URL = 2000;
export const SRP_MAX_LIST = 50;
export const SRP_MAX_EDAM_TERMS = 200;
export const SRP_MAX_RESULTS_PER_PAGE = 1000;

// ----- The record ------------------------------------------------------------------------------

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

/** A list that may be missing or `null`: `[]` then. */
const list = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .nullish()
    .transform((value) => value ?? []);

/** An integer id, also when the SRP sends it as a string of digits. */
const integerId = z.union([
  z.number().int().nonnegative(),
  z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number),
]);

const category = z.object({ id: integerId, name: z.string().trim().max(200) });

const serviceCenter = z.object({
  id: z.string().trim().min(1).max(64),
  short_name: optionalText(200),
  full_name: optionalText(500),
  website: optionalText(SRP_MAX_URL),
});

const edamTerm = z.object({
  uri: z.string().trim().min(1).max(SRP_MAX_URL),
  accession: optionalText(100),
  label: optionalText(500),
});
export type SrpEdamTerm = z.output<typeof edamTerm>;

/**
 * The EDAM terms: the shape in the SRP's OpenAPI document is outdated, so a term of another shape is dropped instead of
 * failing the whole record (the sync of sprint 1 does not use them yet).
 */
const edamTerms = z
  .array(z.unknown())
  .max(SRP_MAX_EDAM_TERMS)
  .nullish()
  .transform((items) =>
    (items ?? []).flatMap((item) => {
      const parsed = edamTerm.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );

export const srpSubmissionSchema = z.object({
  id: z.union([z.string().trim().min(1).max(64), z.number().int().nonnegative()]).transform(String),
  service_name: z.string().trim().min(1).max(SRP_MAX_NAME),
  service_description: optionalText(SRP_MAX_DESCRIPTION),
  website_url: optionalText(SRP_MAX_URL),
  public_contact_email: optionalText(254),
  logo_url: optionalText(SRP_MAX_URL),
  biotools_url: optionalText(SRP_MAX_URL),
  github_url: optionalText(SRP_MAX_URL),
  fairsharing_url: optionalText(SRP_MAX_URL),
  other_registry_url: optionalText(SRP_MAX_URL),
  licenses: list(z.string().trim().max(100), SRP_MAX_LIST),
  service_categories: list(category, SRP_MAX_LIST),
  host_institute: optionalText(500),
  service_center: serviceCenter.nullish().transform((value) => value ?? null),
  edam_topics: edamTerms,
  edam_operations: edamTerms,
  // Any text: an unknown status must reach the status mapping, which reports it (spec §3), not fail the shape check.
  status: z.string().trim().min(1).max(64),
  updated_at: z.iso.datetime({ offset: true }),
});

/** One SRP submission as the sync reads it. */
export type SrpSubmission = z.output<typeof srpSubmissionSchema>;

/** A record that failed the shape check: what identifies it, and the paths that failed. Never a value. */
export interface SrpInvalidRecord {
  /** Its position in the whole list, from 0. */
  position: number;
  id: string | null;
  name: string | null;
  problems: string[];
}

const pageSchema = z.object({
  count: z.number().int().nonnegative(),
  next: z.string().max(SRP_MAX_URL).nullable(),
  results: z.array(z.unknown()).max(SRP_MAX_RESULTS_PER_PAGE),
});

function identify(raw: unknown): { id: string | null; name: string | null } {
  if (typeof raw !== 'object' || raw === null) return { id: null, name: null };
  const { id, service_name: name } = raw as Record<string, unknown>;
  return {
    id:
      typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))
        ? String(id).slice(0, 64)
        : null,
    name: typeof name === 'string' ? name.trim().slice(0, 200) || null : null,
  };
}

/**
 * Reads one page of `/api/v1/submissions/`: `undefined` when it is not `{ count, next, results: [...] }`. Each result is
 * checked on its own; `offset` is the position of the page's first result in the whole list.
 */
export function parseSubmissionsPage(
  raw: unknown,
  offset = 0,
):
  | { count: number; next: string | null; records: SrpSubmission[]; invalid: SrpInvalidRecord[] }
  | undefined {
  const page = pageSchema.safeParse(raw);
  if (!page.success) return undefined;
  const records: SrpSubmission[] = [];
  const invalid: SrpInvalidRecord[] = [];
  page.data.results.forEach((item, index) => {
    const parsed = srpSubmissionSchema.safeParse(item);
    if (parsed.success) {
      records.push(parsed.data);
      return;
    }
    invalid.push({
      position: offset + index,
      ...identify(item),
      // The path and Zod's message, which names the expected type, never the value.
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.map(String).join('.') || '(record)'}: ${issue.message}`,
      ),
    });
  });
  return { count: page.data.count, next: page.data.next, records, invalid };
}

// ----- The client ------------------------------------------------------------------------------

/** Why a listing failed. A fixed code, safe to log and store; never a URL or a body. */
export type SrpFailure =
  | 'invalid-base-url'
  | 'no-key'
  | 'timeout'
  | 'network'
  | 'redirect-refused'
  | 'unauthorized'
  | 'too-large'
  | 'not-json'
  | 'unexpected-shape'
  | 'next-refused'
  | 'too-many-pages'
  | 'unavailable'
  | 'http-error';

export type SrpListResult =
  | {
      status: 'ok';
      /** The `count` of the first page: how many submissions the SRP says it has. */
      count: number;
      pages: number;
      records: SrpSubmission[];
      invalid: SrpInvalidRecord[];
    }
  | { status: 'failed'; reason: SrpFailure; pages: number };

export interface SrpClient {
  /** Every page of the submissions. Never throws: a failure is `{ status: 'failed', reason }`, and nothing of the pages read. */
  listSubmissions(options?: { signal?: AbortSignal }): Promise<SrpListResult>;
}

export interface SrpClientOptions {
  /** `https://host[/prefix]`: https only, no user, query or fragment. */
  baseUrl: string;
  /** The admin key of the SRP, from the secrets store. Never logged. */
  apiKey: string;
  authScheme?: SrpAuthScheme;
  fetch?: typeof fetch;
  /** The deadline of one page (each attempt has its own). */
  timeoutMs?: number;
  attempts?: number;
  backoffMs?: number;
  maxRetryAfterMs?: number;
  maxBodyBytes?: number;
  maxPages?: number;
  /** For tests: replaces the wait between attempts. */
  sleep?: (ms: number) => Promise<void>;
}

/** Why a base address is refused, or `undefined` for a good one. Checked by the module's settings too. */
export function srpBaseUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'must be an address such as https://srp.example.org';
  }
  if (url.protocol !== 'https:') return 'must start with https://';
  if (url.username !== '' || url.password !== '') return 'must not contain a user or a password';
  if (url.search !== '' || url.hash !== '') return 'must not contain a query or a fragment';
  return undefined;
}

/** The address of the first page: the base address (any path prefix kept) and `/api/v1/submissions/`. */
export function srpSubmissionsUrl(baseUrl: string): URL {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, '');
  return new URL(`${base.origin}${prefix}${SRP_SUBMISSIONS_PATH}`);
}

class Failed extends Error {
  readonly reason: SrpFailure;
  constructor(reason: SrpFailure) {
    super(reason);
    this.reason = reason;
  }
}

const isJson = (contentType: string | null) =>
  contentType !== null && /^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType);

export function createSrpClient(options: SrpClientOptions): SrpClient {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? SRP_TIMEOUT_MS;
  const attempts = Math.max(options.attempts ?? SRP_ATTEMPTS, 1);
  const backoff = options.backoffMs ?? SRP_BACKOFF_MS;
  const maxRetryAfter = options.maxRetryAfterMs ?? SRP_MAX_RETRY_AFTER_MS;
  const maxBody = options.maxBodyBytes ?? SRP_MAX_BODY_BYTES;
  const maxPages = options.maxPages ?? SRP_MAX_PAGES;
  const scheme = options.authScheme ?? 'AdminKey';
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  /** One attempt at one page. `retry` carries the wait a 429 or 5xx asked for. */
  async function attempt(url: URL, signal: AbortSignal): Promise<unknown> {
    const response = await doFetch(url, {
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        authorization: `${scheme} ${options.apiKey}`,
        'user-agent': 'srp-sync',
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
    if (!response.ok) {
      await response.body?.cancel();
      throw new Failed('http-error');
    }
    if (!isJson(response.headers.get('content-type'))) {
      await response.body?.cancel();
      throw new Failed('not-json');
    }
    let body: string;
    try {
      body = await readCapped(response, maxBody);
    } catch (error) {
      if (error instanceof BodyTooLarge) throw new Failed('too-large');
      throw error;
    }
    try {
      return { body: JSON.parse(body) as unknown };
    } catch {
      throw new Failed('not-json');
    }
  }

  /** One page, with its retries. */
  async function page(url: URL, outer: AbortSignal | undefined): Promise<unknown> {
    for (let n = 0; n < attempts; n++) {
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = outer ? AbortSignal.any([deadline, outer]) : deadline;
      let result: unknown;
      try {
        result = await attempt(url, signal);
      } catch (error) {
        if (error instanceof Failed) throw error;
        if (deadline.aborted) throw new Failed('timeout');
        throw new Failed('network');
      }
      const answer = result as { body?: unknown; retry?: number };
      if ('body' in answer) return answer.body;
      if (n + 1 >= attempts) break;
      const wait = answer.retry ?? backoff * 2 ** n;
      if (wait > maxRetryAfter) break;
      await sleep(wait);
    }
    throw new Failed('unavailable');
  }

  return {
    async listSubmissions(listOptions) {
      if (srpBaseUrlProblem(options.baseUrl) !== undefined)
        return { status: 'failed', reason: 'invalid-base-url', pages: 0 };
      if (options.apiKey.trim() === '') return { status: 'failed', reason: 'no-key', pages: 0 };
      const first = srpSubmissionsUrl(options.baseUrl);
      const seen = new Set<string>();
      const records: SrpSubmission[] = [];
      const invalid: SrpInvalidRecord[] = [];
      let count = 0;
      let pages = 0;
      let url: URL | null = first;
      try {
        while (url) {
          if (pages >= maxPages) throw new Failed('too-many-pages');
          seen.add(url.href);
          const parsed = parseSubmissionsPage(
            await page(url, listOptions?.signal),
            records.length + invalid.length,
          );
          if (!parsed) throw new Failed('unexpected-shape');
          pages += 1;
          if (pages === 1) count = parsed.count;
          records.push(...parsed.records);
          invalid.push(...parsed.invalid);
          url = parsed.next === null ? null : nextPage(parsed.next, url, first, seen);
        }
      } catch (error) {
        if (error instanceof Failed) return { status: 'failed', reason: error.reason, pages };
        return { status: 'failed', reason: 'network', pages };
      }
      return { status: 'ok', count, pages, records, invalid };
    },
  };
}

/**
 * The next page, only on the same origin and path as the first, and only once: the key goes with every request, so a `next`
 * that names another host (or loops) ends the listing.
 */
function nextPage(next: string, current: URL, first: URL, seen: ReadonlySet<string>): URL {
  let url: URL;
  try {
    url = new URL(next, current);
  } catch {
    throw new Failed('next-refused');
  }
  if (
    url.origin !== first.origin ||
    url.pathname !== first.pathname ||
    url.username !== '' ||
    url.password !== '' ||
    seen.has(url.href)
  )
    throw new Failed('next-refused');
  return url;
}

// ----- The stub --------------------------------------------------------------------------------

export interface StubSrpClient extends SrpClient {
  /** How often `listSubmissions` was called. Tests only. */
  readonly calls: number;
}

/**
 * The client for tests and for `NODE_ENV=test`: walks the given page bodies in order (their `next` links are not
 * followed) through the same parse as the real client, or answers the given failure. Never touches the network. With no
 * pages it answers an empty list.
 */
export function createStubSrpClient(
  answer: readonly unknown[] | { failed: SrpFailure } = [],
): StubSrpClient {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    listSubmissions() {
      calls += 1;
      if (!Array.isArray(answer)) {
        const { failed } = answer as { failed: SrpFailure };
        return Promise.resolve({ status: 'failed', reason: failed, pages: 0 });
      }
      const records: SrpSubmission[] = [];
      const invalid: SrpInvalidRecord[] = [];
      let count = 0;
      for (const [index, body] of answer.entries()) {
        const parsed = parseSubmissionsPage(body, records.length + invalid.length);
        if (!parsed)
          return Promise.resolve({ status: 'failed', reason: 'unexpected-shape', pages: index });
        if (index === 0) count = parsed.count;
        records.push(...parsed.records);
        invalid.push(...parsed.invalid);
      }
      return Promise.resolve({ status: 'ok', count, pages: answer.length, records, invalid });
    },
  };
}
