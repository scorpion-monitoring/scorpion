// The matching against real Postgres with the stubbed SRP (the invented fixture snapshot): decide and undo with their rules
// (404, 409, 422, replace, the same decision twice), the audit entry in the same transaction (rollback), the reads of the
// matching page and the run report, and the refusal of everyone without denbi.srp.admin.
import { Forbidden } from '@scorpion/contracts';
import { createStubSrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import type { Kernel } from '@scorpion/kernel';
import { makeOrganisation, makeService } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useSrp, type SrpStarted } from '../test/harness.ts';
import { AUDIT_DECIDED, AUDIT_UNDONE } from './matching.ts';

const srp = useSrp();
const fixtures = () => createStubSrpClient(SRP_FIXTURE_PAGES);

const ALIGNER = 'a0000000-0000-4000-8000-000000000001';
const BROWSER = 'a0000000-0000-4000-8000-000000000002';
const TOOLBOX = 'a0000000-0000-4000-8000-000000000006';
const UNKNOWN = 'a0000000-0000-4000-8000-00000000ffff';
const PAGE = { page: 0, pageSize: 50 };

const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

/** Three services of two providers, the module started with the fixtures, one dry run stored. */
async function started() {
  const made: Record<string, { id: string }> = {};
  const s = await srp.start({
    client: fixtures,
    prepare: async (pool) => {
      const university = await makeOrganisation(pool, {
        type: 'provider',
        name: 'University of Exampleton',
      });
      const institute = await makeOrganisation(pool, {
        type: 'provider',
        name: 'Institute of Imaginary Biology',
      });
      made.aligner = await makeService(pool, {
        name: 'Fictional Sequence Aligner',
        provider: university.id,
      });
      made.browser = await makeService(pool, {
        name: 'Demo Genome Browsr',
        provider: institute.id,
      });
      made.other = await makeService(pool, {
        name: 'Something Else Entirely',
        provider: institute.id,
      });
      return undefined;
    },
  });
  const report = await s.srp.dryRunAsSystem();
  if (report.status !== 'ok') throw new Error('the dry run failed');
  const admin = await s.actor('admin');
  return {
    s,
    services: made as Record<'aligner' | 'browser' | 'other', { id: string }>,
    admin,
    report,
  };
}

const auditRows = (s: SrpStarted) =>
  rows<{ action: string; subject_id: string; user_id: string; payload: unknown }>(
    s.pool,
    "select action, subject_id, user_id, payload from audit_event where action like 'denbi.srp.%' order by occurred_at, id",
  );

const links = (s: SrpStarted) =>
  rows<{ srp_id: string; decision: string; service_id: string | null }>(
    s.pool,
    'select srp_id, decision, service_id from denbi_srp_link order by srp_id',
  );

describe('decide', () => {
  it('links a record to a service, writes the audit entry, and takes the service out of the suggestions and the reverse list', async () => {
    const { s, services, admin } = await started();
    const before = await s.matching.listRecords(admin, { ...PAGE, state: 'open' });
    expect(before.items.find((row) => row.srpId === ALIGNER)).toMatchObject({
      link: null,
      match: 'exact',
      suggestions: [{ id: services.aligner.id, name: 'Fictional Sequence Aligner', score: 1 }],
    });

    const decided = await s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id);
    expect(decided).toMatchObject({
      srpId: ALIGNER,
      decision: 'linked',
      serviceId: services.aligner.id,
      decidedBy: admin.userId,
    });
    expect(await links(s)).toEqual([
      { srp_id: ALIGNER, decision: 'linked', service_id: services.aligner.id },
    ]);
    expect(await auditRows(s)).toEqual([
      {
        action: AUDIT_DECIDED,
        subject_id: ALIGNER,
        user_id: admin.userId,
        payload: { decision: 'linked', serviceId: services.aligner.id, previous: null },
      },
    ]);

    const open = await s.matching.listRecords(admin, { ...PAGE, state: 'open' });
    expect(open.items.map((row) => row.srpId)).not.toContain(ALIGNER);
    // No other record is offered the linked service.
    expect(
      open.items.flatMap((row) => row.suggestions.map((suggestion) => suggestion.id)),
    ).not.toContain(services.aligner.id);
    const decidedPage = await s.matching.listRecords(admin, { ...PAGE, state: 'decided' });
    expect(decidedPage.items.map((row) => [row.srpId, row.match, row.suggestions])).toEqual([
      [ALIGNER, null, []],
    ]);
    expect(decidedPage.items[0]?.link).toMatchObject({
      decision: 'linked',
      service: { id: services.aligner.id, name: 'Fictional Sequence Aligner' },
    });
    const reverse = await s.matching.listUnlinkedServices(admin, PAGE);
    expect(reverse.items.map((row) => row.name)).toEqual([
      'Demo Genome Browsr',
      'Something Else Entirely',
    ]);
  });

  it('refuses a service another record links to with 409, and leaves both records as they were', async () => {
    const { s, services, admin } = await started();
    await s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id);
    await expect(
      s.matching.decide(admin, BROWSER, 'linked', services.aligner.id),
    ).rejects.toMatchObject({ status: 409 });
    expect(await links(s)).toEqual([
      { srp_id: ALIGNER, decision: 'linked', service_id: services.aligner.id },
    ]);
    expect((await auditRows(s)).map((row) => row.action)).toEqual([AUDIT_DECIDED]);
  });

  it.each([
    ['an SRP id no run has seen', UNKNOWN, 'new', undefined, 404],
    ['an SRP id of a wrong form', 'not an id/../x', 'new', undefined, 404],
    [
      'a service that does not exist',
      ALIGNER,
      'linked',
      '99999999-9999-4999-8999-999999999999',
      404,
    ],
    ['linked without a service', ALIGNER, 'linked', undefined, 422],
    ['new with a service', ALIGNER, 'new', 'SERVICE', 422],
    ['a service id that is no uuid', ALIGNER, 'linked', 'not-a-uuid', 422],
  ] as const)(
    'refuses %s (%i) and writes nothing',
    async (_label, srpId, decision, service, status) => {
      const { s, services, admin } = await started();
      const serviceId = service === 'SERVICE' ? services.other.id : service;
      await expect(s.matching.decide(admin, srpId, decision, serviceId)).rejects.toMatchObject({
        status,
      });
      expect(await links(s)).toEqual([]);
      expect(await auditRows(s)).toEqual([]);
    },
  );

  it('replaces a decision without an undo first, frees the service, and writes nothing for the same decision again', async () => {
    const { s, services, admin } = await started();
    await s.matching.decide(admin, BROWSER, 'linked', services.browser.id);
    await s.matching.decide(admin, BROWSER, 'linked', services.other.id);
    // The browser is free again: another record may take it.
    await s.matching.decide(admin, ALIGNER, 'linked', services.browser.id);
    await s.matching.decide(admin, BROWSER, 'new');
    await s.matching.decide(admin, BROWSER, 'new');
    await s.matching.decide(admin, TOOLBOX, 'ignored');
    expect(await links(s)).toEqual([
      { srp_id: ALIGNER, decision: 'linked', service_id: services.browser.id },
      { srp_id: BROWSER, decision: 'new', service_id: null },
      { srp_id: TOOLBOX, decision: 'ignored', service_id: null },
    ]);
    const audit = await auditRows(s);
    expect(audit.map((row) => [row.subject_id, row.payload])).toEqual([
      [BROWSER, { decision: 'linked', serviceId: services.browser.id, previous: null }],
      [
        BROWSER,
        {
          decision: 'linked',
          serviceId: services.other.id,
          previous: { decision: 'linked', serviceId: services.browser.id },
        },
      ],
      [ALIGNER, { decision: 'linked', serviceId: services.browser.id, previous: null }],
      [
        BROWSER,
        {
          decision: 'new',
          serviceId: null,
          previous: { decision: 'linked', serviceId: services.other.id },
        },
      ],
      [TOOLBOX, { decision: 'ignored', serviceId: null, previous: null }],
    ]);
  });

  it('stores the link and its audit entry together or not at all (rollback)', async () => {
    const { s, services, admin } = await started();
    await s.pool.query(`
      create function denbi_srp_test_fail() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger denbi_srp_test_fail before insert on audit_event
        for each row execute function denbi_srp_test_fail();
    `);
    await expect(
      s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id),
    ).rejects.toThrow();
    expect(await links(s)).toEqual([]);
  });
});

describe('undo', () => {
  it('opens a record again with an audit entry, and does nothing for an open record', async () => {
    const { s, services, admin } = await started();
    await s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id);
    expect(await s.matching.undo(admin, ALIGNER)).toEqual({ undone: true });
    expect(await links(s)).toEqual([]);
    expect(await s.matching.undo(admin, ALIGNER)).toEqual({ undone: false });
    const audit = await auditRows(s);
    expect(audit.map((row) => [row.action, row.payload])).toEqual([
      [AUDIT_DECIDED, expect.anything()],
      [AUDIT_UNDONE, { previous: { decision: 'linked', serviceId: services.aligner.id } }],
    ]);
    // The service is offered again.
    const open = await s.matching.listRecords(admin, { ...PAGE, state: 'open' });
    expect(open.items.find((row) => row.srpId === ALIGNER)?.suggestions[0]?.id).toBe(
      services.aligner.id,
    );
    await expect(s.matching.undo(admin, UNKNOWN)).rejects.toMatchObject({ status: 404 });
  });

  it('keeps the link when the audit entry fails (rollback)', async () => {
    const { s, services, admin } = await started();
    await s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id);
    await s.pool.query(`
      create function denbi_srp_test_fail() returns trigger language plpgsql as $$
      begin raise exception 'refused by the test'; end $$;
      create trigger denbi_srp_test_fail before insert on audit_event
        for each row execute function denbi_srp_test_fail();
    `);
    await expect(s.matching.undo(admin, ALIGNER)).rejects.toThrow();
    expect(await links(s)).toEqual([
      { srp_id: ALIGNER, decision: 'linked', service_id: services.aligner.id },
    ]);
  });
});

describe('the reads', () => {
  it('list the records by name with their status action, filtered by state, status and decision, with the status counts', async () => {
    const { s, services, admin } = await started();
    await s.matching.decide(admin, ALIGNER, 'linked', services.aligner.id);
    await s.matching.decide(admin, TOOLBOX, 'ignored');
    const all = await s.matching.listRecords(admin, { ...PAGE, state: 'all' });
    expect(all.totalCount).toBe(10);
    expect(all.items.map((row) => row.serviceName)).toEqual([
      'Demo Genome Browser',
      'Fictional Sequence Aligner',
      'Invented Image Analyzer',
      'Mock Metadata Hub',
      'Placeholder Proteomics Portal',
      'Retired Example Database',
      'Sandbox Workflow Engine',
      'Specimen Annotation Service',
      'Toolbox of Example Tools',
      'Unmapped Institute Tool',
    ]);
    expect(
      all.items.map((row) => [row.status, row.action]).filter(([status]) => status !== 'approved'),
    ).toEqual([
      ['rejected', 'report'],
      ['draft', 'hold'],
      ['submitted', 'hold'],
      ['deprecated', 'terminate'],
      ['under_review', 'hold'],
      ['archived', null],
    ]);
    expect(all.statuses).toEqual([
      { status: 'approved', records: 4, open: 2 },
      { status: 'archived', records: 1, open: 1 },
      { status: 'deprecated', records: 1, open: 1 },
      { status: 'draft', records: 1, open: 1 },
      { status: 'rejected', records: 1, open: 1 },
      { status: 'submitted', records: 1, open: 1 },
      { status: 'under_review', records: 1, open: 1 },
    ]);
    const approvedOpen = await s.matching.listRecords(admin, {
      ...PAGE,
      state: 'open',
      status: 'approved',
    });
    expect(approvedOpen.items.map((row) => row.srpId)).toEqual([
      BROWSER,
      'a0000000-0000-4000-8000-000000000010',
    ]);
    expect(approvedOpen.items[0]).toMatchObject({
      match: 'close',
      suggestions: [{ id: services.browser.id }],
    });
    const ignored = await s.matching.listRecords(admin, {
      ...PAGE,
      state: 'decided',
      decision: 'ignored',
    });
    expect(ignored.items.map((row) => row.srpId)).toEqual([TOOLBOX]);
    // Pages are stable: two pages of three are the first six.
    const first = await s.matching.listRecords(admin, { page: 0, pageSize: 3, state: 'all' });
    const second = await s.matching.listRecords(admin, { page: 1, pageSize: 3, state: 'all' });
    expect([...first.items, ...second.items].map((row) => row.srpId)).toEqual(
      all.items.slice(0, 6).map((row) => row.srpId),
    );
  });

  it('list the services no record links to, by name, with their provider, searchable and paged', async () => {
    const { s, admin } = await started();
    const page = await s.matching.listUnlinkedServices(admin, PAGE);
    expect(page.totalCount).toBe(3);
    expect(page.items.map((row) => [row.name, row.provider?.name])).toEqual([
      ['Demo Genome Browsr', 'Institute of Imaginary Biology'],
      ['Fictional Sequence Aligner', 'University of Exampleton'],
      ['Something Else Entirely', 'Institute of Imaginary Biology'],
    ]);
    const found = await s.matching.listUnlinkedServices(admin, { ...PAGE, q: 'GENOME-browsr' });
    expect(found.items.map((row) => row.name)).toEqual(['Demo Genome Browsr']);
    const second = await s.matching.listUnlinkedServices(admin, { page: 1, pageSize: 2 });
    expect(second).toMatchObject({ totalCount: 3, items: [{ name: 'Something Else Entirely' }] });
  });

  it('list the runs newest first and the problems of one run by kind, filtered by kind', async () => {
    const { s, admin, report } = await started();
    const again = await s.srp.dryRunAsSystem();
    if (again.status !== 'ok') throw new Error('not ok');
    const runs = await s.matching.listRuns(admin, PAGE);
    expect(runs.items.map((row) => row.id)).toEqual([again.runId, report.runId]);
    expect(runs.items[0]).toMatchObject({ mode: 'dry', seen: 11, error: null });

    const problems = await s.matching.listProblems(admin, report.runId, PAGE);
    expect(problems.run.id).toBe(report.runId);
    expect(problems.totalCount).toBe(report.problems.length);
    const order = problems.items.map((row) => row.kind);
    expect(order[0]).toBe('invalid-record');
    expect(problems.kinds.map((row) => row.kind)).toEqual([...new Set(order)]);
    expect(problems.kinds.find((row) => row.kind === 'waiting-for-matching')).toEqual({
      kind: 'waiting-for-matching',
      lines: 4,
    });
    const waiting = await s.matching.listProblems(admin, report.runId, {
      ...PAGE,
      kind: 'waiting-for-matching',
    });
    expect(waiting.items.map((row) => row.serviceName)).toEqual([
      'Demo Genome Browser',
      'Fictional Sequence Aligner',
      'Toolbox of Example Tools',
      'Unmapped Institute Tool',
    ]);
    expect(waiting.kinds).toEqual(problems.kinds);
    await expect(
      s.matching.listProblems(admin, '99999999-9999-4999-8999-999999999999', PAGE),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('without denbi.srp.admin', () => {
  it.each([
    ['a plain user', ['user']],
    ['a reviewer', ['reviewer']],
    ['nobody with a role', []],
  ] as const)('refuses %s every method, and nothing is written', async (_label, roles) => {
    const { s, services, admin, report } = await started();
    await s.matching.decide(admin, BROWSER, 'new');
    const who = await s.actor(...roles);
    const calls = [
      () => s.matching.decide(who, ALIGNER, 'linked', services.aligner.id),
      () => s.matching.decide(who, BROWSER, 'ignored'),
      () => s.matching.undo(who, BROWSER),
      () => s.matching.listRecords(who, { ...PAGE, state: 'all' }),
      () => s.matching.listUnlinkedServices(who, PAGE),
      () => s.matching.listRuns(who, PAGE),
      () => s.matching.listProblems(who, report.runId, PAGE),
    ];
    for (const call of calls) await expect(call()).rejects.toBeInstanceOf(Forbidden);
    expect(await links(s)).toEqual([{ srp_id: BROWSER, decision: 'new', service_id: null }]);
    expect(await auditRows(s)).toHaveLength(1);
  });
});
