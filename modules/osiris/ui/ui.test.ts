// The two halves of the pages of osiris must agree: `routes.ts` says who may open a path (the server), `index.ts` says what is
// shown there (the web app). Every page needs osiris.admin, every text exists in English and German, and the loaders throw when
// the API refuses (defect 12), so a user without the permission gets the error page, never a half page.
import { ApiError } from '@scorpion/contracts/client';
import { catalogueProblems } from '@scorpion/ui-kit/i18n';
import { describe, expect, it } from 'vitest';
import manifest from '../module.ts';
import { PROBLEM_KINDS } from '../service/kinds.ts';
import { PERMISSION_ADMIN } from '../service/permissions.ts';
import routes, { messages } from './index.ts';
import { loadRun, loadRuns, runAddress } from './loaders.ts';
import { OSIRIS_NAV, OSIRIS_ROUTES } from './routes.ts';

describe('the pages of osiris', () => {
  it('are the same paths in the server half and the browser half', () => {
    expect(routes.map((route) => route.path).sort()).toEqual(
      OSIRIS_ROUTES.map((route) => route.path).sort(),
    );
  });

  it('are contributed to the registries of the shell, as the manifest says', () => {
    expect(manifest.contributes?.['ui.routes']).toEqual(OSIRIS_ROUTES);
    expect(manifest.contributes?.['ui.nav']).toEqual(OSIRIS_NAV);
    expect(typeof manifest.ui).toBe('function');
  });

  it('all need osiris.admin, which the module declares, and none is public', () => {
    expect(Object.keys(manifest.permissions ?? {})).toContain(PERMISSION_ADMIN);
    for (const route of OSIRIS_ROUTES) {
      expect(route.public, route.path).toBeFalsy();
      expect(route.permission, route.path).toBe(PERMISSION_ADMIN);
    }
    for (const entry of OSIRIS_NAV) {
      expect(entry.permission).toBe(PERMISSION_ADMIN);
      expect(entry.section).toBe('admin');
    }
  });

  it('have every text in English and German, with the same placeholders', () => {
    expect(catalogueProblems(messages)).toEqual([]);
  });

  it('have a text for every key the components use, and for every problem kind', async () => {
    const { globSync, readFileSync } = await import('node:fs');
    const root = new URL('.', import.meta.url).pathname;
    const used = new Set<string>();
    for (const file of globSync('**/*.svelte', { cwd: root })) {
      const source = readFileSync(`${root}${file}`, 'utf8');
      for (const match of source.matchAll(/\bt\(\s*'([a-z][A-Za-z0-9.-]*)'/g)) used.add(match[1]!);
      for (const match of source.matchAll(/\bt\(\s*`([a-z][A-Za-z0-9.]*)\.\$\{/g)) {
        const prefix = match[1]!;
        expect(
          Object.keys(messages.en!).filter((key) => key.startsWith(`${prefix}.`)).length,
          prefix,
        ).toBeGreaterThan(0);
      }
    }
    const known = new Set(
      Object.keys(messages.en!).map((key) => key.replace(/\.(one|other)$/, '')),
    );
    const own = [...used].filter((key) => /^(admin\.osiris|nav\.admin\.osiris)/.test(key));
    expect(own.filter((key) => !known.has(key))).toEqual([]);
    expect(own.length).toBeGreaterThan(30);
    for (const kind of PROBLEM_KINDS)
      expect(known.has(`admin.osiris.kind.${kind}`), kind).toBe(true);
    for (const reason of ['no-account', 'account-inactive', 'account-without-admin'])
      expect(known.has(`admin.osiris.reason.${reason}`), reason).toBe(true);
    for (const decision of ['released', 'dismissed'])
      expect(known.has(`admin.osiris.held.decided.${decision}`), decision).toBe(true);
    for (const key of [
      'services',
      'found',
      'skipped',
      'activities',
      'publications',
      'withoutDoi',
      'added',
      'removed',
      'held',
      'idFallbacks',
      'problems',
    ])
      expect(known.has(`admin.osiris.count.${key}`), key).toBe(true);
  });

  it('name no product or operator in a text', () => {
    for (const bundle of Object.values(messages))
      for (const [key, text] of Object.entries(bundle))
        expect(text, key).not.toMatch(/scorpion|de\.nbi|nfdi/i);
  });
});

describe('the address of a run', () => {
  it.each([
    [{}, '/r'],
    [{ kind: 'no-doi' }, '/r?kind=no-doi'],
    [{ kind: 'bad-id', page: 2, hpage: 1 }, '/r?kind=bad-id&page=2&hpage=1'],
    [{ page: 0, hpage: 0 }, '/r'],
  ])('%o is %s', (query, expected) => {
    expect(runAddress('/r', query)).toBe(expected);
  });
});

describe('the loaders', () => {
  const answer = (data: unknown, status = 200) =>
    Promise.resolve(
      status < 400
        ? { data, response: new Response(null, { status }) }
        : { error: { title: 'x', status }, response: new Response(null, { status }) },
    );
  const apiOf = (answers: Record<string, object | number>, seen: unknown[] = []) =>
    ({
      GET: (path: string, options?: unknown) => {
        seen.push([path, options]);
        const value = answers[path];
        return typeof value === 'number' ? answer(undefined, value) : answer(value);
      },
    }) as never;
  const context = (api: never, query = '', params: Record<string, string> = {}) =>
    ({ api, params, url: new URL(`https://x.test/admin/osiris/runs?${query}`) }) as never;
  const list = (result: unknown[], extra: object = {}) => ({
    metadata: { currentPage: 0, pageSize: 20, totalCount: result.length, totalPages: 1 },
    result,
    ...extra,
  });
  const run = {
    id: '01900000-0000-7000-8000-000000000001',
    mode: 'import',
    startedAt: '2026-12-08T10:00:00.000Z',
    finishedAt: '2026-12-08T10:01:00.000Z',
    error: null,
    services: 2,
    found: 2,
    skipped: 0,
    activities: 5,
    publications: 5,
    withoutDoi: 0,
    added: 0,
    removed: 0,
    held: 5,
    idFallbacks: 5,
    problems: 1,
    heldOpen: 5,
  };
  const answers = {
    '/osiris/runs': list([run]),
    '/osiris/runs/{runId}/problems': list([], { run, kinds: [] }),
    '/osiris/runs/{runId}/held': list([]),
  };

  it('read the runs of the page the address names', async () => {
    const seen: unknown[] = [];
    const data = await loadRuns(context(apiOf(answers, seen), 'page=3'));
    expect(data).toMatchObject({ page: 3, total: 1 });
    expect(seen).toEqual([['/osiris/runs', { params: { query: { page: '3', pageSize: '20' } } }]]);
  });

  it('read a run’s problems and its held removals, and drop a problem kind this version does not know', async () => {
    const seen: unknown[] = [];
    const api = apiOf(answers, seen);
    expect((await loadRun(context(api, 'kind=nonsense', { id: run.id }))).kind).toBeUndefined();
    const data = await loadRun(context(api, 'kind=no-doi&page=2&hpage=1', { id: run.id }));
    expect(data).toMatchObject({ kind: 'no-doi', page: 2, heldPage: 1, heldTotal: 0 });
    expect(seen.slice(2)).toEqual([
      [
        '/osiris/runs/{runId}/problems',
        {
          params: {
            path: { runId: run.id },
            query: { kind: 'no-doi', page: '2', pageSize: '50' },
          },
        },
      ],
      [
        '/osiris/runs/{runId}/held',
        { params: { path: { runId: run.id }, query: { page: '1', pageSize: '20' } } },
      ],
    ]);
  });

  it.each([401, 403, 404, 500])(
    'throw when the API answers %i, instead of returning a response (defect 12)',
    async (status) => {
      await expect(
        loadRuns(context(apiOf({ ...answers, '/osiris/runs': status }))),
      ).rejects.toBeInstanceOf(ApiError);
      for (const refused of ['/osiris/runs/{runId}/problems', '/osiris/runs/{runId}/held'])
        await expect(
          loadRun(context(apiOf({ ...answers, [refused]: status }), '', { id: run.id })),
        ).rejects.toBeInstanceOf(ApiError);
    },
  );
});
