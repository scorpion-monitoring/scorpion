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
