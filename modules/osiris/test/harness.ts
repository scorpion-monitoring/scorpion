// Starts osiris over real Postgres with the modules it depends on (core.authz, core.identity, core.settings, registry.services,
// bibliometrics and what they need) and a fixture module that
// contributes the identifier scheme `denbi`, as denbi.srp does in a profile (osiris never imports denbi.srp). The OSIRIS adapter
// is a stub given per start; the network is never reached. `prepare` runs after the migrations and before the start, so a test
// can create services with their identifiers through the factories and return the settings.
import type { UserActor } from '@scorpion/contracts';
import { createBibliometricsModule } from '@scorpion/bibliometrics/module';
import bibliometricsPackage from '@scorpion/bibliometrics/package.json' with { type: 'json' };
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
  createStubDoiResolver,
  createStubOpenAlex,
  createStubOsirisClient,
  type DoiResolver,
  type OsirisClient,
} from '@scorpion/integrations';
import {
  createKernel,
  createLogger,
  loadConfig,
  type CommandIo,
  type JobResult,
  type Kernel,
  type ModuleContext,
} from '@scorpion/kernel';
import { createKpiFrameworkModule } from '@scorpion/kpi-framework/module';
import kpiFrameworkPackage from '@scorpion/kpi-framework/package.json' with { type: 'json' };
import { createKpiIngestionModule } from '@scorpion/kpi-ingestion/module';
import kpiIngestionPackage from '@scorpion/kpi-ingestion/package.json' with { type: 'json' };
import { createOrganisationsModule } from '@scorpion/registry-organisations/module';
import organisationsPackage from '@scorpion/registry-organisations/package.json' with { type: 'json' };
import servicesModule from '@scorpion/registry-services/module';
import servicesPackage from '@scorpion/registry-services/package.json' with { type: 'json' };
import { IDENTIFIER_SCHEME_REGISTRY } from '@scorpion/registry-services/public';
import {
  makeSecret,
  makeSecretsKey,
  makeSetting,
  startPostgres,
  type StartedPostgres,
} from '@scorpion/testing';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { createOsirisModule, MODULE_ID, type OsirisModuleService } from '../module.ts';
import packageJson from '../package.json' with { type: 'json' };
import type { AccountService } from '../service/account.ts';
import type { ClientConfig, DryRunService } from '../service/dry-run.ts';
import type { HeldService } from '../service/held.ts';
import type { RunsService } from '../service/runs.ts';
import type { ImportService } from '../service/import.ts';
import { API_KEY_SECRET } from '../service/permissions.ts';

export const TEST_KEY = 'test-osiris-key-not-real';
/** The scheme the fixture module contributes: the default of the setting `identifierScheme`. */
export const TEST_SCHEME = 'denbi';

export interface OsirisStartOptions {
  /** The adapter for a configuration. Default: a stub that knows no infrastructure. */
  client?: (config: ClientConfig) => OsirisClient;
  /** Runs after the migrations, before the start; returns stored settings of the module (none: only `baseUrl`). */
  prepare?: (pool: Kernel['pool']) => Promise<Record<string, unknown> | undefined>;
  /** The stored key; `null`: none. Default: `TEST_KEY`. */
  key?: string | null;
  /** The stored address. Default: `https://osiris.example.org`; `''`: none. */
  baseUrl?: string;
  clock?: () => Date;
  /** bibliometrics' DOI resolver. Default: a stub that knows no DOI (and counts nothing). */
  resolver?: DoiResolver;
}

export interface OsirisStarted {
  kernel: Kernel;
  pool: Kernel['pool'];
  runs: DryRunService;
  imports: ImportService;
  held: HeldService;
  /** The run report's reads. */
  reports: RunsService;
  account: AccountService;
  /** Every log line the kernel wrote (trace level). */
  logLines: string[];
  /** Runs a command of the profile and collects what it prints. */
  command: (
    name: string,
    args?: string[],
  ) => Promise<{ code: number; out: string[]; err: string[] }>;
  /** A signed-in-looking actor for an existing user. */
  actorOf: (user: { id: string; username: string }) => UserActor;
  /** Runs a job of the manifest's handler once, with a logger that collects its lines (`info` only). */
  runJob: (name: string) => Promise<{ result: void | JobResult; info: string[] }>;
}

/** A module that contributes the scheme `denbi` as denbi.srp does: osiris reads services by it. */
const schemeFixture = {
  manifest: {
    id: 'fixture.schemes',
    version: '0.1.0',
    contributes: {
      [IDENTIFIER_SCHEME_REGISTRY]: [
        { id: TEST_SCHEME, label: 'SRP id', pattern: /^[A-Za-z0-9._:~-]{1,200}$/, editable: false },
      ],
    },
  },
  packageJson: {
    name: '@scorpion/fixture-schemes',
    version: '0.0.0',
    dependencies: {
      '@scorpion/registry-services': 'workspace:*',
      '@scorpion/registry-organisations': 'workspace:*',
    },
  },
};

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
  'kpi.ingestion',
  'bibliometrics',
  'fixture.schemes',
  MODULE_ID,
] as const;

export function useOsiris() {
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
    async start(options: OsirisStartOptions = {}): Promise<OsirisStarted> {
      const secretsKey = makeSecretsKey();
      const logLines: string[] = [];
      const manifest = createOsirisModule({
        client: options.client ?? (() => createStubOsirisClient()),
        ...(options.clock ? { clock: options.clock } : {}),
      });
      const kernel = createKernel({
        profile: { name: 'osiris-test', modules: [...MODULES] as never },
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
          { manifest: createKpiFrameworkModule(), packageJson: kpiFrameworkPackage },
          { manifest: createKpiIngestionModule(), packageJson: kpiIngestionPackage },
          {
            manifest: createBibliometricsModule({
              resolver: options.resolver ?? createStubDoiResolver(),
              openAlex: () => createStubOpenAlex(),
            }),
            packageJson: bibliometricsPackage,
          },
          {
            manifest: schemeFixture.manifest,
            packageJson: schemeFixture.packageJson,
          },
          { manifest, packageJson },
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
          'kpi.ingestion': '@scorpion/kpi-ingestion',
          bibliometrics: '@scorpion/bibliometrics',
          'fixture.schemes': '@scorpion/fixture-schemes',
          [MODULE_ID]: '@scorpion/osiris',
        },
        config: loadConfig({ DATABASE_URL: await server.createDatabase(), PROFILE: 'osiris-test' }),
        log: createLogger({
          level: 'trace',
          destination: new Writable({
            write(chunk: Buffer, _encoding, callback) {
              logLines.push(chunk.toString());
              callback();
            },
          }),
        }),
      });
      open.push(kernel);
      await kernel.migrate();
      const settings = (await options.prepare?.(kernel.pool)) ?? {};
      const baseUrl = options.baseUrl ?? 'https://osiris.example.org';
      await makeSetting(kernel.pool, MODULE_ID, { baseUrl, ...settings });
      const key = options.key === undefined ? TEST_KEY : options.key;
      if (key !== null)
        await makeSecret(kernel.pool, { name: API_KEY_SECRET, value: key, key: secretsKey });
      await kernel.start();
      const own = kernel.services.get(MODULE_ID) as OsirisModuleService;
      return {
        kernel,
        pool: kernel.pool,
        runs: own.runs,
        imports: own.imports,
        held: own.held,
        reports: own.reports,
        account: own.account,
        logLines,
        async runJob(name) {
          const job = manifest.jobs?.find((entry) => entry.name === name);
          if (!job) throw new Error(`no job ${name}`);
          const info: string[] = [];
          const log = { info: (text: string) => info.push(text) };
          const result = await job.handler(
            { id: 'test', name, data: undefined, attempt: 1, signal: new AbortController().signal },
            { log } as unknown as ModuleContext,
          );
          return { result, info };
        },
        actorOf: (user) => ({
          kind: 'user',
          userId: user.id,
          username: user.username,
          roles: [],
          via: 'session',
        }),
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
