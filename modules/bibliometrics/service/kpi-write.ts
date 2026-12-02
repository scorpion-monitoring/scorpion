// The two Bibliographic KPIs (ADR-0056 decisions 5 and 7, amended in M16 sprint 3 and for the monthly refresh), written after a
// slice of the scheduled citation refresh through the trusted `kpi.ingestion.upsertBatchAsSystem` with source `bibliometrics`, for
// the services the slice finishes. Only `refresh` calls `writeKpi`, and only for a scheduled run (a test checks it); "check now"
// writes none. The run on the 1st writes the month that just ended (`kpiPeriodOf(since)`), so every slice and retry of one refresh
// writes the same month. Both are written so that the Trend widget, which adds the months up, shows totals:
//
// - **Citations** (`kpi.citationsIndicatorId`): the month's new citations, the service's total now minus the sum of the values the
//   indicator has in the months before it (`reads.totalsAsSystem`). With none, the whole total goes in as its start. A removed publication or
//   a lowered count gives a negative month, so the months always add up to the total. The total is taken only when it is whole: every
//   publication has a count of the primary source taken by **this** refresh (`since`), or the source answered in this refresh that it
//   does not know the DOI (ADR-0056 "Amended: when the lookup fails": such a publication is left out of the total, never a 0). A failed
//   lookup skips the service (`incomplete`); with no publication found at all nothing is written (`not-countable`). What happened is
//   recorded per service and month (`biblio_kpi_month`): the catch-up runs of days 2 to 7 retry what is not done, and the lock of
//   kpi.ingestion opens a month that stayed without a value once the catch-up is over.
// - **Publications** (`kpi.publicationsIndicatorId`): for every month from the first to the written one, how many of the service's
//   publications were issued in it (0 for a month with none). The month is the one a provider member gave, else the agency's date
//   at month or day precision. A service with a publication of no such month is skipped and counted: the page asks the provider for
//   it (no guess). A publication dated after the written month is left out (the run of its own month counts it), one before 1900
//   counts in January 1900.
import type { FieldProblem } from '@scorpion/contracts';
import type { Db } from '@scorpion/kernel';
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import {
  MAX_BATCH_MONTHS,
  MIN_YEAR,
  type KpiIngestionPublic,
} from '@scorpion/kpi-ingestion/public';
import { sql } from 'drizzle-orm';
import {
  citationNotFound,
  citationSnapshot,
  doiMetadata,
  kpiMonth,
  publication,
} from '../db/schema.ts';
import type { BibliometricsSettings } from '../settings-schema.ts';

/** The `source` the values carry in the measurements of kpi.ingestion, which tells them from form, file and API submissions. */
export const KPI_SOURCE = 'bibliometrics';
/** The term of the vocabulary `thematic-category` the indicators must have (a key, never a label). */
export const BIBLIOGRAPHIC_CATEGORY = 'Bibliographic';

/** What the KPI write needs of kpi.framework and kpi.ingestion; trusted reads and the trusted write only. */
export interface KpiWriteDeps {
  kpi: Pick<
    KpiFrameworkPublic,
    'indicatorsByIdAsSystem' | 'effectiveIndicatorsAsSystem' | 'findValueType'
  >;
  measurements: Pick<KpiIngestionPublic['measurements'], 'upsertBatchAsSystem'>;
  reads: Pick<KpiIngestionPublic['reads'], 'totalsAsSystem'>;
}

/** What became of a service's citations month (`biblio_kpi_month.outcome`). `written` and `not-in-set` are done. */
export type KpiOutcome = 'written' | 'not-in-set' | 'incomplete' | 'not-countable' | 'failed';
/** The outcomes a catch-up run does not retry. */
export const DONE_OUTCOMES: readonly KpiOutcome[] = ['written', 'not-in-set'];

/** `off`: the setting is empty. `unusable`: the indicator is gone, not numeric or not Bibliographic now (nothing written). */
export type KpiState = 'off' | 'on' | 'unusable';

/** What the write did in one slice, for the job's report. */
export interface KpiReport {
  citationsKpi: KpiState;
  citationsWritten: number;
  citationsSkippedNotInSet: number;
  /** A lookup of a publication failed in this refresh: a partial total is not written. */
  citationsSkippedIncomplete: number;
  /** No publication of the service is in the source (each answered "not found"): nothing to count, nothing written. */
  citationsSkippedNotCountable: number;
  publicationsKpi: KpiState;
  publicationsWritten: number;
  publicationsSkippedNotInSet: number;
  /** A publication has no date precise to the month: the provider is asked for it. */
  publicationsSkippedUndated: number;
  /** A write kpi.ingestion refused (a bound of the indicator, a set changed meanwhile); logged, never thrown. */
  kpiFailed: number;
}

export const kpiOff = (): KpiReport => ({
  citationsKpi: 'off',
  citationsWritten: 0,
  citationsSkippedNotInSet: 0,
  citationsSkippedIncomplete: 0,
  citationsSkippedNotCountable: 0,
  publicationsKpi: 'off',
  publicationsWritten: 0,
  publicationsSkippedNotInSet: 0,
  publicationsSkippedUndated: 0,
  kpiFailed: 0,
});

/** Why an indicator cannot take a bibliographic count, or `undefined` when it can. */
export async function indicatorProblem(
  deps: Pick<KpiWriteDeps, 'kpi'>,
  indicatorId: string,
): Promise<string | undefined> {
  const [row] = await deps.kpi.indicatorsByIdAsSystem([indicatorId]);
  if (!row) return 'is not an indicator';
  if (deps.kpi.findValueType(row.valueType)?.numeric !== true)
    return 'must be an indicator with a numeric value type';
  if (row.thematic !== BIBLIOGRAPHIC_CATEGORY)
    return 'must be an indicator in the thematic category Bibliographic';
  return undefined;
}

const KPI_KEYS = ['citationsIndicatorId', 'publicationsIndicatorId'] as const;
type KpiKey = (typeof KPI_KEYS)[number];
const idOf = (values: unknown, key: KpiKey) =>
  (values as Partial<BibliometricsSettings> | undefined)?.kpi?.[key];

/**
 * The rule of the two indicator settings for core.settings' registry `settings.check` (ADR-0057): each a numeric indicator in the
 * category Bibliographic, and not both the same. An id is asked about only when it changed, so a later change of the indicator never
 * blocks another setting.
 */
export function kpiSettingCheck(deps: () => Pick<KpiWriteDeps, 'kpi'>) {
  return async (values: unknown, before: unknown): Promise<Omit<FieldProblem, 'in'>[]> => {
    const problems: Omit<FieldProblem, 'in'>[] = [];
    for (const key of KPI_KEYS) {
      const id = idOf(values, key);
      if (id === undefined || id === idOf(before, key)) continue;
      const problem = await indicatorProblem(deps(), id);
      if (problem) problems.push({ path: `kpi.${key}`, message: problem });
    }
    const citations = idOf(values, 'citationsIndicatorId');
    if (citations !== undefined && citations === idOf(values, 'publicationsIndicatorId'))
      problems.push({
        path: 'kpi.publicationsIndicatorId',
        message: 'must be another indicator than the citations KPI',
      });
    return problems;
  };
}

/** `YYYY-MM` of a date in UTC. */
const monthOf = (date: Date) => date.toISOString().slice(0, 7);
const monthIndex = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (index: number) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/**
 * The month a scheduled refresh writes: the one before `since` (in UTC), the start of the refresh's first slice, which every later
 * slice carries. So a slice that runs late, or a retry, writes the same month; the run of 1 January writes December. Exported for
 * its table-driven test.
 */
export const kpiPeriodOf = (since: Date) => monthAt(monthIndex(monthOf(since)) - 1);

/**
 * The month counts of one service's publications from its first month (or the first month the indicator already holds, so a month
 * whose publications were removed goes back to 0) to `period` (`YYYY-MM`). A publication of a later month is left out. Exported for
 * its table-driven test.
 */
export function publicationMonths(
  months: readonly string[],
  firstStored: string | undefined,
  period: string,
): { period: string; value: number }[] {
  const last = monthIndex(period);
  const floor = MIN_YEAR * 12;
  const counted = months
    .map((month) => Math.max(floor, monthIndex(month)))
    .filter((index) => index <= last);
  const starts = [...counted];
  if (firstStored !== undefined) starts.push(Math.max(floor, monthIndex(firstStored)));
  if (starts.length === 0) return [];
  const counts = new Map<number, number>();
  for (const index of counted) counts.set(index, (counts.get(index) ?? 0) + 1);
  const out: { period: string; value: number }[] = [];
  for (let index = Math.min(...starts); index <= last; index++)
    out.push({ period: monthAt(index), value: counts.get(index) ?? 0 });
  return out;
}

interface Run {
  settings: BibliometricsSettings;
  /** The source the citations are taken from: the first that is on (the one the list shows). */
  source: string | null;
  serviceIds: readonly string[];
  /** The last DOI of the slice; `undefined` for the last slice, which finishes every service. */
  lastDoi: string | undefined;
  /** When the refresh began (its first slice): a count taken before is not of this run. */
  since: Date;
  /** The month written (`YYYY-MM`): `kpiPeriodOf(since)` for the scheduled refresh. */
  period: string;
  log: { warn: (data: object, message: string) => void };
}

/**
 * Writes both KPIs for the services this slice finishes. A service is finished by the slice that holds its last DOI (in DOI order),
 * so a service whose DOIs cross two slices is decided once, by the second.
 */
export async function writeKpi(db: Db, deps: KpiWriteDeps, input: Run): Promise<KpiReport> {
  const report = kpiOff();
  const citationsId = input.settings.kpi.citationsIndicatorId;
  const publicationsId = input.settings.kpi.publicationsIndicatorId;
  const usable = async (id: string | undefined, what: string): Promise<KpiState> => {
    if (!id) return 'off';
    const problem = await indicatorProblem(deps, id);
    if (!problem) return 'on';
    input.log.warn(
      { indicatorId: id, problem },
      `bibliometrics: the ${what} KPI is set to an indicator that cannot take it; nothing written`,
    );
    return 'unusable';
  };
  if (!citationsId && !publicationsId) return report;
  if (input.serviceIds.length === 0) return report;
  report.citationsKpi = await usable(citationsId, 'citations');
  report.publicationsKpi = await usable(publicationsId, 'publications');
  if (report.citationsKpi !== 'on' && report.publicationsKpi !== 'on') return report;

  const ids = sql.join(
    input.serviceIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  // Compared in the database, in the collation the slice was cut in.
  const finished = input.lastDoi === undefined ? sql`true` : sql`max(p.doi) <= ${input.lastDoi}`;
  // Per service: whether this slice holds its last DOI, how many publications, how many have a count of this run, and their sum.
  // `not_found`: no count of this refresh, but the source answered in it that it does not know the DOI, and it never had a count of
  // it. A DOI the source knew before and now says it does not know is more likely a gap in its index: it blocks like a failed lookup
  // (the catch-up runs retry it), so the months never drop and rise again by it.
  const { rows } = await db.execute<{
    service_id: string;
    finished: boolean;
    of: number;
    found: number;
    not_found: number;
    total: string | null;
  }>(sql`
    select p.service_id, ${finished} as finished, count(*)::int as of, count(latest.count)::int as found,
           count(*) filter (where latest.count is null and miss.known)::int as not_found,
           sum(latest.count)::text as total
      from ${publication} p
      left join lateral (
        select s.cited_by_count as count
          from ${citationSnapshot} s
         where s.doi = p.doi and s.source = ${input.source ?? ''} and s.taken_at >= ${input.since.toISOString()}::timestamptz
         order by s.taken_at desc
         limit 1
      ) latest on true
      left join lateral (
        select true as known
          from ${citationNotFound} m
         where m.doi = p.doi and m.source = ${input.source ?? ''} and m.taken_at >= ${input.since.toISOString()}::timestamptz
           and not exists (
             select 1 from ${citationSnapshot} ever where ever.doi = p.doi and ever.source = ${input.source ?? ''}
           )
         limit 1
      ) miss on true
     where p.service_id in (${ids})
     group by p.service_id
     order by p.service_id`);

  const period = input.period;
  /** What happened to the service's citations month, for the catch-up runs and the lock (`biblio_kpi_month`). */
  const record = (serviceId: string, outcome: KpiOutcome) =>
    db
      .insert(kpiMonth)
      .values({ serviceId, period, outcome })
      .onConflictDoUpdate({
        target: [kpiMonth.serviceId, kpiMonth.period],
        set: { outcome, recordedAt: sql`now()` },
      });
  const write = async (
    serviceId: string,
    rows: { indicator: string; period: string; value: number }[],
    what: string,
  ) => {
    try {
      for (let start = 0; start < rows.length; start += MAX_BATCH_MONTHS)
        await deps.measurements.upsertBatchAsSystem(
          serviceId,
          rows.slice(start, start + MAX_BATCH_MONTHS),
          { source: KPI_SOURCE },
        );
      return true;
    } catch (error) {
      report.kpiFailed++;
      input.log.warn(
        { serviceId, status: (error as { status?: number }).status },
        `bibliometrics: the ${what} of a service could not be written as its KPI`,
      );
      return false;
    }
  };

  for (const row of rows) {
    // Its later DOIs come in the next slice, which decides it.
    if (!row.finished) continue;
    const effective = new Set(
      (await deps.kpi.effectiveIndicatorsAsSystem(row.service_id)).map(
        (entry) => entry.indicatorId,
      ),
    );

    if (report.citationsKpi === 'on' && citationsId) {
      if (Number(row.found) + Number(row.not_found) < Number(row.of) || !input.source) {
        report.citationsSkippedIncomplete++;
        await record(row.service_id, 'incomplete');
      } else if (!effective.has(citationsId)) {
        report.citationsSkippedNotInSet++;
        await record(row.service_id, 'not-in-set');
      } else if (Number(row.found) === 0) {
        // Unknown is not zero: with nothing found there is no total to take.
        report.citationsSkippedNotCountable++;
        await record(row.service_id, 'not-countable');
      } else {
        const [earlier] = await deps.reads.totalsAsSystem(row.service_id, [citationsId], period);
        const value = Number(row.total ?? 0) - (earlier?.sum ?? 0);
        const written = await write(
          row.service_id,
          [{ indicator: citationsId, period, value }],
          'new citations',
        );
        if (written) report.citationsWritten++;
        await record(row.service_id, written ? 'written' : 'failed');
      }
    }

    if (report.publicationsKpi === 'on' && publicationsId) {
      if (!effective.has(publicationsId)) {
        report.publicationsSkippedNotInSet++;
        continue;
      }
      // The month of each publication: the provider's date, else the agency's at month or day precision, else none.
      const { rows: dated } = await db.execute<{ month: string | null }>(sql`
        select case
                 when p.issued is not null then to_char(p.issued, 'YYYY-MM')
                 when m.issued is not null and m.issued_precision in ('month', 'day') then to_char(m.issued, 'YYYY-MM')
               end as month
          from ${publication} p
          left join ${doiMetadata} m on m.doi = p.doi
         where p.service_id = ${row.service_id}`);
      if (dated.some((entry) => entry.month === null)) {
        report.publicationsSkippedUndated++;
        continue;
      }
      const [stored] = await deps.reads.totalsAsSystem(row.service_id, [publicationsId], period);
      const months = publicationMonths(
        dated.map((entry) => entry.month!),
        stored?.firstPeriod.slice(0, 7),
        period,
      );
      if (
        await write(
          row.service_id,
          months.map((month) => ({ indicator: publicationsId, ...month })),
          'publication counts',
        )
      )
        report.publicationsWritten++;
    }
  }
  return report;
}
