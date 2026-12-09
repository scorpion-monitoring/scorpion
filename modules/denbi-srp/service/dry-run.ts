// The dry run (plan §6, item 5): reads every page of the SRP, decides and maps every record as the sync would, suggests
// Scorpion services by name for the records that wait for the matching, and stores the run with its problems. It writes no
// service, no organisation and no KPI set; its only writes are this module's own tables, in one transaction at the end.
//
// It honours the matching (sprint 2): a `linked` record gets the outcomes of a linked service (update, keep, terminate,
// report), a `new` one counts as created whatever `autoCreate` says, an `ignored` one as nothing, without a problem line. A
// link whose service no longer exists is reported (`link-broken`) and nothing is done. The records without a decision get
// name suggestions among the services no record links to: how many match exactly, closely or not at all sizes the manual
// matching, and the categories, host institute labels and service centers seen fill the first mappings.
import { CONSORTIUM_TYPE, type OrganisationsPublic } from '@scorpion/registry-organisations/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import type { SrpClient, SrpFailure, SrpListResult } from '@scorpion/integrations';
import { ids, type ModuleContext } from '@scorpion/kernel';
import { lt, sql } from 'drizzle-orm';
import { link, problem, record, run } from '../db/schema.ts';
import type { SrpSettings } from '../settings-schema.ts';
import { readAllServices } from './catalogue.ts';
import type { LinkDecision } from './decisions.ts';
import { RUN_FINISHED_EVENT, type RunFinished } from './events.ts';
import { firstLicence, mapRecord, type MappingContext } from './mapping.ts';
import { classify, suggest, type MatchClass } from './names.ts';
import { actionOf, type ProblemLine } from './problems.ts';
import { decide, statusAction, type Outcome } from './status.ts';

/** The organisation type of a provider (a key of registry.organisations' `org.type`). */
const PROVIDER_TYPE = 'provider';

export interface ClientConfig {
  baseUrl: string;
  apiKey: string;
  authScheme: SrpSettings['authScheme'];
}

export interface DryRunDeps {
  settings: () => Promise<SrpSettings>;
  /** The admin key from the secrets store (a trusted read), or `undefined` when none is stored. */
  apiKey: () => Promise<string | undefined>;
  client: (config: ClientConfig) => SrpClient;
  services: Pick<
    ServicesPublic,
    'listProviderIdsAsSystem' | 'listByOrganisationAsSystem' | 'findLicencesAsSystem'
  >;
  organisations: Pick<OrganisationsPublic, 'findByIdsAsSystem'>;
  clock?: () => Date;
}

export interface MatchRow {
  srpId: string;
  name: string;
  match: MatchClass;
  /** The best suggestions, best first. */
  suggestions: { id: string; slug: string; name: string; stage: string; score: number }[];
}

export interface DryRunSummary {
  /** The SRP's own count, the pages read and the records of a wrong shape. */
  count: number;
  pages: number;
  invalid: number;
  outcomes: Record<Outcome, number>;
  /** The matching's decisions over the records read (`open`: none yet). */
  decisions: Record<LinkDecision | 'open', number>;
  statuses: { status: string; records: number; action: string | null }[];
  matches: Record<MatchClass, number>;
  /** Mapped records with more than one KPI set: the first is the service's set, the others give its extras (spec §5.1). */
  withExtras: number;
  categories: { id: number; name: string; records: number; kpiSet: string | null }[];
  institutes: { label: string; records: number; provider: string | null }[];
  serviceCenters: {
    id: string;
    shortName: string | null;
    records: number;
    consortium: string | null;
  }[];
}

export type DryRunReport =
  | { status: 'no-key' }
  | {
      status: 'failed';
      runId: string;
      reason: SrpFailure;
    }
  | {
      status: 'ok';
      runId: string;
      seen: number;
      summary: DryRunSummary;
      /** The records without a decision that wait for the matching (or would be created), with their best name matches. */
      matchRows: MatchRow[];
      problems: ProblemLine[];
    };

export interface SrpService {
  /**
   * Reads the SRP and stores a run of mode `dry` with its problems; writes no service. **A trusted method**: it checks no
   * permission and no route calls it. Its one caller is the command `srp-dry-run` (an operator with a shell).
   */
  dryRunAsSystem(): Promise<DryRunReport>;
}

const ZERO_OUTCOMES = (): Record<Outcome, number> => ({
  create: 0,
  update: 0,
  terminate: 0,
  keep: 0,
  wait: 0,
  skip: 0,
});

const bump = <K>(map: Map<K, number>, key: K) => map.set(key, (map.get(key) ?? 0) + 1);

export function createSrpService(ctx: ModuleContext, deps: DryRunDeps): SrpService {
  const clock = deps.clock ?? (() => new Date());

  /** The matching's decisions, by SRP id. */
  async function decisions() {
    const rows = await ctx.db.select().from(link);
    return new Map(
      rows.map((row) => [
        row.srpId,
        { decision: row.decision as LinkDecision, serviceId: row.serviceId },
      ]),
    );
  }

  /**
   * The mappings of the settings with their organisations checked: an entry whose organisation does not exist or is of the
   * wrong type is left out and reported once.
   */
  async function mappingContext(
    settings: SrpSettings,
    records: SrpListResult & { status: 'ok' },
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
    const firstLicences = records.records
      .map(firstLicence)
      .filter((id): id is string => id !== undefined);
    const known = await deps.services.findLicencesAsSystem(firstLicences);
    const licences = new Map(Object.entries(known).map(([key, value]) => [key, value.id]));
    const names = new Map([...organisations.values()].map((org) => [org.id, org.name]));
    return {
      context: {
        institutes,
        serviceCenters,
        categorySets: settings.categorySets,
        contactType: settings.contactType,
        licences,
      },
      names,
      problems,
    };
  }

  /** Stores the run, its problems and the records seen, and emits the event, in one transaction. */
  async function store(input: {
    runId: string;
    startedAt: Date;
    settings: SrpSettings;
    error: SrpFailure | null;
    seen: number;
    outcomes: Record<Outcome, number>;
    problems: ProblemLine[];
    summary: DryRunSummary | Record<string, never>;
    records: { srpId: string; serviceName: string; status: string; srpUpdatedAt: Date }[];
  }) {
    const finishedAt = clock();
    // The SRP may list one submission twice when it changes between two pages: the row keeps the last.
    const records = [...new Map(input.records.map((row) => [row.srpId, row])).values()];
    const retention = new Date(finishedAt.getTime() - input.settings.runRetentionDays * 86_400_000);
    await ctx.db.tx(async (tx) => {
      await tx.delete(run).where(lt(run.startedAt, retention));
      await tx.insert(run).values({
        id: input.runId,
        mode: 'dry',
        startedAt: input.startedAt,
        finishedAt,
        error: input.error,
        seen: input.seen,
        // A dry run writes nothing: these say what the sync would have done.
        created: input.outcomes.create,
        updated: input.outcomes.update,
        kept: input.outcomes.keep + input.outcomes.skip + input.outcomes.wait,
        terminated: input.outcomes.terminate,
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
      for (let i = 0; i < records.length; i += 500) {
        await tx
          .insert(record)
          .values(records.slice(i, i + 500).map((row) => ({ ...row, lastSeenRun: input.runId })))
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
      const payload: RunFinished = {
        runId: input.runId,
        mode: 'dry',
        failed: input.error,
        seen: input.seen,
        created: input.outcomes.create,
        updated: input.outcomes.update,
        terminated: input.outcomes.terminate,
        problems: input.problems.length,
      };
      await ctx.events.emit(RUN_FINISHED_EVENT, payload);
    });
  }

  return {
    async dryRunAsSystem() {
      const settings = await deps.settings();
      const apiKey = await deps.apiKey();
      if (apiKey === undefined || apiKey.trim() === '') return { status: 'no-key' };
      const runId = ids.uuidv7();
      const startedAt = clock();
      const listed = await deps
        .client({ baseUrl: settings.baseUrl, apiKey, authScheme: settings.authScheme })
        .listSubmissions();
      if (listed.status === 'failed') {
        await store({
          runId,
          startedAt,
          settings,
          error: listed.reason,
          seen: 0,
          outcomes: ZERO_OUTCOMES(),
          problems: [],
          summary: {},
          records: [],
        });
        return { status: 'failed', runId, reason: listed.reason };
      }

      const { context, names, problems } = await mappingContext(settings, listed);
      const links = await decisions();
      const all = await readAllServices(deps.services);
      const existing = new Set(all.map((service) => service.id));
      const linkedIds = new Set([...links.values()].map((row) => row.serviceId));
      // Suggestions only among the services no record links to: linking another would be refused (409).
      const services = all
        .filter((service) => !linkedIds.has(service.id))
        .map(({ id, slug, name, stage }) => ({ id, slug, name, stage }));
      const outcomes = ZERO_OUTCOMES();
      const decided: DryRunSummary['decisions'] = { linked: 0, new: 0, ignored: 0, open: 0 };
      const statuses = new Map<string, number>();
      const categories = new Map<number, { name: string; records: number }>();
      const institutes = new Map<string, number>();
      const centers = new Map<string, { shortName: string | null; records: number }>();
      const matches: Record<MatchClass, number> = { exact: 0, close: 0, none: 0 };
      let withExtras = 0;
      const matchRows: MatchRow[] = [];

      for (const bad of listed.invalid)
        problems.push({
          srpId: bad.id,
          serviceName: bad.name,
          kind: 'invalid-record',
          detail: bad.problems.join('; ').slice(0, 2000),
          action: actionOf('invalid-record', undefined),
        });

      for (const item of listed.records) {
        bump(statuses, item.status);
        for (const category of item.service_categories) {
          const seen = categories.get(category.id) ?? { name: category.name, records: 0 };
          seen.records += 1;
          categories.set(category.id, seen);
        }
        if (item.host_institute !== null) bump(institutes, item.host_institute);
        if (item.service_center !== null) {
          const seen = centers.get(item.service_center.id) ?? {
            shortName: item.service_center.short_name,
            records: 0,
          };
          seen.records += 1;
          centers.set(item.service_center.id, seen);
        }

        const linkOf = links.get(item.id);
        decided[linkOf?.decision ?? 'open'] += 1;
        const line = (
          kind: ProblemLine['kind'],
          detail: string,
          outcome: Outcome | undefined = decision.outcome,
        ) =>
          problems.push({
            srpId: item.id,
            serviceName: item.service_name,
            kind,
            detail,
            action: actionOf(kind, outcome),
          });
        // An ignored record: nothing, and nothing to report.
        if (linkOf?.decision === 'ignored') {
          outcomes.skip += 1;
          continue;
        }
        // A link to a service that no longer exists: nothing until it is decided again.
        if (linkOf?.decision === 'linked' && !existing.has(linkOf.serviceId!)) {
          line('link-broken', `service ${linkOf.serviceId}`, 'skip');
          outcomes.skip += 1;
          continue;
        }
        // `new`: the admin decided the sync creates it, so it does not wait for `autoCreate`.
        const decision = decide(
          statusAction(settings.statusActions, item.status),
          linkOf?.decision === 'linked',
          linkOf?.decision === 'new' || settings.autoCreate,
        );
        if (decision.problem)
          line(decision.problem, decision.problem === 'unknown-status' ? `"${item.status}"` : '');

        let outcome = decision.outcome;
        // The mapping matters only for a record the sync writes now or after the matching.
        if (
          outcome === 'create' ||
          outcome === 'wait' ||
          outcome === 'update' ||
          outcome === 'terminate'
        ) {
          const mapped = mapRecord(item, context);
          for (const found of mapped.problems) line(found.kind, found.detail);
          if (mapped.extraSets.length > 0) withExtras += 1;
          // A service needs a name and a provider: without either it is not created.
          if (
            outcome === 'create' &&
            (mapped.provider === undefined || mapped.fields.name === undefined)
          )
            outcome = 'skip';
        }
        outcomes[outcome] += 1;

        if (
          linkOf === undefined &&
          (decision.outcome === 'wait' || decision.outcome === 'create')
        ) {
          const suggestions = suggest(item.service_name, services);
          const match = classify(suggestions[0]?.score);
          matches[match] += 1;
          matchRows.push({
            srpId: item.id,
            name: item.service_name,
            match,
            suggestions: suggestions.map(({ candidate, score }) => ({
              ...candidate,
              score: Math.round(score * 100) / 100,
            })),
          });
        }
      }

      const instituteMap = new Map(
        settings.institutes.map((row) => [row.label, row.organisationId]),
      );
      const centerMap = new Map(
        settings.serviceCenters.map((row) => [row.serviceCenterId, row.organisationId]),
      );
      const setMap = new Map(settings.categorySets.map((row) => [row.categoryId, row.kpiSet]));
      const nameOf = (id: string | undefined, valid: ReadonlyMap<string, string>, key: string) =>
        id !== undefined && valid.has(key) ? (names.get(id) ?? id) : null;
      const summary: DryRunSummary = {
        count: listed.count,
        pages: listed.pages,
        invalid: listed.invalid.length,
        outcomes,
        decisions: decided,
        statuses: [...statuses]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([status, records]) => ({
            status,
            records,
            action: statusAction(settings.statusActions, status) ?? null,
          })),
        matches,
        withExtras,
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
      const seen = listed.records.length + listed.invalid.length;
      await store({
        runId,
        startedAt,
        settings,
        error: null,
        seen,
        outcomes,
        problems,
        summary,
        records: listed.records.map((item) => ({
          srpId: item.id,
          serviceName: item.service_name,
          status: item.status,
          srpUpdatedAt: new Date(item.updated_at),
        })),
      });
      return { status: 'ok', runId, seen, summary, matchRows, problems };
    },
  };
}
