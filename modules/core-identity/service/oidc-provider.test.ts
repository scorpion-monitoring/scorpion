// Discovery and the key set: caching, limits and failures, with a stub `fetch` (and one real server,
// for the redirects).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProviderUnavailable } from './oidc-errors.ts';
import {
  DISCOVERY_TTL_MS,
  JWKS_REFRESH_COOLDOWN_MS,
  JWKS_TTL_MS,
  createProviderClient,
} from './oidc-provider.ts';
import type { OidcProvider } from './settings.ts';

const ISSUER = 'https://idp.example.org/realms/test';
const provider: OidcProvider = {
  id: 'corp',
  displayName: 'Corp',
  issuer: ISSUER,
  clientId: 'scorpion',
  scopes: ['openid'],
};
const document = (over: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/auth`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/certs`,
  ...over,
});

function stub(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchStub = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const route = routes[url];
    return Promise.resolve(route ? route() : new Response('nope', { status: 404 }));
  }) as typeof fetch;
  return { fetch: fetchStub, calls };
}
const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;

describe('discovery', () => {
  it('reads the document from the issuer, following redirects by hand, with a timeout, and caches it', async () => {
    let clock = 0;
    const { fetch, calls } = stub({ [DISCOVERY]: json(document()) });
    const client = createProviderClient({ fetch, now: () => clock });
    expect(await client.discovery(provider)).toEqual({
      authorizationEndpoint: `${ISSUER}/auth`,
      tokenEndpoint: `${ISSUER}/token`,
      jwksUri: `${ISSUER}/certs`,
    });
    await client.discovery(provider);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init).toMatchObject({ redirect: 'manual' });
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
    clock += DISCOVERY_TTL_MS + 1;
    await client.discovery(provider);
    expect(calls).toHaveLength(2);
  });

  it('shares one request between concurrent callers', async () => {
    const { fetch, calls } = stub({ [DISCOVERY]: json(document()) });
    const client = createProviderClient({ fetch });
    await Promise.all([
      client.discovery(provider),
      client.discovery(provider),
      client.discovery(provider),
    ]);
    expect(calls).toHaveLength(1);
  });

  it('does not reuse the cache for a provider whose issuer changed', async () => {
    const other = { ...provider, issuer: 'https://other.example.org' };
    const { fetch, calls } = stub({
      [DISCOVERY]: json(document()),
      'https://other.example.org/.well-known/openid-configuration': json(
        document({
          issuer: other.issuer,
          authorization_endpoint: 'https://other.example.org/a',
          token_endpoint: 'https://other.example.org/t',
          jwks_uri: 'https://other.example.org/j',
        }),
      ),
    });
    const client = createProviderClient({ fetch });
    await client.discovery(provider);
    expect((await client.discovery(other)).tokenEndpoint).toBe('https://other.example.org/t');
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['an issuer that differs', json(document({ issuer: `${ISSUER}/` }))],
    ['an issuer of another host', json(document({ issuer: 'https://evil.example.org' }))],
    ['a missing endpoint', json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth` })],
    [
      'an http endpoint on another host',
      json(document({ token_endpoint: 'http://idp.example.org/token' })),
    ],
    ['a javascript: endpoint', json(document({ authorization_endpoint: 'javascript:alert(1)' }))],
    ['a document that is not JSON', () => new Response('<html>')],
    ['a JSON array', json([])],
    ['a 500', json({}, 500)],
    ['a 404', json({}, 404)],
    ['a document over the size limit', () => new Response('x'.repeat(2 * 1024 * 1024))],
  ])('is a ProviderUnavailable for %s [ASVS-10.2.2] [ASVS-10.5.3]', async (_name, route) => {
    const { fetch } = stub({ [DISCOVERY]: route });
    const client = createProviderClient({ fetch });
    await expect(client.discovery(provider)).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  it('is a ProviderUnavailable when the request fails or hangs, and the message hides the URL', async () => {
    const failing = createProviderClient({
      fetch: () => Promise.reject(new TypeError('connect ECONNREFUSED 10.0.0.1:443')),
    });
    const error = await failing.discovery(provider).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderUnavailable);
    expect((error as Error).message).not.toContain('10.0.0.1');
    expect((error as ProviderUnavailable).status).toBe(502);

    const hanging = createProviderClient({
      timeoutMs: 20,
      fetch: ((_u: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })) as typeof fetch,
    });
    await expect(hanging.discovery(provider)).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  it('does not cache a failure', async () => {
    let fail = true;
    const { fetch, calls } = stub({
      [DISCOVERY]: () => (fail ? new Response('x', { status: 500 }) : json(document())()),
    });
    const client = createProviderClient({ fetch });
    await expect(client.discovery(provider)).rejects.toBeInstanceOf(ProviderUnavailable);
    fail = false;
    await client.discovery(provider);
    expect(calls).toHaveLength(2);
  });

  it('allows http for localhost only', async () => {
    const local = { ...provider, issuer: 'http://127.0.0.1:8080/realms/x' };
    const { fetch } = stub({
      'http://127.0.0.1:8080/realms/x/.well-known/openid-configuration': json(
        document({
          issuer: local.issuer,
          authorization_endpoint: 'http://127.0.0.1:8080/a',
          token_endpoint: 'http://127.0.0.1:8080/t',
          jwks_uri: 'http://127.0.0.1:8080/j',
        }),
      ),
    });
    expect((await createProviderClient({ fetch }).discovery(local)).jwksUri).toBe(
      'http://127.0.0.1:8080/j',
    );
  });
});

describe('discovery redirects', () => {
  const MOVED = `${ISSUER}/profile/oidc/configuration`;
  const redirect =
    (location: string, status = 303) =>
    () =>
      new Response(null, { status, headers: { location } });

  it.each([
    ['an absolute 303', redirect(MOVED)],
    ['a relative 303', redirect('/realms/test/profile/oidc/configuration')],
    ['a 301', redirect(MOVED, 301)],
    ['a 302', redirect(MOVED, 302)],
    ['a 307', redirect(MOVED, 307)],
    ['a 308', redirect(MOVED, 308)],
  ])('follows %s on the issuer origin [ASVS-10.5.3]', async (_name, route) => {
    const { fetch, calls } = stub({ [DISCOVERY]: route, [MOVED]: json(document()) });
    const found = await createProviderClient({ fetch }).discovery(provider);
    expect(found.tokenEndpoint).toBe(`${ISSUER}/token`);
    expect(calls.map((call) => call.url)).toEqual([DISCOVERY, MOVED]);
    expect(calls.every((call) => call.init?.redirect === 'manual')).toBe(true);
  });

  it('follows three redirects, but not four', async () => {
    const hop = (n: number) => `${ISSUER}/hop${n}`;
    const three = stub({
      [DISCOVERY]: redirect(hop(1)),
      [hop(1)]: redirect(hop(2)),
      [hop(2)]: redirect(MOVED),
      [MOVED]: json(document()),
    });
    await expect(createProviderClient({ fetch: three.fetch }).discovery(provider)).resolves.toEqual(
      expect.objectContaining({ jwksUri: `${ISSUER}/certs` }),
    );
    const four = stub({
      [DISCOVERY]: redirect(hop(1)),
      [hop(1)]: redirect(hop(2)),
      [hop(2)]: redirect(hop(3)),
      [hop(3)]: redirect(MOVED),
      [MOVED]: json(document()),
    });
    await expect(
      createProviderClient({ fetch: four.fetch }).discovery(provider),
    ).rejects.toBeInstanceOf(ProviderUnavailable);
    expect(four.calls.map((call) => call.url)).not.toContain(MOVED);
  });

  it.each([
    ['another host', 'https://evil.example.org/.well-known/openid-configuration'],
    ['another port', 'https://idp.example.org:8443/realms/test/c'],
    ['http on the same host', 'http://idp.example.org/realms/test/c'],
    ['a javascript: URL', 'javascript:alert(1)'],
  ])('refuses a redirect to %s [ASVS-10.5.3]', async (_name, location) => {
    const { fetch, calls } = stub({
      [DISCOVERY]: redirect(location),
      [location]: json(document()),
    });
    await expect(createProviderClient({ fetch }).discovery(provider)).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
    expect(calls).toHaveLength(1);
  });

  it('refuses a redirect without a location, a loop, and another 3xx', async () => {
    const cases = [
      stub({ [DISCOVERY]: () => new Response(null, { status: 303 }) }),
      stub({ [DISCOVERY]: redirect(MOVED), [MOVED]: redirect(DISCOVERY) }),
      stub({
        [DISCOVERY]: () => new Response(null, { status: 304, headers: { location: MOVED } }),
      }),
    ];
    for (const { fetch } of cases) {
      await expect(createProviderClient({ fetch }).discovery(provider)).rejects.toBeInstanceOf(
        ProviderUnavailable,
      );
    }
  });

  it('still refuses a document of another issuer after a redirect [ASVS-10.5.3]', async () => {
    const { fetch } = stub({
      [DISCOVERY]: redirect(MOVED),
      [MOVED]: json(document({ issuer: `${ISSUER}/` })),
    });
    await expect(createProviderClient({ fetch }).discovery(provider)).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
  });

  it('does not follow a redirect for the key set', async () => {
    const discovery = { authorizationEndpoint: '', tokenEndpoint: '', jwksUri: `${ISSUER}/certs` };
    const { fetch, calls } = stub({ [discovery.jwksUri]: json({ keys: [] }) });
    await createProviderClient({ fetch }).keys(provider, discovery);
    expect(calls[0]!.init).toMatchObject({ redirect: 'error' });
  });

  describe('against a real server', () => {
    let server: Server;
    let origin: string;
    beforeAll(async () => {
      server = createServer((request, response) => {
        if (request.url === '/.well-known/openid-configuration') {
          response.writeHead(303, { location: '/profile/oidc/configuration' }).end();
        } else if (request.url === '/profile/oidc/configuration') {
          response.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              issuer: origin,
              authorization_endpoint: `${origin}/a`,
              token_endpoint: `${origin}/t`,
              jwks_uri: `${origin}/j`,
            }),
          );
        } else {
          response.writeHead(404).end();
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it('follows a 303 with the platform fetch [ASVS-10.5.3]', async () => {
      const local = { ...provider, issuer: origin };
      expect((await createProviderClient().discovery(local)).jwksUri).toBe(`${origin}/j`);
    });
  });
});

describe('keys', () => {
  const discovery = { authorizationEndpoint: '', tokenEndpoint: '', jwksUri: `${ISSUER}/certs` };
  const keyset = { keys: [{ kty: 'RSA', kid: 'k1' }] };

  it('caches the key set for ten minutes', async () => {
    let clock = 0;
    const { fetch, calls } = stub({ [discovery.jwksUri]: json(keyset) });
    const client = createProviderClient({ fetch, now: () => clock });
    expect(await client.keys(provider, discovery)).toEqual(keyset);
    await client.keys(provider, discovery);
    expect(calls).toHaveLength(1);
    clock += JWKS_TTL_MS + 1;
    await client.keys(provider, discovery);
    expect(calls).toHaveLength(2);
  });

  it('re-reads on request, but not more often than the cooldown', async () => {
    let clock = 0;
    const { fetch, calls } = stub({ [discovery.jwksUri]: json(keyset) });
    const client = createProviderClient({ fetch, now: () => clock });
    await client.keys(provider, discovery);
    await client.keys(provider, discovery, true); // too soon: served from the cache
    expect(calls).toHaveLength(1);
    clock += JWKS_REFRESH_COOLDOWN_MS + 1;
    await client.keys(provider, discovery, true);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['a failure', () => new Response('x', { status: 503 })],
    ['something that is not a key set', json({ nothing: true })],
    ['too many keys', json({ keys: Array.from({ length: 101 }, () => ({ kty: 'RSA' })) })],
    ['rubbish', () => new Response('{{{')],
  ])('is a ProviderUnavailable for %s', async (_name, route) => {
    const { fetch } = stub({ [discovery.jwksUri]: route });
    await expect(createProviderClient({ fetch }).keys(provider, discovery)).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
  });
});

describe('userinfo', () => {
  const USERINFO = `${ISSUER}/userinfo`;
  const discovery = {
    authorizationEndpoint: '',
    tokenEndpoint: '',
    jwksUri: `${ISSUER}/certs`,
    userinfoEndpoint: USERINFO,
  };

  it('is read from the discovery document when the provider names it', async () => {
    const { fetch } = stub({ [DISCOVERY]: json(document({ userinfo_endpoint: USERINFO })) });
    expect((await createProviderClient({ fetch }).discovery(provider)).userinfoEndpoint).toBe(
      USERINFO,
    );
    const none = stub({ [DISCOVERY]: json(document()) });
    expect(
      (await createProviderClient({ fetch: none.fetch }).discovery(provider)).userinfoEndpoint,
    ).toBeUndefined();
  });

  it('refuses a discovery document with a userinfo endpoint over http on another host', async () => {
    const { fetch } = stub({
      [DISCOVERY]: json(document({ userinfo_endpoint: 'http://idp.example.org/userinfo' })),
    });
    await expect(createProviderClient({ fetch }).discovery(provider)).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
  });

  it('asks with the access token, follows no redirect, and returns the JSON object', async () => {
    const { fetch, calls } = stub({
      [USERINFO]: () =>
        new Response(JSON.stringify({ sub: 's-1', name: 'Ada' }), {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
    });
    const answer = await createProviderClient({ fetch }).userinfo(discovery, 'at-123');
    expect(answer).toEqual({ sub: 's-1', name: 'Ada' });
    expect(calls[0]!.init).toMatchObject({
      redirect: 'error',
      headers: { authorization: 'Bearer at-123' },
    });
  });

  it.each([
    [
      'a signed answer (application/jwt)',
      () => new Response('eyJ.x.y', { headers: { 'content-type': 'application/jwt' } }),
    ],
    ['an answer without a content type', () => new Response(JSON.stringify({ sub: 's' }))],
    ['an answer without sub', json({ name: 'Ada' })],
    ['an answer with a number for sub', json({ sub: 1 })],
    ['a JSON array', json([])],
    ['a 401', json({ error: 'invalid_token' }, 401)],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: USERINFO } })],
    [
      'an answer over the size limit',
      () =>
        new Response(`{"sub":"s","x":"${'x'.repeat(2 * 1024 * 1024)}"}`, {
          headers: { 'content-type': 'application/json' },
        }),
    ],
  ])('is a ProviderUnavailable for %s', async (_name, route) => {
    const { fetch } = stub({ [USERINFO]: route });
    await expect(
      createProviderClient({ fetch }).userinfo(discovery, 'at-123'),
    ).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  it('is a ProviderUnavailable when the provider names no endpoint', async () => {
    const { fetch, calls } = stub({});
    await expect(
      createProviderClient({ fetch }).userinfo({ ...discovery, userinfoEndpoint: undefined }, 'at'),
    ).rejects.toBeInstanceOf(ProviderUnavailable);
    expect(calls).toHaveLength(0);
  });
});
