// The module `osiris` (docs/osiris-publications-plan.md, decision D3): the publications of services from an OSIRIS instance's
// Portfolio API. Sprint 2 builds the adapter's use, the activity cache, the run tables, the account `osiris-sync` and the dry run;
// the import (sprint 3) adds the job, the writes through bibliometrics and the held removals.
//
// It finds a service's OSIRIS infrastructure by the service's identifier of the scheme its setting names (`denbi` by default,
// the SRP id), read through registry.services (ADR-0061); it never imports denbi.srp. Without an address or the secret
// `osiris.api-key` it reads nothing.
import type { AuthzService } from '@scorpion/core-authz/public';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import {
  createOsirisClient,
  createStubOsirisClient,
  type OsirisClient,
} from '@scorpion/integrations';
import { defineModule } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { createAccountService, type AccountService } from './service/account.ts';
import { createAccountCommand, createDryRunCommand } from './service/commands.ts';
import { createDryRunService, type ClientConfig, type DryRunService } from './service/dry-run.ts';
import { API_KEY_SECRET } from './service/permissions.ts';
import { settingsSchema, type OsirisSettings } from './settings-schema.ts';

export { settingsSchema, type OsirisSettings } from './settings-schema.ts';
export type { DryRunReport, DryRunService, DryRunSummary } from './service/dry-run.ts';
export type { AccountResult, AccountService, AccountState } from './service/account.ts';
export { SYNC_USERNAME } from './service/account.ts';

/** What the module registers as its service. */
export interface OsirisModuleService {
  /** The dry run (the command `osiris-dry-run`). */
  runs: DryRunService;
  /** The account the import writes as (the command `osiris-account`). */
  account: AccountService;
}

/** The module id, which is also the settings key and the start of its secret's name. */
export const MODULE_ID = 'osiris';

export interface OsirisOptions {
  /**
   * The OSIRIS adapter for a configuration. Default: the real one, or the stub (it knows no infrastructure) under
   * `NODE_ENV=test`, so a test never reaches the network.
   */
  client?: (config: ClientConfig) => OsirisClient;
  /** "Now", for the run's times, the cache's age and the retention of old runs. Default: the system clock. */
  clock?: () => Date;
}

/** Builds the manifest. The default export is the one a profile uses. */
export function createOsirisModule(options: OsirisOptions = {}) {
  let service: OsirisModuleService | undefined;
  const need = (): OsirisModuleService => {
    if (service === undefined) throw new Error('osiris: asked before start');
    return service;
  };

  return defineModule<
    OsirisModuleService,
    // bibliometrics joins with the import (sprint 3), the first code that writes publications through its public service.
    'core.authz' | 'core.identity' | 'core.settings' | 'registry.services',
    never,
    OsirisSettings
  >({
    id: MODULE_ID,
    displayName: 'Publications from OSIRIS',
    version: '0.1.0',
    // The default prefix of the id: `osiris_` (ADR-0004).

    // No permission yet: nothing of sprint 2 checks one. `osiris.admin` comes with the held removals (sprint 3).

    // Edited with core.settings.write in the settings form; the Portfolio API key (the secret `osiris.api-key`) with
    // `pnpm scorpion set-secret osiris.api-key`.
    settings: settingsSchema,

    schema: () => import('./db/schema.ts'),
    migrations: new URL('./migrations', import.meta.url),

    commands: [
      createDryRunCommand(() => need().runs),
      // The account the import writes as (ADR-0052 decision 5; Admin, decision D5 of the plan).
      createAccountCommand(() => need().account),
    ],

    services: (ctx) => {
      const settingsService: SettingsService = ctx.deps['core.settings'];
      const services: ServicesPublic = ctx.deps['registry.services'];
      const testing = process.env.NODE_ENV === 'test';
      const runs = createDryRunService(ctx, {
        settings: () => ctx.settings.get(),
        // Trusted read of the secrets store; the key goes only into the adapter's X-API-Key header.
        apiKey: () => settingsService.getSecret(API_KEY_SECRET),
        client:
          options.client ??
          (testing ? () => createStubOsirisClient() : (config) => createOsirisClient(config)),
        services,
        ...(options.clock ? { clock: options.clock } : {}),
      });
      const identity: IdentityService = ctx.deps['core.identity'];
      const authz: AuthzService = ctx.deps['core.authz'];
      const account = createAccountService({ db: ctx.db, identity, authz });
      service = { runs, account };
      return service;
    },
  });
}

export default createOsirisModule();
