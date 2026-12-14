// The sync (plan §8, spec §3 and §5): reads every page of the SRP and writes each record into Scorpion through the public
// services of registry.services and kpi.framework, as the account `srp-sync` (ADR-0052 decision 5; Admin, decision D2).
//
// Each record is handled on its own, in one `ctx.db.tx()`: the service's fields, its KPI set and extras, the Markdown
// description, the EDAM terms, the extras the sync added (D6) and the record's change marks commit or roll back together, with
// the events of the services in the same transaction. One record that fails is reported (`write-failed`) and the run goes on.
// A record whose SRP `updated_at` and mapped values (the hash) are what the sync last wrote is skipped: nothing is written and
// nothing is emitted. Its problems are still reported, so a run's report lists everything that is still wrong.
//
// Two steps run after a record's transaction, because registry.services reads the service outside the caller's transaction
// and would not see one created in it: the publication of a created service, and the logo. The logo is fetched only when
// `logo_url` differs from the one stored last, over https only and never from a private address (`fetchPublicFile`), and
// stored through registry.services' `setIcon` (core.blob re-encodes a raster and sanitises an SVG). A failure keeps the icon,
// is reported, and is tried again at the next run.
//
// The SRP id of a record goes on its service as the identifier of the scheme `denbi` (ADR-0061, plan §5 of
// docs/osiris-publications-plan.md): set for `update` (and a created service), removed for `terminate`, kept for `hold` and
// `report`. It is written after the record's write, whatever that did, also for a record whose data did not change, so the
// first run after the upgrade sets it on every linked, approved service; a service that holds it already is not written.
//
// The sync never deletes a service: `terminate` sets a stage. It never reads or writes another module's tables.
import { createHash } from 'node:crypto';
import { Conflict, DomainError, type UserActor } from '@scorpion/contracts';
import type {
  PublicFetchResult,
  SrpClient,
  SrpFailure,
  SrpSubmission,
} from '@scorpion/integrations';
import { ids, type DbTx, type ModuleContext } from '@scorpion/kernel';
import { MAX_EXTRAS, type KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import type { OrganisationsPublic } from '@scorpion/registry-organisations/public';
import { PROVIDER_ROLE, type ServicesPublic } from '@scorpion/registry-services/public';
import { and, eq, isNull } from 'drizzle-orm';
import { description, edamTerm, link, record, syncExtra } from '../db/schema.ts';
import type { SrpSettings } from '../settings-schema.ts';
import type { AccountService } from './account.ts';
import type { KpiNoticeSender } from './notice.ts';
import { readAllServices } from './catalogue.ts';
import { extraIndicators } from './category.ts';
import { setIdsBySlug } from './kpi-sets.ts';
import { linkedServiceOf, type EdamKind, type LinkDecision } from './decisions.ts';
import type { ClientConfig } from './dry-run.ts';
import { mapRecord, type MappedRecord } from './mapping.ts';
import { AUDIT_DECIDED, AUDIT_SUBJECT } from './matching.ts';
import { actionOf, type ProblemKind, type ProblemLine } from './problems.ts';
import {
  mappingContext,
  seenOf,
  seenValues,
  storeRun,
  upsertRecords,
  type SeenValues,
} from './run-store.ts';
import { freeSlug, slugOf } from './slug.ts';
import { applyStep, heldIds, identifierStep, SRP_ID_SCHEME, type HeldIds } from './identifier.ts';
import { decide, statusAction, type Outcome } from './status.ts';

/** The role of a consortium on a service (registry.services' shipped field `consortia`). */
const CONSORTIUM_ROLE = 'consortium';

/** Why a sync stopped before it wrote anything: the adapter's reason, or a problem of the sync's account. */
export type SyncFailure = 'no-account' | 'account-inactive' | 'account-without-admin' | SrpFailure;

export type SyncReport =
  | { status: 'no-key' }
  | { status: 'failed'; runId: string; reason: SyncFailure }
  | {
      status: 'ok';
      runId: string;
      seen: number;
      created: number;
      updated: number;
      terminated: number;
      kept: number;
      /** The SRP ids this run set on a service (a move counts once) and removed from one. */
      identifiers: { set: number; removed: number };
      problems: ProblemLine[];
    };

export interface SyncSummary extends SeenValues {
  count: number;
  pages: number;
  invalid: number;
  /** Records skipped because nothing changed since the sync last wrote them. */
  unchanged: number;
  /** Records that wait for the matching. */
  waiting: number;
  /** Records the sync could not write. */
  failed: number;
  /** SRP ids set on a service (a move counts once) and removed from one. */
  identifiersSet: number;
  identifiersRemoved: number;
}

type SyncServices = Pick<
  ServicesPublic,
  | 'listProviderIdsAsSystem'
  | 'listByOrganisationAsSystem'
  | 'findLicencesAsSystem'
  | 'findBySlugAsSystem'
  | 'get'
  | 'create'
  | 'update'
  | 'setIcon'
  | 'setPublication'
  | 'setIdentifier'
  | 'listIdentifiersAsSystem'
>;

export interface SyncDeps {
  settings: () => Promise<SrpSettings>;
  apiKey: () => Promise<string | undefined>;
  client: (config: ClientConfig) => SrpClient;
  services: SyncServices;
  organisations: Pick<OrganisationsPublic, 'findByIdsAsSystem'>;
  kpis: {
    sets: Pick<KpiFrameworkPublic['sets'], 'list' | 'get'>;
    serviceKpis: Pick<KpiFrameworkPublic['serviceKpis'], 'get' | 'set'>;
  };
  account: Pick<AccountService, 'stateAsSystem'>;
  /** The notice to the provider's members when a record's KPI set or extras change (plan §9 item 3). */
  notice: KpiNoticeSender;
  /** Fetches a logo (https only, public addresses only, capped). */
  fetchLogo: (url: string, signal?: AbortSignal) => Promise<PublicFetchResult>;
  clock?: () => Date;
}

export interface SyncService {
  /**
   * Reads the SRP and writes every record that changed, as the account `srp-sync`; stores a run of mode `sync` with its
   * report and emits `denbi.srp.run.finished`. Without a stored key it does nothing at all (`no-key`: no request, no row).
   * **A trusted method**: it checks no permission itself and no route calls it; the services it writes through check the
   * account's. Its callers are the job `denbi.srp.sync` and the command `srp-sync` (an operator with a shell).
   */
  syncAsSystem(options?: { signal?: AbortSignal }): Promise<SyncReport>;
}

/** A KPI set as the sync reads it: its id and its indicators. */
interface SetInfo {
  id: string;
  name: string;
  indicators: string[];
}

/** What a record's categories give: the set, its indicators and the extras of the other categories. */
interface KpiPlan {
  setId: string;
  setName: string;
  setIndicators: string[];
  categoryExtras: string[];
}

interface EdamRow {
  kind: EdamKind;
  uri: string;
  accession: string | null;
  label: string | null;
}

type Result = 'created' | 'updated' | 'terminated' | 'kept' | 'failed';

/** `true` when two lists hold the same ids, in any order. */
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

const edamOf = (item: SrpSubmission): EdamRow[] => {
  const rows = new Map<string, EdamRow>();
  const add = (kind: EdamKind, terms: SrpSubmission['edam_topics']) => {
    for (const term of terms)
      rows.set(`${kind} ${term.uri}`, {
        kind,
        uri: term.uri,
        accession: term.accession,
        label: term.label,
      });
  };
  add('topic', item.edam_topics);
  add('operation', item.edam_operations);
  return [...rows.values()].sort((a, b) =>
    `${a.kind} ${a.uri}`.localeCompare(`${b.kind} ${b.uri}`),
  );
};

/** What a domain error says, for the report: its text and the paths it names. Never a value it was given. */
function reasonOf(error: unknown): string {
  if (error instanceof DomainError) {
    const paths = (error.errors ?? []).map((entry) => `${entry.path}: ${entry.message}`);
    return [error.message, ...paths].join(' ').slice(0, 1000);
  }
  return 'an unexpected error (see the server log)';
}

export function createSyncService(
  ctx: Pick<ModuleContext, 'db' | 'events' | 'audit' | 'log'>,
  deps: SyncDeps,
): SyncService {
  const clock = deps.clock ?? (() => new Date());

  /** Every KPI set by slug (without case), read as the account; the sets of the mapping with their indicators. */
  async function kpiCatalogue(actor: UserActor, settings: SrpSettings) {
    const bySlug = await setIdsBySlug(deps.kpis.sets, actor);
    const sets = new Map<string, SetInfo>();
    const categorySets: SrpSettings['categorySets'] = [];
    const problems: ProblemLine[] = [];
    for (const row of settings.categorySets) {
      const id = bySlug.get(row.kpiSet.toLowerCase());
      if (id === undefined) {
        problems.push({
          srpId: null,
          serviceName: null,
          kind: 'mapping-invalid',
          detail: `category ${row.categoryId} → KPI set "${row.kpiSet}": no such KPI set`,
          action: actionOf('mapping-invalid', undefined),
        });
        continue;
      }
      categorySets.push(row);
      if (!sets.has(row.kpiSet)) {
        const view = await deps.kpis.sets.get(actor, id);
        sets.set(row.kpiSet, {
          id,
          name: view.name,
          indicators: view.indicators.map((row) => row.indicatorId),
        });
      }
    }
    return { sets, categorySets, problems };
  }

  /** The record's KPI set and category extras, `undefined` without a mapped category, or the count past `MAX_EXTRAS`. */
  function kpiPlan(
    mapped: MappedRecord,
    sets: ReadonlyMap<string, SetInfo>,
  ): KpiPlan | undefined | { tooMany: number } {
    if (mapped.kpiSet === undefined) return undefined;
    const primary = sets.get(mapped.kpiSet)!;
    const categoryExtras = extraIndicators(
      primary.indicators,
      mapped.extraSets.map((slug) => sets.get(slug)!.indicators),
    );
    if (categoryExtras.length > MAX_EXTRAS) return { tooMany: categoryExtras.length };
    return {
      setId: primary.id,
      setName: primary.name,
      setIndicators: primary.indicators,
      categoryExtras,
    };
  }

  /** The contact point to send: both parts or neither; `undefined` to leave it as it is (with the reason). */
  function contactOf(
    mapped: MappedRecord,
  ): { email: string | null; type: string | null } | undefined | { refused: string } {
    const { contactEmail, contactType } = mapped.fields;
    if (contactEmail === undefined) return undefined; // refused by the mapping, already reported
    if (contactEmail === null) return { email: null, type: null };
    if (contactType === null)
      return { refused: 'contactEmail: no contact type is set (setting "Contact type")' };
    return { email: contactEmail, type: contactType };
  }

  return {
    async syncAsSystem(options = {}) {
      const settings = await deps.settings();
      const apiKey = await deps.apiKey();
      if (apiKey === undefined || apiKey.trim() === '') return { status: 'no-key' };
      const runId = ids.uuidv7();
      const startedAt = clock();
      const failed = async (reason: SyncFailure): Promise<SyncReport> => {
        await storeRun(ctx, {
          runId,
          mode: 'sync',
          startedAt,
          finishedAt: clock(),
          retentionDays: settings.runRetentionDays,
          error: reason,
          seen: 0,
          created: 0,
          updated: 0,
          kept: 0,
          terminated: 0,
          problems: [],
          summary: {},
        });
        return { status: 'failed', runId, reason };
      };

      // The account first: without one that may write, nothing is read and nothing is written.
      const account = await deps.account.stateAsSystem();
      if (account === undefined) return failed('no-account');
      if (account.state === 'found-inactive') return failed('account-inactive');
      if (account.state === 'found-without-admin') return failed('account-without-admin');
      const actor: UserActor = {
        kind: 'user',
        userId: account.userId,
        username: account.username,
        roles: [],
        via: 'session',
      };

      const listed = await deps
        .client({ baseUrl: settings.baseUrl, apiKey, authScheme: settings.authScheme })
        .listSubmissions(options.signal ? { signal: options.signal } : {});
      if (listed.status === 'failed') return failed(listed.reason);

      // The records first, so a link of a created service has its record (a foreign key of the module's own tables).
      await ctx.db.tx((tx) => upsertRecords(tx, listed.records.map(seenOf), runId));

      const catalogue = await kpiCatalogue(actor, settings);
      const { context, names, problems } = await mappingContext(
        deps,
        settings,
        listed.records,
        catalogue.categorySets,
      );
      problems.push(...catalogue.problems);
      const links = new Map(
        (await ctx.db.select().from(link)).map((row) => [
          row.srpId,
          { decision: row.decision as LinkDecision, serviceId: row.serviceId },
        ]),
      );
      const marks = new Map(
        (
          await ctx.db
            .select({
              srpId: record.srpId,
              hash: record.syncedHash,
              updatedAt: record.syncedSrpUpdatedAt,
              logoUrl: record.syncedLogoUrl,
            })
            .from(record)
        ).map((row) => [row.srpId, row]),
      );
      const existing = new Set((await readAllServices(deps.services)).map((s) => s.id));
      const held = heldIds(await deps.services.listIdentifiersAsSystem(SRP_ID_SCHEME));

      const counts: Record<Result, number> = {
        created: 0,
        updated: 0,
        terminated: 0,
        kept: 0,
        failed: 0,
      };
      const summary: SyncSummary = {
        count: listed.count,
        pages: listed.pages,
        invalid: listed.invalid.length,
        unchanged: 0,
        waiting: 0,
        failed: 0,
        identifiersSet: 0,
        identifiersRemoved: 0,
        // What the admin page lists without a mapping (sprint 4), as the dry run stores it.
        ...seenValues(listed.records, settings, context, names),
      };

      for (const bad of listed.invalid)
        problems.push({
          srpId: bad.id,
          serviceName: bad.name,
          kind: 'invalid-record',
          detail: bad.problems.join('; ').slice(0, 2000),
          action: actionOf('invalid-record', undefined),
        });

      // The SRP may list one submission twice when it changes between two pages: the last one counts.
      const records = [...new Map(listed.records.map((item) => [item.id, item])).values()];
      for (const item of records) {
        if (options.signal?.aborted) break;
        const linkOf = links.get(item.id);
        const lines: ProblemLine[] = [];
        const line = (
          kind: ProblemKind,
          detail: string,
          outcome: Outcome | undefined,
          action = actionOf(kind, outcome),
        ) => lines.push({ srpId: item.id, serviceName: item.service_name, kind, detail, action });
        // What the record's SRP id needs: its outcome and its service, known once decided (a created service once created).
        let target: { outcome: Outcome; serviceId: string | null } | undefined;
        const result = await (async (): Promise<Result | 'unchanged' | 'waiting'> => {
          if (linkOf?.decision === 'ignored') return 'kept';
          const serviceId = linkedServiceOf(linkOf);
          if (serviceId !== null && !existing.has(serviceId)) {
            line('link-broken', `service ${serviceId}`, 'skip');
            return 'kept';
          }
          const decision = decide(
            statusAction(settings.statusActions, item.status),
            serviceId !== null,
            linkOf?.decision === 'new' || settings.autoCreate,
          );
          target = { outcome: decision.outcome, serviceId };
          if (decision.problem)
            line(
              decision.problem,
              decision.problem === 'unknown-status' ? `"${item.status}"` : '',
              decision.outcome,
            );
          if (decision.outcome === 'wait') return 'waiting';
          if (decision.outcome !== 'create' && decision.outcome !== 'update') {
            if (decision.outcome !== 'terminate') return 'kept';
            return terminate(item, serviceId!, settings, actor, marks.get(item.id), line);
          }

          const mapped = mapRecord(item, context);
          for (const found of mapped.problems) line(found.kind, found.detail, decision.outcome);
          const plan = kpiPlan(mapped, catalogue.sets);
          if (plan !== undefined && 'tooMany' in plan)
            line(
              'too-many-extras',
              `${plan.tooMany} extras; at most ${MAX_EXTRAS}`,
              decision.outcome,
            );
          const kpis = plan !== undefined && 'tooMany' in plan ? undefined : plan;
          const contact = contactOf(mapped);
          if (contact !== undefined && 'refused' in contact)
            line('field-rejected', contact.refused, decision.outcome);
          const edam = edamOf(item);
          const hash = createHash('sha256')
            .update(
              JSON.stringify({
                outcome: decision.outcome,
                serviceId,
                fields: mapped.fields,
                provider: mapped.provider ?? null,
                consortia: mapped.consortia,
                center: item.service_center?.id ?? null,
                kpis: kpis ?? null,
                markdown: mapped.markdown,
                edam,
              }),
            )
            .digest('hex');
          const mark = marks.get(item.id);
          const logoSettled = item.logo_url === null || mark?.logoUrl === item.logo_url;
          if (
            serviceId !== null &&
            mark?.hash === hash &&
            mark.updatedAt?.getTime() === new Date(item.updated_at).getTime() &&
            logoSettled
          )
            return 'unchanged';

          const write = { item, mapped, kpis, contact, edam, hash, actor, settings, line };
          let done: { result: Result; serviceId: string };
          if (serviceId === null) {
            // A service needs a name and a provider: without either it is not created (both are reported by the mapping).
            if (mapped.fields.name === undefined || mapped.provider === undefined) return 'kept';
            if (settings.newServiceStage === '') {
              line(
                'write-failed',
                'not created: no stage for new services is set (setting "Stage of a new service")',
                decision.outcome,
              );
              return 'failed';
            }
            const created = await attempt(() => create(write), line, decision.outcome);
            if (created === undefined) return 'failed';
            target.serviceId = created;
            done = { result: 'created', serviceId: created };
            if (settings.newServicePublic) {
              try {
                await deps.services.setPublication(actor, created, { public: true });
              } catch (error) {
                line(
                  'write-failed',
                  `not published: ${reasonOf(error)}`,
                  decision.outcome,
                  'created, left private',
                );
              }
            }
          } else {
            const changed = await attempt(() => update(write, serviceId), line, decision.outcome);
            if (changed === undefined) return 'failed';
            done = { result: changed ? 'updated' : 'kept', serviceId };
          }
          if (item.logo_url !== null && mark?.logoUrl !== item.logo_url) {
            const stored = await logo(item, done.serviceId, actor, options.signal, line);
            if (stored && done.result === 'kept') done.result = 'updated';
          }
          return done.result;
        })();
        if (target !== undefined) {
          const written = await identifier(item.id, target, actor, held, line);
          if (written === 'set') summary.identifiersSet += 1;
          if (written === 'removed') summary.identifiersRemoved += 1;
        }
        problems.push(...lines);
        if (result === 'unchanged') {
          summary.unchanged += 1;
          counts.kept += 1;
        } else if (result === 'waiting') {
          summary.waiting += 1;
          counts.kept += 1;
        } else counts[result] += 1;
      }
      summary.failed = counts.failed;

      const seen = listed.records.length + listed.invalid.length;
      await storeRun(ctx, {
        runId,
        mode: 'sync',
        startedAt,
        finishedAt: clock(),
        retentionDays: settings.runRetentionDays,
        error: null,
        seen,
        created: counts.created,
        updated: counts.updated,
        terminated: counts.terminated,
        // A record that failed changed nothing: it counts as kept, and its line says why.
        kept: counts.kept + counts.failed,
        problems,
        summary,
      });
      return {
        status: 'ok',
        runId,
        seen,
        created: counts.created,
        updated: counts.updated,
        terminated: counts.terminated,
        kept: counts.kept + counts.failed,
        identifiers: { set: summary.identifiersSet, removed: summary.identifiersRemoved },
        problems,
      };
    },
  };

  /**
   * Sets, moves or removes the record's SRP id on its service, in one transaction (a move is the removal from the old holder
   * and the set on the new one); `held` follows what was written. A refusal (an id that is not a UUID, a service gone meanwhile)
   * is reported and the run goes on.
   */
  async function identifier(
    srpId: string,
    target: { outcome: Outcome; serviceId: string | null },
    actor: UserActor,
    held: HeldIds,
    line: (kind: ProblemKind, detail: string, outcome: Outcome | undefined) => void,
  ): Promise<'set' | 'removed' | undefined> {
    const step = identifierStep(srpId, target.outcome, target.serviceId, held);
    if (step.kind === 'none') return undefined;
    try {
      await ctx.db.tx(async () => {
        if (step.kind === 'remove') {
          await deps.services.setIdentifier(actor, step.serviceId, SRP_ID_SCHEME, null);
          return;
        }
        if (step.from !== undefined)
          await deps.services.setIdentifier(actor, step.from, SRP_ID_SCHEME, null);
        await deps.services.setIdentifier(actor, step.serviceId, SRP_ID_SCHEME, srpId);
      });
    } catch (error) {
      if (!(error instanceof DomainError))
        ctx.log.error({ err: error }, 'denbi.srp: the SRP id of a record could not be written');
      line('identifier-failed', reasonOf(error), target.outcome);
      return undefined;
    }
    applyStep(held, srpId, step);
    return step.kind === 'remove' ? 'removed' : 'set';
  }

  /** Runs one record's write; a failure is reported and gives `undefined`, so the run goes on. */
  async function attempt<T>(
    fn: () => Promise<T>,
    line: (kind: ProblemKind, detail: string, outcome: Outcome | undefined) => void,
    outcome: Outcome,
  ): Promise<T | undefined> {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof DomainError))
        ctx.log.error({ err: error }, 'denbi.srp: a record of the sync failed');
      line('write-failed', reasonOf(error), outcome);
      return undefined;
    }
  }

  interface Write {
    item: SrpSubmission;
    mapped: MappedRecord;
    kpis: KpiPlan | undefined;
    contact: { email: string | null; type: string | null } | undefined | { refused: string };
    edam: EdamRow[];
    hash: string;
    actor: UserActor;
    settings: SrpSettings;
    line: (kind: ProblemKind, detail: string, outcome: Outcome | undefined) => void;
  }

  /** The record's change marks, the description and the EDAM terms of the service, in the record's transaction. */
  async function writeOwn(tx: DbTx, w: Write, serviceId: string): Promise<boolean> {
    let changed = false;
    const [had] = await tx.select().from(description).where(eq(description.serviceId, serviceId));
    if (w.mapped.markdown === null) {
      if (had) {
        await tx.delete(description).where(eq(description.serviceId, serviceId));
        changed = true;
      }
    } else if (had?.markdown !== w.mapped.markdown) {
      await tx
        .insert(description)
        .values({ serviceId, markdown: w.mapped.markdown })
        .onConflictDoUpdate({
          target: description.serviceId,
          set: { markdown: w.mapped.markdown, updatedAt: new Date() },
        });
      changed = true;
    }
    const terms = await tx
      .select({
        kind: edamTerm.kind,
        uri: edamTerm.uri,
        accession: edamTerm.accession,
        label: edamTerm.label,
      })
      .from(edamTerm)
      .where(eq(edamTerm.serviceId, serviceId));
    const key = (rows: readonly EdamRow[]) =>
      JSON.stringify(
        [...rows].sort((a, b) => `${a.kind} ${a.uri}`.localeCompare(`${b.kind} ${b.uri}`)),
      );
    if (key(terms as EdamRow[]) !== key(w.edam)) {
      // By the service, nothing wider.
      await tx.delete(edamTerm).where(eq(edamTerm.serviceId, serviceId));
      if (w.edam.length > 0)
        await tx.insert(edamTerm).values(w.edam.map((term) => ({ serviceId, ...term })));
      changed = true;
    }
    await tx
      .update(record)
      .set({ syncedHash: w.hash, syncedSrpUpdatedAt: new Date(w.item.updated_at) })
      .where(eq(record.srpId, w.item.id));
    return changed;
  }

  /** Replaces the extras the sync added to a service (D6), by the service; `true` when they changed. */
  async function storeAdded(tx: DbTx, serviceId: string, added: readonly string[]) {
    const had = (
      await tx
        .select({ id: syncExtra.indicatorId })
        .from(syncExtra)
        .where(eq(syncExtra.serviceId, serviceId))
    ).map((row) => row.id);
    if (sameIds(had, added)) return;
    await tx.delete(syncExtra).where(eq(syncExtra.serviceId, serviceId));
    if (added.length > 0)
      await tx.insert(syncExtra).values(added.map((indicatorId) => ({ serviceId, indicatorId })));
  }

  /** Creates the service with its KPI set, stores the link (`new`) and the module's rows; returns the new service's id. */
  async function create(w: Write): Promise<string> {
    const { mapped, item, settings, actor } = w;
    const slug = await freeSlug(
      slugOf(mapped.fields.name!),
      async (candidate) => (await deps.services.findBySlugAsSystem(candidate)) !== undefined,
    );
    if (slug === undefined) throw new Conflict('No free slug was found for this name.');
    const input: Record<string, unknown> = {
      slug,
      name: mapped.fields.name,
      stage: settings.newServiceStage,
      provider: mapped.provider,
    };
    if (mapped.consortia.length > 0) input.consortia = mapped.consortia;
    for (const key of ['description', 'url', 'license'] as const) {
      const value = mapped.fields[key];
      if (value !== undefined && value !== null) input[key] = value;
    }
    if (mapped.fields.sameAs.length > 0) input.sameAs = mapped.fields.sameAs;
    if (w.contact !== undefined && !('refused' in w.contact) && w.contact.email !== null)
      input.contact = w.contact;
    // The KPI set goes with the create (kpi.framework's field of the create wizard), in the same transaction: its own
    // `serviceKpis.set` checks the service outside this transaction and would not find it yet.
    if (w.kpis) input.kpiSet = { setId: w.kpis.setId, extras: w.kpis.categoryExtras };

    return ctx.db.tx(async (tx) => {
      const [current] = await tx.select().from(link).where(eq(link.srpId, item.id)).for('update');
      if (current !== undefined && (current.decision !== 'new' || current.serviceId !== null))
        throw new Conflict('The record was decided or created meanwhile.');
      const view = await deps.services.create(actor, input);
      const decidedAt = clock();
      // Only into an open record or a `new` one without a service: a run at the same time that got there first makes this
      // one fail, and the service it created rolls back with it.
      const stored =
        current === undefined
          ? await tx
              .insert(link)
              .values({
                srpId: item.id,
                decision: 'new',
                serviceId: view.id,
                decidedBy: actor.userId,
                decidedAt,
              })
              .onConflictDoNothing()
              .returning({ srpId: link.srpId })
          : await tx
              .update(link)
              .set({ serviceId: view.id, decidedBy: actor.userId, decidedAt })
              .where(and(eq(link.srpId, item.id), eq(link.decision, 'new'), isNull(link.serviceId)))
              .returning({ srpId: link.srpId });
      if (stored.length === 0) throw new Conflict('The record was decided or created meanwhile.');
      await ctx.audit({
        action: AUDIT_DECIDED,
        outcome: 'ok',
        actor: { kind: 'user', userId: actor.userId },
        subject: { type: AUDIT_SUBJECT, id: item.id },
        payload: {
          decision: 'new',
          serviceId: view.id,
          previous: current ? { decision: current.decision, serviceId: current.serviceId } : null,
        },
      });
      if (w.kpis) await storeAdded(tx, view.id, w.kpis.categoryExtras);
      await writeOwn(tx, w, view.id);
      return view.id;
    });
  }

  /** Writes what differs of a linked service, its KPIs and the module's rows; `true` when anything changed. */
  async function update(w: Write, serviceId: string): Promise<boolean> {
    const { mapped, actor } = w;
    const before = await deps.services.get(actor, serviceId);
    const patch: Record<string, unknown> = {};
    const fields = mapped.fields;
    if (fields.name !== undefined && fields.name !== before.name) patch.name = fields.name;
    for (const key of ['description', 'url', 'license'] as const) {
      const value = fields[key];
      if (value !== undefined && value !== (before[key] ?? null)) patch[key] = value;
    }
    if (!sameList(fields.sameAs, before.sameAs)) patch.sameAs = fields.sameAs;
    if (
      w.contact !== undefined &&
      !('refused' in w.contact) &&
      (w.contact.email !== (before.contactEmail ?? null) ||
        w.contact.type !== (before.contactType ?? null))
    )
      patch.contact = w.contact;
    const idsOf = (role: string) =>
      before.organisations.filter((org) => org.role === role).map((org) => org.id);
    // An unmapped label keeps the provider (reported by the mapping).
    if (mapped.provider !== undefined && !sameIds(idsOf(PROVIDER_ROLE), [mapped.provider]))
      patch.provider = mapped.provider;
    // An unknown service center keeps the consortia (reported); no center in the SRP means none.
    const center = w.item.service_center;
    const centerKnown = center === null || mapped.consortia.length > 0;
    if (centerKnown && !sameIds(idsOf(CONSORTIUM_ROLE), mapped.consortia))
      patch.consortia = mapped.consortia;

    const kpis = w.kpis ? await kpiChange(w, serviceId, w.kpis) : undefined;

    return ctx.db.tx(async (tx) => {
      let changed = false;
      // The mapping checked every field with registry.services' own parsers and left out what they refuse (spec §6:
      // that field kept, the others written); what `update` still refuses fails the record and is reported.
      if (Object.keys(patch).length > 0) {
        await deps.services.update(actor, serviceId, patch);
        changed = true;
      }
      if (kpis) {
        if (kpis.write) {
          // The notice to the provider's members, in the record's transaction: a KPI write that fails takes it back with the
          // record, and a run that writes no KPIs sends none.
          await deps.notice.notify(tx, {
            serviceId,
            serviceName: fields.name ?? before.name,
            providerId: mapped.provider ?? idsOf(PROVIDER_ROLE)[0],
            kpiSet: w.kpis!.setName,
            previousSet: kpis.previous?.name ?? null,
            setChanged: kpis.previous?.id !== kpis.write.setId,
            extras: kpis.write.extras.length,
            actorId: actor.userId,
          });
          await deps.kpis.serviceKpis.set(actor, serviceId, kpis.write);
          changed = true;
        }
        await storeAdded(tx, serviceId, kpis.added);
      }
      if (await writeOwn(tx, w, serviceId)) changed = true;
      return changed;
    });
  }

  /**
   * The KPI write D6 asks for: the set of the first category, and as extras the service's current extras minus those the sync
   * added last time, plus today's category extras. `write` only when the set or the extras differ; `added` is what the sync
   * stores as its own (the category extras the provider did not have already).
   */
  async function kpiChange(w: Write, serviceId: string, plan: KpiPlan) {
    const current = await deps.kpis.serviceKpis.get(w.actor, serviceId);
    const lastAdded = new Set(
      (
        await ctx.db
          .select({ id: syncExtra.indicatorId })
          .from(syncExtra)
          .where(eq(syncExtra.serviceId, serviceId))
      ).map((row) => row.id),
    );
    const currentExtras = current.extras.map((row) => row.indicatorId);
    const own = currentExtras.filter((id) => !lastAdded.has(id));
    const inSet = new Set(plan.setIndicators);
    const wanted = [...new Set([...own, ...plan.categoryExtras])]
      .filter((id) => !inSet.has(id))
      .sort();
    const added = plan.categoryExtras.filter((id) => !own.includes(id));
    if (wanted.length > MAX_EXTRAS) {
      w.line('too-many-extras', `${wanted.length} extras; at most ${MAX_EXTRAS}`, 'update');
      return undefined;
    }
    const same = current.set?.id === plan.setId && sameIds(wanted, currentExtras);
    return {
      write: same ? undefined : { setId: plan.setId, extras: wanted },
      added,
      previous: current.set,
    };
  }

  /** `terminate`: the stage of the settings, nothing else, nothing deleted. */
  async function terminate(
    item: SrpSubmission,
    serviceId: string,
    settings: SrpSettings,
    actor: UserActor,
    mark: { hash: string | null; updatedAt: Date | null } | undefined,
    line: (kind: ProblemKind, detail: string, outcome: Outcome | undefined) => void,
  ): Promise<Result | 'unchanged'> {
    const hash = createHash('sha256')
      .update(JSON.stringify({ outcome: 'terminate', serviceId, stage: settings.terminatedStage }))
      .digest('hex');
    if (mark?.hash === hash && mark.updatedAt?.getTime() === new Date(item.updated_at).getTime())
      return 'unchanged';
    const done = await attempt(
      async () => {
        const before = await deps.services.get(actor, serviceId);
        return ctx.db.tx(async (tx) => {
          const changed = before.stage !== settings.terminatedStage;
          if (changed)
            await deps.services.update(actor, serviceId, { stage: settings.terminatedStage });
          await tx
            .update(record)
            .set({ syncedHash: hash, syncedSrpUpdatedAt: new Date(item.updated_at) })
            .where(eq(record.srpId, item.id));
          return changed;
        });
      },
      line,
      'terminate',
    );
    if (done === undefined) return 'failed';
    return done ? 'terminated' : 'kept';
  }

  /** Fetches and stores the logo after the record's transaction; `true` when the icon was stored. */
  async function logo(
    item: SrpSubmission,
    serviceId: string,
    actor: UserActor,
    signal: AbortSignal | undefined,
    line: (kind: ProblemKind, detail: string, outcome: Outcome | undefined) => void,
  ): Promise<boolean> {
    const url = item.logo_url!;
    const fetched = await deps.fetchLogo(url, signal);
    if (fetched.status === 'failed') {
      line('logo-failed', `the logo could not be fetched: ${fetched.reason}`, 'update');
      return false;
    }
    try {
      await deps.services.setIcon(actor, serviceId, fetched.bytes);
    } catch (error) {
      line('logo-failed', `the logo was refused: ${reasonOf(error)}`, 'update');
      return false;
    }
    await ctx.db.update(record).set({ syncedLogoUrl: url }).where(eq(record.srpId, item.id));
    return true;
  }
}

/** Two lists with the same entries in the same order. */
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);
