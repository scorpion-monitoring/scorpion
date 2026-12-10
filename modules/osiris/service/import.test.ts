// The import against real Postgres, the real authoriser, core.audit and bibliometrics, with the stubbed OSIRIS (variants of the
// invented fixture, built per test): the mirror (docs/osiris-publications-plan.md §5 steps 4 to 6), the guards (§4: a failure
// always errs towards keeping), the hold limit at its boundaries, a second run that writes nothing, a failing service that does
// not stop the others, the account and the key checked before any request, the event, and the key in no output.
import { Conflict, Forbidden, Invalid, NotFound, Unauthorized } from '@scorpion/contracts';
import {
  createOsirisClient,
  createStubOsirisClient,
  type DoiResolver,
  type OsirisClient,
  type OsirisFixture,
} from '@scorpion/integrations';
import {
  OSIRIS_FIXTURE,
  OSIRIS_FIXTURE_IDS,
  OSIRIS_REAL_IDS,
  OSIRIS_REAL_SNAPSHOT,
} from '@scorpion/integrations/fixtures/osiris';
import type { Kernel } from '@scorpion/kernel';
import {
  makeOrganisation,
  makePublication,
  makeRoleAssignment,
  makeService,
  makeUser,
} from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, TEST_SCHEME, useOsiris, type OsirisStarted } from '../test/harness.ts';
import { SYNC_USERNAME } from './account.ts';
import { RUN_FINISHED_EVENT } from './events.ts';
import type { ImportReport } from './import.ts';

const osiris = useOsiris();

const ALIGNER = OSIRIS_FIXTURE_IDS.aligner;
const BROWSER = OSIRIS_FIXTURE_IDS.browser;

/** An activity id (24 hex) from a number. */
const act = (n: number) => `66500000000000000000${n.toString(16).padStart(4, '0')}`;
const doiOf = (n: number, version = '') => `10.5555/imported.${n}${version}`;

/** One activity of a list: a publication with a DOI (default), without one (`doi: null`), or another type. */
interface Activity {
  n: number;
  type?: string;
  doi?: string | null;
}

/** A fixture with the two infrastructures and these activities, every row with only `_id.$oid` as OSIRIS sends it. */
function fixtureOf(lists: Partial<Record<string, Activity[] | object>>): OsirisFixture {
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

const anyId = expect.any(String) as unknown as string;

const publicationsOf = (n: number[]) => n.map((i) => ({ n: i }));

const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

/** A resolver that knows every DOI and counts its lookups (bibliometrics looks an added DOI up at doi.org). */
function countingResolver() {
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

interface Started {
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

async function start(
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
async function run(w: Started) {
  const report = await w.s.imports.importAsSystem();
  if (report.status !== 'ok') throw new Error(`not ok: ${JSON.stringify(report)}`);
  return report;
}

const publications = (w: Started, serviceId?: string) =>
  rows<{ id: string; service_id: string; doi: string; added_by: string | null }>(
    w.s.pool,
    `select id, service_id, doi, added_by from biblio_publication ${serviceId ? 'where service_id = $1' : ''} order by service_id, doi`,
    serviceId ? [serviceId] : [],
  );

const imports = (w: Started, serviceId: string) =>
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

const audit = (w: Started, action: string) =>
  rows<{ actor_user_id: string; subject_id: string }>(
    w.s.pool,
    'select user_id as actor_user_id, subject_id from audit_event where action = $1 order by id',
    [action],
  );

describe('the mirror', () => {
  it('adds a new publication as the account and owns it; one doi.org lookup per DOI added', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2]), [BROWSER]: [{ n: 1 }] }));
    const report = await run(w);

    expect(report.summary).toMatchObject({ added: 3, linked: 0, removed: 0, held: 0 });
    expect(await publications(w)).toEqual(
      [
        { id: anyId, service_id: w.aligner, doi: doiOf(1), added_by: w.syncId },
        { id: anyId, service_id: w.aligner, doi: doiOf(2), added_by: w.syncId },
        { id: anyId, service_id: w.browser, doi: doiOf(1), added_by: w.syncId },
      ].sort((a, b) => `${a.service_id}${a.doi}`.localeCompare(`${b.service_id}${b.doi}`)),
    );
    const [first] = await publications(w, w.aligner);
    expect(await imports(w, w.aligner)).toEqual([
      {
        activity_id: act(1),
        doi: doiOf(1),
        owned: true,
        publication_id: first!.id,
        last_seen_run: report.runId,
      },
      expect.objectContaining({ activity_id: act(2), owned: true }),
    ]);
    // The audit names the account; the shared DOI was looked up once (the second add found its metadata).
    expect((await audit(w, 'bibliometrics.publication.added')).map((e) => e.actor_user_id)).toEqual(
      [w.syncId, w.syncId, w.syncId],
    );
    expect(w.lookups.sort()).toEqual([doiOf(1), doiOf(2)]);
  });

  it('does not own a DOI a person added earlier, and keeps it when OSIRIS drops it', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2]) }));
    const theirs = await makePublication(w.s.pool, {
      serviceId: w.aligner,
      doi: doiOf(1),
      addedBy: w.admin.id,
    });
    const first = await run(w);
    expect(first.summary).toMatchObject({ added: 1, linked: 1 });
    expect(await imports(w, w.aligner)).toEqual([
      expect.objectContaining({ activity_id: act(1), owned: false, publication_id: theirs.id }),
      expect.objectContaining({ activity_id: act(2), owned: true }),
    ]);

    // OSIRIS stops listing it: the person's publication stays, its import row goes.
    w.serve(fixtureOf({ [ALIGNER]: publicationsOf([2]) }));
    const second = await run(w);
    expect(second.summary).toMatchObject({ added: 0, removed: 0, held: 0 });
    expect((await publications(w, w.aligner)).map((p) => p.id)).toContain(theirs.id);
    expect((await imports(w, w.aligner)).map((r) => r.activity_id)).toEqual([act(2)]);
    expect(await audit(w, 'bibliometrics.publication.removed')).toEqual([]);
  });

  it('removes an owned publication OSIRIS drops, as the account', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2, 3]) }));
    await run(w);
    const dropped = (await publications(w, w.aligner)).find((p) => p.doi === doiOf(3))!;
    w.serve(fixtureOf({ [ALIGNER]: publicationsOf([1, 2]) }));
    const second = await run(w);
    expect(second.summary).toMatchObject({ added: 0, removed: 1, held: 0 });
    expect((await publications(w, w.aligner)).map((p) => p.doi)).toEqual([doiOf(1), doiOf(2)]);
    expect((await imports(w, w.aligner)).map((r) => r.activity_id)).toEqual([act(1), act(2)]);
    expect(await audit(w, 'bibliometrics.publication.removed')).toEqual([
      { actor_user_id: w.syncId, subject_id: dropped.id },
    ]);
  });

  it('removes the old DOI and adds the new one when OSIRIS changes it (read again after refetchAfterDays)', async () => {
    let now = new Date('2026-12-14T02:00:00Z');
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2]) }), {
      clock: () => now,
    });
    await run(w);
    w.serve(fixtureOf({ [ALIGNER]: [{ n: 1, doi: doiOf(1, 'b') }, { n: 2 }] }));

    // A week later the detail comes from the cache: the change is not seen yet, nothing is written.
    now = new Date('2026-12-21T02:00:00Z');
    expect((await run(w)).summary).toMatchObject({ added: 0, removed: 0 });

    // After refetchAfterDays (30) it is read again.
    now = new Date('2027-01-18T02:00:00Z');
    const changed = await run(w);
    expect(changed.summary).toMatchObject({ added: 1, removed: 1, held: 0 });
    expect((await publications(w, w.aligner)).map((p) => p.doi)).toEqual([doiOf(1, 'b'), doiOf(2)]);
    expect(await imports(w, w.aligner)).toEqual([
      expect.objectContaining({ activity_id: act(1), doi: doiOf(1, 'b'), owned: true }),
      expect.objectContaining({ activity_id: act(2), doi: doiOf(2), owned: true }),
    ]);
  });

  it('ignores an activity that is no publication, and removes an owned one that stops being one', async () => {
    const w = await start(
      fixtureOf({ [ALIGNER]: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4, type: 'lecture' }] }),
    );
    const first = await run(w);
    expect(first.summary).toMatchObject({ activities: 4, publications: 3, added: 3 });
    expect(w.calls.details).not.toContain(act(4));
    expect((await imports(w, w.aligner)).map((r) => r.activity_id)).toEqual([
      act(1),
      act(2),
      act(3),
    ]);

    w.serve(fixtureOf({ [ALIGNER]: [{ n: 1 }, { n: 2 }, { n: 3, type: 'event' }] }));
    expect((await run(w)).summary).toMatchObject({ removed: 1 });
    expect((await publications(w, w.aligner)).map((p) => p.doi)).toEqual([doiOf(1), doiOf(2)]);
  });

  it('counts a publication without a DOI and never adds it', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: [{ n: 1 }, { n: 2, doi: null }] }));
    const report = await run(w);
    expect(report.summary).toMatchObject({ publications: 2, withDoi: 1, withoutDoi: 1, added: 1 });
    expect(report.problems).toEqual([
      expect.objectContaining({ kind: 'no-doi', activityId: act(2), serviceId: w.aligner }),
    ]);
    expect((await publications(w)).map((p) => p.doi)).toEqual([doiOf(1)]);
    expect((await imports(w, w.aligner)).map((r) => r.activity_id)).toEqual([act(1)]);
  });

  it('adds a publication again that a person removed, owned (D4)', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }));
    await run(w);
    const [mine] = await publications(w, w.aligner);
    const biblio = w.s.kernel.services.get('bibliometrics') as {
      publications: { remove(actor: unknown, service: string, id: string): Promise<void> };
    };
    await biblio.publications.remove(w.s.actorOf(w.admin), w.aligner, mine!.id);

    const next = await run(w);
    expect(next.summary).toMatchObject({ added: 1, removed: 0 });
    const [again] = await publications(w, w.aligner);
    expect(again).toMatchObject({ doi: doiOf(1), added_by: w.syncId });
    expect(again!.id).not.toBe(mine!.id);
    expect(await imports(w, w.aligner)).toEqual([
      expect.objectContaining({ activity_id: act(1), owned: true, publication_id: again!.id }),
    ]);
  });

  it('keeps a publication two activities stand for while one of them is listed', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: [{ n: 1 }, { n: 2, doi: doiOf(1) }] }));
    const first = await run(w);
    expect(first.summary).toMatchObject({ added: 1, linked: 1 });
    const [only] = await publications(w, w.aligner);

    // The activity that added it goes; the other one takes the ownership over.
    w.serve(fixtureOf({ [ALIGNER]: [{ n: 2, doi: doiOf(1) }] }));
    expect((await run(w)).summary).toMatchObject({ removed: 0 });
    expect(await publications(w, w.aligner)).toEqual([only]);
    expect(await imports(w, w.aligner)).toEqual([
      expect.objectContaining({ activity_id: act(2), owned: true, publication_id: only!.id }),
    ]);

    // When that one goes too, the publication goes.
    w.serve(fixtureOf({ [ALIGNER]: [{ n: 3 }] }));
    expect((await run(w)).summary).toMatchObject({ added: 1, removed: 1 });
    expect((await publications(w, w.aligner)).map((p) => p.doi)).toEqual([doiOf(3)]);
  });
});

/**
 * The real client over a fetch that serves the fixture two rows per page, and answers HTTP 503 for every page of an activity list
 * after the first: the list fails halfway.
 */
function failingHalfway(fixture: OsirisFixture): OsirisClient {
  return createOsirisClient({
    baseUrl: 'https://osiris.invalid',
    apiKey: 'stub',
    pageSize: 2,
    attempts: 1,
    sleep: () => Promise.resolve(),
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const path = decodeURIComponent(url.pathname);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 0);
      const page = (body: unknown) => {
        const envelope = body as { data: unknown[] };
        return Response.json({ ...envelope, data: envelope.data.slice(offset, offset + limit) });
      };
      const list = /^\/portfolio\/infrastructure\/(.+)\/activities$/.exec(path);
      if (list && offset >= 2) return Promise.resolve(new Response('down', { status: 503 }));
      if (list)
        return Promise.resolve(
          page(fixture.activities?.[list[1]!] ?? { status: 200, count: 0, data: [] }),
        );
      if (path === '/portfolio/infrastructures')
        return Promise.resolve(page(fixture.infrastructures));
      return Promise.resolve(Response.json(fixture.details?.[path.split('/').pop()!]));
    },
  });
}

describe('the guards: nothing is removed', () => {
  const five = publicationsOf([1, 2, 3, 4, 5]);

  it('when a page fails halfway', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: five }));
    await run(w);
    const before = await publications(w);
    const importsBefore = await imports(w, w.aligner);
    // Only the first page of two rows can be read now: the other three look gone, and are not.
    w.use(failingHalfway(fixtureOf({ [ALIGNER]: five })));
    const report = await run(w);
    expect(report.summary).toMatchObject({ found: 2, skipped: 1, removed: 0, held: 0 });
    expect(report.problems).toEqual([
      expect.objectContaining({
        kind: 'fetch-failed',
        serviceId: w.aligner,
        detail: 'unavailable',
      }),
    ]);
    expect(await publications(w)).toEqual(before);
    expect(await imports(w, w.aligner)).toEqual(importsBefore);
  });

  it('when the list answers body status 404', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: five }));
    await run(w);
    const before = await publications(w);
    w.serve(
      fixtureOf({
        [ALIGNER]: { status: 404, error: 'DataNotFound', msg: 'Infrastructure not found' },
      }),
    );
    const report = await run(w);
    expect(report.summary).toMatchObject({ skipped: 1, removed: 0, held: 0 });
    expect(report.problems).toEqual([
      expect.objectContaining({ kind: 'fetch-failed', serviceId: w.aligner, detail: 'not-found' }),
    ]);
    expect(await publications(w)).toEqual(before);
  });

  it('when an empty list comes where there were five: the removals are held', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: five }));
    const first = await run(w);
    const before = await publications(w);
    w.serve(fixtureOf({ [ALIGNER]: [] }));
    const report = await run(w);
    expect(report.summary).toMatchObject({ added: 0, removed: 0, held: 5 });
    expect(report.held).toHaveLength(5);
    expect(report.problems).toEqual([
      expect.objectContaining({
        kind: 'removals-held',
        serviceId: w.aligner,
        detail: '5 of 5 imported publication(s) to remove: held for an admin',
      }),
    ]);
    expect(await publications(w)).toEqual(before);
    expect(
      await rows(
        w.s.pool,
        'select service_id, decision from osiris_held_removal where run_id = $1',
        [report.runId],
      ),
    ).toEqual(Array(5).fill({ service_id: w.aligner, decision: null }));
    // The held rows are left as they were: not seen in this run.
    expect((await imports(w, w.aligner)).map((r) => r.last_seen_run)).toEqual(
      Array(5).fill(first.runId),
    );
  });

  it('when one row has no readable id', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2, 3]) }));
    await run(w);
    const before = await publications(w);
    const fixture = fixtureOf({ [ALIGNER]: publicationsOf([1]) });
    const list = fixture.activities![ALIGNER] as { count: number; data: object[] };
    list.data.push({ type: 'publication', year: 2026 });
    list.count += 1;
    w.serve(fixture);
    const report = await run(w);
    expect(report.summary).toMatchObject({ badIds: 1, removed: 0, held: 0, blocked: 1 });
    expect(report.problems.map((line) => line.kind)).toEqual(['bad-id', 'removals-blocked']);
    expect(await publications(w)).toEqual(before);
  });

  it.each([
    // [owned, removed by OSIRIS, held]: held when more than holdMinimum (2) AND more than holdShare (0.5) of the owned.
    [3, 2, false], // exactly holdMinimum
    [3, 3, true],
    [8, 4, false], // exactly holdShare
    [8, 5, true],
  ] as const)('at the hold limit: %i owned, %i dropped, held %s', async (owned, dropped, held) => {
    const all = Array.from({ length: owned }, (_, i) => i + 1);
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf(all) }));
    await run(w);
    w.serve(fixtureOf({ [ALIGNER]: publicationsOf(all.slice(dropped)) }));
    const report = await run(w);
    expect(report.summary).toMatchObject(
      held ? { held: dropped, removed: 0 } : { held: 0, removed: dropped },
    );
    expect(await publications(w, w.aligner)).toHaveLength(held ? owned : owned - dropped);
  });

  it('takes holdShare and holdMinimum from the settings', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: five }), {
      settings: { holdShare: 1, holdMinimum: 0 },
    });
    await run(w);
    w.serve(fixtureOf({ [ALIGNER]: [] }));
    expect((await run(w)).summary).toMatchObject({ held: 0, removed: 5 });
  });
});

describe('runs', () => {
  it('writes nothing at a second run over the same OSIRIS, and emits only its own event', async () => {
    const w = await start(OSIRIS_FIXTURE);
    await makePublication(w.s.pool, { serviceId: w.aligner, doi: '10.5555/added.by.a.person' });
    const first = await run(w);
    // a1 (both services), a4 and b1; a2 has no DOI, b2 is hidden, the rest are no publication or unreadable.
    expect(first.summary).toMatchObject({ added: 4, linked: 0, removed: 0, held: 0 });
    const snapshot = async () => ({
      publications: await publications(w),
      audit: await rows(w.s.pool, 'select id from audit_event order by id'),
      imports: await rows<Record<string, unknown>>(
        w.s.pool,
        'select service_id, activity_id, publication_id, doi, owned, first_seen_run from osiris_import order by 1, 2',
      ),
    });
    const before = await snapshot();
    const events = await rows(w.s.pool, 'select id from kernel_outbox');

    const second = await run(w);
    expect(second.summary).toMatchObject({
      added: 0,
      linked: 0,
      removed: 0,
      held: 0,
      writeFailed: 0,
    });
    expect(await snapshot()).toEqual(before);
    const fresh = await rows<{ name: string; payload: { runId: string; mode: string } }>(
      w.s.pool,
      `select name, payload from kernel_outbox where not (id = any($1::uuid[]))`,
      [events.map((e) => (e as { id: string }).id)],
    );
    expect(fresh).toEqual([
      {
        name: RUN_FINISHED_EVENT,
        payload: expect.objectContaining({
          runId: second.runId,
          mode: 'import',
          added: 0,
        }) as unknown,
      },
    ]);
    // Every row was seen by the second run.
    expect(await rows(w.s.pool, 'select distinct last_seen_run from osiris_import')).toEqual([
      { last_seen_run: second.runId },
    ]);
  });

  it('goes on when one service fails: a list that fails, or a write that fails and is rolled back', async () => {
    const w = await start(
      fixtureOf({ [ALIGNER]: { failed: 'timeout' }, [BROWSER]: publicationsOf([7]) }),
    );
    const report = await run(w);
    expect(report.summary).toMatchObject({ skipped: 1, added: 1 });
    expect((await publications(w)).map((p) => [p.service_id, p.doi])).toEqual([
      [w.browser, doiOf(7)],
    ]);

    // The aligner's import rows cannot be written: its publication is rolled back with its row, and the browser goes on.
    await w.s.pool.query(`
      create function osiris_test_refuse() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger osiris_test_refuse before insert on osiris_import
        for each row when (new.service_id = '${w.aligner}') execute function osiris_test_refuse();
    `);
    w.serve(fixtureOf({ [ALIGNER]: publicationsOf([1]), [BROWSER]: publicationsOf([7, 8]) }));
    const second = await run(w);
    expect(second.summary).toMatchObject({ added: 1, writeFailed: 1 });
    expect(second.problems).toEqual([
      expect.objectContaining({ kind: 'write-failed', serviceId: w.aligner, activityId: act(1) }),
    ]);
    expect((await publications(w)).map((p) => [p.service_id, p.doi])).toEqual([
      [w.browser, doiOf(7)],
      [w.browser, doiOf(8)],
    ]);
  });

  it.each([
    ['missing', 'no-account'],
    ['deactivated', 'account-inactive'],
    ['without Admin', 'account-without-admin'],
  ] as const)(
    'stops before any request when the account is %s, and stores the run with the reason',
    async (state, reason) => {
      const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }), { account: 'none' });
      if (state !== 'missing') {
        const user = await makeUser(w.s.pool, {
          username: SYNC_USERNAME,
          status: state === 'deactivated' ? 'deactivated' : 'active',
        });
        await makeRoleAssignment(w.s.pool, user, state === 'deactivated' ? 'admin' : 'user');
      }
      const report = await w.s.imports.importAsSystem();
      expect(report).toEqual({ status: 'failed', runId: expect.any(String) as unknown, reason });
      expect(w.calls).toEqual({ infrastructures: 0, activities: [], details: [] });
      expect(await rows(w.s.pool, 'select mode, error from osiris_run')).toEqual([
        { mode: 'import', error: reason },
      ]);
      expect(
        await rows(
          w.s.pool,
          `select payload->>'failed' as failed from kernel_outbox where name = $1`,
          [RUN_FINISHED_EVENT],
        ),
      ).toEqual([{ failed: reason }]);
      expect(await publications(w)).toEqual([]);
      const printed = await w.s.command('osiris-import');
      expect(printed.code).toBe(1);
      expect(printed.err.join('\n')).toMatch(/osiris-sync/);
    },
  );

  it.each([
    ['without the key', { key: null }, 'no-key'],
    ['without the address', { baseUrl: '' }, 'no-base-url'],
  ] as const)(
    'does nothing %s: no request, no run row, no event',
    async (_label, options, status) => {
      const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }), options);
      expect(await w.s.imports.importAsSystem()).toEqual({ status });
      expect(w.calls).toEqual({ infrastructures: 0, activities: [], details: [] });
      expect(await rows(w.s.pool, 'select * from osiris_run')).toEqual([]);
      expect(await rows(w.s.pool, `select * from kernel_outbox where emitter = 'osiris'`)).toEqual(
        [],
      );
      const printed = await w.s.command('osiris-import');
      expect(printed.code).toBe(2);
      expect(printed.err).toHaveLength(1);
    },
  );

  it('prints the counts with osiris-import, and never stores, reports, prints or logs the key', async () => {
    const w = await start(OSIRIS_FIXTURE);
    const report: ImportReport = await w.s.imports.importAsSystem();
    w.serve({
      ...OSIRIS_FIXTURE,
      activities: { ...OSIRIS_FIXTURE.activities, [BROWSER]: { failed: 'unauthorized' } },
    });
    const printed = await w.s.command('osiris-import');
    expect(printed.code).toBe(0);
    expect(printed.out).toContain(
      'Written: added 0, linked to a publication the service listed already 0, removed 0; held for an admin 0; failed writes 0; services whose removals were stopped 0.',
    );
    const stored = await rows(
      w.s.pool,
      `select r.*, p.*, h.* from osiris_run r left join osiris_problem p on p.run_id = r.id
       left join osiris_held_removal h on h.run_id = r.id`,
    );
    const outbox = await rows(w.s.pool, 'select payload from kernel_outbox');
    const audits = await rows(w.s.pool, 'select * from audit_event');
    const job = await w.s.runJob('osiris.import');
    for (const text of [
      JSON.stringify(report),
      JSON.stringify(printed),
      JSON.stringify(stored),
      JSON.stringify(outbox),
      JSON.stringify(audits),
      JSON.stringify(job),
      w.s.logLines.join(''),
    ])
      expect(text).not.toContain(TEST_KEY);
  });
});

describe('the job osiris.import', () => {
  it('logs one line and does nothing without the key: no request, no run row', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }), { key: null });
    const { result, info } = await w.s.runJob('osiris.import');
    expect(result).toEqual({ ran: false });
    expect(info).toEqual([
      'osiris: no OSIRIS key is stored (secret osiris.api-key), so the import did nothing',
    ]);
    expect(w.calls).toEqual({ infrastructures: 0, activities: [], details: [] });
    expect(await rows(w.s.pool, 'select * from osiris_run')).toEqual([]);
  });

  it('logs one line and does nothing without the address', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }), { baseUrl: '' });
    const { result, info } = await w.s.runJob('osiris.import');
    expect(result).toEqual({ ran: false });
    expect(info).toEqual(['osiris: no OSIRIS address is set, so the import did nothing']);
    expect(await rows(w.s.pool, 'select * from osiris_run')).toEqual([]);
  });

  it('imports and answers the counts', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2]) }));
    const { result } = await w.s.runJob('osiris.import');
    expect(result).toMatchObject({ ran: true, added: 2, removed: 0, held: 0, idFallbacks: 2 });
  });

  it('fails, so pg-boss tries again, when the account cannot write', async () => {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1]) }), { account: 'none' });
    await expect(w.s.runJob('osiris.import')).rejects.toThrow(/no-account/);
  });
});

describe('the held removals', () => {
  /** Five imported, then an empty list: five held removals of the aligner in the second run. */
  async function heldWorld() {
    const w = await start(fixtureOf({ [ALIGNER]: publicationsOf([1, 2, 3, 4, 5]) }));
    await run(w);
    w.serve(fixtureOf({ [ALIGNER]: [] }));
    const heldRun = await run(w);
    expect(heldRun.summary.held).toBe(5);
    return { w, runId: heldRun.runId };
  }
  const anonymous = { kind: 'anonymous' } as const;

  it('releaseHeld removes them as the admin who released them, and names that admin in the audit', async () => {
    const { w, runId } = await heldWorld();
    const removing = await publications(w, w.aligner);
    const outcome = await w.s.held.releaseHeld(
      w.s.actorOf(w.admin),
      runId,
      w.aligner.toUpperCase(),
    );
    expect(outcome).toEqual({ removed: 5, kept: 0, gone: 0, stale: 0 });
    expect(await publications(w, w.aligner)).toEqual([]);
    expect(await imports(w, w.aligner)).toEqual([]);
    expect(
      (await audit(w, 'bibliometrics.publication.removed')).map((e) => e.actor_user_id),
    ).toEqual(Array(5).fill(w.admin.id));
    expect(
      (await audit(w, 'bibliometrics.publication.removed')).map((e) => e.subject_id).sort(),
    ).toEqual(removing.map((p) => p.id).sort());
    expect(await audit(w, 'osiris.held.released')).toEqual([
      { actor_user_id: w.admin.id, subject_id: runId },
    ]);
    expect(
      await rows(
        w.s.pool,
        'select distinct decision, decided_by from osiris_held_removal where run_id = $1',
        [runId],
      ),
    ).toEqual([{ decision: 'released', decided_by: w.admin.id }]);
    // Decided once.
    await expect(
      w.s.held.dismissHeld(w.s.actorOf(w.admin), runId, w.aligner),
    ).rejects.toBeInstanceOf(Conflict);
  });

  it('dismissHeld keeps them, and the import never removes them', async () => {
    const { w, runId } = await heldWorld();
    const kept = await publications(w, w.aligner);
    expect(await w.s.held.dismissHeld(w.s.actorOf(w.admin), runId, w.aligner)).toEqual({
      removed: 0,
      kept: 5,
      gone: 0,
      stale: 0,
    });
    expect((await imports(w, w.aligner)).map((r) => r.owned)).toEqual(Array(5).fill(false));
    expect(await audit(w, 'osiris.held.dismissed')).toEqual([
      { actor_user_id: w.admin.id, subject_id: runId },
    ]);
    const next = await run(w);
    expect(next.summary).toMatchObject({ removed: 0, held: 0 });
    expect(await publications(w, w.aligner)).toEqual(kept);
  });

  it('counts what a person removed meanwhile as gone', async () => {
    const { w, runId } = await heldWorld();
    const [first] = await publications(w, w.aligner);
    const biblio = w.s.kernel.services.get('bibliometrics') as {
      publications: { remove(actor: unknown, service: string, id: string): Promise<void> };
    };
    await biblio.publications.remove(w.s.actorOf(w.admin), w.aligner, first!.id);
    expect(await w.s.held.releaseHeld(w.s.actorOf(w.admin), runId, w.aligner)).toEqual({
      removed: 4,
      kept: 0,
      gone: 1,
      stale: 0,
    });
    expect(await imports(w, w.aligner)).toEqual([]);
  });

  it('leaves alone what a later run saw again', async () => {
    const { w, runId } = await heldWorld();
    // OSIRIS lists them again: a later run sees them, and they are no longer to remove.
    w.serve(fixtureOf({ [ALIGNER]: publicationsOf([1, 2, 3, 4, 5]) }));
    expect((await run(w)).summary).toMatchObject({ added: 0, removed: 0 });
    expect(await w.s.held.releaseHeld(w.s.actorOf(w.admin), runId, w.aligner)).toEqual({
      removed: 0,
      kept: 0,
      gone: 0,
      stale: 5,
    });
    expect(await publications(w, w.aligner)).toHaveLength(5);
    expect((await imports(w, w.aligner)).map((r) => r.owned)).toEqual(Array(5).fill(true));
  });

  it('refuses a caller without osiris.admin (403) and an anonymous one (401), and changes nothing [ASVS-8.2.1]', async () => {
    const { w, runId } = await heldWorld();
    const before = await publications(w);
    const held = w.s.held;
    for (const decide of [
      (...a: Parameters<typeof held.releaseHeld>) => held.releaseHeld(...a),
      (...a: Parameters<typeof held.dismissHeld>) => held.dismissHeld(...a),
    ]) {
      await expect(decide(w.s.actorOf(w.plain), runId, w.aligner)).rejects.toBeInstanceOf(
        Forbidden,
      );
      await expect(decide(anonymous, runId, w.aligner)).rejects.toBeInstanceOf(Unauthorized);
    }
    expect(await publications(w)).toEqual(before);
    expect(
      await rows(w.s.pool, 'select 1 from osiris_held_removal where decision is not null'),
    ).toEqual([]);
  });

  it('answers 422 for an id that is no UUID and 404 for a run that held nothing of the service', async () => {
    const { w, runId } = await heldWorld();
    const admin = w.s.actorOf(w.admin);
    await expect(w.s.held.releaseHeld(admin, 'run', w.aligner)).rejects.toBeInstanceOf(Invalid);
    await expect(w.s.held.releaseHeld(admin, runId, 'service')).rejects.toBeInstanceOf(Invalid);
    await expect(w.s.held.releaseHeld(admin, runId, w.browser)).rejects.toBeInstanceOf(NotFound);
    await expect(
      w.s.held.dismissHeld(admin, crypto.randomUUID(), w.aligner),
    ).rejects.toBeInstanceOf(NotFound);
  });

  it('rolls back every removal of a release when the decision cannot be stored', async () => {
    const { w, runId } = await heldWorld();
    const before = await publications(w);
    await w.s.pool.query(`
      create function osiris_test_fail() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger osiris_test_fail before update on osiris_held_removal
        for each row execute function osiris_test_fail();
    `);
    await expect(w.s.held.releaseHeld(w.s.actorOf(w.admin), runId, w.aligner)).rejects.toThrow();
    expect(await publications(w)).toEqual(before);
    expect(await imports(w, w.aligner)).toHaveLength(5);
    expect(await audit(w, 'bibliometrics.publication.removed')).toEqual([]);
    expect(await audit(w, 'osiris.held.released')).toEqual([]);
  });
});

describe("§9's done when, over the real snapshot of the de.NBI OSIRIS", () => {
  it('adds what OSIRIS lists, writes nothing at the second run, and removes a publication whose activity loses the tag', async () => {
    const lookups = countingResolver();
    const stubs = [createStubOsirisClient(OSIRIS_REAL_SNAPSHOT)];
    let services: { cats: string; aceseq: string } | undefined;
    const s = await osiris.start({
      client: () => stubs[stubs.length - 1]!,
      resolver: lookups.resolver,
      prepare: async (pool) => {
        const provider = await makeOrganisation(pool, { type: 'provider' });
        const cats = await makeService(pool, {
          provider: provider.id,
          identifiers: { [TEST_SCHEME]: OSIRIS_REAL_IDS.cats },
        });
        const aceseq = await makeService(pool, {
          provider: provider.id,
          identifiers: { [TEST_SCHEME]: OSIRIS_REAL_IDS.aceseq },
        });
        services = { cats: cats.id, aceseq: aceseq.id };
        return undefined;
      },
    });
    await s.account.ensureAccountAsSystem();
    const first = await s.imports.importAsSystem();
    if (first.status !== 'ok') throw new Error('not ok');
    expect(first.summary).toMatchObject({
      services: 2,
      infrastructures: 5,
      unclaimed: 3,
      found: 2,
      activities: 19,
      publications: 19,
      withDoi: 18,
      withoutDoi: 1,
      idFallbacks: 19,
      added: 18,
      removed: 0,
    });
    // The cost of a first run: one doi.org lookup per DOI added.
    expect(lookups.calls).toHaveLength(18);
    const count = async () =>
      (
        await rows<{ n: number }>(
          s.pool,
          'select count(*)::int as n from biblio_publication where service_id = $1',
          [services!.cats],
        )
      )[0]!.n;
    expect(await count()).toBe(18);

    const audits = await rows(s.pool, 'select id from audit_event');
    const second = await s.imports.importAsSystem();
    expect(second).toMatchObject({ status: 'ok', summary: { added: 0, removed: 0, held: 0 } });
    expect(await rows(s.pool, 'select id from audit_event')).toEqual(audits);

    // One activity loses its infrastructure tag in OSIRIS: it leaves the list, and its publication goes at the next run.
    const list = OSIRIS_REAL_SNAPSHOT.activities![OSIRIS_REAL_IDS.cats] as {
      count: number;
      data: { _id: { $oid: string } }[];
    };
    const untagged = '691ee05d419a9256bb0e3222';
    stubs.push(
      createStubOsirisClient({
        ...OSIRIS_REAL_SNAPSHOT,
        activities: {
          ...OSIRIS_REAL_SNAPSHOT.activities,
          [OSIRIS_REAL_IDS.cats]: {
            ...list,
            count: list.count - 1,
            data: list.data.filter((row) => row._id.$oid !== untagged),
          },
        },
      }),
    );
    const third = await s.imports.importAsSystem();
    expect(third).toMatchObject({ status: 'ok', summary: { added: 0, removed: 1, held: 0 } });
    expect(await count()).toBe(17);
    expect(
      await rows(s.pool, 'select 1 from biblio_publication where doi = $1', [
        '10.1093/database/baaf048',
      ]),
    ).toEqual([]);
  });
});
