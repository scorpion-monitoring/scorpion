// The dry run against real Postgres with the stubbed OSIRIS (the invented fixture snapshot, docs/osiris-publications-plan.md §3):
// what it counts and reports, each problem kind, a service whose id OSIRIS does not list, that it writes no publication, that it
// fills the activity cache and reads an activity again only after `refetchAfterDays`, that it emits `osiris.run.finished`, that it
// does nothing without the key or the address, that the store is one transaction, and that the key ends up nowhere.
import { createStubOsirisClient, type OsirisFixture } from '@scorpion/integrations';
import { OSIRIS_FIXTURE, OSIRIS_FIXTURE_IDS } from '@scorpion/integrations/fixtures/osiris';
import type { Kernel } from '@scorpion/kernel';
import { makeOrganisation, makePublication, makeService } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, TEST_SCHEME, useOsiris } from '../test/harness.ts';
import { RUN_FINISHED_EVENT, runFinishedSchema } from './events.ts';

const osiris = useOsiris();

/** An SRP id that OSIRIS does not list. */
const UNLISTED = 'a0000000-0000-4000-8000-000000000009';
const A1 = '6650000000000000000000a1';
const A2 = '6650000000000000000000a2';
const A4 = '6650000000000000000000a4';
const B1 = '6650000000000000000000b1';
const B2 = '6650000000000000000000b2';

const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

/** Three services with an SRP id (two OSIRIS lists, one it does not), one without, and a publication a person added. */
async function world(pool: Kernel['pool']) {
  const provider = await makeOrganisation(pool, { type: 'provider' });
  const aligner = await makeService(pool, {
    provider: provider.id,
    identifiers: { [TEST_SCHEME]: OSIRIS_FIXTURE_IDS.aligner },
  });
  const browser = await makeService(pool, {
    provider: provider.id,
    identifiers: { [TEST_SCHEME]: OSIRIS_FIXTURE_IDS.browser },
  });
  const unlisted = await makeService(pool, {
    provider: provider.id,
    identifiers: { [TEST_SCHEME]: UNLISTED },
  });
  const without = await makeService(pool, { provider: provider.id });
  await makePublication(pool, { serviceId: aligner.id, doi: '10.5555/added.by.a.person' });
  return { aligner: aligner.id, browser: browser.id, unlisted: unlisted.id, without: without.id };
}

/** Starts with the fixture stub (or a variant of it) over the world above. */
async function start(fixture: OsirisFixture = OSIRIS_FIXTURE, extra: { clock?: () => Date } = {}) {
  const stub = createStubOsirisClient(fixture);
  const configs: unknown[] = [];
  let ids: Awaited<ReturnType<typeof world>> | undefined;
  const s = await osiris.start({
    client: (config) => {
      configs.push(config);
      return stub;
    },
    prepare: async (pool) => {
      ids = await world(pool);
      return undefined;
    },
    ...extra,
  });
  return { s, stub, ids: ids!, configs };
}

const publications = (pool: Kernel['pool']) =>
  rows<{ service_id: string; doi: string }>(
    pool,
    'select service_id, doi from biblio_publication order by doi',
  );

describe('dryRunAsSystem', () => {
  it('counts the services, activities and publications and writes no publication [osiris-dry-run]', async () => {
    const { s, stub, ids, configs } = await start();
    const before = await publications(s.pool);

    const report = await s.runs.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error(`not ok: ${JSON.stringify(report)}`);

    expect(configs).toEqual([{ baseUrl: 'https://osiris.example.org', apiKey: TEST_KEY }]);
    expect(report.summary).toEqual({
      scheme: 'denbi',
      services: 3,
      infrastructures: 3,
      unclaimed: 1,
      found: 2,
      notInOsiris: 1,
      skipped: 0,
      activities: 8,
      badIds: 1,
      badRows: 0,
      // Every row of the current OSIRIS release, but the one that has an `id` already.
      idFallbacks: 7,
      publications: 6,
      withDoi: 4,
      withoutDoi: 1,
      notFound: 1,
      detailFailed: 0,
      affiliated: 4,
      added: 0,
      removed: 0,
      held: 0,
      // a1 is listed by both services and read once.
      details: { fetched: 5, cached: 0 },
    });
    // The service whose id OSIRIS does not list is not asked for; the one without an id is not visited.
    expect(stub.calls.activities).toEqual([OSIRIS_FIXTURE_IDS.aligner, OSIRIS_FIXTURE_IDS.browser]);
    expect(stub.calls.details.sort()).toEqual([A1, A2, A4, B1, B2].sort());

    expect(
      report.problems.map(({ kind, serviceId, infrastructureId, activityId }) => ({
        kind,
        serviceId,
        infrastructureId,
        activityId,
      })),
    ).toEqual([
      {
        kind: 'bad-id',
        serviceId: ids.aligner,
        infrastructureId: OSIRIS_FIXTURE_IDS.aligner,
        activityId: null,
      },
      {
        kind: 'no-doi',
        serviceId: ids.aligner,
        infrastructureId: OSIRIS_FIXTURE_IDS.aligner,
        activityId: A2,
      },
      {
        kind: 'fetch-failed',
        serviceId: ids.browser,
        infrastructureId: OSIRIS_FIXTURE_IDS.browser,
        activityId: B2,
      },
      {
        kind: 'not-in-osiris',
        serviceId: ids.unlisted,
        infrastructureId: UNLISTED,
        activityId: null,
      },
    ]);

    // The run and its problems are stored; no publication was written.
    const [run] = await rows<Record<string, unknown>>(s.pool, 'select * from osiris_run');
    expect(run).toMatchObject({
      id: report.runId,
      mode: 'dry',
      error: null,
      services: 3,
      found: 2,
      skipped: 0,
      activities: 8,
      publications: 6,
      without_doi: 1,
      added: 0,
      removed: 0,
      held: 0,
      id_fallbacks: 7,
      problems: 4,
    });
    expect(run!.summary).toMatchObject({ withDoi: 4, notInOsiris: 1, idFallbacks: 7 });
    expect(
      await rows(s.pool, 'select kind from osiris_problem where run_id = $1 order by kind', [
        report.runId,
      ]),
    ).toEqual([
      { kind: 'bad-id' },
      { kind: 'fetch-failed' },
      { kind: 'no-doi' },
      { kind: 'not-in-osiris' },
    ]);
    expect(await publications(s.pool)).toEqual(before);
    expect(before).toEqual([{ service_id: ids.aligner, doi: '10.5555/added.by.a.person' }]);

    // One event, of the run, with ids and counts only; nothing else went to the outbox.
    const events = await rows<{ name: string; payload: unknown }>(
      s.pool,
      `select name, payload from kernel_outbox where emitter = 'osiris'`,
    );
    expect(events).toEqual([
      {
        name: RUN_FINISHED_EVENT,
        payload: {
          runId: report.runId,
          mode: 'dry',
          failed: null,
          services: 3,
          found: 2,
          skipped: 0,
          publications: 6,
          added: 0,
          removed: 0,
          held: 0,
          idFallbacks: 7,
          problems: 4,
        },
      },
    ]);
    expect(runFinishedSchema.safeParse(events[0]!.payload).success).toBe(true);
    expect(await rows(s.pool, 'select * from osiris_import')).toEqual([]);
  });

  it('fills the cache with normalised DOIs and reads an activity again only after refetchAfterDays', async () => {
    let now = new Date('2026-12-10T12:00:00Z');
    const { s, stub } = await start(OSIRIS_FIXTURE, { clock: () => now });
    await s.runs.dryRunAsSystem();
    expect(
      await rows(
        s.pool,
        'select activity_id, state, doi, pubmed, title, affiliated from osiris_activity order by activity_id',
      ),
    ).toEqual([
      {
        activity_id: A1,
        state: 'ok',
        doi: '10.5555/invented.0001',
        pubmed: null,
        title: 'Invented publication one',
        affiliated: true,
      },
      {
        activity_id: A2,
        state: 'no-doi',
        doi: null,
        pubmed: null,
        title: 'Invented report without a DOI',
        affiliated: false,
      },
      {
        activity_id: A4,
        state: 'ok',
        doi: '10.5555/invented.0004',
        pubmed: '99999999',
        title: 'Invented publication with both ids',
        affiliated: true,
      },
      {
        activity_id: B1,
        state: 'ok',
        doi: '10.5555/invented.0101',
        pubmed: null,
        title: 'Invented publication with a DOI link',
        affiliated: true,
      },
      {
        activity_id: B2,
        state: 'not-found',
        doi: null,
        pubmed: null,
        title: null,
        affiliated: null,
      },
    ]);

    // A second run the next day: everything comes from the cache.
    stub.calls.details.length = 0;
    now = new Date('2026-12-11T12:00:00Z');
    const second = await s.runs.dryRunAsSystem();
    expect(stub.calls.details).toEqual([]);
    expect(second).toMatchObject({
      status: 'ok',
      summary: { details: { fetched: 0, cached: 5 }, withDoi: 4 },
    });

    // After refetchAfterDays (30), every activity is read again, one with a DOI too: OSIRIS may change or drop a DOI.
    now = new Date('2027-01-12T12:00:00Z');
    const third = await s.runs.dryRunAsSystem();
    expect(stub.calls.details.sort()).toEqual([A1, A2, A4, B1, B2]);
    expect(third).toMatchObject({ status: 'ok', summary: { details: { fetched: 5, cached: 0 } } });
    expect(await rows(s.pool, 'select count(*)::int as runs from osiris_run')).toEqual([
      { runs: 3 },
    ]);
  });

  it('skips a service whose activity list fails and goes on, and reports a failed detail without replacing a cache row', async () => {
    const { s, ids } = await start({
      ...OSIRIS_FIXTURE,
      activities: {
        ...OSIRIS_FIXTURE.activities,
        [OSIRIS_FIXTURE_IDS.browser]: { failed: 'timeout' },
      },
      details: { ...OSIRIS_FIXTURE.details, [A1]: { failed: 'network' } },
    });
    const report = await s.runs.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    expect(report.summary).toMatchObject({
      found: 2,
      skipped: 1,
      publications: 3,
      withDoi: 1,
      detailFailed: 1,
    });
    expect(report.problems.filter((line) => line.kind === 'fetch-failed')).toEqual([
      {
        serviceId: ids.aligner,
        infrastructureId: OSIRIS_FIXTURE_IDS.aligner,
        activityId: A1,
        kind: 'fetch-failed',
        detail: 'network',
      },
      {
        serviceId: ids.browser,
        infrastructureId: OSIRIS_FIXTURE_IDS.browser,
        activityId: null,
        kind: 'fetch-failed',
        detail: 'timeout',
      },
    ]);
    expect(
      await rows(s.pool, 'select state from osiris_activity where activity_id = $1', [A1]),
    ).toEqual([{ state: 'failed' }]);
  });

  it('reports a row of the infrastructure list of a wrong shape as bad-row', async () => {
    const { s } = await start({
      ...OSIRIS_FIXTURE,
      infrastructures: {
        status: 200,
        count: 2,
        data: [{ id: OSIRIS_FIXTURE_IDS.aligner, name: 7 }, { id: OSIRIS_FIXTURE_IDS.browser }],
      },
    });
    const report = await s.runs.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    expect(report.summary).toMatchObject({ found: 1, notInOsiris: 2, badRows: 1 });
    expect(report.problems.find((line) => line.kind === 'bad-row')).toMatchObject({
      serviceId: null,
      infrastructureId: OSIRIS_FIXTURE_IDS.aligner,
      detail: expect.stringContaining('name') as unknown,
    });
  });

  it('reports a row of a wrong shape as bad-row with its id', async () => {
    const { s } = await start({
      ...OSIRIS_FIXTURE,
      activities: {
        [OSIRIS_FIXTURE_IDS.aligner]: {
          status: 200,
          count: 1,
          data: [{ _id: { $oid: A1 }, type: 'publication', month: 13 }],
        },
      },
    });
    const report = await s.runs.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    expect(report.summary).toMatchObject({ badRows: 1, activities: 0, publications: 0 });
    expect(report.problems.find((line) => line.kind === 'bad-row')).toMatchObject({
      activityId: A1,
      detail: expect.stringContaining('month') as unknown,
    });
  });

  it('reads the scheme its setting names, and nothing for a scheme no module contributes', async () => {
    const stub = createStubOsirisClient(OSIRIS_FIXTURE);
    const s = await osiris.start({
      client: () => stub,
      prepare: async (pool) => {
        await world(pool);
        return { identifierScheme: 'biotools' };
      },
    });
    const report = await s.runs.dryRunAsSystem();
    expect(report).toMatchObject({
      status: 'ok',
      summary: { scheme: 'biotools', services: 0, found: 0, unclaimed: 3 },
    });
    expect(stub.calls.activities).toEqual([]);
  });

  it('stores a run with the reason when the infrastructure list cannot be read, and writes nothing else', async () => {
    const { s, stub } = await start({ infrastructures: { failed: 'unauthorized' } });
    const report = await s.runs.dryRunAsSystem();
    expect(report).toEqual({
      status: 'failed',
      runId: expect.any(String) as unknown,
      reason: 'unauthorized',
    });
    expect(await rows(s.pool, 'select mode, error, services, found from osiris_run')).toEqual([
      { mode: 'dry', error: 'unauthorized', services: 3, found: 0 },
    ]);
    expect(
      await rows(s.pool, `select payload->>'failed' as failed from kernel_outbox where name = $1`, [
        RUN_FINISHED_EVENT,
      ]),
    ).toEqual([{ failed: 'unauthorized' }]);
    expect(stub.calls.activities).toEqual([]);
    expect(await rows(s.pool, 'select * from osiris_activity')).toEqual([]);
  });

  it.each([
    ['without the key', { key: null }, 'no-key'],
    ['with an empty key', { key: '  ' }, 'no-key'],
    ['without the address', { baseUrl: '' }, 'no-base-url'],
  ] as const)('does nothing %s: no request, no run row', async (_label, options, status) => {
    const stub = createStubOsirisClient(OSIRIS_FIXTURE);
    const s = await osiris.start({ client: () => stub, ...options });
    expect(await s.runs.dryRunAsSystem()).toEqual({ status });
    expect(stub.calls).toEqual({ infrastructures: 0, activities: [], details: [] });
    expect(await rows(s.pool, 'select * from osiris_run')).toEqual([]);
    expect(
      await rows(s.pool, 'select * from kernel_outbox where emitter = $1', ['osiris']),
    ).toEqual([]);
  });

  it('deletes the runs older than the retention', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const { s } = await start(OSIRIS_FIXTURE, { clock: () => now });
    const first = await s.runs.dryRunAsSystem();
    now = new Date('2026-04-15T00:00:00Z');
    const second = await s.runs.dryRunAsSystem();
    expect(await rows(s.pool, 'select id from osiris_run')).toEqual([
      { id: (second as { runId: string }).runId },
    ]);
    expect(
      await rows(s.pool, 'select 1 from osiris_problem where run_id = $1', [
        (first as { runId: string }).runId,
      ]),
    ).toEqual([]);
  });

  it('stores the run and its problems together or not at all (rollback)', async () => {
    const { s } = await start();
    await s.pool.query(`
      create function osiris_test_fail() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger osiris_test_fail before insert on osiris_problem
        for each row execute function osiris_test_fail();
    `);
    await expect(s.runs.dryRunAsSystem()).rejects.toThrow(/insert into "osiris_problem"/);
    expect(await rows(s.pool, 'select * from osiris_run')).toEqual([]);
    expect(
      await rows(s.pool, 'select * from kernel_outbox where emitter = $1', ['osiris']),
    ).toEqual([]);
  });

  it('never stores, reports or logs the key', async () => {
    const { s } = await start({
      ...OSIRIS_FIXTURE,
      activities: {
        ...OSIRIS_FIXTURE.activities,
        [OSIRIS_FIXTURE_IDS.browser]: { failed: 'unauthorized' },
      },
    });
    const report = await s.runs.dryRunAsSystem();
    const printed = await s.command('osiris-dry-run');
    const stored = await rows(
      s.pool,
      `select r.*, p.* from osiris_run r left join osiris_problem p on p.run_id = r.id`,
    );
    for (const text of [
      JSON.stringify(report),
      JSON.stringify(printed),
      JSON.stringify(stored),
      s.logLines.join(''),
    ])
      expect(text).not.toContain(TEST_KEY);
  });
});
