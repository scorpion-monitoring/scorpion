// What the pages of denbi.srp need before they render. They run on the server, after the permission check, and **throw**
// when they cannot get their data (defect 12): `unwrap` turns a refused or failed call into an `ApiError`, which the shell
// shows as the error page. Nothing here returns an error response.
import type { UiLoadContext } from '@scorpion/contracts';
import { unwrap } from '@scorpion/contracts/client';
// A plain list with no imports at run time, so the browser bundle stays small.
import { PROBLEM_KINDS, type ProblemKind } from '../service/problems.ts';

export const RECORD_STATES = ['open', 'decided', 'all'] as const;
export type RecordState = (typeof RECORD_STATES)[number];
export const DECISIONS = ['linked', 'new', 'ignored'] as const;
export type Decision = (typeof DECISIONS)[number];

export const RECORDS_PAGE_SIZE = 25;
export const SERVICES_PAGE_SIZE = 25;
export const RUNS_PAGE_SIZE = 20;
export const PROBLEMS_PAGE_SIZE = 50;
/** The module id: its settings are saved through `PUT /settings/denbi.srp`. */
export const SETTINGS_MODULE = 'denbi.srp';
/** The KPI sets the category picker offers: read page by page, at most this many. */
const MAX_KPI_SETS = 1000;

export interface ServiceRef {
  id: string;
  slug: string;
  name: string;
  stage: string;
}

export interface RecordRow {
  srpId: string;
  serviceName: string;
  status: string;
  action: string | null;
  srpUpdatedAt: string;
  lastSeenRun: string;
  link: {
    srpId: string;
    decision: Decision;
    serviceId: string | null;
    decidedBy: string;
    decidedAt: string;
    service: ServiceRef | null;
  } | null;
  match: 'exact' | 'close' | 'none' | null;
  suggestions: (ServiceRef & { score: number })[];
}

export interface UnlinkedService extends ServiceRef {
  provider: { id: string; name: string } | null;
}

export interface RunRow {
  id: string;
  mode: 'dry' | 'sync';
  startedAt: string;
  finishedAt: string;
  error: string | null;
  seen: number;
  created: number;
  updated: number;
  kept: number;
  terminated: number;
  problems: number;
}

export interface ProblemRow {
  id: string;
  srpId: string | null;
  serviceName: string | null;
  kind: string;
  detail: string;
  action: string;
}

export interface MatchingQuery {
  state: RecordState;
  status: string | undefined;
  page: number;
  /** The page and the search of the reverse list. */
  servicesPage: number;
  q: string | undefined;
}

export interface MatchingData {
  query: MatchingQuery;
  records: { rows: RecordRow[]; total: number };
  statuses: { status: string; records: number; open: number }[];
  unlinked: { rows: UnlinkedService[]; total: number };
}

export interface RunsData {
  page: number;
  runs: RunRow[];
  total: number;
}

export interface RunData {
  run: RunRow;
  kind: string | undefined;
  page: number;
  problems: ProblemRow[];
  total: number;
  kinds: { kind: string; lines: number }[];
}

const pageOf = (value: string | null) =>
  value !== null && /^\d{1,6}$/.test(value) ? Number(value) : 0;
const textOf = (value: string | null, max: number) => {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
};

/** The filters of the matching page from its address; anything unknown falls back to the default. */
export function parseMatchingQuery(params: URLSearchParams): MatchingQuery {
  const state = params.get('state');
  return {
    state: RECORD_STATES.includes(state as RecordState) ? (state as RecordState) : 'open',
    status: textOf(params.get('status'), 64),
    page: pageOf(params.get('page')),
    servicesPage: pageOf(params.get('spage')),
    q: textOf(params.get('q'), 200),
  };
}

/** The address of the matching page for a query (defaults left out). */
export function matchingSearch(query: MatchingQuery): string {
  const out = new URLSearchParams();
  if (query.state !== 'open') out.set('state', query.state);
  if (query.status) out.set('status', query.status);
  if (query.page > 0) out.set('page', String(query.page));
  if (query.q) out.set('q', query.q);
  if (query.servicesPage > 0) out.set('spage', String(query.servicesPage));
  const text = out.toString();
  return text ? `?${text}` : '';
}

export async function loadMatching({ api, url }: UiLoadContext): Promise<MatchingData> {
  const query = parseMatchingQuery(url.searchParams);
  const [records, unlinked] = await Promise.all([
    unwrap(
      api.GET('/denbi-srp/records', {
        params: {
          query: {
            state: query.state,
            ...(query.status ? { status: query.status } : {}),
            page: String(query.page),
            pageSize: String(RECORDS_PAGE_SIZE),
          },
        },
      }),
    ),
    unwrap(
      api.GET('/denbi-srp/services/unlinked', {
        params: {
          query: {
            ...(query.q ? { q: query.q } : {}),
            page: String(query.servicesPage),
            pageSize: String(SERVICES_PAGE_SIZE),
          },
        },
      }),
    ),
  ]);
  return {
    query,
    records: { rows: records.result, total: records.metadata.totalCount },
    statuses: records.statuses,
    unlinked: { rows: unlinked.result, total: unlinked.metadata.totalCount },
  };
}

export async function loadRuns({ api, url }: UiLoadContext): Promise<RunsData> {
  const page = pageOf(url.searchParams.get('page'));
  const answer = await unwrap(
    api.GET('/denbi-srp/runs', {
      params: { query: { page: String(page), pageSize: String(RUNS_PAGE_SIZE) } },
    }),
  );
  return { page, runs: answer.result, total: answer.metadata.totalCount };
}

export async function loadRun({ api, params, url }: UiLoadContext): Promise<RunData> {
  const page = pageOf(url.searchParams.get('page'));
  const asked = url.searchParams.get('kind');
  // A kind this version does not know is no filter (the API would refuse it).
  const kind = PROBLEM_KINDS.includes(asked as ProblemKind) ? (asked as ProblemKind) : undefined;
  const answer = await unwrap(
    api.GET('/denbi-srp/runs/{runId}/problems', {
      params: {
        path: { runId: params.id! },
        query: {
          ...(kind ? { kind } : {}),
          page: String(page),
          pageSize: String(PROBLEMS_PAGE_SIZE),
        },
      },
    }),
  );
  return {
    run: answer.run,
    kind,
    page,
    problems: answer.result,
    total: answer.metadata.totalCount,
    kinds: answer.kinds,
  };
}

export type MappingState = 'unmapped' | 'invalid';

export interface MappingsData {
  run: { id: string; mode: 'dry' | 'sync'; finishedAt: string } | null;
  institutes: { label: string; records: number; state: MappingState }[];
  serviceCenters: { id: string; shortName: string | null; records: number; state: MappingState }[];
  categories: { id: number; name: string; records: number; state: MappingState }[];
  warnings: { newServiceStage: number | null; contactType: number | null };
  /** The stored settings with the version they were read at: a picker saves over exactly these. */
  settings: { version: number; values: Record<string, unknown> };
  /** The KPI sets the category picker offers, by name. */
  kpiSets: { slug: string; name: string }[];
}

/** The lists of the settings a picker writes, with the key of a row and the field its target goes into. */
export const MAPPING_LISTS = {
  institutes: { key: 'label', target: 'organisationId' },
  serviceCenters: { key: 'serviceCenterId', target: 'organisationId' },
  categorySets: { key: 'categoryId', target: 'kpiSet' },
} as const;
export type MappingList = keyof typeof MAPPING_LISTS;

/**
 * The settings with one row of `list` set: the row with the same key is replaced, else the row is added at the end. Every other key
 * stays as it was read, so a save changes only this row (and core.settings refuses it when someone else saved meanwhile).
 */
export function withMapping(
  values: Record<string, unknown>,
  list: MappingList,
  key: string | number,
  target: string,
): Record<string, unknown> {
  const { key: keyField, target: targetField } = MAPPING_LISTS[list];
  const rows = Array.isArray(values[list]) ? (values[list] as Record<string, unknown>[]) : [];
  const same = (row: Record<string, unknown>) =>
    typeof key === 'string'
      ? String(row[keyField]).toLowerCase() === key.toLowerCase()
      : row[keyField] === key;
  const row = { [keyField]: key, [targetField]: target };
  const at = rows.findIndex(same);
  const next = at === -1 ? [...rows, row] : rows.map((old, i) => (i === at ? row : old));
  return { ...values, [list]: next };
}

export async function loadMappings({ api }: UiLoadContext): Promise<MappingsData> {
  const [unmapped, settings] = await Promise.all([
    unwrap(api.GET('/denbi-srp/mappings/unmapped')),
    unwrap(api.GET('/settings/{module}', { params: { path: { module: SETTINGS_MODULE } } })),
  ]);
  const kpiSets: { slug: string; name: string }[] = [];
  for (let page = 0; kpiSets.length < MAX_KPI_SETS; page++) {
    const answer = await unwrap(
      api.GET('/kpi/sets', { params: { query: { page: String(page), pageSize: '100' } } }),
    );
    kpiSets.push(...answer.result.map(({ slug, name }) => ({ slug, name })));
    if (answer.result.length === 0 || page + 1 >= answer.metadata.totalPages) break;
  }
  return {
    ...unmapped,
    settings: { version: settings.version, values: settings.values },
    kpiSets: kpiSets.sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)),
  };
}
