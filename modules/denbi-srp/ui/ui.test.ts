// The two halves of the pages of denbi.srp must agree: `routes.ts` says who may open a path (the server), `index.ts` says what
// is shown there (the web app). Every page needs denbi.srp.admin, every text exists in English and German, and the loaders
// throw when the API refuses (defect 12), so a user without the permission gets the error page, never a half page.
import { ApiError } from '@scorpion/contracts/client';
import { catalogueProblems } from '@scorpion/ui-kit/i18n';
import { describe, expect, it } from 'vitest';
import manifest from '../module.ts';
import { PERMISSION_ADMIN } from '../service/permissions.ts';
import { PROBLEM_KINDS } from '../service/problems.ts';
import routes, { messages } from './index.ts';
import {
  loadMappings,
  loadMatching,
  loadRun,
  loadRuns,
  matchingSearch,
  parseMatchingQuery,
  RECORDS_PAGE_SIZE,
  withMapping,
} from './loaders.ts';
import { SRP_NAV, SRP_ROUTES } from './routes.ts';

describe('the pages of denbi.srp', () => {
  it('are the same paths in the server half and the browser half', () => {
    expect(routes.map((route) => route.path).sort()).toEqual(
      SRP_ROUTES.map((route) => route.path).sort(),
    );
  });

  it('are contributed to the registries of the shell, as the manifest says', () => {
    expect(manifest.contributes?.['ui.routes']).toEqual(SRP_ROUTES);
    expect(manifest.contributes?.['ui.nav']).toEqual(SRP_NAV);
    expect(typeof manifest.ui).toBe('function');
  });

  it('all need denbi.srp.admin, which the module declares, and none is public', () => {
    expect(Object.keys(manifest.permissions ?? {})).toContain(PERMISSION_ADMIN);
    for (const route of SRP_ROUTES) {
      expect(route.public, route.path).toBeFalsy();
      expect(route.permission, route.path).toBe(PERMISSION_ADMIN);
    }
    for (const entry of SRP_NAV) {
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
    const own = [...used].filter((key) => /^(admin\.srp|nav\.admin\.srp)/.test(key));
    expect(own.filter((key) => !known.has(key))).toEqual([]);
    expect(own.length).toBeGreaterThan(40);
    for (const kind of PROBLEM_KINDS) expect(known.has(`admin.srp.kind.${kind}`), kind).toBe(true);
    for (const key of ['update', 'hold', 'report', 'terminate'])
      expect(known.has(`admin.srp.action.${key}`), key).toBe(true);
  });

  it('name no product or operator in a text', () => {
    for (const bundle of Object.values(messages))
      for (const [key, text] of Object.entries(bundle))
        expect(text, key).not.toMatch(/scorpion|de\.nbi|nfdi/i);
  });
});

describe('the address of the matching page', () => {
  it.each([
    ['', { state: 'open', status: undefined, page: 0, servicesPage: 0, q: undefined }],
    [
      'state=decided&status=approved&page=2&spage=1&q=blast',
      { state: 'decided', status: 'approved', page: 2, servicesPage: 1, q: 'blast' },
    ],
    ['state=nonsense&page=-1&spage=x&q=%20%20', { state: 'open', page: 0, servicesPage: 0 }],
  ])('reads "%s"', (search, expected) => {
    expect(parseMatchingQuery(new URLSearchParams(search))).toMatchObject(expected);
  });

  it('writes back what it reads, defaults left out', () => {
    const query = parseMatchingQuery(new URLSearchParams('state=all&status=draft&page=3&q=x'));
    expect(matchingSearch(query)).toBe('?state=all&status=draft&page=3&q=x');
    expect(matchingSearch(parseMatchingQuery(new URLSearchParams()))).toBe('');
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
    ({ api, params, url: new URL(`https://x.test/admin/srp?${query}`) }) as never;
  const list = (result: unknown[], extra: object = {}) => ({
    metadata: { currentPage: 0, pageSize: 25, totalCount: result.length, totalPages: 1 },
    result,
    ...extra,
  });
  const run = {
    id: '01900000-0000-7000-8000-000000000001',
    mode: 'dry',
    startedAt: '2026-12-08T10:00:00.000Z',
    finishedAt: '2026-12-08T10:01:00.000Z',
    error: null,
    seen: 1,
    created: 0,
    updated: 0,
    kept: 1,
    terminated: 0,
    problems: 0,
  };

  it('send the filters of the address to the API', async () => {
    const seen: unknown[] = [];
    const api = apiOf(
      {
        '/denbi-srp/records': list([], { statuses: [] }),
        '/denbi-srp/services/unlinked': list([]),
      },
      seen,
    );
    const data = await loadMatching(context(api, 'state=all&status=approved&page=1&q=blast'));
    expect(data.query).toMatchObject({ state: 'all', status: 'approved', page: 1, q: 'blast' });
    expect(seen).toEqual([
      [
        '/denbi-srp/records',
        {
          params: {
            query: {
              state: 'all',
              status: 'approved',
              page: '1',
              pageSize: String(RECORDS_PAGE_SIZE),
            },
          },
        },
      ],
      [
        '/denbi-srp/services/unlinked',
        { params: { query: { q: 'blast', page: '0', pageSize: '25' } } },
      ],
    ]);
  });

  it('drop a problem kind this version does not know instead of asking the API for it', async () => {
    const seen: unknown[] = [];
    const api = apiOf({ '/denbi-srp/runs/{runId}/problems': list([], { run, kinds: [] }) }, seen);
    const data = await loadRun(context(api, 'kind=nonsense', { id: run.id }));
    expect(data.kind).toBeUndefined();
    await loadRun(context(api, 'kind=several-licences&page=2', { id: run.id }));
    expect(seen[1]).toEqual([
      '/denbi-srp/runs/{runId}/problems',
      {
        params: {
          path: { runId: run.id },
          query: { kind: 'several-licences', page: '2', pageSize: '50' },
        },
      },
    ]);
  });

  it.each([403, 404, 500])(
    'throw when the API answers %i, instead of returning a response (defect 12)',
    async (status) => {
      await expect(
        loadMatching(
          context(
            apiOf({
              '/denbi-srp/records': status,
              '/denbi-srp/services/unlinked': list([]),
            }),
          ),
        ),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(
        loadMatching(
          context(
            apiOf({
              '/denbi-srp/records': list([], { statuses: [] }),
              '/denbi-srp/services/unlinked': status,
            }),
          ),
        ),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(loadRuns(context(apiOf({ '/denbi-srp/runs': status })))).rejects.toBeInstanceOf(
        ApiError,
      );
      await expect(
        loadRun(context(apiOf({ '/denbi-srp/runs/{runId}/problems': status }), '', { id: run.id })),
      ).rejects.toBeInstanceOf(ApiError);
      for (const refused of ['/denbi-srp/mappings/unmapped', '/settings/{module}', '/kpi/sets'])
        await expect(
          loadMappings(context(apiOf({ ...mappingAnswers, [refused]: status }))),
        ).rejects.toBeInstanceOf(ApiError);
    },
  );

  const mappingAnswers = {
    '/denbi-srp/mappings/unmapped': {
      run: null,
      institutes: [],
      serviceCenters: [],
      categories: [],
      warnings: { newServiceStage: null, contactType: null },
    },
    '/settings/{module}': { module: 'denbi.srp', version: 4, values: { institutes: [] } },
    '/kpi/sets': list([
      { slug: 'tools', name: 'Tools' },
      { slug: 'data', name: 'Data' },
    ]),
  };

  it('read the mappings page: the unmapped lists, the settings with their version, the KPI sets by name', async () => {
    const seen: unknown[] = [];
    const data = await loadMappings(context(apiOf(mappingAnswers, seen)));
    expect(data.settings).toEqual({ version: 4, values: { institutes: [] } });
    expect(data.kpiSets).toEqual([
      { slug: 'data', name: 'Data' },
      { slug: 'tools', name: 'Tools' },
    ]);
    expect(seen).toContainEqual([
      '/settings/{module}',
      { params: { path: { module: 'denbi.srp' } } },
    ]);
  });
});

describe('a picker’s change of the settings', () => {
  const values = {
    autoCreate: true,
    institutes: [{ label: 'IIB', organisationId: 'a' }],
    categorySets: [{ categoryId: 3, kpiSet: 'data' }],
  };

  it.each([
    [
      'adds a row for a new label, keeping the others and every other key',
      'institutes',
      'FZJ',
      'b',
      {
        institutes: [
          { label: 'IIB', organisationId: 'a' },
          { label: 'FZJ', organisationId: 'b' },
        ],
      },
    ],
    [
      'replaces the row of the same label (without case)',
      'institutes',
      'iib',
      'c',
      { institutes: [{ label: 'iib', organisationId: 'c' }] },
    ],
    [
      'adds a center to a list that is not stored yet',
      'serviceCenters',
      'uuid-1',
      'd',
      { serviceCenters: [{ serviceCenterId: 'uuid-1', organisationId: 'd' }] },
    ],
    [
      'replaces the KPI set of a category by its number',
      'categorySets',
      3,
      'tools',
      { categorySets: [{ categoryId: 3, kpiSet: 'tools' }] },
    ],
  ] as const)('%s', (_label, list, key, target, expected) => {
    const next = withMapping(values, list, key, target);
    expect(next).toMatchObject({ autoCreate: true, ...expected });
    // The values it was given are not changed.
    expect(values.institutes).toHaveLength(1);
  });
});
