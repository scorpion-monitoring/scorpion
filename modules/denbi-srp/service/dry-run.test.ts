// The dry run against real Postgres with the stubbed SRP (the invented fixture snapshot): what it counts, matches and
// reports, that it writes no service and emits nothing but its own event, that a failure is stored, that old runs go, that
// the store is one transaction, and that the key ends up nowhere.
import { createStubSrpClient, type SrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import type { Kernel } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { makeOrganisation, makeService } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, useSrp } from '../test/harness.ts';
import type { ClientConfig } from './dry-run.ts';
import { RUN_FINISHED_EVENT } from './events.ts';

const srp = useSrp();
const fixtures = () => createStubSrpClient(SRP_FIXTURE_PAGES);

/** Providers, a consortium, existing services, and the settings that name them. */
async function world(pool: Kernel['pool'], extra: Record<string, unknown> = {}) {
  const university = await makeOrganisation(pool, {
    type: 'provider',
    name: 'University of Exampleton',
  });
  const institute = await makeOrganisation(pool, {
    type: 'provider',
    name: 'Institute of Imaginary Biology',
  });
  const consortium = await makeOrganisation(pool, {
    type: 'consortium',
    name: 'Example Consortium',
  });
  await makeService(pool, { name: 'Fictional Sequence Aligner', provider: university.id });
  await makeService(pool, { name: 'Demo Genome Browsr', provider: institute.id });
  await makeService(pool, { name: 'Something Else Entirely', provider: institute.id });
  return {
    ids: { university: university.id, institute: institute.id, consortium: consortium.id },
    settings: {
      institutes: [
        { label: 'University of Exampleton', organisationId: university.id },
        { label: 'Institute of Imaginary Biology', organisationId: institute.id },
        { label: 'IIB', organisationId: institute.id },
      ],
      serviceCenters: [
        { serviceCenterId: 'c0000000-0000-4000-8000-000000000001', organisationId: consortium.id },
      ],
      categorySets: [
        { categoryId: 3, kpiSet: 'data' },
        { categoryId: 5, kpiSet: 'training' },
        { categoryId: 7, kpiSet: 'tools' },
      ],
      ...extra,
    },
  };
}

const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

describe('dryRunAsSystem', () => {
  it('maps, matches and reports every record, and writes no service [srp-dry-run]', async () => {
    let ids: Awaited<ReturnType<typeof world>>['ids'] | undefined;
    const s = await srp.start({
      client: fixtures,
      prepare: async (pool) => {
        const made = await world(pool);
        ids = made.ids;
        return made.settings;
      },
    });
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    const before = await services.listProviderIdsAsSystem();
    const servicesBefore = await services.listByOrganisationAsSystem(ids!.institute);

    const report = await s.srp.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error(`not ok: ${JSON.stringify(report)}`);

    expect(report.seen).toBe(11);
    expect(report.summary).toMatchObject({ count: 11, pages: 2, invalid: 1 });
    expect(report.summary.statuses).toEqual([
      { status: 'approved', records: 4, action: 'update' },
      { status: 'archived', records: 1, action: null },
      { status: 'deprecated', records: 1, action: 'terminate' },
      { status: 'draft', records: 1, action: 'hold' },
      { status: 'rejected', records: 1, action: 'report' },
      { status: 'submitted', records: 1, action: 'hold' },
      { status: 'under_review', records: 1, action: 'hold' },
    ]);
    // Nothing is linked yet and new services are off: the four approved records wait for the matching.
    expect(report.summary.outcomes).toEqual({
      create: 0,
      update: 0,
      terminate: 0,
      keep: 0,
      wait: 4,
      skip: 6,
    });
    expect(report.summary.matches).toEqual({ exact: 1, close: 1, none: 2 });
    // The aligner is in categories 7 and 3: the set of 3, and the indicators of 7's set as extras, without a problem line.
    expect(report.summary.withExtras).toBe(1);
    expect(report.matchRows.map((row) => [row.name, row.match, row.suggestions[0]?.name])).toEqual([
      ['Fictional Sequence Aligner', 'exact', 'Fictional Sequence Aligner'],
      ['Demo Genome Browser', 'close', 'Demo Genome Browsr'],
      ['Toolbox of Example Tools', 'none', undefined],
      ['Unmapped Institute Tool', 'none', undefined],
    ]);
    expect(report.summary.categories).toEqual([
      { id: 3, name: 'Data resources', records: 3, kpiSet: 'data' },
      { id: 5, name: 'Training', records: 2, kpiSet: 'training' },
      { id: 7, name: 'Tools', records: 4, kpiSet: 'tools' },
      { id: 12, name: 'Toolbox', records: 2, kpiSet: null },
    ]);
    expect(report.summary.institutes).toEqual([
      { label: 'University of Exampleton', records: 4, provider: 'University of Exampleton' },
      {
        label: 'Institute of Imaginary Biology',
        records: 2,
        provider: 'Institute of Imaginary Biology',
      },
      { label: 'Example Unknown Institute', records: 1, provider: null },
      { label: 'Exampleton University Hospital', records: 1, provider: null },
      { label: 'IIB', records: 1, provider: 'Institute of Imaginary Biology' },
    ]);
    expect(report.summary.serviceCenters).toEqual([
      {
        id: 'c0000000-0000-4000-8000-000000000001',
        shortName: 'EXC',
        records: 2,
        consortium: 'Example Consortium',
      },
      {
        id: 'c0000000-0000-4000-8000-000000000002',
        shortName: 'IMC',
        records: 1,
        consortium: null,
      },
      {
        id: 'c0000000-0000-4000-8000-000000000009',
        shortName: 'UNK',
        records: 1,
        consortium: null,
      },
    ]);
    expect(report.problems.map((p) => [p.serviceName, p.kind])).toEqual([
      [null, 'invalid-record'],
      ['Fictional Sequence Aligner', 'waiting-for-matching'],
      ['Demo Genome Browser', 'waiting-for-matching'],
      ['Demo Genome Browser', 'several-licences'],
      ['Demo Genome Browser', 'unknown-service-center'],
      ['Toolbox of Example Tools', 'waiting-for-matching'],
      ['Toolbox of Example Tools', 'no-mapped-category'],
      ['Specimen Annotation Service', 'unknown-status'],
      ['Unmapped Institute Tool', 'waiting-for-matching'],
      ['Unmapped Institute Tool', 'field-rejected'],
      ['Unmapped Institute Tool', 'unknown-host-institute'],
      ['Unmapped Institute Tool', 'unknown-service-center'],
    ]);
    expect(report.problems.find((p) => p.kind === 'unknown-host-institute')).toMatchObject({
      detail: '"Example Unknown Institute"',
      action: 'not created',
    });

    // No service changed, and the only event is the module's own.
    expect(await services.listProviderIdsAsSystem()).toEqual(before);
    expect(await services.listByOrganisationAsSystem(ids!.institute)).toEqual(servicesBefore);
    const events = await rows<{ name: string; payload: Record<string, unknown> }>(
      s.pool,
      "select name, payload from kernel_outbox where emitter = 'denbi.srp' or name like 'service.%' or name like 'organisation.%'",
    );
    expect(events).toEqual([
      {
        name: RUN_FINISHED_EVENT,
        payload: {
          runId: report.runId,
          mode: 'dry',
          failed: null,
          seen: 11,
          created: 0,
          updated: 0,
          terminated: 0,
          problems: 12,
        },
      },
    ]);

    // The run, its problems and the records seen are stored; the sync's columns stay empty.
    const [stored] = await rows<Record<string, unknown>>(s.pool, 'select * from denbi_srp_run');
    expect(stored).toMatchObject({
      id: report.runId,
      mode: 'dry',
      error: null,
      seen: 11,
      problems: 12,
      kept: 10,
    });
    expect(
      (
        await rows<{ n: string }>(
          s.pool,
          'select count(*) as n from denbi_srp_problem where run_id = $1',
          [report.runId],
        )
      )[0]!.n,
    ).toBe('12');
    const records = await rows<{
      srp_id: string;
      status: string;
      last_seen_run: string;
      synced_hash: string | null;
    }>(
      s.pool,
      'select srp_id, status, last_seen_run, synced_hash from denbi_srp_record order by srp_id',
    );
    expect(records).toHaveLength(10);
    expect(
      records.every((row) => row.last_seen_run === report.runId && row.synced_hash === null),
    ).toBe(true);
  });

  it('counts what it would create while new services are on, never without a provider', async () => {
    const s = await srp.start({
      client: fixtures,
      prepare: async (pool) => (await world(pool, { autoCreate: true })).settings,
    });
    const report = await s.srp.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    // Aligner, Browser and Toolbox have a mapped provider; the tool of the unknown institute is not created.
    expect(report.summary.outcomes).toMatchObject({ create: 3, wait: 0, skip: 7 });
    expect(report.problems.filter((p) => p.kind === 'waiting-for-matching')).toEqual([]);
  });

  it('ignores a mapping to an organisation that does not exist or has the wrong type, and says so once', async () => {
    const s = await srp.start({
      client: fixtures,
      prepare: async (pool) => {
        const made = await world(pool);
        return {
          ...made.settings,
          institutes: [
            // A consortium is not a provider.
            { label: 'University of Exampleton', organisationId: made.ids.consortium },
            { label: 'IIB', organisationId: '99999999-9999-4999-8999-999999999999' },
          ],
        };
      },
    });
    const report = await s.srp.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    const invalid = report.problems.filter((p) => p.kind === 'mapping-invalid');
    expect(invalid.map((p) => [p.srpId, p.detail.split(': ')[1]])).toEqual([
      [null, 'not a provider'],
      [null, 'no such organisation'],
    ]);
    expect(report.summary.institutes.every((row) => row.provider === null)).toBe(true);
  });

  it('stores nothing and asks the SRP nothing without a key', async () => {
    const stub = fixtures();
    const s = await srp.start({ client: () => stub, key: null });
    expect(await s.srp.dryRunAsSystem()).toEqual({ status: 'no-key' });
    expect(stub.calls).toBe(0);
    expect(await rows(s.pool, 'select * from denbi_srp_run')).toEqual([]);
  });

  it('stores a failed run with its reason code and nothing else', async () => {
    const s = await srp.start({ client: () => createStubSrpClient({ failed: 'unauthorized' }) });
    const report = await s.srp.dryRunAsSystem();
    expect(report).toMatchObject({ status: 'failed', reason: 'unauthorized' });
    expect(await rows(s.pool, 'select mode, error, seen, problems from denbi_srp_run')).toEqual([
      { mode: 'dry', error: 'unauthorized', seen: 0, problems: 0 },
    ]);
    expect(await rows(s.pool, 'select * from denbi_srp_record')).toEqual([]);
  });

  it('gives the adapter the settings and the key, and puts the key in no row', async () => {
    const seen: ClientConfig[] = [];
    const s = await srp.start({
      client: (config): SrpClient => {
        seen.push(config);
        return fixtures();
      },
      prepare: () => Promise.resolve({ baseUrl: 'https://srp.example.org', authScheme: 'ApiKey' }),
    });
    await s.srp.dryRunAsSystem();
    expect(seen).toEqual([
      { baseUrl: 'https://srp.example.org', apiKey: TEST_KEY, authScheme: 'ApiKey' },
    ]);
    const dump = JSON.stringify([
      await rows(s.pool, 'select * from denbi_srp_run'),
      await rows(s.pool, 'select * from denbi_srp_problem'),
      await rows(s.pool, 'select * from denbi_srp_record'),
      await rows(s.pool, 'select * from kernel_outbox'),
    ]);
    expect(dump).not.toContain(TEST_KEY);
  });

  it('updates the records it saw again and deletes runs past the retention', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const pages = [...SRP_FIXTURE_PAGES];
    const s = await srp.start({
      client: () => createStubSrpClient(pages),
      clock: () => now,
      prepare: () => Promise.resolve({ runRetentionDays: 30 }),
    });
    const first = await s.srp.dryRunAsSystem();
    // The SRP changed a status between the runs.
    const page1 = structuredClone(SRP_FIXTURE_PAGES[0]) as { results: { status: string }[] };
    page1.results[2]!.status = 'approved';
    pages[0] = page1;
    now = new Date('2026-03-01T00:00:00Z');
    const second = await s.srp.dryRunAsSystem();
    if (first.status !== 'ok' || second.status !== 'ok') throw new Error('not ok');

    expect(await rows(s.pool, 'select id from denbi_srp_run')).toEqual([{ id: second.runId }]);
    expect(
      await rows(s.pool, 'select count(*)::int as n from denbi_srp_problem where run_id = $1', [
        first.runId,
      ]),
    ).toEqual([{ n: 0 }]);
    expect(
      await rows(
        s.pool,
        "select status, last_seen_run from denbi_srp_record where srp_id = 'a0000000-0000-4000-8000-000000000003'",
      ),
    ).toEqual([{ status: 'approved', last_seen_run: second.runId }]);
  });

  it('stores the run, its problems, the records and the event together or not at all (rollback)', async () => {
    const s = await srp.start({ client: fixtures });
    await s.pool.query(`
      create function denbi_srp_test_fail() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger denbi_srp_test_fail before insert on denbi_srp_problem
        for each row execute function denbi_srp_test_fail();
    `);
    await expect(s.srp.dryRunAsSystem()).rejects.toThrow(/insert into "denbi_srp_problem"/);
    expect(await rows(s.pool, 'select * from denbi_srp_run')).toEqual([]);
    expect(await rows(s.pool, 'select * from denbi_srp_record')).toEqual([]);
    expect(
      await rows(s.pool, `select * from kernel_outbox where name = '${RUN_FINISHED_EVENT}'`),
    ).toEqual([]);
  });
});

describe('dryRunAsSystem with the matching', () => {
  const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('gives linked records the outcomes of a linked service, creates the new ones, leaves the ignored ones alone, and reports a broken link', async () => {
    const linked: string[] = [];
    const s = await srp.start({
      client: fixtures,
      prepare: async (pool) => {
        const made = await world(pool);
        for (const n of [1, 2, 3, 4, 5])
          linked.push(
            (await makeService(pool, { name: `Linked Service ${n}`, provider: made.ids.institute }))
              .id,
          );
        return made.settings;
      },
    });
    // The first run stores the records the matching decides.
    await s.srp.dryRunAsSystem();
    const admin = await s.actor('admin');
    await s.matching.decide(admin, id(1), 'linked', linked[0]); // approved
    await s.matching.decide(admin, id(8), 'linked', linked[1]); // deprecated
    await s.matching.decide(admin, id(7), 'linked', linked[2]); // rejected
    await s.matching.decide(admin, id(3), 'linked', linked[3]); // submitted
    await s.matching.decide(admin, id(9), 'linked', linked[4]); // archived: unknown status
    await s.matching.decide(admin, id(2), 'new'); // approved, new services off
    await s.matching.decide(admin, id(6), 'ignored'); // approved
    // A link whose service is gone (the service was deleted after the decision).
    await s.pool.query(
      "insert into denbi_srp_link (srp_id, decision, service_id, decided_by, decided_at) values ($1, 'linked', $2, $3, now())",
      [id(10), '99999999-9999-4999-8999-999999999999', admin.userId],
    );

    const report = await s.srp.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    expect(report.summary.decisions).toEqual({ linked: 6, new: 1, ignored: 1, open: 2 });
    expect(report.summary.outcomes).toEqual({
      create: 1,
      update: 1,
      terminate: 1,
      keep: 3,
      wait: 0,
      skip: 4,
    });
    // Only records without a decision get suggestions, and none of them waits.
    expect(report.matchRows).toEqual([]);
    expect(report.summary.matches).toEqual({ exact: 0, close: 0, none: 0 });
    const lines = (n: number) =>
      report.problems.filter((p) => p.srpId === id(n)).map((p) => [p.kind, p.action]);
    expect(report.problems.filter((p) => p.kind === 'waiting-for-matching')).toEqual([]);
    expect(lines(6)).toEqual([]);
    expect(lines(10)).toEqual([['link-broken', 'nothing: decide the record again']]);
    expect(lines(7)).toEqual([['status-reported', 'service kept as it is']]);
    expect(lines(9)).toEqual([['unknown-status', 'service kept as it is']]);
    expect(lines(3)).toEqual([]);
    // A linked record is mapped as an update; its second category gives extras, not a problem.
    expect(lines(1)).toEqual([]);
    // The new one is mapped as a creation.
    expect(lines(2).map(([kind]) => kind)).toEqual(['several-licences', 'unknown-service-center']);

    // Still nothing written outside the module's tables.
    const events = await rows<{ name: string }>(
      s.pool,
      "select name from kernel_outbox where name like 'service.%'",
    );
    expect(events).toEqual([]);
  });

  it('suggests only services no record links to', async () => {
    let university = '';
    const s = await srp.start({
      client: fixtures,
      prepare: async (pool) => {
        const made = await world(pool);
        university = made.ids.university;
        return made.settings;
      },
    });
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    const aligner = (await services.listByOrganisationAsSystem(university)).find(
      (row) => row.name === 'Fictional Sequence Aligner',
    )!.id;
    await s.srp.dryRunAsSystem();
    const admin = await s.actor('admin');
    // Another record takes the aligner's service, so the aligner's record has no exact match any more.
    await s.matching.decide(admin, id(6), 'linked', aligner);
    const report = await s.srp.dryRunAsSystem();
    if (report.status !== 'ok') throw new Error('not ok');
    const row = report.matchRows.find((r) => r.srpId === id(1));
    expect(row?.suggestions.map((suggestion) => suggestion.id)).not.toContain(aligner);
    expect(row?.match).not.toBe('exact');
  });
});
