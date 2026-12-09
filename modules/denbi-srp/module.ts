import type { AuthzService } from '@scorpion/core-authz/public';
import { MAX_UPLOAD_BYTES, type BlobService } from '@scorpion/core-blob/public';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import {
  createSrpClient,
  createStubSrpClient,
  fetchPublicFile,
  type PublicFetchResult,
  type SrpClient,
} from '@scorpion/integrations';
import { defineModule, type JobResult } from '@scorpion/kernel';
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import type { OrganisationsPublic } from '@scorpion/registry-organisations/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { createAccountService, type AccountService } from './service/account.ts';
import {
  createAccountCommand,
  createDryRunCommand,
  createSyncCommand,
} from './service/commands.ts';
import { createSrpService, type ClientConfig, type SrpService } from './service/dry-run.ts';
import { createSyncService, type SyncService } from './service/sync.ts';
import { syncJobResult, SYNC_JOB } from './service/job.ts';
import { createMatchingService, type MatchingService } from './service/matching.ts';
import { registerRoutes } from './routes.ts';
import { SRP_NAV, SRP_ROUTES } from './ui/routes.ts';
export type { SrpService } from './service/dry-run.ts';
export type { MatchingService } from './service/matching.ts';
export type { SyncReport, SyncService } from './service/sync.ts';
export { SYNC_JOB } from './service/job.ts';
import { RUN_FINISHED_EVENT, runFinishedSchema } from './service/events.ts';
import { API_KEY_SECRET, PERMISSION_ADMIN } from './service/permissions.ts';
import { settingsSchema, type SrpSettings } from './settings-schema.ts';

export { settingsSchema, type SrpSettings } from './settings-schema.ts';
export type { DryRunReport, DryRunSummary, MatchRow } from './service/dry-run.ts';
export type { AccountResult, AccountState } from './service/account.ts';
export { SYNC_USERNAME } from './service/account.ts';

/** What the module registers as its service. */
export interface SrpModuleService {
  /** The dry run. */
  runs: SrpService;
  /** The sync: the job `denbi.srp.sync` and the command `srp-sync`. */
  sync: SyncService;
  /** The account the sync writes as. */
  account: AccountService;
  /** The matching page's decisions and the reads of the matching page and the run report. */
  matching: MatchingService;
}

/** The module id, which is also the settings key and the start of its secret's name. */
export const MODULE_ID = 'denbi.srp';

// The service types of the dependencies shape `ctx.deps`.
export type SrpDependencies = [
  AuthzService,
  BlobService,
  IdentityService,
  SettingsService,
  ServicesPublic,
  OrganisationsPublic,
  KpiFrameworkPublic,
];

export interface SrpOptions {
  /**
   * The SRP adapter for a configuration. Default: the real one, or the stub (an empty list) under `NODE_ENV=test`, so a test
   * never reaches the network.
   */
  client?: (config: ClientConfig) => SrpClient;
  /** "Now", for the run's times and the retention of old runs. Default: the system clock. */
  clock?: () => Date;
  /**
   * Fetches a logo. Default: `fetchPublicFile` (https only, public addresses only, at most core.blob's upload cap), or a
   * refusal of every address under `NODE_ENV=test`, so a test never reaches the network.
   */
  fetchLogo?: (url: string, signal?: AbortSignal) => Promise<PublicFetchResult>;
  /** For tests: wraps kpi.framework's service KPIs, to make a write fail. */
  serviceKpis?: (real: KpiFrameworkPublic['serviceKpis']) => KpiFrameworkPublic['serviceKpis'];
}

/** Builds the manifest. The default export is the one a profile uses. */
export function createSrpModule(options: SrpOptions = {}) {
  let service: SrpModuleService | undefined;
  const need = (): SrpModuleService => {
    if (service === undefined) throw new Error('denbi.srp: asked before start');
    return service;
  };

  return defineModule<
    SrpModuleService,
    | 'core.authz'
    | 'core.blob'
    | 'core.identity'
    | 'core.settings'
    | 'registry.services'
    | 'registry.organisations'
    | 'kpi.framework',
    never,
    SrpSettings
  >({
    id: MODULE_ID,
    displayName: 'Service Registration Platform sync',
    version: '0.1.0',
    // The default prefix of the id: `denbi_srp_` (ADR-0004).

    permissions: {
      [PERMISSION_ADMIN]: {
        description:
          'See and decide the matching of SRP records to services, edit the mappings and read the run reports (Admin only)',
      },
    },

    // Edited with core.settings.write in the settings form; the SRP's admin key (the secret `denbi.srp.api-key`) with
    // `pnpm scorpion set-secret denbi.srp.api-key`.
    settings: settingsSchema,

    schema: () => import('./db/schema.ts'),
    migrations: new URL('./migrations', import.meta.url),

    events: {
      // One per run, dry or not: ids and counts only. Nothing listens yet.
      emits: { [RUN_FINISHED_EVENT]: runFinishedSchema },
    },

    jobs: [
      {
        // Daily at 03:00 UTC (and once right after the schedule is created). Without the secret denbi.srp.api-key it does
        // nothing: no request, no run row, one log line at info. A run that cannot read the SRP is stored with its reason and
        // fails, so pg-boss tries again (three times, with backoff).
        name: SYNC_JOB,
        schedule: '0 3 * * *',
        retry: { limit: 3, delaySeconds: 300, backoff: true },
        timeoutSeconds: 1800,
        handler: async (job, ctx): Promise<JobResult> =>
          syncJobResult(await need().sync.syncAsSystem({ signal: job.signal }), ctx.log),
      },
    ],

    ui: () => import('./ui/index.ts'),

    contributes: {
      // The matching page and the run report, behind denbi.srp.admin. Entries for registries of core.ui-shell, an optional
      // peer: a profile without it skips them.
      'ui.routes': SRP_ROUTES,
      'ui.nav': SRP_NAV,
    },

    commands: [
      createDryRunCommand(() => need().runs),
      // The account the sync writes as (ADR-0052 decision 5; Admin, decision D2 of the plan).
      createAccountCommand(() => need().account),
      // The sync at once, in this process (the job runs the same method).
      createSyncCommand(() => need().sync),
    ],

    services: (ctx) => {
      const settingsService = ctx.deps['core.settings'];
      const testing = process.env.NODE_ENV === 'test';
      const runs = createSrpService(ctx, {
        settings: () => ctx.settings.get(),
        // Trusted read of the secrets store; the key goes only into the adapter's Authorization header.
        apiKey: () => settingsService.getSecret(API_KEY_SECRET),
        client:
          options.client ??
          (testing ? () => createStubSrpClient() : (config) => createSrpClient(config)),
        services: ctx.deps['registry.services'],
        organisations: ctx.deps['registry.organisations'],
        ...(options.clock ? { clock: options.clock } : {}),
      });
      const account = createAccountService({
        db: ctx.db,
        identity: ctx.deps['core.identity'],
        authz: ctx.deps['core.authz'],
      });
      const matching = createMatchingService(ctx, {
        authz: ctx.deps['core.authz'],
        services: ctx.deps['registry.services'],
        organisations: ctx.deps['registry.organisations'],
        settings: () => ctx.settings.get(),
        ...(options.clock ? { clock: options.clock } : {}),
      });
      const kpis = ctx.deps['kpi.framework'];
      const sync = createSyncService(ctx, {
        settings: () => ctx.settings.get(),
        apiKey: () => settingsService.getSecret(API_KEY_SECRET),
        client:
          options.client ??
          (testing ? () => createStubSrpClient() : (config) => createSrpClient(config)),
        services: ctx.deps['registry.services'],
        organisations: ctx.deps['registry.organisations'],
        kpis: {
          sets: kpis.sets,
          serviceKpis: options.serviceKpis
            ? options.serviceKpis(kpis.serviceKpis)
            : kpis.serviceKpis,
        },
        account,
        fetchLogo:
          options.fetchLogo ??
          (testing
            ? () => Promise.resolve({ status: 'failed', reason: 'network' })
            : (url, signal) =>
                fetchPublicFile(url, {
                  maxBytes: MAX_UPLOAD_BYTES,
                  ...(signal ? { signal } : {}),
                })),
        ...(options.clock ? { clock: options.clock } : {}),
      });
      service = { runs, account, matching, sync };
      return service;
    },

    routes: (r) => {
      registerRoutes(r, r.service<SrpModuleService>().matching);
    },
  });
}

export default createSrpModule();
