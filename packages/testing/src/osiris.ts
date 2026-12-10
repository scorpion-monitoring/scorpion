// Factory for `osiris_import` (osiris): what the OSIRIS import knows of one activity of one service. It inserts the row directly,
// so a test can set up an import's state without a run. It knows the column names: a change to the schema breaks the integration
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
