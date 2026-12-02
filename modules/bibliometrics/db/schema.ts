// The tables of bibliometrics. Names start with `biblio_` (the manifest's `tablePrefix`, ADR-0056 Decision 1).
// Create a migration after a change: `pnpm db:generate --filter @scorpion/bibliometrics`.
//
// No pg enum. `service_id` is a plain column, not a foreign key: this module holds no reference into registry.services'
// tables (the service asks `registry.services/public` whether a service exists, as kpi.ingestion does).
// `biblio_citation_run` and `biblio_citation_snapshot` hold the citation counts over time; snapshots belong to the DOI, not to
// a service, so a DOI that two services list is asked once.
// `biblio_doi_metadata` is a cache of the DOI resolver shared by every service that lists the DOI; it has no foreign key to
// `biblio_publication` and outlives its rows.
// `biblio_service_retrieval` holds the opt-in of a service's provider to citation retrieval (ADR-0056, amended 2026-12-01).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * One publication of one service, by DOI. The DOI is stored normalised (`normaliseDoi` of `packages/integrations`: lower
 * case, no prefix). The unique `(service_id, doi)` is the duplicate detection of FEATURES §3.12.
 */
export const publication = pgTable(
  'biblio_publication',
  {
    id: uuid().primaryKey(), // UUIDv7
    serviceId: uuid('service_id').notNull(),
    doi: text().notNull(),
    /** A user id, kept as written. */
    addedBy: uuid('added_by'),
    addedAt: timestamptz('added_at').notNull().defaultNow(),
    /**
     * The date a provider member gave (M16 sprint 3), which wins over the agency's: the first day of its month (`month`) or the day
     * itself (`day`). Both null until someone sets it. The Publications KPI needs a date precise to the month for every publication.
     */
    issued: date({ mode: 'string' }),
    issuedPrecision: text('issued_precision'),
  },
  (table) => [
    uniqueIndex('biblio_publication_service_doi_key').on(table.serviceId, table.doi),
    index('biblio_publication_doi_idx').on(table.doi),
    check(
      'biblio_publication_doi_check',
      sql`char_length(${table.doi}) between 4 and 256 and ${table.doi} = lower(${table.doi}) and ${table.doi} like '10.%/%'`,
    ),
    check(
      'biblio_publication_issued_check',
      sql`(${table.issued} is null and ${table.issuedPrecision} is null) or (${table.issuedPrecision} = 'day' and ${table.issued} is not null) or (${table.issuedPrecision} = 'month' and extract(day from ${table.issued}) = 1)`,
    ),
  ],
);

/**
 * What the DOI resolver answered for a DOI. `ok` carries a title; `not-found` (doi.org does not know the DOI) and `failed`
 * (the lookup did not work: `reason` says why, a fixed code) carry none. `issued` is the first day of the period its
 * precision names (`2020-01-01` for the year 2020).
 */
export const doiMetadata = pgTable(
  'biblio_doi_metadata',
  {
    doi: text().primaryKey(),
    status: text().notNull(),
    reason: text(),
    title: text(),
    authors: jsonb()
      .notNull()
      .default(sql`'[]'::jsonb`),
    issued: date({ mode: 'string' }),
    issuedPrecision: text('issued_precision'),
    container: text(),
    type: text(),
    resolvedAt: timestamptz('resolved_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'biblio_doi_metadata_doi_check',
      sql`char_length(${table.doi}) between 4 and 256 and ${table.doi} = lower(${table.doi})`,
    ),
    check(
      'biblio_doi_metadata_status_check',
      sql`${table.status} in ('ok', 'not-found', 'failed')`,
    ),
    check(
      'biblio_doi_metadata_title_check',
      sql`(${table.status} = 'ok') = (${table.title} is not null) and (${table.title} is null or char_length(${table.title}) between 1 and 1000)`,
    ),
    check(
      'biblio_doi_metadata_reason_check',
      sql`(${table.status} = 'failed') = (${table.reason} is not null) and (${table.reason} is null or char_length(${table.reason}) between 1 and 64)`,
    ),
    check(
      'biblio_doi_metadata_authors_check',
      sql`jsonb_typeof(${table.authors}) = 'array' and jsonb_array_length(${table.authors}) <= 100`,
    ),
    check(
      'biblio_doi_metadata_issued_check',
      sql`(${table.issued} is null) = (${table.issuedPrecision} is null) and (${table.issuedPrecision} is null or ${table.issuedPrecision} in ('year', 'month', 'day'))`,
    ),
    check(
      'biblio_doi_metadata_container_check',
      sql`${table.container} is null or char_length(${table.container}) between 1 and 500`,
    ),
    check(
      'biblio_doi_metadata_type_check',
      sql`${table.type} is null or char_length(${table.type}) between 1 and 64`,
    ),
  ],
);

/**
 * One refresh of one citation source (`source`, the id of a `biblio.citationSource` entry), for one slice of the weekly job
 * or one "check now". A manual run names its service (`service_id`, which the 10-minute rule reads); a scheduled run names
 * none. `finished_at` is null while the run waits for the job. `error` is a fixed text, never a key or a URL.
 */
export const citationRun = pgTable(
  'biblio_citation_run',
  {
    id: uuid().primaryKey(), // UUIDv7
    trigger: text().notNull(),
    source: text().notNull(),
    serviceId: uuid('service_id'),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    finishedAt: timestamptz('finished_at'),
    asked: integer().notNull().default(0),
    found: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    error: text(),
  },
  (table) => [
    index('biblio_citation_run_service_idx').on(table.serviceId, table.startedAt),
    check('biblio_citation_run_trigger_check', sql`${table.trigger} in ('schedule', 'manual')`),
    check('biblio_citation_run_source_check', sql`${table.source} ~ '^[a-z][a-z0-9-]{0,31}$'`),
    check(
      'biblio_citation_run_counts_check',
      sql`${table.asked} >= 0 and ${table.found} >= 0 and ${table.failed} >= 0 and ${table.found} + ${table.failed} <= ${table.asked}`,
    ),
    check(
      'biblio_citation_run_error_check',
      sql`${table.error} is null or char_length(${table.error}) between 1 and 500`,
    ),
  ],
);

/**
 * The count a source gave for a DOI in a run. Only a DOI the source knows has a row: an unknown count is the absence of a
 * row, never a zero. The history of a publication is the snapshots of its DOI in time order.
 */
export const citationSnapshot = pgTable(
  'biblio_citation_snapshot',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => citationRun.id, { onDelete: 'cascade' }),
    doi: text().notNull(),
    source: text().notNull(),
    citedByCount: integer('cited_by_count').notNull(),
    takenAt: timestamptz('taken_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('biblio_citation_snapshot_run_doi_key').on(table.runId, table.doi),
    index('biblio_citation_snapshot_doi_idx').on(table.doi, table.source, table.takenAt),
    check(
      'biblio_citation_snapshot_doi_check',
      sql`char_length(${table.doi}) between 4 and 256 and ${table.doi} = lower(${table.doi})`,
    ),
    check('biblio_citation_snapshot_count_check', sql`${table.citedByCount} >= 0`),
  ],
);

/**
 * Whether the provider of a service allows citation retrieval for it (ADR-0056, "Amended: the provider opts in"). Without a row,
 * or with `opted_in` false, the refresh sends none of the service's DOIs to a citation source and writes no Bibliographic KPI for
 * it. One row per service, kept when the provider opts out again, so the page can say who changed it and when.
 */
export const serviceRetrieval = pgTable('biblio_service_retrieval', {
  serviceId: uuid('service_id').primaryKey(),
  optedIn: boolean('opted_in').notNull(),
  /** A user id, kept as written. */
  changedBy: uuid('changed_by'),
  changedAt: timestamptz('changed_at').notNull().defaultNow(),
});

/**
 * A DOI a citation source answered it does not know, in a run (ADR-0056, "Amended: when the lookup fails"). Not a count: unknown is
 * never zero. The KPI uses it to tell "not in this source" (which does not block the service's month) from "the lookup failed" (which
 * does). Only a DOI the source answered for has a row; a failed batch has none.
 */
export const citationNotFound = pgTable(
  'biblio_citation_not_found',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => citationRun.id, { onDelete: 'cascade' }),
    doi: text().notNull(),
    source: text().notNull(),
    takenAt: timestamptz('taken_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('biblio_citation_not_found_run_doi_key').on(table.runId, table.doi),
    index('biblio_citation_not_found_doi_idx').on(table.doi, table.source, table.takenAt),
    check(
      'biblio_citation_not_found_doi_check',
      sql`char_length(${table.doi}) between 4 and 256 and ${table.doi} = lower(${table.doi})`,
    ),
  ],
);

/**
 * What the scheduled refresh did with the citations KPI of a service for a month (`YYYY-MM`, the month that had just ended). The catch-up
 * runs of days 2 to 7 ask it for the services still to do, and the lock of kpi.ingestion opens a month whose value could not be taken
 * once the catch-up is over. `written`: the value is in. `not-in-set`: the service's KPI set does not hold the indicator. `incomplete`:
 * a lookup failed. `not-countable`: no publication was found in the source. `failed`: kpi.ingestion refused the value.
 */
export const kpiMonth = pgTable(
  'biblio_kpi_month',
  {
    serviceId: uuid('service_id').notNull(),
    period: text().notNull(),
    outcome: text().notNull(),
    recordedAt: timestamptz('recorded_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.serviceId, table.period] }),
    check('biblio_kpi_month_period_check', sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'biblio_kpi_month_outcome_check',
      sql`${table.outcome} in ('written', 'not-in-set', 'incomplete', 'not-countable', 'failed')`,
    ),
  ],
);
