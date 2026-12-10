// The tables of osiris (docs/osiris-publications-plan.md §5). Names start with `osiris_` (the default prefix of the id).
// Create a migration after a change: `pnpm db:generate --filter @scorpion/osiris`.
//
// Sprint 2 built the activity cache, the run and the problem tables; sprint 3 adds the import and the held removals. No pg
// enum: the mode, the state and the decision are checked by constraints, the problem kinds are text. No column refers to
// another module's tables: a service id is a plain uuid checked through registry.services, a publication id a plain uuid of
// bibliometrics, changed only through its public service.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { ACTIVITY_STATES, HELD_DECISIONS, RUN_MODES } from '../service/kinds.ts';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(', ')})`);

/**
 * One OSIRIS publication whose detail a run read, by its activity id: a cache shared by every service that lists it. An `ok`
 * row (a DOI was read) is never read again; the others are read again after `refetchAfterDays`. The authors are not stored.
 */
export const activity = pgTable(
  'osiris_activity',
  {
    activityId: text('activity_id').primaryKey(),
    /** Normalised (`normaliseDoi`); `null` when OSIRIS has none or not a valid one. */
    doi: text(),
    pubmed: text(),
    title: text(),
    subtype: text(),
    year: integer(),
    month: integer(),
    affiliated: boolean(),
    fetchedAt: timestamptz('fetched_at').notNull(),
    state: text().notNull(),
  },
  (table) => [
    check('osiris_activity_id_check', sql`${table.activityId} ~ '^[0-9a-f]{24}$'`),
    check('osiris_activity_state_check', inList('state', ACTIVITY_STATES)),
    check('osiris_activity_doi_check', sql`(${table.state} = 'ok') = (${table.doi} is not null)`),
  ],
);

/** One run, dry or import, with its counts. `error` is the adapter's reason code when OSIRIS could not be read at all. */
export const run = pgTable(
  'osiris_run',
  {
    id: uuid().primaryKey(), // UUIDv7
    mode: text().notNull(),
    startedAt: timestamptz('started_at').notNull(),
    finishedAt: timestamptz('finished_at').notNull(),
    error: text(),
    /** Services with an identifier of the scheme, those OSIRIS lists, and those skipped because a read failed. */
    services: integer().notNull().default(0),
    found: integer().notNull().default(0),
    skipped: integer().notNull().default(0),
    /** Activity rows read (any type), publications among them, and publications without a DOI. */
    activities: integer().notNull().default(0),
    publications: integer().notNull().default(0),
    withoutDoi: integer('without_doi').notNull().default(0),
    /** What the import wrote (sprint 3); a dry run leaves them 0. */
    added: integer().notNull().default(0),
    removed: integer().notNull().default(0),
    held: integer().notNull().default(0),
    /** Rows whose id was read from `_id.$oid` (plan §2 item 5): when it stays 0, the fallback can go. */
    idFallbacks: integer('id_fallbacks').notNull().default(0),
    problems: integer().notNull().default(0),
    /** The other counts of the report. Ids and counts only, no person. */
    summary: jsonb().notNull().default({}),
  },
  (table) => [
    check('osiris_run_mode_check', inList('mode', RUN_MODES)),
    index('osiris_run_started_idx').on(table.startedAt),
  ],
);

/** One line of a run's report: the service, the infrastructure, the activity when there is one, the kind and a detail. */
export const problem = pgTable(
  'osiris_problem',
  {
    id: uuid().primaryKey(), // UUIDv7
    runId: uuid('run_id')
      .notNull()
      .references(() => run.id, { onDelete: 'cascade' }),
    /** A service of registry.services; no foreign key into its tables. */
    serviceId: uuid('service_id'),
    infrastructureId: text('infrastructure_id'),
    activityId: text('activity_id'),
    kind: text().notNull(),
    detail: text().notNull().default(''),
  },
  (table) => [index('osiris_problem_run_idx').on(table.runId)],
);

/**
 * What the import knows of one activity of one service (plan §5): the publication it stands for and whether the import added
 * it (`owned`). Only owned rows are ever removed; a row made from a 409 (the service listed the DOI already) is never owned.
 * `doi` is the DOI the row was made for, so a DOI changed in OSIRIS is seen. The run ids are UUIDv7 (ordered by time) and refer
 * to no row: a run is deleted after `runRetentionDays`, its import rows stay.
 */
export const importRow = pgTable(
  'osiris_import',
  {
    serviceId: uuid('service_id').notNull(),
    activityId: text('activity_id').notNull(),
    publicationId: uuid('publication_id'),
    doi: text().notNull(),
    owned: boolean().notNull(),
    firstSeenRun: uuid('first_seen_run').notNull(),
    lastSeenRun: uuid('last_seen_run').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.serviceId, table.activityId] }),
    check('osiris_import_activity_check', sql`${table.activityId} ~ '^[0-9a-f]{24}$'`),
    // An owned row always names the publication the import added.
    check(
      'osiris_import_owned_check',
      sql`not ${table.owned} or ${table.publicationId} is not null`,
    ),
    index('osiris_import_publication_idx').on(table.serviceId, table.publicationId),
  ],
);

/**
 * A removal the hold limit kept back (plan §5 "Settings"): the import found it but did not remove the publication. An admin
 * releases it (the publication is removed, as that admin) or dismisses it (the publication stays and its import row is no
 * longer owned). Deleted with its run.
 */
export const heldRemoval = pgTable(
  'osiris_held_removal',
  {
    id: uuid().primaryKey(), // UUIDv7
    runId: uuid('run_id')
      .notNull()
      .references(() => run.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id').notNull(),
    publicationId: uuid('publication_id').notNull(),
    activityId: text('activity_id').notNull(),
    decision: text(),
    decidedAt: timestamptz('decided_at'),
    /** The user who released or dismissed it (core.identity); no foreign key, as the audit keeps the name. */
    decidedBy: uuid('decided_by'),
  },
  (table) => [
    check(
      'osiris_held_removal_decision_check',
      sql.raw(
        `(decision is null and decided_at is null and decided_by is null) or (decision in (${HELD_DECISIONS.map((value) => `'${value}'`).join(', ')}) and decided_at is not null and decided_by is not null)`,
      ),
    ),
    index('osiris_held_removal_run_idx').on(table.runId, table.serviceId),
  ],
);
