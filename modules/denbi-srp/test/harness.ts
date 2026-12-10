// Starts denbi.srp over real Postgres with the modules it depends on (core.settings, registry.organisations,
// registry.services, kpi.framework and what they need). The SRP adapter is a stub given per start; the network is never reached.
// `prepare` runs after the migrations and before the start, so a test can create organisations and services with the
// factories and return the settings that name them.
import type { UserActor } from '@scorpion/contracts';
import type { CommandIo } from '@scorpion/kernel';
import { createAuditModule } from '@scorpion/core-audit/module';
import auditPackage from '@scorpion/core-audit/package.json' with { type: 'json' };
import authzModule from '@scorpion/core-authz/module';
import authzPackage from '@scorpion/core-authz/package.json' with { type: 'json' };
import blobModule from '@scorpion/core-blob/module';
import blobPackage from '@scorpion/core-blob/package.json' with { type: 'json' };
import { createIdentityModule } from '@scorpion/core-identity/module';
import identityPackage from '@scorpion/core-identity/package.json' with { type: 'json' };
import { createNotificationsModule } from '@scorpion/core-notifications/module';
import notificationsPackage from '@scorpion/core-notifications/package.json' with { type: 'json' };
import { createSettingsModule } from '@scorpion/core-settings/module';
import settingsPackage from '@scorpion/core-settings/package.json' with { type: 'json' };
import {
  createStubSrpClient,
  type PublicFetchResult,
  type SrpClient,
} from '@scorpion/integrations';
import { createKernel, createLogger, loadConfig, type Kernel } from '@scorpion/kernel';
import kpiFrameworkModule from '@scorpion/kpi-framework/module';
import kpiFrameworkPackage from '@scorpion/kpi-framework/package.json' with { type: 'json' };
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import { createOrganisationsModule } from '@scorpion/registry-organisations/module';
import organisationsPackage from '@scorpion/registry-organisations/package.json' with { type: 'json' };
import servicesModule from '@scorpion/registry-services/module';
import servicesPackage from '@scorpion/registry-services/package.json' with { type: 'json' };
import {
  makeRoleAssignment,
  makeSecret,
  makeSecretsKey,
  makeSetting,
  makeUser,
  startPostgres,
  type StartedPostgres,
} from '@scorpion/testing';
import { afterAll, afterEach, beforeAll } from 'vitest';
import {
  createSrpModule,
  MODULE_ID,
  type SrpModuleService,
  type SrpService,
  type SyncService,
} from '../module.ts';
import type { AccountService } from '../service/account.ts';
import type { MappingsService } from '../service/mappings.ts';
import type { MatchingService } from '../service/matching.ts';
import packageJson from '../package.json' with { type: 'json' };
import type { ClientConfig } from '../service/dry-run.ts';
import { API_KEY_SECRET } from '../service/permissions.ts';

export const TEST_KEY = 'test-srp-key-not-real';

export interface SrpStartOptions {
  /** The adapter for a configuration. Default: a stub that answers an empty list. */
  client?: (config: ClientConfig) => SrpClient;
  /** Runs after the migrations, before the start; returns the stored settings of the module (none: the defaults). */
  prepare?: (pool: Kernel['pool']) => Promise<Record<string, unknown> | undefined>;
  /** The stored SRP key; `null`: none. Default: `TEST_KEY`. */
  key?: string | null;
  clock?: () => Date;
  /** The logo fetch of the sync. Default: every address refused (`network`). */
  fetchLogo?: (url: string) => Promise<PublicFetchResult>;
  /** Wraps kpi.framework's service KPIs, to make a write fail. */
  serviceKpis?: (real: KpiFrameworkPublic['serviceKpis']) => KpiFrameworkPublic['serviceKpis'];
}

export interface SrpStarted {
  kernel: Kernel;
  pool: Kernel['pool'];
  srp: SrpService;
  account: AccountService;
  matching: MatchingService;
  mappings: MappingsService;
  sync: SyncService;
  /** A signed-in user with these roles (`admin`, `user`, ...; none: no role at all). */
  actor: (...roles: string[]) => Promise<UserActor>;
  /** Runs a command of the profile and collects what it prints. */
  command: (
    name: string,
    args?: string[],
  ) => Promise<{ code: number; out: string[]; err: string[] }>;
}

const MODULES = [
  'core.authz',
  'core.settings',
  'core.blob',
  'core.notifications',
  'core.identity',
  'core.audit',
  'registry.organisations',
  'registry.services',
  'kpi.framework',
  MODULE_ID,
] as const;

export function useSrp() {
  let server: StartedPostgres;
  const open: Kernel[] = [];
  beforeAll(async () => {
    server = await startPostgres();
  }, 120_000);
  afterEach(async () => {
    await Promise.all(open.splice(0).map((kernel) => kernel.stop()));
  });
  afterAll(async () => {
    await server?.stop();
  });

  return {
    async start(options: SrpStartOptions = {}): Promise<SrpStarted> {
      const secretsKey = makeSecretsKey();
      const kernel = createKernel({
        profile: { name: 'srp-test', modules: [...MODULES] as never },
        sources: [
          { manifest: authzModule, packageJson: authzPackage },
          {
            manifest: createSettingsModule({ env: { SECRETS_KEY: secretsKey }, cacheTtlMs: 0 }),
            packageJson: settingsPackage,
          },
          { manifest: blobModule, packageJson: blobPackage },
          {
            manifest: createNotificationsModule({ listen: false }),
            packageJson: notificationsPackage,
          },
          { manifest: createIdentityModule(), packageJson: identityPackage },
          { manifest: createAuditModule(), packageJson: auditPackage },
          { manifest: createOrganisationsModule(), packageJson: organisationsPackage },
          { manifest: servicesModule, packageJson: servicesPackage },
          { manifest: kpiFrameworkModule, packageJson: kpiFrameworkPackage },
          {
            manifest: createSrpModule({
              client: options.client ?? (() => createStubSrpClient()),
              ...(options.clock ? { clock: options.clock } : {}),
              ...(options.fetchLogo ? { fetchLogo: options.fetchLogo } : {}),
              ...(options.serviceKpis ? { serviceKpis: options.serviceKpis } : {}),
            }),
            packageJson,
          },
        ],
        modulePackages: {
          'core.authz': '@scorpion/core-authz',
          'core.settings': '@scorpion/core-settings',
          'core.blob': '@scorpion/core-blob',
          'core.notifications': '@scorpion/core-notifications',
          'core.identity': '@scorpion/core-identity',
          'core.audit': '@scorpion/core-audit',
          // An optional peer of modules in this profile: known, so its absence is not a mistake.
          'core.ui-shell': '@scorpion/core-ui-shell',
          'registry.organisations': '@scorpion/registry-organisations',
          'registry.services': '@scorpion/registry-services',
          'kpi.framework': '@scorpion/kpi-framework',
          [MODULE_ID]: '@scorpion/denbi-srp',
        },
        config: loadConfig({ DATABASE_URL: await server.createDatabase(), PROFILE: 'srp-test' }),
        log: createLogger({ level: 'silent' }),
      });
      open.push(kernel);
      await kernel.migrate();
      const settings = await options.prepare?.(kernel.pool);
      if (settings) await makeSetting(kernel.pool, MODULE_ID, settings);
      const key = options.key === undefined ? TEST_KEY : options.key;
      if (key !== null)
        await makeSecret(kernel.pool, { name: API_KEY_SECRET, value: key, key: secretsKey });
      await kernel.start();
      return {
        kernel,
        pool: kernel.pool,
        srp: (kernel.services.get(MODULE_ID) as SrpModuleService).runs,
        account: (kernel.services.get(MODULE_ID) as SrpModuleService).account,
        matching: (kernel.services.get(MODULE_ID) as SrpModuleService).matching,
        mappings: (kernel.services.get(MODULE_ID) as SrpModuleService).mappings,
        sync: (kernel.services.get(MODULE_ID) as SrpModuleService).sync,
        async actor(...roles) {
          const user = await makeUser(kernel.pool);
          for (const role of roles) await makeRoleAssignment(kernel.pool, user, role);
          return {
            kind: 'user',
            userId: user.id,
            username: user.username,
            roles: [],
            via: 'session',
          };
        },
        async command(name, args = []) {
          const out: string[] = [];
          const err: string[] = [];
          const io: CommandIo = {
            out: (text) => out.push(text),
            err: (text) => err.push(text),
            readSecret: () => Promise.reject(new Error('no secret is asked in these tests')),
          };
          const code = await kernel.runCommand(name, args, io);
          return { code, out, err };
        },
      };
    },
  };
}
