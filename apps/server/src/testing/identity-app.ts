// The HTTP app over a real core.identity kernel and Postgres, for tests that go through the whole
// pipeline: rate limit, cookie authentication, validation, authorisation and the error mapper.
// Authorisation is the real one: core.authz is loaded (identity depends on it) and its authoriser
// decides every route from roles in the database. There is no test authoriser here.
import { Writable } from 'node:stream';
import {
  createIdentityModule,
  settingsSchema,
  USER_PERMISSIONS,
  type IdentityInternals,
} from '@scorpion/core-identity/module';
import type { IdentityModuleOptions } from '@scorpion/core-identity/module';
import packageJson from '@scorpion/core-identity/package.json' with { type: 'json' };
import { createAuditModule, type AuditInternals } from '@scorpion/core-audit/module';
import auditPackage from '@scorpion/core-audit/package.json' with { type: 'json' };
import authzModule from '@scorpion/core-authz/module';
import authzPackage from '@scorpion/core-authz/package.json' with { type: 'json' };
import blobModule from '@scorpion/core-blob/module';
import blobPackage from '@scorpion/core-blob/package.json' with { type: 'json' };
import {
  createNotificationsModule,
  type NotificationsInternals,
  type NotificationsModuleOptions,
} from '@scorpion/core-notifications/module';
import notificationsPackage from '@scorpion/core-notifications/package.json' with { type: 'json' };
import {
  createSettingsModule,
  type SettingsInternalsBundle,
  type SettingsModuleOptions,
} from '@scorpion/core-settings/module';
import settingsPackage from '@scorpion/core-settings/package.json' with { type: 'json' };
import {
  createBibliometricsModule,
  type BibliometricsOptions,
} from '@scorpion/bibliometrics/module';
import bibliometricsPackage from '@scorpion/bibliometrics/package.json' with { type: 'json' };
import { createSrpModule, type SrpOptions } from '@scorpion/denbi-srp/module';
import srpPackage from '@scorpion/denbi-srp/package.json' with { type: 'json' };
import { createOsirisModule, type OsirisOptions } from '@scorpion/osiris/module';
import osirisPackage from '@scorpion/osiris/package.json' with { type: 'json' };
import matomoModule from '@scorpion/matomo/module';
import matomoPackage from '@scorpion/matomo/package.json' with { type: 'json' };
import publicApiModule from '@scorpion/public-api/module';
import publicApiPackage from '@scorpion/public-api/package.json' with { type: 'json' };
import organisationsModule from '@scorpion/registry-organisations/module';
import organisationsPackage from '@scorpion/registry-organisations/package.json' with { type: 'json' };
import kpiFrameworkModule from '@scorpion/kpi-framework/module';
import kpiFrameworkPackage from '@scorpion/kpi-framework/package.json' with { type: 'json' };
import { createKpiIngestionModule } from '@scorpion/kpi-ingestion/module';
import kpiIngestionPackage from '@scorpion/kpi-ingestion/package.json' with { type: 'json' };
import { createKpiAnalyticsModule } from '@scorpion/kpi-analytics/module';
import kpiImpactModule from '@scorpion/kpi-impact/module';
import kpiImpactPackage from '@scorpion/kpi-impact/package.json' with { type: 'json' };
import kpiAnalyticsPackage from '@scorpion/kpi-analytics/package.json' with { type: 'json' };
import servicesModule from '@scorpion/registry-services/module';
import servicesPackage from '@scorpion/registry-services/package.json' with { type: 'json' };
import uiShellModule from '@scorpion/core-ui-shell/module';
import uiShellPackage from '@scorpion/core-ui-shell/package.json' with { type: 'json' };
import {
  createKernel,
  createLogger,
  loadConfig,
  mountPath,
  type Kernel,
  type ModuleManifest,
} from '@scorpion/kernel';
import {
  mailbox,
  makeRole,
  makeRoleAssignment,
  makeSecretsKey,
  makeSetting,
  startPostgres,
  type StartedPostgres,
} from '@scorpion/testing';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { createApp, SURFACE_PREFIX, type AppOptions } from '../app.ts';
import { createMetrics } from '../metrics.ts';
import { corsOriginsOf } from '../pipeline/cors.ts';
import { limitsFromSettings } from '../pipeline/rate-limit.ts';

export const API = SURFACE_PREFIX.internal;
/**
 * The scopes of a test token that may do everything the role `user` may: a token is limited to
 * its scopes and to what its owner holds (ADR 0015), and the session-only routes must refuse it
 * even then.
 */
export const ALL_USER_SCOPES = [...USER_PERMISSIONS];

/** Settings with some values changed, for the `settings` option. */
export const settingsWith = (values: Parameters<typeof settingsSchema.parse>[0]) => ({
  get: () => Promise.resolve(settingsSchema.parse(values)),
});
export const PASSWORD = 'correct horse battery';
const COOKIE = '__Host-session';

export interface AppOptionsForTest extends IdentityModuleOptions {
  /**
   * Gives every `signedIn` user one role that holds exactly these permissions, instead of the
   * role `user`. For tests of what a route does when a permission is, or is not, held.
   */
  permissions?: string[];
  /** Limits per route group, with the rate limiter switched on. */
  rateLimits?: AppOptions['rateLimits'];
  /** core.settings: its cache TTL, and the keys of the secrets store (default: a new random `SECRETS_KEY`). */
  settingsModule?: Pick<SettingsModuleOptions, 'cacheTtlMs' | 'now'>;
  secretsKey?: string;
  secretsKeyNext?: string;
  /** Start over a database that another app already uses (a second server process). */
  databaseUrl?: string;
  /** Loads kpi.framework (needs the registry modules, which are on by default). */
  kpi?: boolean;
  /**
   * Loads kpi.ingestion (needs `kpi`). `clock` is the module's "now" for the current month a period may not pass; the default is
   * the real date, so a test that writes uses periods well in the past.
   */
  ingestion?: boolean | { clock?: () => Date };
  /** Loads kpi.analytics (needs `kpi` and `ingestion`). `clock` is the "now" its windows end with. */
  analytics?: boolean | { clock?: () => Date };
  /** Loads kpi.impact and the three modules it depends on (needs the registry modules, which are on by default). */
  impact?: boolean;
  /** Fixture modules that depend on core.settings, for example one that registers user preferences. */
  extraModules?: {
    id: string;
    manifest: ModuleManifest;
    /** Package names of other modules it depends on (core.settings is always one). */
    requires?: string[];
  }[];
  /** false: the profile has no core.ui-shell (it depends on core.authz only; default: it is there). */
  uiShell?: boolean;
  /** `BASE_PATH` of the application; the routes are mounted under it. Default `/`. */
  basePath?: string;
  /** Use the limits stored in core.settings (as the server does) instead of the constants. */
  storedRateLimits?: boolean;
  /**
   * core.notifications is real. By default it has no wake-up listener and no worker runs, so a mail
   * stays queued and `mail.all()` reads it with its body; `notificationSettings` stores the settings
   * of the module before start (a relay), and `startWorkers` runs the jobs that deliver.
   */
  notifications?: NotificationsModuleOptions;
  notificationSettings?: Record<string, unknown>;
  /** Stored `branding` settings of core.settings. */
  branding?: Record<string, unknown>;
  startWorkers?: boolean;
  /** false: the profile has no core.audit, so the sink is a no-op (default: it is there). */
  audit?: boolean;
  /** false: the profile has no registry.organisations (default: it is there, as in `full`). */
  organisations?: boolean;
  /** false: the profile has no registry.services (default: it is there, as in `full`; it needs the organisations). */
  services?: boolean;
  /** true: the profile has public-api (the CORS allow-list, the runtime spec); default: it has not. */
  publicApi?: boolean;
  /** true: the profile has matomo (the usage tracker's route and widget, ADR-0054); default: it has not. */
  matomo?: boolean;
  /**
   * Loads bibliometrics (needs the registry modules, which are on by default) with kpi.framework and kpi.ingestion, which it
   * depends on; an object passes the module's options (its DOI resolver).
   */
  bibliometrics?: boolean | BibliometricsOptions;
  /**
   * Loads denbi.srp, the SRP sync of the `denbi` and `full` profiles, with kpi.framework (needs the registry modules, which are on by default); an object passes
   * the module's options (its SRP adapter). Its adapter is the stub under `NODE_ENV=test`, so the network is never reached.
   */
  srp?: boolean | SrpOptions;
  /**
   * Loads osiris, the OSIRIS import of the `denbi` and `full` profiles (needs the registry modules, which are on by default); an
   * object passes the module's options (its OSIRIS adapter). Its adapter is the stub under `NODE_ENV=test`, so the network is
   * never reached.
   */
  osiris?: boolean | OsirisOptions;
  /** Job tuning: how often workers poll and the cron schedule is checked. */
  jobs?: { pollingIntervalSeconds?: number; cronIntervalSeconds?: number };
}

export interface Reply {
  res: Response;
  status: number;
  /** The parsed JSON body; `undefined` for an empty body and for one that is not JSON (see `bytes`). */
  body: unknown;
  /** The body as received, for files. */
  bytes: Buffer;
  /** The session cookie value this response set, `''` when it cleared it, `undefined` when it did nothing. */
  cookie: string | undefined;
  setCookie: string | undefined;
}

export interface RequestOptions {
  body?: unknown;
  /** Sent as the `__Host-session` cookie. */
  cookie?: string;
  csrf?: string;
  headers?: Record<string, string>;
  peer?: string;
  /** Call the public API (`/api/v1`) instead of the internal one. */
  v1?: boolean;
}

/**
 * `shared: true` keeps the applications a test started until the end of the file instead of stopping
 * them after each test: for a suite that starts one application and asks it many things (the
 * contract tests of a v1 route).
 */
export function useIdentityApp(options: { shared?: boolean } = {}) {
  let server: StartedPostgres;
  const open: Kernel[] = [];
  beforeAll(async () => {
    server = await startPostgres();
  }, 120_000);
  const stopKernels = async () => {
    await Promise.all(open.splice(0).map((kernel) => kernel.stop()));
  };
  if (!options.shared) afterEach(stopKernels);
  afterAll(async () => {
    await server?.stop();
  });
  // Registered after the server's: hooks after a suite run last-in first-out, so the kernels stop first.
  if (options.shared) afterAll(stopKernels);

  return {
    async start(given: AppOptionsForTest = {}) {
      // kpi.impact reads the evaluation, the measurements and the aggregates, so it brings the three modules it depends on;
      // bibliometrics writes its KPI through kpi.ingestion (M16 sprint 3), so it brings kpi.framework and kpi.ingestion.
      const options: AppOptionsForTest = given.impact
        ? {
            ...given,
            kpi: true,
            ingestion: given.ingestion ?? true,
            analytics: given.analytics ?? true,
          }
        : given.bibliometrics
          ? { ...given, kpi: true, ingestion: given.ingestion ?? true }
          : given.srp
            ? // denbi.srp writes the KPI set and extras of a synced service through kpi.framework (sprint 3 of the SRP plan).
              { ...given, kpi: true }
            : given;
      const lines: string[] = [];
      const secretsKey = options.secretsKey ?? makeSecretsKey();
      const databaseUrl = options.databaseUrl ?? (await server.createDatabase());
      const log = createLogger({
        level: 'trace',
        destination: new Writable({
          write(chunk: Buffer, _encoding, callback) {
            lines.push(chunk.toString());
            callback();
          },
        }),
      });
      const kernel = createKernel({
        profile: {
          name: 'identity-http',
          modules: [
            'core.authz',
            'core.settings',
            'core.blob',
            'core.notifications',
            'core.identity',
            ...(options.audit === false ? [] : ['core.audit']),
            ...(options.uiShell === false ? [] : ['core.ui-shell']),
            ...(options.organisations === false ? [] : ['registry.organisations']),
            ...(options.organisations === false || options.services === false
              ? []
              : ['registry.services']),
            ...(options.kpi ? ['kpi.framework'] : []),
            ...(options.kpi && options.ingestion ? ['kpi.ingestion'] : []),
            ...(options.kpi && options.ingestion && options.analytics ? ['kpi.analytics'] : []),
            ...(options.impact ? ['kpi.impact'] : []),
            ...(options.publicApi ? ['public-api'] : []),
            ...(options.matomo ? ['matomo'] : []),
            ...(options.bibliometrics ? ['bibliometrics'] : []),
            ...(options.srp ? ['denbi.srp'] : []),
            ...(options.osiris ? ['osiris'] : []),
            ...(options.extraModules ?? []).map((extra) => extra.id),
          ] as never,
        },
        sources: [
          { manifest: authzModule, packageJson: authzPackage },
          {
            manifest: createSettingsModule({
              ...options.settingsModule,
              env: {
                SECRETS_KEY: secretsKey,
                ...(options.secretsKeyNext ? { SECRETS_KEY_NEXT: options.secretsKeyNext } : {}),
              },
            }),
            packageJson: settingsPackage,
          },
          { manifest: blobModule, packageJson: blobPackage },
          {
            manifest: createNotificationsModule({ listen: false, ...options.notifications }),
            packageJson: notificationsPackage,
          },
          { manifest: createIdentityModule(options), packageJson },
          ...(options.audit === false
            ? []
            : [{ manifest: createAuditModule(), packageJson: auditPackage }]),
          ...(options.uiShell === false
            ? []
            : [{ manifest: uiShellModule, packageJson: uiShellPackage }]),
          ...(options.organisations === false
            ? []
            : [{ manifest: organisationsModule, packageJson: organisationsPackage }]),
          ...(options.organisations === false || options.services === false
            ? []
            : [{ manifest: servicesModule, packageJson: servicesPackage }]),
          ...(options.kpi
            ? [{ manifest: kpiFrameworkModule, packageJson: kpiFrameworkPackage }]
            : []),
          ...(options.kpi && options.ingestion
            ? [
                {
                  manifest: createKpiIngestionModule(
                    typeof options.ingestion === 'object' ? options.ingestion : {},
                  ),
                  packageJson: kpiIngestionPackage,
                },
              ]
            : []),
          ...(options.kpi && options.ingestion && options.analytics
            ? [
                {
                  manifest: createKpiAnalyticsModule(
                    typeof options.analytics === 'object' ? options.analytics : {},
                  ),
                  packageJson: kpiAnalyticsPackage,
                },
              ]
            : []),
          ...(options.impact ? [{ manifest: kpiImpactModule, packageJson: kpiImpactPackage }] : []),
          ...(options.publicApi
            ? [{ manifest: publicApiModule, packageJson: publicApiPackage }]
            : []),
          ...(options.matomo ? [{ manifest: matomoModule, packageJson: matomoPackage }] : []),
          ...(options.bibliometrics
            ? [
                {
                  manifest: createBibliometricsModule(
                    typeof options.bibliometrics === 'object' ? options.bibliometrics : {},
                  ),
                  packageJson: bibliometricsPackage,
                },
              ]
            : []),
          ...(options.srp
            ? [
                {
                  manifest: createSrpModule(typeof options.srp === 'object' ? options.srp : {}),
                  packageJson: srpPackage,
                },
              ]
            : []),
          ...(options.osiris
            ? [
                {
                  manifest: createOsirisModule(
                    typeof options.osiris === 'object' ? options.osiris : {},
                  ),
                  packageJson: osirisPackage,
                },
              ]
            : []),
          ...(options.extraModules ?? []).map((extra) => ({
            manifest: extra.manifest,
            packageJson: {
              name: `@scorpion/${extra.id.replaceAll('.', '-')}`,
              dependencies: {
                '@scorpion/core-settings': 'workspace:*',
                ...Object.fromEntries((extra.requires ?? []).map((name) => [name, 'workspace:*'])),
              },
            },
          })),
        ],
        modulePackages: {
          'core.authz': '@scorpion/core-authz',
          'core.settings': '@scorpion/core-settings',
          'core.blob': '@scorpion/core-blob',
          'core.notifications': '@scorpion/core-notifications',
          'core.identity': '@scorpion/core-identity',
          'core.audit': '@scorpion/core-audit',
          'core.ui-shell': '@scorpion/core-ui-shell',
          'registry.organisations': '@scorpion/registry-organisations',
          'registry.services': '@scorpion/registry-services',
          'kpi.framework': '@scorpion/kpi-framework',
          'kpi.ingestion': '@scorpion/kpi-ingestion',
          'kpi.analytics': '@scorpion/kpi-analytics',
          'kpi.impact': '@scorpion/kpi-impact',
          'public-api': '@scorpion/public-api',
          matomo: '@scorpion/matomo',
          bibliometrics: '@scorpion/bibliometrics',
          'denbi.srp': '@scorpion/denbi-srp',
          osiris: '@scorpion/osiris',
          ...Object.fromEntries(
            (options.extraModules ?? []).map((extra) => [
              extra.id,
              `@scorpion/${extra.id.replaceAll('.', '-')}`,
            ]),
          ),
        },
        config: loadConfig({
          DATABASE_URL: databaseUrl,
          PROFILE: 'identity-http',
          BASE_PATH: options.basePath ?? '/',
        }),
        log,
        jobs: options.jobs,
      });
      open.push(kernel);
      if (options.notificationSettings || options.branding) {
        await kernel.migrate();
        if (options.notificationSettings) {
          await makeSetting(kernel.pool, 'core.notifications', options.notificationSettings);
        }
        if (options.branding) {
          await makeSetting(kernel.pool, 'core.settings', { branding: options.branding });
        }
      }
      await kernel.start();
      if (options.startWorkers) await kernel.startWorkers();
      const identity = kernel.services.get('core.identity') as IdentityInternals;
      const notifications = kernel.services.get('core.notifications') as NotificationsInternals;
      const settings = kernel.services.get('core.settings') as SettingsInternalsBundle;
      const audit = kernel.services.get('core.audit') as AuditInternals | undefined;

      const app = createApp({
        config: kernel.config,
        log,
        routes: kernel.routes,
        authenticator: kernel.authenticator,
        sessionCookie: kernel.sessionCookie,
        authorizer: kernel.authorizer,
        audit: kernel.audit,
        rateLimiter:
          options.rateLimits || options.storedRateLimits ? kernel.rateLimiter : undefined,
        rateLimits: options.rateLimits,
        storedRateLimits: options.storedRateLimits
          ? async () => limitsFromSettings(await kernel.settingsOf('core.settings').get())
          : undefined,
        corsOrigins: corsOriginsOf(kernel),
        probes: {
          readiness: () =>
            Promise.resolve({
              ready: true,
              checks: { database: 'ok', migrations: 'complete', kernel: 'started' } as const,
            }),
          metrics: createMetrics(),
        },
      });

      async function call(
        method: string,
        path: string,
        options: RequestOptions = {},
      ): Promise<Reply> {
        const headers: Record<string, string> = { ...options.headers };
        const binary = options.body instanceof Uint8Array;
        if (options.body !== undefined && !headers['content-type']) {
          headers['content-type'] = binary ? 'application/octet-stream' : 'application/json';
        }
        if (options.cookie !== undefined) headers.cookie = `${COOKIE}=${options.cookie}`;
        if (options.csrf !== undefined) headers['x-csrf-token'] = options.csrf;
        const res = await app.request(
          `${mountPath(kernel.config)}${options.v1 ? SURFACE_PREFIX.v1 : API}${path}`,
          {
            method,
            headers,
            body:
              options.body === undefined
                ? undefined
                : binary || typeof options.body === 'string'
                  ? (options.body as BodyInit)
                  : JSON.stringify(options.body),
          },
          { incoming: { socket: { remoteAddress: options.peer ?? '203.0.113.7' } } },
        );
        const bytes = Buffer.from(await res.arrayBuffer());
        const isJson = /json/.test(res.headers.get('content-type') ?? '');
        const text = isJson ? bytes.toString('utf8') : '';
        const setCookie = res.headers
          .getSetCookie()
          .find((value) => value.startsWith(`${COOKIE}=`));
        return {
          res,
          status: res.status,
          body: text ? (JSON.parse(text) as unknown) : undefined,
          bytes,
          cookie: setCookie ? setCookie.slice(COOKIE.length + 1).split(';')[0] : undefined,
          setCookie,
        };
      }

      /**
       * A GET that is not read to the end: the response with its body left open, for an event stream.
       * `next()` waits for the next chunk as text (`undefined` when the stream has ended).
       */
      async function stream(path: string, options: RequestOptions = {}) {
        const headers: Record<string, string> = { ...options.headers };
        if (options.cookie !== undefined) headers.cookie = `${COOKIE}=${options.cookie}`;
        const res = await app.request(
          `${mountPath(kernel.config)}${options.v1 ? SURFACE_PREFIX.v1 : API}${path}`,
          { method: 'GET', headers },
          { incoming: { socket: { remoteAddress: options.peer ?? '203.0.113.7' } } },
        );
        const reader = res.body?.getReader();
        const decoder = new TextDecoder();
        let seen = '';
        let ended = reader === undefined;
        return {
          res,
          status: res.status,
          text: () => seen,
          /** Reads until `predicate` holds for everything seen (or the stream ends, or `ms` pass). */
          async until(predicate: (all: string) => boolean, ms = 5000): Promise<string> {
            const deadline = Date.now() + ms;
            while (!predicate(seen) && !ended && Date.now() < deadline) {
              const next = await Promise.race([
                reader!.read(),
                new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), 100)),
              ]);
              if (next === 'late') continue;
              if (next.done) ended = true;
              else seen += decoder.decode(next.value, { stream: true });
            }
            return seen;
          },
          /** True once the stream has ended (waits up to `ms`). */
          async ends(ms = 5000): Promise<boolean> {
            await this.until(() => false, ms);
            return ended;
          },
          close: () => reader?.cancel(),
        };
      }

      /**
       * An active account (made through the service, so no approval step), the roles it holds
       * (default: `user`, as an approved account has) and a session for it.
       */
      async function signedIn(username: string, extra: { email?: string; roles?: string[] } = {}) {
        const created = await identity.users.createUser({
          username,
          email: extra.email ?? `${username}@example.org`,
          auth: { provider: 'local', password: PASSWORD },
          status: 'active',
        });
        const roles = extra.roles ?? (options.permissions ? [] : ['user']);
        for (const role of roles) await makeRoleAssignment(kernel.pool, created, role);
        if (extra.roles === undefined && options.permissions) {
          await makeRoleAssignment(
            kernel.pool,
            created,
            await makeRole(kernel.pool, { permissions: options.permissions }),
          );
        }
        const reply = await call('POST', '/auth/login', { body: { username, password: PASSWORD } });
        const { csrfToken } = reply.body as { csrfToken: string };
        return { user: created, cookie: reply.cookie!, csrf: csrfToken };
      }

      return {
        kernel,
        identity,
        notifications,
        /** The service of core.audit; `undefined` when the test turned it off. */
        audit,
        /** The mail queued so far (bodies are kept while a mail is queued). */
        mail: mailbox(kernel.pool),
        settings,
        databaseUrl,
        secretsKey,
        lines,
        call,
        stream,
        signedIn,
        get: (path: string, options?: RequestOptions) => call('GET', path, options),
        /** A call of the public API (`/api/v1`). */
        getV1: (path: string, options: RequestOptions = {}) =>
          call('GET', path, { ...options, v1: true }),
        post: (path: string, options?: RequestOptions) => call('POST', path, options),
        /** Everything written to the log so far, as one string. */
        logText: () => lines.join(''),
      };
    },
  };
}
