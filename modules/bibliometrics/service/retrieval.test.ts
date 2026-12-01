// The provider's opt-in to citation retrieval (ADR-0056, "Amended: the provider opts in") against real Postgres, the real
// authoriser and the real audit trail: every service starts opted out; only Admin and an approved manager of the service's provider
// may switch it (a member who is not a manager, another provider and an anonymous caller may not); each change writes an audit
// entry in its transaction; only an opted-in service's DOIs reach a citation source, by the monthly refresh and "check now",
// and only it gets the Bibliographic KPIs, which are then locked against manual submissions in kpi.ingestion (the registry
// `kpi.indicatorLock`). What is stored stays readable after an opt-out.
import { Unauthorized, type Actor } from '@scorpion/contracts';
import { createStubOpenAlex } from '@scorpion/integrations';
import type { JobRun, ModuleContext } from '@scorpion/kernel';
import { makeMembership, makePublication, makeServiceKpis } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import {
  countRows,
  uniqueDoi,
  useBibliometrics,
  world,
  type BiblioStarted,
} from '../test/harness.ts';
import { kpiWorld } from '../test/kpi-world.ts';
import { REFRESH_JOB } from './citations.ts';
import { LOCKED_PROBLEM } from '@scorpion/kpi-ingestion/public';
import { RETRIEVAL_OPTED_IN_AUDIT, RETRIEVAL_OPTED_OUT_AUDIT } from './retrieval.ts';

const h = useBibliometrics();
const anonymous: Actor = { kind: 'anonymous' };

async function breakAudit(pool: { query(text: string): Promise<unknown> }) {
  await pool.query(`
    create or replace function test_break_audit() returns trigger as $$
    begin raise exception 'audit is broken for this test'; end $$ language plpgsql;
    create trigger test_break_audit before insert on audit_event
      for each row execute function test_break_audit();`);
  return () => pool.query('drop trigger test_break_audit on audit_event');
}

const auditOf = async (s: BiblioStarted, serviceId: string) =>
  (
    await s.pool.query<{ action: string; user_id: string | null }>(
      `select action, user_id from audit_event where subject_type = 'bibliometrics.retrieval' and subject_id = $1 order by id`,
      [serviceId],
    )
  ).rows;

/** Runs the job's handler as the worker would. */
async function runJob(s: BiblioStarted, data?: unknown) {
  const def = s.manifest.jobs!.find((job) => job.name === REFRESH_JOB)!;
  const job: JobRun = {
    id: crypto.randomUUID(),
    name: REFRESH_JOB,
    data,
    attempt: 1,
    signal: new AbortController().signal,
  };
  const ctx = { jobs: { enqueue: () => Promise.resolve('job') } } as unknown as ModuleContext;
  return (await def.handler(job, ctx)) as Record<string, unknown>;
}

describe('the opt-in to citation retrieval', () => {
  it('starts opted out for every service, and says who may change it', async () => {
    const w = await world(await h.start(), { optedIn: false });
    const stateFor = (who: Actor) => w.biblio.retrieval.get(who, w.svc.id);
    expect(await stateFor(w.people.plain)).toEqual({
      optedIn: false,
      changedAt: null,
      changedBy: null,
      canChange: false,
    });
    expect((await stateFor(w.people.admin)).canChange).toBe(true);
    expect((await stateFor(w.people.manager)).canChange).toBe(true);
    // A member may add publications but not opt the service in.
    expect((await stateFor(w.people.member)).canChange).toBe(false);
    expect((await stateFor(w.people.elsewhere)).canChange).toBe(false);
    expect(await countRows(w.pool, 'biblio_service_retrieval')).toBe(0);
  });

  it('lets a manager of the provider opt in and out, with an audit entry each time and none for no change', async () => {
    const w = await world(await h.start(), { optedIn: false });
    const on = await w.biblio.retrieval.set(w.people.manager, w.svc.id, true);
    expect(on).toMatchObject({ optedIn: true, changedBy: w.people.manager.userId });
    expect(on.changedAt).toBeInstanceOf(Date);
    // Again: nothing changes, no second entry.
    expect(await w.biblio.retrieval.set(w.people.manager, w.svc.id, true)).toEqual(on);
    const off = await w.biblio.retrieval.set(w.people.admin, w.svc.id, false);
    expect(off).toMatchObject({ optedIn: false, changedBy: w.people.admin.userId });
    expect(await auditOf(w, w.svc.id)).toEqual([
      { action: RETRIEVAL_OPTED_IN_AUDIT, user_id: w.people.manager.userId },
      { action: RETRIEVAL_OPTED_OUT_AUDIT, user_id: w.people.admin.userId },
    ]);
    // The list shows it.
    const page = await w.biblio.publications.list(w.people.member, w.svc.id, {
      page: 0,
      pageSize: 5,
    });
    expect(page.retrieval).toMatchObject({ optedIn: false, canChange: false });
  });

  it('refuses an anonymous caller (401), and a member who is not a manager, a requested or left member, a member and a manager of another provider (403); nothing is written [ASVS-8.2.1] [ASVS-8.2.2]', async () => {
    const w = await world(await h.start(), { optedIn: false });
    await expect(w.biblio.retrieval.set(anonymous, w.svc.id, true)).rejects.toBeInstanceOf(
      Unauthorized,
    );
    const otherManager = await w.actor('user');
    await makeMembership(w.pool, {
      organisationId: w.other.id,
      userId: otherManager.userId,
      state: 'approved',
      role: 'manager',
    });
    for (const who of [
      w.people.member,
      w.people.requested,
      w.people.left,
      w.people.elsewhere,
      w.people.plain,
      otherManager,
    ])
      await expect(w.biblio.retrieval.set(who, w.svc.id, true)).rejects.toMatchObject({
        status: 403,
      });
    // The manager of the other provider manages that service only.
    await w.biblio.retrieval.set(otherManager, w.elsewhereSvc.id, true);
    expect(await countRows(w.pool, 'biblio_service_retrieval', 'service_id = $1', [w.svc.id])).toBe(
      0,
    );
    expect(await auditOf(w, w.svc.id)).toEqual([]);
  });

  it('answers 404 for an unknown service and 422 for an id that is not one, never 500', async () => {
    const w = await world(await h.start(), { optedIn: false });
    await expect(
      w.biblio.retrieval.set(w.people.admin, crypto.randomUUID(), true),
    ).rejects.toMatchObject({ status: 404 });
    await expect(w.biblio.retrieval.set(w.people.admin, 'nope', true)).rejects.toMatchObject({
      status: 422,
    });
    await expect(w.biblio.retrieval.get(w.people.plain, crypto.randomUUID())).rejects.toMatchObject(
      { status: 404 },
    );
  });

  it('rolls back: when the audit entry cannot be written, the opt-in is not stored', async () => {
    const w = await world(await h.start(), { optedIn: false });
    const undo = await breakAudit(w.pool);
    await expect(w.biblio.retrieval.set(w.people.manager, w.svc.id, true)).rejects.toThrow();
    await undo();
    expect(await countRows(w.pool, 'biblio_service_retrieval')).toBe(0);
    expect((await w.biblio.retrieval.get(w.people.plain, w.svc.id)).optedIn).toBe(false);
  });
});

describe('what the opt-in decides', () => {
  it('sends only the DOIs of opted-in services to the citation source; a DOI an opted-in service lists too is asked once', async () => {
    const stub = createStubOpenAlex();
    const w = await world(await h.start({ openAlex: () => stub }), { optedIn: false });
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, true);
    const mine = uniqueDoi('in');
    const theirs = uniqueDoi('out');
    const shared = uniqueDoi('shared');
    await makePublication(w.pool, { serviceId: w.svc.id, doi: mine, metadata: {} });
    await makePublication(w.pool, { serviceId: w.svc.id, doi: shared, metadata: {} });
    await makePublication(w.pool, { serviceId: w.elsewhereSvc.id, doi: theirs, metadata: {} });
    await makePublication(w.pool, { serviceId: w.elsewhereSvc.id, doi: shared, metadata: {} });
    const report = await w.biblio.citations.refresh('schedule');
    expect(report).toMatchObject({ dois: 2, services: 1 });
    expect(stub.calls.flat().sort()).toEqual([mine, shared].sort());
  });

  it('sends nothing while no service has opted in, even with lookups on', async () => {
    const stub = createStubOpenAlex();
    const w = await world(await h.start({ openAlex: () => stub }), { optedIn: false });
    await makePublication(w.pool, { serviceId: w.svc.id, metadata: {} });
    expect(await w.biblio.citations.refresh('schedule')).toMatchObject({ dois: 0, asked: 0 });
    expect(stub.calls).toEqual([]);
    expect(await countRows(w.pool, 'biblio_citation_run')).toBe(0);
  });

  it('refuses "check now" with 409 for a service that has not opted in, recording nothing', async () => {
    const w = await world(await h.start(), { optedIn: false });
    await makePublication(w.pool, { serviceId: w.svc.id, metadata: {} });
    await expect(
      w.biblio.citations.requestRefresh(w.people.member, w.svc.id),
    ).rejects.toMatchObject({ status: 409 });
    expect(await countRows(w.pool, 'biblio_citation_run')).toBe(0);
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, true);
    const { runIds } = await w.biblio.citations.requestRefresh(w.people.member, w.svc.id);
    expect(runIds).toHaveLength(1);
  });

  it('closes the waiting run of a "check now" whose provider opted out before the job ran, asking nothing', async () => {
    const stub = createStubOpenAlex();
    const w = await world(await h.start({ openAlex: () => stub }));
    await makePublication(w.pool, { serviceId: w.svc.id, metadata: {} });
    const { runIds } = await w.biblio.citations.requestRefresh(w.people.member, w.svc.id);
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, false);
    const report = await runJob(w, { trigger: 'manual', serviceIds: [w.svc.id], runIds });
    expect(report).toMatchObject({ skipped: 'not-opted-in', dois: 0 });
    expect(stub.calls).toEqual([]);
    const { rows } = await w.pool.query<{ error: string; finished: boolean }>(
      'select error, finished_at is not null as finished from biblio_citation_run where id = $1',
      [runIds[0]],
    );
    expect(rows).toEqual([{ error: 'the service has not opted in', finished: true }]);
  });

  it('writes the Bibliographic KPIs only for opted-in services, and keeps what was stored after an opt-out', async () => {
    let now = new Date('2026-07-01T04:00:00Z');
    const w = await kpiWorld(h, { clock: () => now });
    await w.save({
      citationsIndicatorId: w.ind.citations.id,
      publicationsIndicatorId: w.ind.publications.id,
    });
    const doi = await w.add(w.svc.id, 12, { given: '2026-06' });
    expect(await w.refresh()).toMatchObject({ citationsWritten: 1, publicationsWritten: 1 });
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, false);
    w.counts[doi] = 20;
    now = new Date('2026-08-01T04:00:00Z');
    const report = await w.refresh();
    // The service is in no slice, so it is neither written nor counted as skipped.
    expect(report).toMatchObject({
      dois: 0,
      citationsWritten: 0,
      citationsSkippedIncomplete: 0,
      publicationsWritten: 0,
    });
    const { rows } = await w.pool.query<{ n: number }>(
      `select count(*)::int as n from kpii_measurement where service_id = $1 and period >= '2026-07-01'`,
      [w.svc.id],
    );
    expect(rows[0]!.n).toBe(0);
    // What was stored stays: the count of June, in the list and the total.
    expect(await w.biblio.citations.serviceTotal(w.svc.id)).toMatchObject({ total: 12, of: 1 });
    // Back in: the next month takes the citations of the months it missed, so the months still add up to the total.
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, true);
    now = new Date('2026-09-01T04:00:00Z');
    expect(await w.refresh()).toMatchObject({ citationsWritten: 1 });
    const months = await w.pool.query<{ period: string; value: string }>(
      `select to_char(period, 'YYYY-MM') as period, value_numeric::text as value from kpii_measurement
        where service_id = $1 and indicator_id = $2 order by period`,
      [w.svc.id, w.ind.citations.id],
    );
    expect(months.rows).toEqual([
      { period: '2026-06', value: '12' },
      { period: '2026-08', value: '8' },
    ]);
  });
});

describe('the lock against manual submissions', () => {
  type Ingestion = {
    measurements: {
      upsertBatch: (...args: unknown[]) => Promise<unknown>;
      upsertByName: (...args: unknown[]) => Promise<unknown>;
      deleteMonth: (...args: unknown[]) => Promise<{ deleted: number }>;
    };
    reads: {
      grid: (
        ...args: unknown[]
      ) => Promise<{ storedCount: number; rows: { indicatorId: string; locked: boolean }[] }>;
    };
    ingestion: { template: (...args: unknown[]) => Promise<{ bytes: Uint8Array }> };
  };
  const ingestionOf = (s: BiblioStarted) => s.kernel.services.get('kpi.ingestion') as Ingestion;

  async function lockedWorld() {
    const w = await kpiWorld(h);
    await w.save({
      citationsIndicatorId: w.ind.citations.id,
      publicationsIndicatorId: w.ind.publications.id,
    });
    return { ...w, kpii: ingestionOf(w) };
  }

  it('refuses a citations or publications value by hand for an opted-in service, naming the row, in every shape [ASVS-8.2.1]', async () => {
    const w = await lockedWorld();
    const rows = [
      { indicator: w.ind.citations.id, period: '2026-05', value: 4 },
      { indicator: w.ind.publications.id, period: '2026-05', value: 1 },
    ];
    await expect(
      w.kpii.measurements.upsertBatch(w.people.member, w.svc.id, rows, { source: 'form' }),
    ).rejects.toMatchObject({
      status: 422,
      errors: [
        { in: 'body', path: 'rows[0].indicator', message: LOCKED_PROBLEM },
        { in: 'body', path: 'rows[1].indicator', message: LOCKED_PROBLEM },
      ],
    });
    // Admin too: the value is the refresh's, not a person's.
    await expect(
      w.kpii.measurements.upsertBatch(w.people.admin, w.svc.id, rows.slice(0, 1), {
        source: 'csv',
      }),
    ).rejects.toMatchObject({ status: 422 });
    // The legacy shape of API v1 names it as `[0].kpi`.
    await expect(
      w.kpii.measurements.upsertByName(w.people.member, w.svc.id, [
        { kpi: w.ind.citations.id, value: 4, date: '2026-05' },
      ]),
    ).rejects.toMatchObject({
      status: 422,
      errors: [{ in: 'body', path: '[0].kpi', message: LOCKED_PROBLEM }],
    });
    const { rows: stored } = await w.pool.query(
      'select 1 from kpii_measurement where service_id = $1',
      [w.svc.id],
    );
    expect(stored).toEqual([]);
  });

  it('opens again when the provider opts out, or lookups are turned off', async () => {
    const w = await lockedWorld();
    const row = { indicator: w.ind.citations.id, period: '2026-05', value: 4 };
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, false);
    await expect(
      w.kpii.measurements.upsertBatch(w.people.member, w.svc.id, [row], { source: 'form' }),
    ).resolves.toMatchObject({ inserted: 1 });
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, true);
    const settings = w.settingsAdmin();
    const current = await settings.get(w.people.admin, 'bibliometrics');
    await settings.update(w.people.admin, 'bibliometrics', {
      version: current.version,
      values: {
        enabled: false,
        kpi: {
          citationsIndicatorId: w.ind.citations.id,
          publicationsIndicatorId: w.ind.publications.id,
        },
      },
    });
    await expect(
      w.kpii.measurements.upsertBatch(w.people.member, w.svc.id, [{ ...row, value: 5 }], {
        source: 'form',
      }),
    ).resolves.toMatchObject({ updated: 1 });
  });

  it('marks the locked rows of the month grid, keeps their values when the month is deleted, and leaves them out of the template', async () => {
    const w = await lockedWorld();
    await w.add(w.svc.id, 9, { given: '2026-06' });
    await w.refresh();
    const grid = await w.kpii.reads.grid(w.people.manager, w.svc.id, '2026-06');
    expect(grid.rows.map((row) => row.locked)).toEqual([true, true]);
    // Two values are stored for June, both locked: a delete of the month would delete none.
    expect(grid.storedCount).toBe(0);
    expect(
      (
        await w.kpii.measurements.deleteMonth(w.people.manager, {
          serviceId: w.svc.id,
          period: '2026-06',
        })
      ).deleted,
    ).toBe(0);
    const { rows } = await w.pool.query<{ n: number }>(
      `select count(*)::int as n from kpii_measurement where service_id = $1 and period = '2026-06-30'`,
      [w.svc.id],
    );
    expect(rows[0]!.n).toBe(2);
    const template = await w.kpii.ingestion.template(w.people.member, w.svc.id, 'csv');
    const header = new TextDecoder().decode(template.bytes).split(/\r?\n/)[0]!;
    expect(header).not.toContain(w.ind.citations.name);
    expect(header).not.toContain(w.ind.publications.name);
    // Opted out, the template has their columns again.
    await w.biblio.retrieval.set(w.people.manager, w.svc.id, false);
    const open = await w.kpii.ingestion.template(w.people.member, w.svc.id, 'csv');
    expect(new TextDecoder().decode(open.bytes)).toContain(w.ind.citations.name);
  });

  it('does not lock the services that have not opted in, nor anything with the KPI settings empty', async () => {
    const w = await kpiWorld(h);
    const row = { indicator: w.ind.citations.id, period: '2026-05', value: 4 };
    // The settings are empty: nothing to lock even though the service is opted in.
    await expect(
      ingestionOf(w).measurements.upsertBatch(w.people.member, w.svc.id, [row], { source: 'form' }),
    ).resolves.toMatchObject({ inserted: 1 });
  });
});

describe('when the lookup fails', () => {
  type Upsert = (...args: unknown[]) => Promise<unknown>;
  const upsertOf = (s: BiblioStarted) =>
    (s.kernel.services.get('kpi.ingestion') as { measurements: { upsertBatch: Upsert } })
      .measurements.upsertBatch;

  it('catches up on days 2 to 7 the services whose month is not done, asking only their DOIs, and never overwrites a written month', async () => {
    let now = new Date('2026-07-01T04:00:00Z');
    const w = await kpiWorld(h, { clock: () => now });
    await w.save({ citationsIndicatorId: w.ind.citations.id });
    await makeServiceKpis(w.pool, { serviceId: w.elsewhereSvc.id, setId: w.set.id, extras: [] });
    const ok = await w.add(w.elsewhereSvc.id, 3);
    const flaky = await w.add(w.svc.id, 10);
    w.fail(flaky);
    expect(await w.refresh()).toMatchObject({ citationsWritten: 1, citationsSkippedIncomplete: 1 });

    // Day 2: OpenAlex answers again; only the incomplete service is asked, and June is written for it.
    w.fail(flaky, false);
    w.counts[flaky] = 10;
    w.counts[ok] = 99;
    now = new Date('2026-07-02T04:00:00Z');
    const report = await w.refresh();
    expect(report).toMatchObject({ dois: 1, services: 1, citationsWritten: 1 });
    const months = async (serviceId: string) =>
      (
        await w.pool.query<{ period: string; value: string }>(
          `select to_char(period, 'YYYY-MM') as period, value_numeric::text as value from kpii_measurement
            where service_id = $1 and indicator_id = $2 order by period`,
          [serviceId, w.ind.citations.id],
        )
      ).rows;
    expect(await months(w.svc.id)).toEqual([{ period: '2026-06', value: '10' }]);
    // The written service kept its value of the 1st (3, not 99).
    expect(await months(w.elsewhereSvc.id)).toEqual([{ period: '2026-06', value: '3' }]);
    // Day 3: nothing left to do.
    now = new Date('2026-07-03T04:00:00Z');
    expect(await w.refresh()).toMatchObject({ dois: 0 });
  });

  it('writes the month on a catch-up day when the run of the 1st did not happen at all', async () => {
    const now = new Date('2026-07-03T04:00:00Z');
    const w = await kpiWorld(h, { clock: () => now });
    await w.save({ citationsIndicatorId: w.ind.citations.id });
    await w.add(w.svc.id, 8);
    expect(await w.refresh()).toMatchObject({ citationsWritten: 1 });
    expect(await countRows(w.pool, 'biblio_citation_run')).toBe(1);
  });

  it('asks nothing on a catch-up day while the citations KPI is off', async () => {
    const stub = createStubOpenAlex();
    const w = await world(
      await h.start({ openAlex: () => stub, clock: () => new Date('2026-07-02T04:00:00Z') }),
    );
    await makePublication(w.pool, { serviceId: w.svc.id, metadata: {} });
    expect(await w.biblio.citations.refresh('schedule')).toMatchObject({
      skipped: 'nothing-to-catch-up',
    });
    expect(stub.calls).toEqual([]);
  });

  it('opens a citations month that stayed empty to a person from the 8th, and only that month; the next month counts it', async () => {
    let now = new Date('2026-07-01T04:00:00Z');
    const w = await kpiWorld(h, { clock: () => now });
    await w.save({
      citationsIndicatorId: w.ind.citations.id,
      publicationsIndicatorId: w.ind.publications.id,
    });
    const doi = await w.add(w.svc.id, 40, { given: '2026-06' });
    w.fail(doi);
    await w.refresh();
    const upsert = upsertOf(w);
    const june = (value: number) => [{ indicator: w.ind.citations.id, period: '2026-06', value }];

    // Still in the catch-up (day 7): locked.
    now = new Date('2026-07-07T12:00:00Z');
    await expect(
      upsert(w.people.member, w.svc.id, june(40), { source: 'form' }),
    ).rejects.toMatchObject({ status: 422, errors: [{ message: LOCKED_PROBLEM }] });

    // From the 8th the provider may enter June by hand; July, and the publications of June, stay locked.
    now = new Date('2026-07-08T00:00:00Z');
    await expect(
      upsert(w.people.member, w.svc.id, june(40), { source: 'form' }),
    ).resolves.toMatchObject({ inserted: 1 });
    await expect(
      upsert(
        w.people.member,
        w.svc.id,
        [{ indicator: w.ind.publications.id, period: '2026-06', value: 1 }],
        { source: 'form' },
      ),
    ).rejects.toMatchObject({ status: 422 });
    const grid = await (
      w.kernel.services.get('kpi.ingestion') as {
        reads: {
          grid: (...a: unknown[]) => Promise<{ rows: { indicatorId: string; locked: boolean }[] }>;
        };
      }
    ).reads.grid(w.people.member, w.svc.id, '2026-06');
    expect(Object.fromEntries(grid.rows.map((row) => [row.indicatorId, row.locked]))).toEqual({
      [w.ind.citations.id]: false,
      [w.ind.publications.id]: true,
    });

    // August 1: the lookup works again; July is the total minus June as entered.
    w.fail(doi, false);
    w.counts[doi] = 46;
    now = new Date('2026-08-01T04:00:00Z');
    await w.refresh();
    const { rows } = await w.pool.query<{ period: string; value: string }>(
      `select to_char(period, 'YYYY-MM') as period, value_numeric::text as value from kpii_measurement
        where service_id = $1 and indicator_id = $2 order by period`,
      [w.svc.id, w.ind.citations.id],
    );
    expect(rows).toEqual([
      { period: '2026-06', value: '40' },
      { period: '2026-07', value: '6' },
    ]);
    // A month the refresh wrote never opens.
    now = new Date('2026-08-08T04:00:00Z');
    await expect(
      upsert(
        w.people.member,
        w.svc.id,
        [{ indicator: w.ind.citations.id, period: '2026-07', value: 1 }],
        { source: 'form' },
      ),
    ).rejects.toMatchObject({ status: 422 });
  });
});
