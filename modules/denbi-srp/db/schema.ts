// The tables of denbi.srp (docs/srp-sync-plan.md §4). Names start with `denbi_srp_` (the default prefix of the id).
// Create a migration after a change: `pnpm db:generate --filter @scorpion/denbi-srp`.
//
// Sprint 1 builds the record, run and problem tables; the link, description and EDAM tables come with sprints 2 and 3. No pg
// enum: the mode is checked by a constraint, the problem kinds are text. No column refers to another module's tables.
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * One row per SRP submission any run has seen, by its SRP id. Every run (dry or not) updates the name, the status, the SRP's
 * `updated_at` and the run that saw it last, so the matching page (sprint 2) lists what the SRP holds. `synced_hash` and
 * `synced_srp_updated_at` say what the sync last wrote to Scorpion (sprint 3's change detection); a dry run never sets them,
 * so a dry run never makes the sync skip a record.
 */
export const record = pgTable('denbi_srp_record', {
  srpId: text('srp_id').primaryKey(),
  serviceName: text('service_name').notNull(),
  status: text().notNull(),
  srpUpdatedAt: timestamptz('srp_updated_at').notNull(),
  /** The run that saw it last; no foreign key, since old runs are deleted. */
  lastSeenRun: uuid('last_seen_run').notNull(),
  firstSeenAt: timestamptz('first_seen_at').notNull().defaultNow(),
  syncedHash: text('synced_hash'),
  syncedSrpUpdatedAt: timestamptz('synced_srp_updated_at'),
});

/** One run of the sync or of the dry run, with its counts. `error` is the adapter's reason code when the SRP could not be read. */
export const run = pgTable(
  'denbi_srp_run',
  {
    id: uuid().primaryKey(), // UUIDv7
    mode: text().notNull(),
    startedAt: timestamptz('started_at').notNull(),
    finishedAt: timestamptz('finished_at').notNull(),
    error: text(),
    seen: integer().notNull().default(0),
    created: integer().notNull().default(0),
    updated: integer().notNull().default(0),
    kept: integer().notNull().default(0),
    terminated: integer().notNull().default(0),
    problems: integer().notNull().default(0),
    /** What the report shows beyond the counts: statuses, name matches, the categories, labels and centres seen. No person. */
    summary: jsonb().notNull().default({}),
  },
  (table) => [
    check('denbi_srp_run_mode', sql`${table.mode} in ('dry', 'sync')`),
    index('denbi_srp_run_started_idx').on(table.startedAt),
  ],
);

/** One line of a run's report (spec §6): the SRP id, the service name, the problem and what the sync did. */
export const problem = pgTable(
  'denbi_srp_problem',
  {
    id: uuid().primaryKey(), // UUIDv7
    runId: uuid('run_id')
      .notNull()
      .references(() => run.id, { onDelete: 'cascade' }),
    /** `null` for a problem of the settings (a mapping to an organisation that does not exist). */
    srpId: text('srp_id'),
    serviceName: text('service_name'),
    kind: text().notNull(),
    detail: text().notNull().default(''),
    action: text().notNull(),
  },
  (table) => [index('denbi_srp_problem_run_idx').on(table.runId)],
);
