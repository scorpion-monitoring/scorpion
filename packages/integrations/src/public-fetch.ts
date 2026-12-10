// Fetching one file from an address that comes from data the server does not control (the SRP's `logo_url`, spec §5): the
// address may name any host, so this is built against SSRF as the webhook of core.notifications is (ADR 0020):
//
// - `https` only, no user or password in the address;
// - the host is resolved once and every address must be public (`address-range.ts`); a name that resolves to a public and a
//   private address is refused;
// - the connection goes to the address that was checked (a pinned `lookup`), so a second lookup (DNS rebinding) never
//   happens; SNI and `Host` keep the name;
// - a redirect is followed only a few times, and each new address passes the same checks (scheme, DNS, ranges);
// - the body is read up to a cap (by `content-length` first, then while reading), and every attempt has a deadline.
//
// Nothing here logs; a failure is a fixed reason code, never the address or the body. No dependency: `node:https`.
import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { classifyAddress } from './address-range.ts';

export const PUBLIC_FETCH_TIMEOUT_MS = 10_000;
export const PUBLIC_FETCH_MAX_REDIRECTS = 3;

/** Why a fetch failed: a fixed code, safe to store and show. */
export type PublicFetchFailure =
  | 'invalid-url'
  | 'not-https'
  | 'dns-failed'
  | 'private-address'
  | 'too-many-redirects'
  | 'http-error'
  | 'too-large'
  | 'empty'
  | 'timeout'
  | 'network';

export type PublicFetchResult =
  { status: 'ok'; bytes: Uint8Array } | { status: 'failed'; reason: PublicFetchFailure };

/** What one request answered: the status, the `Location` of a redirect, the declared length and the body. */
export interface PublicResponse {
  status: number;
  location: string | null;
  contentLength: number | null;
  body: AsyncIterable<Uint8Array>;
  /** Drops the rest of the body and the connection. */
  cancel(): void;
}

/** The address that was checked and the one the connection is made to. */
export interface PinnedTarget {
  url: URL;
  address: string;
}

export interface PublicFetchOptions {
  /** The largest body accepted, in bytes. */
  maxBytes: number;
  /** The deadline of the whole fetch, redirects included. */
  timeoutMs?: number;
  maxRedirects?: number;
  /** Every address of a name. Default: the system resolver. Tests inject one. */
  resolve?: (host: string) => Promise<string[]>;
  /** One GET to the pinned address. Default: `node:https`. Tests inject one. */
  get?: (target: PinnedTarget, signal: AbortSignal) => Promise<PublicResponse>;
  signal?: AbortSignal;
}

class Failed extends Error {
  readonly reason: PublicFetchFailure;
  constructor(reason: PublicFetchFailure) {
    super(reason);
    this.reason = reason;
  }
}

const systemResolve = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

const hostOf = (url: URL) =>
  url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;

/** Checks the address and resolves its host once; every address must be public. */
async function pin(url: URL, resolve: (host: string) => Promise<string[]>): Promise<PinnedTarget> {
  if (url.protocol !== 'https:') throw new Failed('not-https');
  if (url.username !== '' || url.password !== '') throw new Failed('invalid-url');
  const host = hostOf(url);
  let addresses: string[];
  if (isIP(host) !== 0) addresses = [host];
  else {
    try {
      addresses = await resolve(host);
    } catch {
      throw new Failed('dns-failed');
    }
  }
  if (addresses.length === 0) throw new Failed('dns-failed');
  if (addresses.some((address) => classifyAddress(address) !== null))
    throw new Failed('private-address');
  return { url, address: addresses[0]! };
}

/** One GET over `node:https` to the address that was checked, the name kept for SNI and `Host`. */
export function httpsGet(target: PinnedTarget, signal: AbortSignal): Promise<PublicResponse> {
  const { url, address } = target;
  const family = isIP(address);
  const host = hostOf(url);
  return new Promise<PublicResponse>((resolve, reject) => {
    const request = https.request(
      {
        method: 'GET',
        host,
        port: url.port === '' ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        headers: { accept: 'image/*', 'user-agent': 'srp-sync' },
        lookup: (_name, options, callback) => {
          const answer = { address, family };
          if ((options as { all?: boolean }).all)
            (callback as (e: null, a: unknown) => void)(null, [answer]);
          else callback(null, address, family);
        },
        ...(isIP(host) === 0 ? { servername: host } : {}),
        agent: false,
        signal,
      },
      (response) => {
        const length = Number(response.headers['content-length']);
        const location = response.headers.location;
        resolve({
          status: response.statusCode ?? 0,
          location: typeof location === 'string' ? location : null,
          contentLength: Number.isFinite(length) && length >= 0 ? length : null,
          body: response,
          cancel: () => response.destroy(),
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

/**
 * Fetches `rawUrl` under the rules above. Never throws: a failure is `{ status: 'failed', reason }`. The caller checks
 * what the bytes are (core.blob decodes and rewrites an image, or sanitises an SVG).
 */
export async function fetchPublicFile(
  rawUrl: string,
  options: PublicFetchOptions,
): Promise<PublicFetchResult> {
  const resolve = options.resolve ?? systemResolve;
  const get = options.get ?? httpsGet;
  const maxRedirects = options.maxRedirects ?? PUBLIC_FETCH_MAX_REDIRECTS;
  const deadline = AbortSignal.timeout(options.timeoutMs ?? PUBLIC_FETCH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  try {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new Failed('invalid-url');
    }
    for (let redirects = 0; ; redirects++) {
      const target = await pin(url, resolve);
      const response = await get(target, signal);
      if (response.status >= 300 && response.status < 400 && response.location !== null) {
        response.cancel();
        if (redirects >= maxRedirects) throw new Failed('too-many-redirects');
        try {
          url = new URL(response.location, url);
        } catch {
          throw new Failed('invalid-url');
        }
        continue;
      }
      if (response.status !== 200) {
        response.cancel();
        throw new Failed('http-error');
      }
      if (response.contentLength !== null && response.contentLength > options.maxBytes) {
        response.cancel();
        throw new Failed('too-large');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > options.maxBytes) {
          response.cancel();
          throw new Failed('too-large');
        }
        chunks.push(chunk);
      }
      if (size === 0) throw new Failed('empty');
      return { status: 'ok', bytes: new Uint8Array(Buffer.concat(chunks)) };
    }
  } catch (error) {
    if (error instanceof Failed) return { status: 'failed', reason: error.reason };
    if (deadline.aborted) return { status: 'failed', reason: 'timeout' };
    return { status: 'failed', reason: 'network' };
  }
}
