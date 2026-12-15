// The tables of denbi.srp (docs/srp-sync-plan.md §4). Names start with `denbi_srp_` (the default prefix of the id).
// Create a migration after a change: `pnpm db:generate --filter @scorpion/denbi-srp`.
//
// Sprint 1 built the record, run and problem tables, sprint 2 the link table, sprint 3 the description, EDAM and sync-extras
// tables. No pg enum: the mode and the decision are checked by constraints, the problem kinds are text. No column refers to
// another module's tables: a service id is a plain uuid checked through registry.services.
import { sql } from 'drizzle-orm';
import {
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
import { EDAM_KINDS, LINK_DECISIONS } from '../service/decisions.ts';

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
  /** The `logo_url` whose file the sync stored as the service's icon; a failed fetch leaves it, so the next run tries again. */
  syncedLogoUrl: text('synced_logo_url'),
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

/**
 * The admin's decision for one SRP record (spec §4): `linked` to an existing service, `new` (the sync creates one), or
 * `ignored`. Set by a person on the matching page (or `new` by the sync when it creates a service) and never recomputed by
 * name. `service_id` is set for `linked`, never for `ignored`, and for `new` once the sync created the service; a service
 * belongs to one record at most.
 */
export const link = pgTable(
  'denbi_srp_link',
  {
    srpId: text('srp_id')
      .primaryKey()
      .references(() => record.srpId),
    decision: text().notNull(),
    /** A service of registry.services, checked through its public service; no foreign key into the tables of registry.services. */
    serviceId: uuid('service_id').unique('denbi_srp_link_service_unique'),
    /** The user who decided; an opaque id, no foreign key (a purged account keeps its decisions). */
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: timestamptz('decided_at').notNull(),
  },
  (table) => [
    check(
      'denbi_srp_link_decision',
      sql.raw(`decision in (${LINK_DECISIONS.map((d) => `'${d}'`).join(', ')})`),
    ),
    check(
      'denbi_srp_link_service',
      sql`${table.decision} = 'new' or (${table.decision} = 'linked') = (${table.serviceId} is not null)`,
    ),
  ],
);

/**
 * The SRP's Markdown description of a synced service, kept for a later Markdown description (spec §9); the service's
 * `description` gets the plain text. One row per service the sync wrote; none when the SRP has no description.
 */
export const description = pgTable('denbi_srp_description', {
  /** A service of registry.services; no foreign key into the tables of registry.services. */
  serviceId: uuid('service_id').primaryKey(),
  markdown: text().notNull(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

/** The EDAM topics and operations of a synced service (spec §5), by kind and URI. Topics reach schema.org in sprint 4. */
export const edamTerm = pgTable(
  'denbi_srp_edam_term',
  {
    serviceId: uuid('service_id').notNull(),
    kind: text().notNull(),
    uri: text().notNull(),
    accession: text(),
    label: text(),
  },
  (table) => [
    primaryKey({ columns: [table.serviceId, table.kind, table.uri] }),
    check(
      'denbi_srp_edam_term_kind',
      sql.raw(`kind in (${EDAM_KINDS.map((k) => `'${k}'`).join(', ')})`),
    ),
  ],
);

/**
 * The extra indicators the sync gave a service before M16d: the indicators of its other mapped categories' KPI sets. Since then
 * those sets are additional sets of the service. Nothing is added here any more: the run that converts a service removes these
 * from its extras and deletes its rows. A service no run has converted yet keeps them (README, "The upgrade"); the table is
 * dropped once it is empty.
 */
export const syncExtra = pgTable(
  'denbi_srp_sync_extra',
  {
    serviceId: uuid('service_id').notNull(),
    /** An indicator of kpi.framework; no foreign key into `kpif_*`. */
    indicatorId: uuid('indicator_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.serviceId, table.indicatorId] })],
);
