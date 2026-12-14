// The module `osiris` (docs/osiris-publications-plan.md, decision D3): the publications of services from an OSIRIS instance's
// Portfolio API. Sprint 2 built the adapter's use, the activity cache, the run tables, the account `osiris-sync` and the dry run;
// sprint 3 adds the weekly import with its writes through bibliometrics, its guards and the held removals; sprint 4 the run report
// pages and their routes, and "From OSIRIS" on the publications list (bibliometrics' registry `biblio.publicationOrigin`).
//
// It finds a service's OSIRIS infrastructure by the service's identifier of the scheme its setting names (`denbi` by default,
// the SRP id), read through registry.services (ADR-0061); it never imports denbi.srp. Without an address or the secret
// `osiris.api-key` it reads nothing.
import {
  PUBLICATION_ORIGIN_REGISTRY,
  type BibliometricsPublic,
} from '@scorpion/bibliometrics/public';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import {
  createOsirisClient,
  createStubOsirisClient,
  type OsirisClient,
} from '@scorpion/integrations';
import { defineModule, type JobResult } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { registerRoutes } from './routes.ts';
import { createAccountService, type AccountService } from './service/account.ts';
import {
  createAccountCommand,
  createDryRunCommand,
  createImportCommand,
} from './service/commands.ts';
import { createDryRunService, type ClientConfig, type DryRunService } from './service/dry-run.ts';
import { RUN_FINISHED_EVENT, runFinishedSchema } from './service/events.ts';
import { createHeldService, type HeldService } from './service/held.ts';
import { createImportService, type ImportService } from './service/import.ts';
import { IMPORT_JOB, importJobResult } from './service/job.ts';
import { ORIGIN_SOURCE, originsOf } from './service/origin.ts';
import { API_KEY_SECRET, PERMISSION_ADMIN } from './service/permissions.ts';
import { createRunsService, type RunsService } from './service/runs.ts';
import { settingsSchema, type OsirisSettings } from './settings-schema.ts';
import { OSIRIS_NAV, OSIRIS_ROUTES } from './ui/routes.ts';

export { settingsSchema, type OsirisSettings } from './settings-schema.ts';
export type { DryRunReport, DryRunService, DryRunSummary } from './service/dry-run.ts';
export type { AccountResult, AccountService, AccountState } from './service/account.ts';
export type {
  ImportFailure,
  ImportReport,
  ImportService,
  ImportSummary,
} from './service/import.ts';
export type { HeldOutcome, HeldService } from './service/held.ts';
export type { HeldSet, ProblemRow, RunRow, RunsService } from './service/runs.ts';
export { SYNC_USERNAME } from './service/account.ts';

/** What the module registers as its service. */
export interface OsirisModuleService {
  /** The dry run (the command `osiris-dry-run`). */
  runs: DryRunService;
  /** The import (the job `osiris.import` and the command `osiris-import`). */
  imports: ImportService;
  /** The removals an import held: release or dismiss them (`osiris.admin`). */
  held: HeldService;
  /** The run report: the runs, their problems and their held removals (`osiris.admin`). */
  reports: RunsService;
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
  // The origin entry is a contribution made before the module starts; it reaches the database through this closure.
  let origins:
    | ((serviceId: string, publicationIds: readonly string[]) => ReturnType<typeof originsOf>)
    | undefined;
  const need = (): OsirisModuleService => {
    if (service === undefined) throw new Error('osiris: asked before start');
    return service;
  };

  return defineModule<
    OsirisModuleService,
    'bibliometrics' | 'core.authz' | 'core.identity' | 'core.settings' | 'registry.services',
    never,
    OsirisSettings
  >({
    id: MODULE_ID,
    displayName: 'Publications from OSIRIS',
    version: '0.1.0',
    // The default prefix of the id: `osiris_` (ADR-0004).

    permissions: {
      [PERMISSION_ADMIN]: {
        description:
          'Release or dismiss the removals an OSIRIS import held, and read the run reports (Admin only)',
      },
    },

    // Edited with core.settings.write in the settings form; the Portfolio API key (the secret `osiris.api-key`) with
    // `pnpm scorpion set-secret osiris.api-key`.
    settings: settingsSchema,

    schema: () => import('./db/schema.ts'),
    migrations: new URL('./migrations', import.meta.url),

    events: {
      // One per run, dry or import: ids and counts only. Nothing listens yet.
      emits: { [RUN_FINISHED_EVENT]: runFinishedSchema },
    },

    jobs: [
      {
        // Weekly, Mondays at 02:00 UTC (before bibliometrics' monthly citation refresh of days 1 to 7 at 04:00), and once
        // right after the schedule is created. Without the address or the secret osiris.api-key it does nothing: no request,
        // no run row, one log line at info. A run that cannot read OSIRIS, or whose account cannot write, is stored with its
        // reason and fails, so pg-boss tries again (three times, with backoff).
        name: IMPORT_JOB,
        schedule: '0 2 * * 1',
        retry: { limit: 3, delaySeconds: 300, backoff: true },
        timeoutSeconds: 3600,
        handler: async (job, ctx): Promise<JobResult> =>
          importJobResult(await need().imports.importAsSystem({ signal: job.signal }), ctx.log),
      },
    ],

    ui: () => import('./ui/index.ts'),

    contributes: {
      // The run report and the held removals, behind osiris.admin. Entries for registries of core.ui-shell, an optional peer: a
      // profile without it skips them.
      'ui.routes': OSIRIS_ROUTES,
      'ui.nav': OSIRIS_NAV,
      // "From OSIRIS" (and "Also in OSIRIS") on a service's publications list: a trusted read of osiris_import only.
      [PUBLICATION_ORIGIN_REGISTRY]: [
        {
          id: ORIGIN_SOURCE,
          origins: (serviceId: string, publicationIds: readonly string[]) => {
            if (origins === undefined) throw new Error('osiris: asked before start');
            return origins(serviceId, publicationIds);
          },
        },
      ],
    },

    commands: [
      createDryRunCommand(() => need().runs),
      createImportCommand(() => need().imports),
      // The account the import writes as (ADR-0052 decision 5; Admin, decision D5 of the plan).
      createAccountCommand(() => need().account),
    ],

    services: (ctx) => {
      const settingsService: SettingsService = ctx.deps['core.settings'];
      const services: ServicesPublic = ctx.deps['registry.services'];
      const testing = process.env.NODE_ENV === 'test';
      const reading = {
        settings: () => ctx.settings.get(),
        // Trusted read of the secrets store; the key goes only into the adapter's X-API-Key header.
        apiKey: () => settingsService.getSecret(API_KEY_SECRET),
        client:
          options.client ??
          (testing
            ? () => createStubOsirisClient()
            : (config: ClientConfig) => createOsirisClient(config)),
        services,
        ...(options.clock ? { clock: options.clock } : {}),
      };
      const runs = createDryRunService(ctx, reading);
      const identity: IdentityService = ctx.deps['core.identity'];
      const authz: AuthzService = ctx.deps['core.authz'];
      const publications: BibliometricsPublic['publications'] = ctx.deps.bibliometrics.publications;
      const account = createAccountService({ db: ctx.db, identity, authz });
      const imports = createImportService(ctx, { ...reading, account, publications });
      const held = createHeldService(ctx, {
        authz,
        publications,
        ...(options.clock ? { clock: options.clock } : {}),
      });
      const reports = createRunsService(ctx, { authz, services, publications });
      origins = (serviceId, publicationIds) => originsOf(ctx, serviceId, publicationIds);
      service = { runs, imports, held, account, reports };
      return service;
    },

    routes: (r) => {
      const own = r.service<OsirisModuleService>();
      registerRoutes(r, own.reports, own.held);
    },
  });
}

export default createOsirisModule();
