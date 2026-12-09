import type { AuthzService } from '@scorpion/core-authz/public';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import { createSrpClient, createStubSrpClient, type SrpClient } from '@scorpion/integrations';
import { defineModule } from '@scorpion/kernel';
import type { OrganisationsPublic } from '@scorpion/registry-organisations/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { createAccountService, type AccountService } from './service/account.ts';
import { createAccountCommand, createDryRunCommand } from './service/commands.ts';
import { createSrpService, type ClientConfig, type SrpService } from './service/dry-run.ts';
import { createMatchingService, type MatchingService } from './service/matching.ts';
import { registerRoutes } from './routes.ts';
import { SRP_NAV, SRP_ROUTES } from './ui/routes.ts';
export type { SrpService } from './service/dry-run.ts';
export type { MatchingService } from './service/matching.ts';
import { RUN_FINISHED_EVENT, runFinishedSchema } from './service/events.ts';
import { API_KEY_SECRET, PERMISSION_ADMIN } from './service/permissions.ts';
import { settingsSchema, type SrpSettings } from './settings-schema.ts';

export { settingsSchema, type SrpSettings } from './settings-schema.ts';
export type { DryRunReport, DryRunSummary, MatchRow } from './service/dry-run.ts';
export type { AccountResult, AccountState } from './service/account.ts';
export { SYNC_USERNAME } from './service/account.ts';

/** What the module registers as its service. */
export interface SrpModuleService {
  /** The dry run (and the sync of sprint 3). */
  runs: SrpService;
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
  IdentityService,
  SettingsService,
  ServicesPublic,
  OrganisationsPublic,
];

export interface SrpOptions {
  /**
   * The SRP adapter for a configuration. Default: the real one, or the stub (an empty list) under `NODE_ENV=test`, so a test
   * never reaches the network.
   */
  client?: (config: ClientConfig) => SrpClient;
  /** "Now", for the run's times and the retention of old runs. Default: the system clock. */
  clock?: () => Date;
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
    | 'core.identity'
    | 'core.settings'
    | 'registry.services'
    | 'registry.organisations',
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

    ui: () => import('./ui/index.ts'),

    contributes: {
      // The matching page and the run report, behind denbi.srp.admin. Entries for registries of core.ui-shell, an optional
      // peer: a profile without it skips them.
      'ui.routes': SRP_ROUTES,
      'ui.nav': SRP_NAV,
    },

    commands: [
      createDryRunCommand(() => need().runs),
      // The account the sync of sprint 3 writes as (ADR-0052 decision 5; Admin, decision D2 of the plan).
      createAccountCommand(() => need().account),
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
      service = { runs, account, matching };
      return service;
    },

    routes: (r) => {
      registerRoutes(r, r.service<SrpModuleService>().matching);
    },
  });
}

export default createSrpModule();
