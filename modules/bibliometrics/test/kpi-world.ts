// A started module set up for the two Bibliographic KPIs, shared by `kpi-write.test.ts` and `citations.test.ts`: OpenAlex answers
// from `counts` (changed between runs), a service whose KPI set holds a citations and a publications indicator, a service with no
// KPIs, and indicators the settings must refuse. The measurements written are read in the test files (`measurementsOf`), since only
// a test file may name another module's table (the guard in core-identity's `bootstrap-migration.test.ts`).
import type { UserActor } from '@scorpion/contracts';
import { createStubOpenAlex, type DoiResolver } from '@scorpion/integrations';
import { makeIndicator, makeKpiSet, makePublication, makeServiceKpis } from '@scorpion/testing';
import { uniqueDoi, world, type BiblioStarted, type useBibliometrics } from './harness.ts';

type SettingsAdmin = ReturnType<BiblioStarted['settingsAdmin']>;

/** The clock of a KPI world unless a test gives one: the scheduled run of 1 July 2026, which writes June. */
export const KPI_NOW = new Date('2026-07-01T04:00:00Z');

const okResolver: DoiResolver = {
  resolve: () =>
    Promise.resolve({
      status: 'ok',
      metadata: {
        title: 'A paper',
        authors: [],
        issued: null,
        container: null,
        type: 'journal-article',
      },
    } as never),
};

let n = 0;
const uniq = (label: string) => `${label} ${++n} ${Math.random().toString(36).slice(2, 7)}`;

export type Kpi = { citationsIndicatorId?: string; publicationsIndicatorId?: string };
export type Dated =
  { issued: string; precision: 'year' | 'month' | 'day' } | { given: string } | null;

export async function kpiWorld(
  h: ReturnType<typeof useBibliometrics>,
  options: { clock?: () => Date } = {},
) {
  const counts: Record<string, number> = {};
  /** DOIs whose lookup fails (a timeout), as OpenAlex down for them would. */
  const failing = new Set<string>();
  const s = await h.start({
    openAlex: () => {
      const stub = createStubOpenAlex({ ...counts });
      return {
        async citedByCount(dois: readonly string[]) {
          const answer = await stub.citedByCount(dois);
          const failed = answer.notFound.filter((doi) => failing.has(doi));
          return {
            ...answer,
            notFound: answer.notFound.filter((doi) => !failing.has(doi)),
            failed: failed.length > 0 ? [{ reason: 'timeout', dois: failed }] : [],
          };
        },
      };
    },
    resolver: okResolver,
    clock: options.clock ?? (() => KPI_NOW),
  });
  const w = await world(s);
  const indicator = (name: string, valueType: string, thematic: string, qualitative = false) =>
    makeIndicator(w.pool, { name: uniq(name), valueType, thematic, qualitative });
  const citations = await indicator('Citations', 'integer', 'Bibliographic');
  const publications = await indicator('Publications', 'integer', 'Bibliographic');
  const usage = await indicator('Visits', 'integer', 'Usage');
  const note = await indicator('Remark', 'text', 'Bibliographic', true);
  const set = await makeKpiSet(w.pool, {
    name: uniq('Set'),
    indicators: [
      { indicatorId: citations.id, necessity: 'optional' },
      { indicatorId: publications.id, necessity: 'optional' },
    ],
  });
  await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id, extras: [] });
  const settings = w.settingsAdmin();
  const save = async (
    kpi: Kpi | undefined,
    who: UserActor = w.people.admin,
  ): Promise<Awaited<ReturnType<SettingsAdmin['update']>>> => {
    const current = await settings.get(w.people.admin, 'bibliometrics');
    return settings.update(who, 'bibliometrics', {
      version: current.version,
      values: kpi ? { kpi } : {},
    });
  };
  /** A publication with a count (or none), dated by the agency (`issued`), by a provider (`given`), or not at all. */
  const add = async (
    serviceId: string,
    count: number | undefined,
    dated: Dated = null,
    doi = uniqueDoi('kpi'),
  ) => {
    await makePublication(w.pool, {
      serviceId,
      doi,
      ...(dated && 'given' in dated
        ? { issued: `${dated.given}-01`, issuedPrecision: 'month' as const }
        : {}),
      metadata:
        dated && 'issued' in dated
          ? { issued: dated.issued, issuedPrecision: dated.precision }
          : { issued: null, issuedPrecision: null },
    });
    if (count !== undefined) counts[doi] = count;
    return doi;
  };
  /** Makes the lookup of a DOI fail (or work again). */
  const fail = (doi: string, failed = true) => {
    if (failed) {
      failing.add(doi);
      delete counts[doi];
    } else failing.delete(doi);
  };
  /** The scheduled refresh (of these services only, when given), which writes the month before it began. */
  const refresh = (serviceIds?: string[], since?: Date) =>
    w.biblio.citations.refresh('schedule', { serviceIds, since });
  /** The refresh "check now" queues for one service: counts only, no KPI. */
  const checkNow = (serviceId: string) =>
    w.biblio.citations.refresh('manual', { serviceIds: [serviceId] });
  return {
    ...w,
    counts,
    fail,
    set,
    ind: { citations, publications, usage, note },
    save,
    add,
    refresh,
    checkNow,
  };
}
