// Factories for the tables of osiris: `osiris_import` (what the OSIRIS import knows of one activity of one service), `osiris_run`
// (a stored run) and `osiris_held_removal` (a removal a run held for an admin). They insert the rows directly, so a test can set
// up an import's state, or a report to read and decide, without a run. It knows the column names: a change to the schema breaks the integration
// tests, which is the point. It needs the module's migrations to have run, and the table's own rules still apply (an owned row
// names its publication; the activity id is 24 hex characters).
import { randomUUID } from 'node:crypto';
import type { Queryable } from './identity.ts';

export interface MakeOsirisImport {
  serviceId: string;
  /** 24 hex characters. */
  activityId: string;
  /** The DOI the row stands for, normalised. */
  doi: string;
  publicationId?: string | null;
  /** Default `true`: the import added the publication. */
  owned?: boolean;
  /** Run ids (UUIDv7 in the module; any UUID here). Default: one new UUID for both. */
  firstSeenRun?: string;
  lastSeenRun?: string;
}

export interface OsirisImportRow {
  service_id: string;
  activity_id: string;
  publication_id: string | null;
  doi: string;
  owned: boolean;
  first_seen_run: string;
  last_seen_run: string;
}

export async function makeOsirisImport(
  db: Queryable,
  input: MakeOsirisImport,
): Promise<OsirisImportRow> {
  const run = randomUUID();
  const { rows } = await db.query<OsirisImportRow>(
    `insert into osiris_import (service_id, activity_id, publication_id, doi, owned, first_seen_run, last_seen_run)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning *`,
    [
      input.serviceId,
      input.activityId,
      input.publicationId ?? null,
      input.doi,
      input.owned ?? true,
      input.firstSeenRun ?? run,
      input.lastSeenRun ?? input.firstSeenRun ?? run,
    ],
  );
  return rows[0]!;
}

export interface MakeOsirisRun {
  /** Default: a new UUID. */
  id?: string;
  /** Default `import`. */
  mode?: 'dry' | 'import';
  /** Default: now. */
  startedAt?: Date;
  error?: string | null;
  /** Counts of the run; the others are 0. */
  held?: number;
  problems?: number;
}

/** A stored run of osiris, finished when it started, with no problem line. */
export async function makeOsirisRun(
  db: Queryable,
  input: MakeOsirisRun = {},
): Promise<{ id: string }> {
  const id = input.id ?? randomUUID();
  const at = input.startedAt ?? new Date();
  await db.query(
    `insert into osiris_run (id, mode, started_at, finished_at, error, held, problems) values ($1, $2, $3, $3, $4, $5, $6)`,
    [id, input.mode ?? 'import', at, input.error ?? null, input.held ?? 0, input.problems ?? 0],
  );
  return { id };
}

export interface MakeOsirisHeldRemoval {
  runId: string;
  serviceId: string;
  /** A publication id of bibliometrics (no foreign key). Default: a new UUID. */
  publicationId?: string;
  /** 24 hex characters. Default: a new one. */
  activityId?: string;
}

/** An undecided removal a run held for a service. */
export async function makeOsirisHeldRemoval(
  db: Queryable,
  input: MakeOsirisHeldRemoval,
): Promise<{ id: string; publicationId: string; activityId: string }> {
  const id = randomUUID();
  const publicationId = input.publicationId ?? randomUUID();
  const activityId = input.activityId ?? randomUUID().replaceAll('-', '').slice(0, 24);
  await db.query(
    `insert into osiris_held_removal (id, run_id, service_id, publication_id, activity_id) values ($1, $2, $3, $4, $5)`,
    [id, input.runId, input.serviceId, publicationId, activityId],
  );
  return { id, publicationId, activityId };
}
