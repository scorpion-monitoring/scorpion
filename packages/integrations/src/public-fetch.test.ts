// The fetch of a file from an address of foreign data, without the network: a fake resolver and a fake GET play the hosts.
// Each refusal is checked: http, a private or loopback address (literal, by DNS, mixed answers), a redirect to one, too many
// redirects, an oversized body (declared and streamed), an error status, an empty body, a timeout. Then once with the real
// `node:https` GET, which never connects to a server on the loopback address. No test reaches the network.
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  fetchPublicFile,
  type PinnedTarget,
  type PublicFetchOptions,
  type PublicResponse,
} from './public-fetch.ts';

const PUBLIC = '93.184.215.14';
const PUBLIC_2 = '2606:4700::6810:84e5';

/** A response with this status, headers and body (in chunks). */
function answer(
  status: number,
  body: Uint8Array[] = [],
  extra: { location?: string; contentLength?: number } = {},
): PublicResponse {
  let cancelled = false;
  return {
    status,
    location: extra.location ?? null,
    contentLength: extra.contentLength ?? null,
    body: (async function* () {
      for (const chunk of body) {
        if (cancelled) return;
        yield await Promise.resolve(chunk);
      }
    })(),
    cancel: () => {
      cancelled = true;
    },
  };
}

/** A world of hosts: their addresses and what each URL answers. Records every GET. */
function world(
  hosts: Record<string, string[]>,
  pages: Record<string, () => PublicResponse>,
): { options: Pick<PublicFetchOptions, 'resolve' | 'get'>; gets: PinnedTarget[] } {
  const gets: PinnedTarget[] = [];
  return {
    gets,
    options: {
      resolve: (host) => {
        const found = hosts[host];
        return found ? Promise.resolve(found) : Promise.reject(new Error('ENOTFOUND'));
      },
      get: (target) => {
        gets.push(target);
        const page = pages[target.url.href];
        return Promise.resolve(page ? page() : answer(404));
      },
    },
  };
}

const bytes = (n: number) => new Uint8Array(n).fill(7);

describe('fetchPublicFile', () => {
  it('fetches a file from a public https host, connecting to the address it checked', async () => {
    const w = world(
      { 'logo.example.org': [PUBLIC] },
      { 'https://logo.example.org/a.png': () => answer(200, [bytes(10), bytes(5)]) },
    );
    const result = await fetchPublicFile('https://logo.example.org/a.png', {
      maxBytes: 100,
      ...w.options,
    });
    expect(result).toEqual({ status: 'ok', bytes: bytes(15) });
    expect(w.gets.map((g) => g.address)).toEqual([PUBLIC]);
  });

  it.each([
    ['http://logo.example.org/a.png', 'not-https'],
    ['ftp://logo.example.org/a.png', 'not-https'],
    ['https://user:pw@logo.example.org/a.png', 'invalid-url'],
    ['not a url', 'invalid-url'],
    ['https://127.0.0.1/a.png', 'private-address'],
    ['https://[::1]/a.png', 'private-address'],
    ['https://10.1.2.3/a.png', 'private-address'],
    ['https://169.254.169.254/latest/meta-data', 'private-address'],
    ['https://[::ffff:192.168.0.1]/a.png', 'private-address'],
    ['https://internal.example.org/a.png', 'private-address'],
    ['https://mixed.example.org/a.png', 'private-address'],
    ['https://localhost/a.png', 'private-address'],
    ['https://nowhere.example.org/a.png', 'dns-failed'],
  ] as const)('refuses %s (%s) and sends no request', async (url, reason) => {
    const w = world(
      {
        'logo.example.org': [PUBLIC],
        'internal.example.org': ['192.168.1.20'],
        'mixed.example.org': [PUBLIC, '10.0.0.5'],
        localhost: ['127.0.0.1', '::1'],
      },
      {},
    );
    expect(await fetchPublicFile(url, { maxBytes: 100, ...w.options })).toEqual({
      status: 'failed',
      reason,
    });
    expect(w.gets).toEqual([]);
  });

  it('follows a redirect to another public host, checking it again', async () => {
    const w = world(
      { 'a.example.org': [PUBLIC], 'cdn.example.org': [PUBLIC_2] },
      {
        'https://a.example.org/logo': () =>
          answer(302, [], { location: 'https://cdn.example.org/l.svg' }),
        'https://cdn.example.org/l.svg': () => answer(200, [bytes(3)]),
      },
    );
    const result = await fetchPublicFile('https://a.example.org/logo', {
      maxBytes: 100,
      ...w.options,
    });
    expect(result).toEqual({ status: 'ok', bytes: bytes(3) });
    expect(w.gets.map((g) => [g.url.href, g.address])).toEqual([
      ['https://a.example.org/logo', PUBLIC],
      ['https://cdn.example.org/l.svg', PUBLIC_2],
    ]);
  });

  it.each([
    ['https://127.0.0.1/admin', 'private-address'],
    ['https://internal.example.org/x', 'private-address'],
    ['http://a.example.org/plain', 'not-https'],
    ['/relative-to-private', 'private-address'],
  ] as const)('refuses a redirect to %s (%s) without requesting it', async (location, reason) => {
    const w = world(
      {
        'a.example.org': [PUBLIC],
        'internal.example.org': ['172.16.0.9'],
        'turn.example.org': [PUBLIC],
      },
      {
        'https://a.example.org/logo': () => answer(301, [], { location }),
        // A relative redirect stays on its host: this one resolves to a private address the second time it is looked up,
        // and the second lookup is checked as the first was.
        'https://turn.example.org/logo': () => answer(307, [], { location }),
      },
    );
    let lookups = 0;
    const flipping = {
      ...w.options,
      resolve: (host: string) => {
        if (host === 'turn.example.org')
          return Promise.resolve(++lookups === 1 ? [PUBLIC] : ['10.9.9.9']);
        return w.options.resolve!(host);
      },
    };
    const start =
      location === '/relative-to-private'
        ? 'https://turn.example.org/logo'
        : 'https://a.example.org/logo';
    expect(await fetchPublicFile(start, { maxBytes: 100, ...flipping })).toEqual({
      status: 'failed',
      reason,
    });
    expect(w.gets).toHaveLength(1);
  });

  it('stops after the last allowed redirect', async () => {
    const w = world(
      { 'loop.example.org': [PUBLIC] },
      {
        'https://loop.example.org/0': () => answer(302, [], { location: '/1' }),
        'https://loop.example.org/1': () => answer(302, [], { location: '/2' }),
        'https://loop.example.org/2': () => answer(302, [], { location: '/3' }),
        'https://loop.example.org/3': () => answer(302, [], { location: '/4' }),
      },
    );
    expect(
      await fetchPublicFile('https://loop.example.org/0', { maxBytes: 100, ...w.options }),
    ).toEqual({ status: 'failed', reason: 'too-many-redirects' });
    expect(w.gets).toHaveLength(4);
  });

  it('refuses a body larger than the cap, by its declared length and while reading', async () => {
    const w = world(
      { 'big.example.org': [PUBLIC] },
      {
        'https://big.example.org/declared': () =>
          answer(200, [bytes(10)], { contentLength: 1_000_000 }),
        'https://big.example.org/streamed': () => answer(200, [bytes(60), bytes(60)]),
        'https://big.example.org/exact': () => answer(200, [bytes(50), bytes(50)]),
      },
    );
    const at = (path: string) =>
      fetchPublicFile(`https://big.example.org/${path}`, { maxBytes: 100, ...w.options });
    expect(await at('declared')).toEqual({ status: 'failed', reason: 'too-large' });
    expect(await at('streamed')).toEqual({ status: 'failed', reason: 'too-large' });
    expect(await at('exact')).toMatchObject({ status: 'ok' });
  });

  it('fails on an error status, an empty body and a deadline', async () => {
    const w = world(
      { 'x.example.org': [PUBLIC] },
      {
        'https://x.example.org/missing': () => answer(404),
        'https://x.example.org/empty': () => answer(200, []),
        'https://x.example.org/redirect-without-location': () => answer(302),
      },
    );
    const at = (path: string) =>
      fetchPublicFile(`https://x.example.org/${path}`, { maxBytes: 100, ...w.options });
    expect(await at('missing')).toEqual({ status: 'failed', reason: 'http-error' });
    expect(await at('empty')).toEqual({ status: 'failed', reason: 'empty' });
    expect(await at('redirect-without-location')).toEqual({
      status: 'failed',
      reason: 'http-error',
    });
    const slow = await fetchPublicFile('https://x.example.org/slow', {
      maxBytes: 100,
      timeoutMs: 20,
      resolve: () => Promise.resolve([PUBLIC]),
      get: (_target, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    expect(slow).toEqual({ status: 'failed', reason: 'timeout' });
  });

  it('over real https, never connects to a host whose name resolves to the loopback address', async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    try {
      const result = await fetchPublicFile(`https://localhost:${port}/logo.png`, {
        maxBytes: 100,
        resolve: () => Promise.resolve(['127.0.0.1']),
      });
      expect(result).toEqual({ status: 'failed', reason: 'private-address' });
      expect(connections).toBe(0);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});
