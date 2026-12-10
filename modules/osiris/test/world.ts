// The world of the import's tests (`service/*.test.ts`): two services carrying the invented fixture's infrastructure ids, an
// Admin who is a person, a plain user, the account, and a stub whose fixture a test changes between runs. Moved here from
// `import.test.ts` (sprint 3) so the report's and the origin's tests (sprint 4) build the same world.
import {
  createStubOsirisClient,
  type DoiResolver,
  type OsirisClient,
  type OsirisFixture,
} from '@scorpion/integrations';
import { OSIRIS_FIXTURE_IDS } from '@scorpion/integrations/fixtures/osiris';
import type { Kernel } from '@scorpion/kernel';
import { makeOrganisation, makeRoleAssignment, makeService, makeUser } from '@scorpion/testing';
import { expect } from 'vitest';
import { TEST_SCHEME, type OsirisStarted, type useOsiris } from './harness.ts';

export const ALIGNER = OSIRIS_FIXTURE_IDS.aligner;
export const BROWSER = OSIRIS_FIXTURE_IDS.browser;

/** An activity id (24 hex) from a number. */
export const act = (n: number) => `66500000000000000000${n.toString(16).padStart(4, '0')}`;
export const doiOf = (n: number, version = '') => `10.5555/imported.${n}${version}`;

/** One activity of a list: a publication with a DOI (default), without one (`doi: null`), or another type. */
interface Activity {
  n: number;
  type?: string;
  doi?: string | null;
}

/** A fixture with the two infrastructures and these activities, every row with only `_id.$oid` as OSIRIS sends it. */
export function fixtureOf(lists: Partial<Record<string, Activity[] | object>>): OsirisFixture {
  const activities: Record<string, unknown> = {};
  const details: Record<string, unknown> = {};
  for (const [infrastructure, value] of Object.entries(lists)) {
    if (!Array.isArray(value)) {
      activities[infrastructure] = value;
      continue;
    }
    const list = value as Activity[];
    activities[infrastructure] = {
      status: 200,
      count: list.length,
      data: list.map((a) => ({
        _id: { $oid: act(a.n) },
        type: a.type ?? 'publication',
        subtype: 'article',
        year: 2026,
        month: 1,
        affiliated: true,
      })),
    };
    for (const a of list)
      details[act(a.n)] = {
        status: 200,
        data: {
          id: act(a.n),
          type: a.type ?? 'publication',
          doi: a.doi === undefined ? doiOf(a.n) : a.doi,
          title: `Invented publication ${a.n}`,
        },
      };
  }
  return {
    infrastructures: {
      status: 200,
      count: 2,
      data: [
        { id: ALIGNER, name: 'Invented aligner' },
        { id: BROWSER, name: 'Invented browser' },
      ],
    },
    activities,
    details,
  };
}

export const anyId = expect.any(String) as unknown as string;

export const publicationsOf = (n: number[]) => n.map((i) => ({ n: i }));

export const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

/** A resolver that knows every DOI and counts its lookups (bibliometrics looks an added DOI up at doi.org). */
export function countingResolver() {
  const calls: string[] = [];
  const resolver: DoiResolver = {
    resolve(doi) {
      calls.push(doi);
      return Promise.resolve({
        status: 'ok',
        metadata: {
          title: `Title of ${doi}`,
          authors: [],
          issued: { date: '2026-01', precision: 'month' },
          container: null,
          type: 'journal-article',
        },
      });
    },
  };
  return { resolver, calls };
}

export interface Started {
  s: OsirisStarted;
  aligner: string;
  browser: string;
  /** An Admin who is a person (not the account). */
  admin: { id: string; username: string };
  /** A signed-in user without a role but `user`. */
  plain: { id: string; username: string };
  /** The account's user id. */
  syncId: string;
  /** Serves this fixture from the next run on. */
  serve(fixture: OsirisFixture): void;
  /** Uses this client from the next run on. */
  use(client: OsirisClient): void;
  readonly calls: ReturnType<typeof createStubOsirisClient>['calls'];
  lookups: string[];
}

export async function start(
  osiris: ReturnType<typeof useOsiris>,
  fixture: OsirisFixture,
  options: {
    settings?: Record<string, unknown>;
    clock?: () => Date;
    account?: 'none' | 'ready';
    key?: string | null;
    baseUrl?: string;
  } = {},
): Promise<Started> {
  let stub = createStubOsirisClient(fixture);
  let client: OsirisClient = stub;
  const counting = countingResolver();
  let services: { aligner: string; browser: string } | undefined;
  const s = await osiris.start({
    client: () => client,
    resolver: counting.resolver,
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    prepare: async (pool) => {
      const provider = await makeOrganisation(pool, { type: 'provider' });
      const aligner = await makeService(pool, {
        provider: provider.id,
        identifiers: { [TEST_SCHEME]: ALIGNER },
      });
      const browser = await makeService(pool, {
        provider: provider.id,
        identifiers: { [TEST_SCHEME]: BROWSER },
      });
      services = { aligner: aligner.id, browser: browser.id };
      return options.settings;
    },
  });
  // The roles exist once the kernel has started.
  const admin = await makeUser(s.pool);
  await makeRoleAssignment(s.pool, admin, 'admin');
  const plain = await makeUser(s.pool);
  await makeRoleAssignment(s.pool, plain, 'user');
  const account =
    (options.account ?? 'ready') === 'ready' ? await s.account.ensureAccountAsSystem() : undefined;
  return {
    s,
    ...services!,
    admin,
    plain,
    syncId: account?.userId ?? '',
    serve(next) {
      stub = createStubOsirisClient(next);
      client = stub;
    },
    use(next) {
      client = next;
    },
    get calls() {
      return stub.calls;
    },
    lookups: counting.calls,
  };
}

/** Runs the import and insists that it ran. */
export async function run(w: Started) {
  const report = await w.s.imports.importAsSystem();
  if (report.status !== 'ok') throw new Error(`not ok: ${JSON.stringify(report)}`);
  return report;
}

export const publications = (w: Started, serviceId?: string) =>
  rows<{ id: string; service_id: string; doi: string; added_by: string | null }>(
    w.s.pool,
    `select id, service_id, doi, added_by from biblio_publication ${serviceId ? 'where service_id = $1' : ''} order by service_id, doi`,
    serviceId ? [serviceId] : [],
  );

export const imports = (w: Started, serviceId: string) =>
  rows<{
    activity_id: string;
    doi: string;
    owned: boolean;
    publication_id: string | null;
    last_seen_run: string;
  }>(
    w.s.pool,
    'select activity_id, doi, owned, publication_id, last_seen_run from osiris_import where service_id = $1 order by activity_id',
    [serviceId],
  );

export const audit = (w: Started, action: string) =>
  rows<{ actor_user_id: string; subject_id: string }>(
    w.s.pool,
    'select user_id as actor_user_id, subject_id from audit_event where action = $1 order by id',
    [action],
  );
