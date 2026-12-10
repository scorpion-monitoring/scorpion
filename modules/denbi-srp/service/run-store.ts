// What the dry run and the sync share: the mappings of the settings checked against the organisations they name, and the
// writes of the module's own run tables (the records seen, the run with its problems and the event).
import { CONSORTIUM_TYPE, type OrganisationsPublic } from '@scorpion/registry-organisations/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import type { SrpSubmission } from '@scorpion/integrations';
import { ids, type DbTx, type ModuleContext } from '@scorpion/kernel';
import { lt, sql } from 'drizzle-orm';
import { problem, record, run } from '../db/schema.ts';
import type { SrpSettings } from '../settings-schema.ts';
import { RUN_FINISHED_EVENT, type RunFinished } from './events.ts';
import { firstLicence, type MappingContext } from './mapping.ts';
import { actionOf, type ProblemLine } from './problems.ts';

/** The organisation type of a provider (a key of registry.organisations' `org.type`). */
export const PROVIDER_TYPE = 'provider';

export interface ContextDeps {
  services: Pick<ServicesPublic, 'findLicencesAsSystem'>;
  organisations: Pick<OrganisationsPublic, 'findByIdsAsSystem'>;
}

/**
 * The mappings of the settings with their organisations checked: an entry whose organisation does not exist or is of the
 * wrong type is left out and reported once. `categorySets` replaces the setting's list when the caller checked it (the sync
 * leaves out a category whose KPI set does not exist).
 */
export async function mappingContext(
  deps: ContextDeps,
  settings: SrpSettings,
  records: readonly SrpSubmission[],
  categorySets: SrpSettings['categorySets'] = settings.categorySets,
): Promise<{ context: MappingContext; names: Map<string, string>; problems: ProblemLine[] }> {
  const wanted = [
    ...settings.institutes.map((row) => row.organisationId),
    ...settings.serviceCenters.map((row) => row.organisationId),
  ];
  const organisations = new Map(
    (await deps.organisations.findByIdsAsSystem(wanted)).map((org) => [org.id, org]),
  );
  const problems: ProblemLine[] = [];
  const checked = (
    rows: readonly { key: string; organisationId: string }[],
    type: string,
    what: string,
  ) => {
    const out = new Map<string, string>();
    for (const row of rows) {
      const org = organisations.get(row.organisationId);
      if (org?.type === type) out.set(row.key, row.organisationId);
      else
        problems.push({
          srpId: null,
          serviceName: null,
          kind: 'mapping-invalid',
          detail: `${what} "${row.key}" → ${row.organisationId}: ${org ? `not a ${type}` : 'no such organisation'}`,
          action: actionOf('mapping-invalid', undefined),
        });
    }
    return out;
  };
  const institutes = checked(
    settings.institutes.map((row) => ({ key: row.label, organisationId: row.organisationId })),
    PROVIDER_TYPE,
    'host institute',
  );
  const serviceCenters = checked(
    settings.serviceCenters.map((row) => ({
      key: row.serviceCenterId,
      organisationId: row.organisationId,
    })),
    CONSORTIUM_TYPE,
    'service center',
  );
  const firstLicences = records.map(firstLicence).filter((id): id is string => id !== undefined);
  const known = await deps.services.findLicencesAsSystem(firstLicences);
  const licences = new Map(Object.entries(known).map(([key, value]) => [key, value.id]));
  const names = new Map([...organisations.values()].map((org) => [org.id, org.name]));
  return {
    context: {
      institutes,
      serviceCenters,
      categorySets,
      contactType: settings.contactType,
      licences,
    },
    names,
    problems,
  };
}

export interface SeenRecord {
  srpId: string;
  serviceName: string;
  status: string;
  srpUpdatedAt: Date;
}

export const seenOf = (item: SrpSubmission): SeenRecord => ({
  srpId: item.id,
  serviceName: item.service_name,
  status: item.status,
  srpUpdatedAt: new Date(item.updated_at),
});

/**
 * Stores the records a run saw: name, status, the SRP's `updated_at` and the run. The sync's own columns are left as they
 * are. The SRP may list one submission twice when it changes between two pages: the row keeps the last.
 */
export async function upsertRecords(tx: DbTx, rows: readonly SeenRecord[], runId: string) {
  const records = [...new Map(rows.map((row) => [row.srpId, row])).values()];
  for (let i = 0; i < records.length; i += 500) {
    await tx
      .insert(record)
      .values(records.slice(i, i + 500).map((row) => ({ ...row, lastSeenRun: runId })))
      .onConflictDoUpdate({
        target: record.srpId,
        set: {
          serviceName: sql`excluded.service_name`,
          status: sql`excluded.status`,
          srpUpdatedAt: sql`excluded.srp_updated_at`,
          lastSeenRun: sql`excluded.last_seen_run`,
        },
      });
  }
}

export interface StoredRun {
  runId: string;
  mode: 'dry' | 'sync';
  startedAt: Date;
  finishedAt: Date;
  retentionDays: number;
  error: string | null;
  seen: number;
  created: number;
  updated: number;
  kept: number;
  terminated: number;
  problems: ProblemLine[];
  summary: object;
  /** The records seen, stored with the run (the dry run); the sync stores them when it starts. */
  records?: readonly SeenRecord[];
}

/**
 * Stores the run, its problems (and the records seen), deletes the runs older than the retention and emits
 * `denbi.srp.run.finished`, in one transaction.
 */
export async function storeRun(ctx: Pick<ModuleContext, 'db' | 'events'>, input: StoredRun) {
  const retention = new Date(input.finishedAt.getTime() - input.retentionDays * 86_400_000);
  await ctx.db.tx(async (tx) => {
    await tx.delete(run).where(lt(run.startedAt, retention));
    await tx.insert(run).values({
      id: input.runId,
      mode: input.mode,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      error: input.error,
      seen: input.seen,
      created: input.created,
      updated: input.updated,
      kept: input.kept,
      terminated: input.terminated,
      problems: input.problems.length,
      summary: input.summary,
    });
    for (let i = 0; i < input.problems.length; i += 500) {
      await tx.insert(problem).values(
        input.problems.slice(i, i + 500).map((line) => ({
          id: ids.uuidv7(),
          runId: input.runId,
          ...line,
        })),
      );
    }
    if (input.records) await upsertRecords(tx, input.records, input.runId);
    const payload: RunFinished = {
      runId: input.runId,
      mode: input.mode,
      failed: input.error,
      seen: input.seen,
      created: input.created,
      updated: input.updated,
      terminated: input.terminated,
      problems: input.problems.length,
    };
    await ctx.events.emit(RUN_FINISHED_EVENT, payload);
  });
}

/** The categories, host institute labels and service centers a run saw, with their records and mapping (sprint 4). */
export interface SeenValues {
  categories: { id: number; name: string; records: number; kpiSet: string | null }[];
  institutes: { label: string; records: number; provider: string | null }[];
  serviceCenters: {
    id: string;
    shortName: string | null;
    records: number;
    consortium: string | null;
  }[];
}

/**
 * Counts the categories, labels and centers of the records, each with the name of what it is mapped to (`null` when it is not
 * mapped, or mapped to an organisation that does not fit). Stored in the summary of every run, dry or not, so the admin page
 * lists what the last run saw without a mapping.
 */
export function seenValues(
  records: readonly SrpSubmission[],
  settings: Pick<SrpSettings, 'categorySets' | 'institutes' | 'serviceCenters'>,
  context: Pick<MappingContext, 'institutes' | 'serviceCenters'>,
  names: ReadonlyMap<string, string>,
): SeenValues {
  const categories = new Map<number, { name: string; records: number }>();
  const institutes = new Map<string, number>();
  const centers = new Map<string, { shortName: string | null; records: number }>();
  for (const item of records) {
    for (const category of item.service_categories) {
      const seen = categories.get(category.id) ?? { name: category.name, records: 0 };
      seen.records += 1;
      categories.set(category.id, seen);
    }
    if (item.host_institute !== null)
      institutes.set(item.host_institute, (institutes.get(item.host_institute) ?? 0) + 1);
    if (item.service_center !== null) {
      const seen = centers.get(item.service_center.id) ?? {
        shortName: item.service_center.short_name,
        records: 0,
      };
      seen.records += 1;
      centers.set(item.service_center.id, seen);
    }
  }
  const instituteMap = new Map(settings.institutes.map((row) => [row.label, row.organisationId]));
  const centerMap = new Map(
    settings.serviceCenters.map((row) => [row.serviceCenterId, row.organisationId]),
  );
  const setMap = new Map(settings.categorySets.map((row) => [row.categoryId, row.kpiSet]));
  const nameOf = (id: string | undefined, valid: ReadonlyMap<string, string>, key: string) =>
    id !== undefined && valid.has(key) ? (names.get(id) ?? id) : null;
  return {
    categories: [...categories]
      .sort((a, b) => a[0] - b[0])
      .map(([id, seen]) => ({ id, ...seen, kpiSet: setMap.get(id) ?? null })),
    institutes: [...institutes]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([label, records]) => ({
        label,
        records,
        provider: nameOf(instituteMap.get(label), context.institutes, label),
      })),
    serviceCenters: [...centers]
      .sort((a, b) => b[1].records - a[1].records || a[0].localeCompare(b[0]))
      .map(([id, seen]) => ({
        id,
        ...seen,
        consortium: nameOf(centerMap.get(id), context.serviceCenters, id),
      })),
  };
}
