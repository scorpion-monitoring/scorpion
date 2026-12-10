// What the pages of osiris need before they render. They run on the server, after the permission check, and **throw** when they
// cannot get their data (defect 12): `unwrap` turns a refused or failed call into an `ApiError`, which the shell shows as the
// error page. Nothing here returns an error response.
import type { UiLoadContext } from '@scorpion/contracts';
import { unwrap } from '@scorpion/contracts/client';
// A plain list with no imports at run time, so the browser bundle stays small.
import { PROBLEM_KINDS, type ProblemKind } from '../service/kinds.ts';

export const RUNS_PAGE_SIZE = 20;
export const PROBLEMS_PAGE_SIZE = 50;
export const HELD_PAGE_SIZE = 20;

export interface RunRow {
  id: string;
  mode: 'dry' | 'import';
  startedAt: string;
  finishedAt: string;
  error: string | null;
  services: number;
  found: number;
  skipped: number;
  activities: number;
  publications: number;
  withoutDoi: number;
  added: number;
  removed: number;
  held: number;
  idFallbacks: number;
  problems: number;
  heldOpen: number;
}

export interface ServiceRef {
  id: string;
  slug: string;
  name: string;
}

export interface ProblemRow {
  id: string;
  serviceId: string | null;
  service: ServiceRef | null;
  infrastructureId: string | null;
  activityId: string | null;
  kind: string;
  detail: string;
}

export interface HeldSet {
  serviceId: string;
  service: ServiceRef | null;
  decision: 'released' | 'dismissed' | null;
  decidedAt: string | null;
  decidedBy: string | null;
  publications: {
    publicationId: string;
    activityId: string;
    doi: string | null;
    title: string | null;
  }[];
}

export interface RunsData {
  page: number;
  total: number;
  runs: RunRow[];
}

export interface RunData {
  run: RunRow;
  kind: ProblemKind | undefined;
  page: number;
  total: number;
  problems: ProblemRow[];
  kinds: { kind: string; lines: number }[];
  heldPage: number;
  heldTotal: number;
  held: HeldSet[];
}

const pageOf = (value: string | null) =>
  value !== null && /^\d{1,6}$/.test(value) ? Number(value) : 0;

export async function loadRuns({ api, url }: UiLoadContext): Promise<RunsData> {
  const page = pageOf(url.searchParams.get('page'));
  const answer = await unwrap(
    api.GET('/osiris/runs', {
      params: { query: { page: String(page), pageSize: String(RUNS_PAGE_SIZE) } },
    }),
  );
  return { page, runs: answer.result, total: answer.metadata.totalCount };
}

/** The address of a run's page: `kind` filters the problems, `page` pages them, `hpage` pages the held removals. */
export async function loadRun({ api, params, url }: UiLoadContext): Promise<RunData> {
  const page = pageOf(url.searchParams.get('page'));
  const heldPage = pageOf(url.searchParams.get('hpage'));
  const asked = url.searchParams.get('kind');
  // A kind this version does not know is no filter (the API would refuse it).
  const kind = PROBLEM_KINDS.includes(asked as ProblemKind) ? (asked as ProblemKind) : undefined;
  const runId = params.id!;
  const [problems, held] = await Promise.all([
    unwrap(
      api.GET('/osiris/runs/{runId}/problems', {
        params: {
          path: { runId },
          query: {
            ...(kind ? { kind } : {}),
            page: String(page),
            pageSize: String(PROBLEMS_PAGE_SIZE),
          },
        },
      }),
    ),
    unwrap(
      api.GET('/osiris/runs/{runId}/held', {
        params: {
          path: { runId },
          query: { page: String(heldPage), pageSize: String(HELD_PAGE_SIZE) },
        },
      }),
    ),
  ]);
  return {
    run: problems.run,
    kind,
    page,
    total: problems.metadata.totalCount,
    problems: problems.result,
    kinds: problems.kinds,
    heldPage,
    heldTotal: held.metadata.totalCount,
    held: held.result,
  };
}

/** The address of a run's page with these filters, defaults left out. */
export function runAddress(
  base: string,
  query: { kind?: string | undefined; page?: number; hpage?: number },
): string {
  const parts = [
    ...(query.kind ? [`kind=${encodeURIComponent(query.kind)}`] : []),
    ...(query.page ? [`page=${query.page}`] : []),
    ...(query.hpage ? [`hpage=${query.hpage}`] : []),
  ];
  return base + (parts.length > 0 ? `?${parts.join('&')}` : '');
}
