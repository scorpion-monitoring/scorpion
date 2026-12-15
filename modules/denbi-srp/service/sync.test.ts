// The sync against real Postgres with a stubbed SRP (records written here, every name invented): each row of the spec's
// status table (§3), the acceptance criteria of spec §7 P0, the KPI sets of several categories, the upgrade of a service synced before M16d,
// the transaction per record, a second run that writes nothing, the account it writes as, and the logo's refusals. No test
// reaches the network: the logo fetch is the real `fetchPublicFile` over a fake resolver and a fake GET.
import { createStubSrpClient, fetchPublicFile, type PublicResponse } from '@scorpion/integrations';
import type { Kernel } from '@scorpion/kernel';
import type { KpiFrameworkPublic } from '@scorpion/kpi-framework/public';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import {
  inboxRows,
  mailbox,
  makeIndicator,
  makeKpiSet,
  makeMembership,
  makeOrganisation,
  makeService,
  makeServiceKpiHistory,
  makeServiceKpis,
  makeUser,
} from '@scorpion/testing';
import { describe, expect, it, vi } from 'vitest';
import { useSrp, type SrpStarted, type SrpStartOptions } from '../test/harness.ts';
import { RUN_FINISHED_EVENT } from './events.ts';

const srp = useSrp();

const CENTER = 'c0000000-0000-4000-8000-000000000001';
const idOf = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A well-formed id that nothing has. */
const GONE = '00000000-0000-7000-8000-000000000000';
const UPDATED = '2026-12-01T10:00:00Z';

/** An approved SRP record in category 3 of the provider "University of Exampleton"; `overrides` change it. */
function rec(n: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: idOf(n),
    service_name: `Invented Service ${n}`,
    service_description: `**Invented** service ${n}.\n\n- one\n- two`,
    website_url: `https://s${n}.example.org`,
    public_contact_email: `help@s${n}.example.org`,
    logo_url: null,
    biotools_url: `https://registry.example.org/tools/s${n}`,
    github_url: null,
    fairsharing_url: null,
    other_registry_url: null,
    licenses: ['MIT'],
    service_categories: [{ id: 3, name: 'Data' }],
    host_institute: 'University of Exampleton',
    service_center: { id: CENTER, short_name: 'EXC', full_name: null, website: null },
    edam_topics: [
      {
        uri: 'http://edamontology.org/topic_0080',
        accession: 'topic_0080',
        label: 'Sequence analysis',
      },
    ],
    edam_operations: [
      {
        uri: 'http://edamontology.org/operation_0292',
        accession: 'operation_0292',
        label: 'Sequence alignment',
      },
    ],
    status: 'approved',
    updated_at: UPDATED,
    ...overrides,
  };
}

/** The categories of a record, by SRP id. */
const cats = (...ids: number[]) => ids.map((id) => ({ id, name: `Category ${id}` }));

const page = (records: readonly Record<string, unknown>[]) => ({
  count: records.length,
  next: null,
  previous: null,
  results: records,
});

const rows = async <T>(pool: Kernel['pool'], sql: string, params: unknown[] = []) =>
  (await pool.query(sql, params)).rows as T[];

interface World {
  provider: string;
  other: string;
  consortium: string;
  /** Indicators 1 to 6. */
  ind: string[];
  sets: { data: string; tools: string; training: string };
}

/**
 * Two providers, a consortium, six indicators and three KPI sets: `data` (1, 2), `tools` (2, 3, 4), `training` (5).
 * Categories 3 → data, 5 → training, 7 → tools.
 */
async function world(pool: Kernel['pool'], into: { world?: World }, extra = {}) {
  const provider = await makeOrganisation(pool, {
    type: 'provider',
    name: 'University of Exampleton',
  });
  const other = await makeOrganisation(pool, {
    type: 'provider',
    name: 'Institute of Imaginary Biology',
  });
  const consortium = await makeOrganisation(pool, {
    type: 'consortium',
    name: 'Example Consortium',
  });
  const ind: string[] = [];
  for (let i = 1; i <= 6; i++) ind.push((await makeIndicator(pool, { name: `Count ${i}` })).id);
  const rowsOf = (...n: number[]) =>
    n.map((i) => ({ indicatorId: ind[i - 1]!, necessity: 'mandatory' }));
  const data = await makeKpiSet(pool, { slug: 'data', name: 'Data', indicators: rowsOf(1, 2) });
  const tools = await makeKpiSet(pool, {
    slug: 'tools',
    name: 'Tools',
    indicators: rowsOf(2, 3, 4),
  });
  const training = await makeKpiSet(pool, {
    slug: 'training',
    name: 'Training',
    indicators: rowsOf(5),
  });
  into.world = {
    provider: provider.id,
    other: other.id,
    consortium: consortium.id,
    ind,
    sets: { data: data.id, tools: tools.id, training: training.id },
  };
  return {
    institutes: [
      { label: 'University of Exampleton', organisationId: provider.id },
      { label: 'IIB', organisationId: other.id },
    ],
    serviceCenters: [{ serviceCenterId: CENTER, organisationId: consortium.id }],
    categorySets: [
      { categoryId: 3, kpiSet: 'data' },
      { categoryId: 5, kpiSet: 'training' },
      { categoryId: 7, kpiSet: 'tools' },
    ],
    contactType: 'helpdesk',
    newServiceStage: 'PROD',
    autoCreate: true,
    ...extra,
  };
}

/** Starts the module with the SRP answering `answer.records` (changed between runs by the test) and the account created. */
async function start(
  answer: { records: Record<string, unknown>[] },
  options: Omit<SrpStartOptions, 'client' | 'prepare'> & {
    settings?: Record<string, unknown>;
    prepare?: (pool: Kernel['pool'], w: World) => Promise<void>;
  } = {},
) {
  const into: { world?: World } = {};
  const s = await srp.start({
    ...options,
    client: () => createStubSrpClient([page(answer.records)]),
    prepare: async (pool) => {
      const settings = await world(pool, into, options.settings);
      await options.prepare?.(pool, into.world!);
      return settings;
    },
  });
  await s.account.ensureAccountAsSystem();
  return { s, w: into.world! };
}

/** Links an SRP record to a service as an admin decides it on the matching page (a dry run stores the records first). */
async function link(s: SrpStarted, links: Record<string, string>) {
  await s.srp.dryRunAsSystem();
  const admin = await s.actor('admin');
  for (const [srpId, serviceId] of Object.entries(links))
    await s.matching.decide(admin, srpId, 'linked', serviceId);
}

const kpis = (s: SrpStarted) => s.kernel.services.get('kpi.framework') as KpiFrameworkPublic;

async function serviceRow(pool: Kernel['pool'], id: string) {
  const [row] = await rows<{
    name: string;
    stage: string;
    description: string | null;
    url: string | null;
    license: string | null;
    contact_email: string | null;
    contact_type: string | null;
    same_as: string[];
    icon_blob_id: string | null;
    updated_at: Date;
  }>(pool, 'select * from svc_service where id = $1', [id]);
  return row!;
}

/** The domain events written by anything but the run's own event. */
const otherEvents = async (pool: Kernel['pool']) =>
  (
    await rows<{ name: string }>(
      pool,
      'select name from kernel_outbox where name <> $1 order by occurred_at',
      [RUN_FINISHED_EVENT],
    )
  ).map((row) => row.name);

/** The current KPIs of a service: its sets with the main one's state, and sorted extras, from kpi.framework's read. */
async function kpiState(s: SrpStarted, serviceId: string) {
  const admin = await s.actor('admin');
  const view = await kpis(s).serviceKpis.get(admin, serviceId);
  return {
    setId: view.set?.id ?? null,
    main: view.main,
    additional: view.additionalSets.map((set) => set.id).sort(),
    extras: view.extras.map((row) => row.indicatorId).sort(),
  };
}

/** The SRP ids (scheme `denbi`) on services, by value. */
const srpIds = (s: SrpStarted) =>
  rows<{ service_id: string; value: string }>(
    s.pool,
    "select service_id, value from svc_service_identifier where scheme = 'denbi' order by value",
  );

/** registry.services' audit entries of the identifiers, oldest first. */
const identifierAudit = (s: SrpStarted) =>
  rows<{ action: string; subject_id: string; user_id: string; payload: Record<string, unknown> }>(
    s.pool,
    "select action, subject_id, user_id, payload from audit_event where action like 'registry.services.identifier.%' order by occurred_at, id",
  );

/** The service a record's link holds. */
async function linkOf(s: SrpStarted, srpId: string) {
  const [row] = await rows<{ service_id: string | null }>(
    s.pool,
    'select service_id from denbi_srp_link where srp_id = $1',
    [srpId],
  );
  return row?.service_id ?? null;
}

const history = (pool: Kernel['pool'], serviceId: string) =>
  rows<{
    set_id: string | null;
    additional_sets: string[];
    extras: string[];
    valid_to: Date | null;
  }>(
    pool,
    'select set_id, additional_sets, extras, valid_to from kpif_service_kpi_history where service_id = $1 order by valid_from',
    [serviceId],
  );

describe('syncAsSystem: the status table (spec §3)', () => {
  it('updates, keeps, terminates and reports each status as the table says, for linked and unlinked records', async () => {
    const answer = { records: [] as Record<string, unknown>[] };
    const linkedFor: Record<string, string> = {};
    const { s } = await start(answer, {
      settings: { autoCreate: false },
      prepare: async (pool, w) => {
        for (const n of [1, 2, 3, 4, 5, 6, 7])
          linkedFor[idOf(n)] = (
            await makeService(pool, { name: `Old Name ${n}`, provider: w.provider })
          ).id;
      },
    });
    // Linked records 1 to 7, each in another status, with a new name the sync would write if it wrote; unlinked 11 to 17.
    const statuses = [
      'approved',
      'submitted',
      'under_review',
      'draft',
      'rejected',
      'deprecated',
      'archived',
    ];
    answer.records = statuses.flatMap((status, i) => [
      rec(i + 1, { status, service_name: `New Name ${i + 1}` }),
      rec(i + 11, { status }),
    ]);
    await link(s, linkedFor);
    const before = await rows<{ id: string }>(s.pool, 'select id from svc_service');

    const report = await s.sync.syncAsSystem();
    if (report.status !== 'ok') throw new Error(JSON.stringify(report));

    const linkedRow = (n: number) => serviceRow(s.pool, linkedFor[idOf(n)]!);
    // approved + linked: updated.
    expect((await linkedRow(1)).name).toBe('New Name 1');
    // submitted, under_review, draft, rejected + linked: kept as they are.
    for (const n of [2, 3, 4, 5]) expect((await linkedRow(n)).name).toBe(`Old Name ${n}`);
    // deprecated + linked: stage TERM, nothing else written.
    expect(await linkedRow(6)).toMatchObject({ name: 'Old Name 6', stage: 'TERM' });
    // An unknown status + linked: kept as it is.
    expect(await linkedRow(7)).toMatchObject({ name: 'Old Name 7', stage: 'PROD' });
    // Not linked: nothing is created for any status (approved waits, since autoCreate is off).
    expect(await rows(s.pool, 'select id from svc_service')).toHaveLength(before.length);

    const kinds = report.problems.map((line) => [line.srpId, line.kind, line.action]);
    expect(kinds).toContainEqual([
      idOf(11),
      'waiting-for-matching',
      'nothing: waits for the matching',
    ]);
    expect(kinds).toContainEqual([idOf(5), 'status-reported', 'service kept as it is']);
    expect(kinds).toContainEqual([idOf(7), 'unknown-status', 'service kept as it is']);
    expect(kinds).toContainEqual([idOf(17), 'unknown-status', 'nothing']);
    // Nothing else of the held, deprecated or unlinked records is reported.
    expect(
      report.problems
        .filter((line) => [2, 3, 4, 6, 12, 13, 14, 15, 16].map(idOf).includes(line.srpId!))
        .map((line) => line.kind),
    ).toEqual([]);
    expect(report).toMatchObject({ seen: 14, created: 0, updated: 1, terminated: 1, kept: 12 });
  });
});

describe('syncAsSystem: the acceptance criteria (spec §7 P0)', () => {
  it('creates nothing while autoCreate is off and reports the record as waiting', async () => {
    const { s } = await start({ records: [rec(1)] }, { settings: { autoCreate: false } });
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ status: 'ok', created: 0 });
    expect(await rows(s.pool, 'select id from svc_service')).toEqual([]);
    expect((report as { problems: { kind: string }[] }).problems.map((line) => line.kind)).toEqual([
      'waiting-for-matching',
    ]);
  });

  it('changes nothing when a linked record goes from approved to submitted', async () => {
    const answer = { records: [rec(1)] };
    let serviceId = '';
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        serviceId = (await makeService(pool, { name: 'Kept', provider: w.provider })).id;
      },
    });
    await link(s, { [idOf(1)]: serviceId });
    await s.sync.syncAsSystem();
    const synced = await serviceRow(s.pool, serviceId);
    const events = await otherEvents(s.pool);
    answer.records = [
      rec(1, {
        status: 'submitted',
        service_name: 'Unreviewed Edit',
        updated_at: '2026-12-05T00:00:00Z',
      }),
    ];
    await s.sync.syncAsSystem();
    expect(await serviceRow(s.pool, serviceId)).toEqual(synced);
    expect(await otherEvents(s.pool)).toEqual(events);
  });

  it('terminates a deprecated service without touching its KPI history', async () => {
    const answer = { records: [rec(1)] };
    let serviceId = '';
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        serviceId = (await makeService(pool, { name: 'Invented Service 1', provider: w.provider }))
          .id;
      },
    });
    await link(s, { [idOf(1)]: serviceId });
    await s.sync.syncAsSystem();
    const kept = await history(s.pool, serviceId);
    expect(kept.length).toBeGreaterThan(0);
    answer.records = [rec(1, { status: 'deprecated', updated_at: '2026-12-06T00:00:00Z' })];
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ terminated: 1, updated: 0 });
    expect((await serviceRow(s.pool, serviceId)).stage).toBe('TERM');
    expect(await history(s.pool, serviceId)).toEqual(kept);
    // Nothing is deleted; a second run over the same record changes nothing.
    expect(await s.sync.syncAsSystem()).toMatchObject({ terminated: 0, kept: 1 });
  });

  it('creates nothing for an unmapped host institute and names the label', async () => {
    const { s } = await start({ records: [rec(1, { host_institute: 'Unheard-of Institute' })] });
    const report = await s.sync.syncAsSystem();
    expect(await rows(s.pool, 'select id from svc_service')).toEqual([]);
    expect((report as { problems: unknown[] }).problems).toContainEqual(
      expect.objectContaining({
        srpId: idOf(1),
        kind: 'unknown-host-institute',
        detail: '"Unheard-of Institute"',
        action: 'not created',
      }),
    );
  });

  it.each([
    ['7 then 3', [7, 3], [3, 7], 'tools', 'data'],
    ['3 then 7', [3, 7], [7, 3], 'data', 'tools'],
  ] as const)(
    'proposes the set of the first of the categories %s, adds the other one, and a run with the order reversed writes nothing',
    async (_label, first, second, mainSet, otherSet) => {
      const answer = { records: [rec(1, { service_categories: cats(...first) })] };
      const { s, w } = await start(answer);
      const report = await s.sync.syncAsSystem();
      expect(report).toMatchObject({ created: 1, kpis: { mainProposed: 1, converted: 0 } });
      const serviceId = (await linkOf(s, idOf(1)))!;
      const state = {
        setId: w.sets[mainSet],
        main: 'proposed',
        additional: [w.sets[otherSet]],
        extras: [],
      };
      expect(await kpiState(s, serviceId)).toEqual(state);
      const historyRows = await history(s.pool, serviceId);
      expect(historyRows).toHaveLength(1);
      const events = await otherEvents(s.pool);

      answer.records = [rec(1, { service_categories: cats(...second) })];
      const again = await s.sync.syncAsSystem();
      expect(again).toMatchObject({
        created: 0,
        updated: 0,
        kept: 1,
        kpis: { mainProposed: 0, converted: 0 },
      });
      expect(await kpiState(s, serviceId)).toEqual(state);
      expect(await history(s.pool, serviceId)).toEqual(historyRows);
      expect(await otherEvents(s.pool)).toEqual(events);
      expect(await mailbox(s.pool).of('denbi.srp.kpis-changed')).toEqual([]);
    },
  );

  it('writes nothing and emits nothing but its run event when no record changed', async () => {
    const answer = { records: [rec(1), rec(2, { service_categories: [{ id: 5, name: 'T' }] })] };
    const { s } = await start(answer);
    expect(await s.sync.syncAsSystem()).toMatchObject({ created: 2 });
    const before = {
      services: await rows(s.pool, 'select * from svc_service order by id'),
      kpis: await rows(
        s.pool,
        'select * from kpif_service_kpi_history order by service_id, valid_from',
      ),
      own: await rows(s.pool, 'select * from denbi_srp_description order by service_id'),
      events: await otherEvents(s.pool),
    };
    const second = await s.sync.syncAsSystem();
    expect(second).toMatchObject({ status: 'ok', created: 0, updated: 0, terminated: 0, kept: 2 });
    expect({
      services: await rows(s.pool, 'select * from svc_service order by id'),
      kpis: await rows(
        s.pool,
        'select * from kpif_service_kpi_history order by service_id, valid_from',
      ),
      own: await rows(s.pool, 'select * from denbi_srp_description order by service_id'),
      events: await otherEvents(s.pool),
    }).toEqual(before);
    // The run itself is stored, with its event: the report of a run that found nothing to do.
    expect(
      await rows(s.pool, `select name from kernel_outbox where name = $1`, [RUN_FINISHED_EVENT]),
    ).toHaveLength(2);
  });

  it('writes the other records when one fails, and reports the failed one', async () => {
    const answer = { records: [rec(1), rec(2), rec(3)] };
    const linkedFor: Record<string, string> = {};
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        for (const n of [1, 2, 3])
          linkedFor[idOf(n)] = (
            await makeService(pool, { name: `Old ${n}`, provider: w.provider })
          ).id;
      },
      // The KPI write of record 2's service fails.
      serviceKpis: (real) => ({
        get: (actor, id) => real.get(actor, id),
        confirmMain: (actor, id, input) => real.confirmMain(actor, id, input),
        set: (actor, id, input, options) =>
          id === linkedFor[idOf(2)]
            ? Promise.reject(new Error('the database went away'))
            : real.set(actor, id, input, options),
      }),
    });
    await link(s, linkedFor);
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ status: 'ok', updated: 2, kept: 1 });
    expect((await serviceRow(s.pool, linkedFor[idOf(1)]!)).name).toBe('Invented Service 1');
    expect((await serviceRow(s.pool, linkedFor[idOf(3)]!)).name).toBe('Invented Service 3');
    expect((report as { problems: unknown[] }).problems).toContainEqual(
      expect.objectContaining({
        srpId: idOf(2),
        kind: 'write-failed',
        detail: 'an unexpected error (see the server log)',
        action: 'nothing of this record written',
      }),
    );
  });
});

describe('syncAsSystem: one transaction per record', () => {
  it('leaves no service change behind when the record’s KPI write fails [rollback]', async () => {
    const answer = { records: [rec(1, { service_name: 'Renamed In The SRP' })] };
    let serviceId = '';
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        serviceId = (await makeService(pool, { name: 'Original', provider: w.provider })).id;
      },
      serviceKpis: (real) => ({
        get: (actor, id) => real.get(actor, id),
        confirmMain: (actor, id, input) => real.confirmMain(actor, id, input),
        set: () => Promise.reject(new Error('refused')),
      }),
    });
    await link(s, { [idOf(1)]: serviceId });
    const before = await serviceRow(s.pool, serviceId);
    const events = await otherEvents(s.pool);
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ updated: 0, kept: 1 });
    expect(await serviceRow(s.pool, serviceId)).toEqual(before);
    expect(await otherEvents(s.pool)).toEqual(events);
    expect(await rows(s.pool, 'select * from denbi_srp_description')).toEqual([]);
    expect(await rows(s.pool, 'select * from denbi_srp_edam_term')).toEqual([]);
    // The change marks roll back too: the next run tries the record again.
    expect(
      await rows(s.pool, 'select synced_hash from denbi_srp_record where srp_id = $1', [idOf(1)]),
    ).toEqual([{ synced_hash: null }]);
  });
});

describe('syncAsSystem: what a created and an updated service get', () => {
  it('creates a service with its fields, provider, consortium, KPI set, description, EDAM terms and link', async () => {
    const { s, w } = await start(
      { records: [rec(1, { service_name: 'Über Aligner', licenses: ['MIT', 'Apache-2.0'] })] },
      { settings: { newServicePublic: true } },
    );
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ created: 1 });
    const [linked] = await rows<{ decision: string; service_id: string; decided_by: string }>(
      s.pool,
      'select decision, service_id, decided_by from denbi_srp_link where srp_id = $1',
      [idOf(1)],
    );
    const account = await s.account.stateAsSystem();
    expect(linked).toMatchObject({ decision: 'new', decided_by: account!.userId });
    const admin = await s.actor('admin');
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    const view = await services.get(admin, linked!.service_id);
    expect(view).toMatchObject({
      slug: 'uber-aligner',
      name: 'Über Aligner',
      stage: 'PROD',
      license: 'MIT',
      description: expect.stringContaining('Invented service 1.') as unknown,
      url: 'https://s1.example.org',
      sameAs: ['https://registry.example.org/tools/s1'],
      contactEmail: 'help@s1.example.org',
      contactType: 'helpdesk',
      public: true,
    });
    expect(view.description).not.toContain('**');
    expect(view.organisations.map((org) => [org.role, org.id]).sort()).toEqual(
      [
        ['consortium', w.consortium],
        ['provider', w.provider],
      ].sort(),
    );
    expect(await kpiState(s, view.id)).toEqual({
      setId: w.sets.data,
      main: 'proposed',
      additional: [],
      extras: [],
    });
    expect(
      await rows(s.pool, 'select markdown from denbi_srp_description where service_id = $1', [
        view.id,
      ]),
    ).toEqual([{ markdown: '**Invented** service 1.\n\n- one\n- two' }]);
    expect(
      await rows(
        s.pool,
        'select kind, uri, accession, label from denbi_srp_edam_term where service_id = $1 order by kind',
        [view.id],
      ),
    ).toEqual([
      {
        kind: 'operation',
        uri: 'http://edamontology.org/operation_0292',
        accession: 'operation_0292',
        label: 'Sequence alignment',
      },
      {
        kind: 'topic',
        uri: 'http://edamontology.org/topic_0080',
        accession: 'topic_0080',
        label: 'Sequence analysis',
      },
    ]);
    expect((report as { problems: unknown[] }).problems).toContainEqual(
      expect.objectContaining({ kind: 'several-licences', action: 'the first licence used' }),
    );
    // The account is the author.
    expect(
      await rows(s.pool, 'select created_by from svc_service where id = $1', [view.id]),
    ).toEqual([{ created_by: account!.userId }]);
  });

  it('keeps the provider of a linked service whose label is not mapped, and the consortium of an unknown center', async () => {
    const answer = {
      records: [
        rec(1, {
          host_institute: 'Renamed Label',
          service_center: { id: 'c9', short_name: null, full_name: null, website: null },
        }),
      ],
    };
    let serviceId = '';
    const { s, w } = await start(answer, {
      prepare: async (pool, w2) => {
        serviceId = (
          await makeService(pool, { name: 'X', provider: w2.other, consortia: [w2.consortium] })
        ).id;
      },
    });
    await link(s, { [idOf(1)]: serviceId });
    const report = await s.sync.syncAsSystem();
    const admin = await s.actor('admin');
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    const view = await services.get(admin, serviceId);
    expect(view.name).toBe('Invented Service 1');
    expect(view.organisations.map((org) => [org.role, org.id]).sort()).toEqual(
      [
        ['consortium', w.consortium],
        ['provider', w.other],
      ].sort(),
    );
    const lines = (report as { problems: { kind: string; action: string }[] }).problems;
    expect(lines).toContainEqual(
      expect.objectContaining({ kind: 'unknown-host-institute', action: 'provider kept' }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        kind: 'unknown-service-center',
        action: 'written without that consortium',
      }),
    );
  });
});

/** The stored rows of the extras that a sync before M16d added. */
const syncExtras = async (s: SrpStarted, serviceId: string) =>
  (
    await rows<{ indicator_id: string }>(
      s.pool,
      'select indicator_id from denbi_srp_sync_extra where service_id = $1',
      [serviceId],
    )
  )
    .map((row) => row.indicator_id)
    .sort();

const notices = (s: SrpStarted) => mailbox(s.pool).of('denbi.srp.kpis-changed');

describe('syncAsSystem: the KPI sets of a linked service (spec of M16d §5)', () => {
  /** A linked service with these KPIs and one approved member of its provider. */
  async function linked(
    answer: { records: Record<string, unknown>[] },
    kpisOf: (w: World) => Omit<Parameters<typeof makeServiceKpis>[1], 'serviceId'>,
    settings: Record<string, unknown> = {},
    prepare?: (pool: Kernel['pool']) => Promise<void>,
  ) {
    let serviceId = '';
    const { s, w } = await start(answer, {
      settings,
      prepare: async (pool, w2) => {
        serviceId = (await makeService(pool, { name: 'Invented Service 1', provider: w2.provider }))
          .id;
        await makeServiceKpis(pool, { serviceId, ...kpisOf(w2) });
        const member = await makeUser(pool);
        await makeMembership(pool, { organisationId: w2.provider, userId: member.id });
        await prepare?.(pool);
      },
    });
    await link(s, { [idOf(1)]: serviceId });
    return { s, w, serviceId };
  }

  it('keeps a confirmed main set when the SRP adds a category, and proposes another one when its category goes', async () => {
    const answer = { records: [rec(1, { service_categories: cats(5, 7) })] };
    const { s, w, serviceId } = await linked(answer, (w2) => ({ setId: w2.sets.tools }));
    // Category 5 is listed first and has the lower id; the confirmed set of 7 stays the main one.
    expect(await s.sync.syncAsSystem()).toMatchObject({ kpis: { mainProposed: 0, converted: 0 } });
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.tools,
      main: 'confirmed',
      additional: [w.sets.training],
      extras: [],
    });

    answer.records = [
      rec(1, { service_categories: cats(5, 3), updated_at: '2026-12-07T00:00:00Z' }),
    ];
    expect(await s.sync.syncAsSystem()).toMatchObject({ kpis: { mainProposed: 1, converted: 0 } });
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.training,
      main: 'proposed',
      additional: [w.sets.data],
      extras: [],
    });
    const sent = await notices(s);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).not.toContain('only proposed');
    expect(sent[1]!.text).toContain('The confirmed main KPI set of Invented Service 1, Tools,');
    expect(sent[1]!.text).toContain('We proposed Training instead.');

    // A proposed main set that goes is replaced too, but nobody had confirmed it.
    answer.records = [rec(1, { updated_at: '2026-12-08T00:00:00Z' })];
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toMatchObject({ setId: w.sets.data, main: 'proposed' });
    expect((await notices(s))[2]!.text).toContain('is now Data (before: Training)');
  });

  it('never undoes a confirmation: what a person confirmed after a proposal stays through later changes', async () => {
    const answer = { records: [rec(1, { service_categories: cats(3, 7) })] };
    const { s, w, serviceId } = await linked(answer, () => ({}));
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toMatchObject({ setId: w.sets.data, main: 'proposed' });
    await kpis(s).serviceKpis.confirmMain(await s.actor('admin'), serviceId, {
      setId: w.sets.tools,
    });
    answer.records = [
      rec(1, { service_categories: cats(3, 7, 5), updated_at: '2026-12-07T00:00:00Z' }),
    ];
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.tools,
      main: 'confirmed',
      additional: [w.sets.data, w.sets.training].sort(),
      extras: [],
    });
  });

  it('leaves the extras a person chose alone, through a change of the categories', async () => {
    const answer = { records: [rec(1, { service_categories: cats(3, 5) })] };
    const { s, w, serviceId } = await linked(answer, (w2) => ({
      setId: w2.sets.data,
      extras: [w2.ind[5]!],
    }));
    await s.sync.syncAsSystem();
    answer.records = [rec(1, { updated_at: '2026-12-07T00:00:00Z' })];
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.data,
      main: 'confirmed',
      additional: [],
      extras: [w.ind[5]],
    });
    expect(await syncExtras(s, serviceId)).toEqual([]);
  });

  it('counts two slugs of the mapping that differ only in case as one set', async () => {
    const answer = { records: [rec(1, { service_categories: cats(3, 5) })] };
    const { s, w, serviceId } = await linked(answer, () => ({}), {
      categorySets: [
        { categoryId: 3, kpiSet: 'data' },
        { categoryId: 5, kpiSet: 'DATA' },
      ],
    });
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toMatchObject({ setId: w.sets.data, additional: [] });
  });

  it('reports a record mapped to more sets than a service may have and writes none of its KPIs', async () => {
    const numbers = Array.from({ length: 22 }, (_, i) => 100 + i);
    const answer = { records: [rec(1, { service_categories: cats(...numbers) })] };
    const { s, w, serviceId } = await linked(
      answer,
      (w2) => ({ setId: w2.sets.training }),
      { categorySets: numbers.map((n) => ({ categoryId: n, kpiSet: `many-${n}` })) },
      async (pool) => {
        for (const n of numbers) await makeKpiSet(pool, { slug: `many-${n}`, name: `Many ${n}` });
      },
    );
    const report = await s.sync.syncAsSystem();
    expect((report as { problems: unknown[] }).problems).toContainEqual(
      expect.objectContaining({
        kind: 'too-many-sets',
        detail: '22 KPI sets; at most 21',
        action: 'KPI sets and extras kept',
      }),
    );
    // The fields are written, the KPIs are not.
    expect((await serviceRow(s.pool, serviceId)).url).toBe('https://s1.example.org');
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.training,
      main: 'confirmed',
      additional: [],
      extras: [],
    });
    // One category less fits.
    answer.records = [rec(1, { service_categories: cats(...numbers.slice(1)) })];
    await s.sync.syncAsSystem();
    expect((await kpiState(s, serviceId)).additional).toHaveLength(20);
  });

  it('rolls a created service back when one of its additional sets is unknown [rollback]', async () => {
    const { s, w } = await start({ records: [rec(1, { service_categories: cats(3, 7) })] });
    // The set goes after the run read the catalogue: its id no longer exists when the service is created.
    const real = kpis(s).sets;
    const list = real.list.bind(real);
    const spy = vi.spyOn(real, 'list').mockImplementation(async (...args) => {
      const found = await list(...args);
      return {
        ...found,
        sets: found.sets.map((set) => (set.slug === 'tools' ? { ...set, id: GONE } : set)),
      };
    });
    const get = real.get.bind(real);
    const getSpy = vi
      .spyOn(real, 'get')
      .mockImplementation(async (actor, id) =>
        id === GONE ? { ...(await get(actor, w.sets.tools)), id: GONE } : get(actor, id),
      );
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ created: 0, kept: 1, kpis: { mainProposed: 0 } });
    expect((report as { problems: { kind: string }[] }).problems.map((line) => line.kind)).toEqual([
      'write-failed',
    ]);
    expect(await rows(s.pool, 'select id from svc_service')).toEqual([]);
    expect(await rows(s.pool, 'select service_id from kpif_service_set')).toEqual([]);
    expect(await linkOf(s, idOf(1))).toBeNull();
    spy.mockRestore();
    getSpy.mockRestore();
  });
});

describe('syncAsSystem: the upgrade of a service synced before M16d', () => {
  /**
   * A linked service in the shape `0.22.0` left: categories 3 and 7, the main set `data` by the lowest-id rule, the indicators
   * that `tools` adds (3, 4) as extras of the sync, and indicator 6 as the provider's own. `confirmedBy` and `updatedBy` say who
   * chose the main set; the default is the sync, confirmed by the migration.
   */
  async function before(
    answer: { records: Record<string, unknown>[] },
    who: {
      updatedBy?: (account: string, person: string) => string;
      confirmedBy?: (account: string, person: string) => string;
    } = {},
    options: Pick<SrpStartOptions, 'serviceKpis'> & { mainOnly?: boolean } = {},
  ) {
    let serviceId = '';
    const { s, w } = await start(answer, {
      ...(options.serviceKpis ? { serviceKpis: options.serviceKpis } : {}),
      prepare: async (pool, w2) => {
        serviceId = (await makeService(pool, { name: 'Invented Service 1', provider: w2.provider }))
          .id;
        const member = await makeUser(pool);
        await makeMembership(pool, { organisationId: w2.provider, userId: member.id });
      },
    });
    const account = (await s.account.stateAsSystem())!.userId;
    const person = (await makeUser(s.pool)).id;
    const added = options.mainOnly ? [] : [w.ind[2]!, w.ind[3]!].sort();
    const own = w.ind[5]!;
    await makeServiceKpis(s.pool, {
      serviceId,
      setId: w.sets.data,
      extras: [...added, own],
      updatedBy: who.updatedBy?.(account, person) ?? account,
    });
    await makeServiceKpiHistory(s.pool, {
      serviceId,
      setId: w.sets.data,
      extras: [...added, own],
      validFrom: '2026-12-01T00:00:00Z',
      changedBy: account,
    });
    if (who.confirmedBy)
      await s.pool.query(
        'update kpif_service_set set main_confirmed_by = $2 where service_id = $1',
        [serviceId, who.confirmedBy(account, person)],
      );
    for (const id of added)
      await s.pool.query(
        'insert into denbi_srp_sync_extra (service_id, indicator_id) values ($1, $2)',
        [serviceId, id],
      );
    await link(s, { [idOf(1)]: serviceId });
    return { s, w, serviceId, added, own };
  }
  const kpiEvents = async (s: SrpStarted) =>
    (
      await rows<{ payload: { fields: string[] } }>(
        s.pool,
        `select payload from kernel_outbox where name = 'kpi.serviceSet.changed@1' order by occurred_at`,
      )
    ).map((row) => row.payload.fields);

  it.each([
    ['the migration', undefined],
    ['the sync’s account, as sprint 1’s build did', (account: string) => account],
  ])(
    'proposes the main set again that %s confirmed and turns the sync’s extras into an additional set, once',
    async (_label, confirmedBy) => {
      const answer = { records: [rec(1, { service_categories: cats(7, 3) })] };
      const { s, w, serviceId, own } = await before(answer, confirmedBy ? { confirmedBy } : {});
      expect(await s.sync.syncAsSystem()).toMatchObject({
        updated: 1,
        kpis: { mainProposed: 1, converted: 1 },
      });
      const state = {
        setId: w.sets.data,
        main: 'proposed',
        additional: [w.sets.tools],
        extras: [own],
      };
      expect(await kpiState(s, serviceId)).toEqual(state);
      expect(await syncExtras(s, serviceId)).toEqual([]);
      // One new history row, one event, one notice.
      const trail = await history(s.pool, serviceId);
      expect(trail).toHaveLength(2);
      expect(trail[1]).toMatchObject({
        set_id: w.sets.data,
        additional_sets: [w.sets.tools],
        extras: [own],
        valid_to: null,
      });
      expect(await kpiEvents(s)).toEqual([['additionalSets', 'extras', 'main']]);
      const sent = await notices(s);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.text).toContain('Its main KPI set stays Data.');
      expect(sent[0]!.text).toContain('Data is only proposed');
      expect(sent[0]!.text).toContain('beyond its KPI sets: 1.');
      const [stored] = await rows<{ summary: Record<string, unknown> }>(
        s.pool,
        `select summary from denbi_srp_run where mode = 'sync'`,
      );
      expect(stored!.summary).toMatchObject({ mainProposed: 1, converted: 1 });

      // Again, also when the record changed: nothing more to convert.
      for (const updated_at of [UPDATED, '2026-12-09T00:00:00Z']) {
        answer.records = [rec(1, { service_categories: cats(7, 3), updated_at })];
        expect(await s.sync.syncAsSystem()).toMatchObject({
          updated: 0,
          kept: 1,
          kpis: { mainProposed: 0, converted: 0 },
        });
      }
      expect(await kpiState(s, serviceId)).toEqual(state);
      expect(await history(s.pool, serviceId)).toEqual(trail);
      expect(await kpiEvents(s)).toHaveLength(1);
      expect(await notices(s)).toHaveLength(1);
    },
  );

  it.each([
    ['that a person chose', { updatedBy: (_account: string, person: string) => person }],
    ['that a person confirmed', { confirmedBy: (_account: string, person: string) => person }],
  ])('keeps a main set %s confirmed, and converts the extras', async (_label, who) => {
    const answer = { records: [rec(1, { service_categories: cats(7, 3) })] };
    const { s, w, serviceId, own } = await before(answer, who);
    expect(await s.sync.syncAsSystem()).toMatchObject({ kpis: { mainProposed: 0, converted: 1 } });
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.data,
      main: 'confirmed',
      additional: [w.sets.tools],
      extras: [own],
    });
    expect(await syncExtras(s, serviceId)).toEqual([]);
    expect((await notices(s))[0]!.text).not.toContain('only proposed');
  });

  it('only proposes the main set again for a service with one category: an event, no history row, no notice', async () => {
    const { s, w, serviceId, own } = await before({ records: [rec(1)] }, {}, { mainOnly: true });
    const trail = await history(s.pool, serviceId);
    expect(await s.sync.syncAsSystem()).toMatchObject({ kpis: { mainProposed: 1, converted: 1 } });
    expect(await kpiState(s, serviceId)).toEqual({
      setId: w.sets.data,
      main: 'proposed',
      additional: [],
      extras: [own],
    });
    expect(await history(s.pool, serviceId)).toEqual(trail);
    expect(await kpiEvents(s)).toEqual([['main']]);
    expect(await notices(s)).toEqual([]);
  });

  it('says nothing about a confirmation when the category of a main set that only the sync chose is gone', async () => {
    const answer = { records: [rec(1, { service_categories: cats(7) })] };
    const { s, w, serviceId } = await before(answer);
    await s.sync.syncAsSystem();
    expect(await kpiState(s, serviceId)).toMatchObject({ setId: w.sets.tools, main: 'proposed' });
    const [sent] = await notices(s);
    expect(sent!.text).toContain('is now Tools (before: Data)');
    expect(sent!.text).not.toContain('confirmed main KPI set');
  });

  it.each([
    ['a terminated record', { status: 'deprecated' }],
    ['a record without a mapped category', { service_categories: cats(12) }],
  ])(
    'leaves the KPIs and the bookkeeping of %s alone, and converts them once it is mapped again',
    async (_label, over) => {
      const answer = { records: [rec(1, over)] };
      const { s, w, serviceId, added, own } = await before(answer);
      const was = await kpiState(s, serviceId);
      for (let i = 0; i < 2; i++) {
        expect(await s.sync.syncAsSystem()).toMatchObject({
          kpis: { mainProposed: 0, converted: 0 },
        });
        expect(await kpiState(s, serviceId)).toEqual(was);
        expect(await syncExtras(s, serviceId)).toEqual(added);
      }
      expect(await notices(s)).toEqual([]);

      answer.records = [
        rec(1, { service_categories: cats(7, 3), updated_at: '2026-12-09T00:00:00Z' }),
      ];
      expect(await s.sync.syncAsSystem()).toMatchObject({
        kpis: { mainProposed: 1, converted: 1 },
      });
      expect(await kpiState(s, serviceId)).toEqual({
        setId: w.sets.data,
        main: 'proposed',
        additional: [w.sets.tools],
        extras: [own],
      });
      expect(await syncExtras(s, serviceId)).toEqual([]);
    },
  );

  it.each([
    ['before', false],
    ['after', true],
  ])(
    'rolls the record, its notice and the bookkeeping back when it fails %s the KPI write [rollback]',
    async (_label, writes) => {
      let broken = true;
      const answer = {
        records: [rec(1, { service_name: 'Renamed', service_categories: cats(7, 3) })],
      };
      const { s, serviceId, added } = await before(
        answer,
        {},
        {
          serviceKpis: (real) => ({
            get: (actor, id) => real.get(actor, id),
            confirmMain: (actor, id, input) => real.confirmMain(actor, id, input),
            async set(actor, id, input, options) {
              if (!broken) return real.set(actor, id, input, options);
              if (writes) await real.set(actor, id, input, options);
              throw new Error('refused');
            },
          }),
        },
      );
      const was = await kpiState(s, serviceId);
      expect(await s.sync.syncAsSystem()).toMatchObject({
        updated: 0,
        kept: 1,
        kpis: { mainProposed: 0, converted: 0 },
      });
      expect((await serviceRow(s.pool, serviceId)).name).toBe('Invented Service 1');
      expect(await kpiState(s, serviceId)).toEqual(was);
      expect(await syncExtras(s, serviceId)).toEqual(added);
      expect(await history(s.pool, serviceId)).toHaveLength(1);
      expect(await kpiEvents(s)).toEqual([]);
      expect(await notices(s)).toEqual([]);

      // The next run tries it again, with the same rule.
      broken = false;
      expect(await s.sync.syncAsSystem()).toMatchObject({
        updated: 1,
        kpis: { mainProposed: 1, converted: 1 },
      });
      expect(await syncExtras(s, serviceId)).toEqual([]);
    },
  );
});

describe('syncAsSystem: the account and the key', () => {
  it('does nothing at all without a key: no request, no run, no row', async () => {
    let calls = 0;
    const s = await srp.start({
      key: null,
      client: () => {
        calls += 1;
        return createStubSrpClient([page([rec(1)])]);
      },
    });
    expect(await s.sync.syncAsSystem()).toEqual({ status: 'no-key' });
    expect(calls).toBe(0);
    expect(await rows(s.pool, 'select * from denbi_srp_run')).toEqual([]);
    expect(await rows(s.pool, 'select * from denbi_srp_record')).toEqual([]);
    expect(await otherEvents(s.pool)).toEqual([]);
  });

  it('stops before reading when the account does not exist [denied]', async () => {
    let calls = 0;
    const s = await srp.start({
      client: () => {
        calls += 1;
        return createStubSrpClient([page([rec(1)])]);
      },
    });
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ status: 'failed', reason: 'no-account' });
    expect(calls).toBe(0);
    expect(await rows(s.pool, 'select mode, error, seen from denbi_srp_run')).toEqual([
      { mode: 'sync', error: 'no-account', seen: 0 },
    ]);
  });

  it('writes nothing as an account that does not hold Admin [denied]', async () => {
    const answer = { records: [rec(1)] };
    const into: { world?: World } = {};
    const s = await srp.start({
      client: () => createStubSrpClient([page(answer.records)]),
      prepare: (pool) => world(pool, into),
    });
    // An account named srp-sync, made by somebody else, without Admin: the sync never gives it a role.
    await makeUser(s.pool, { username: 'srp-sync' });
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ status: 'failed', reason: 'account-without-admin' });
    expect(await rows(s.pool, 'select id from svc_service')).toEqual([]);
    expect(await otherEvents(s.pool)).toEqual([]);
  });

  it('stores a run with the reason when the SRP cannot be read', async () => {
    const s = await srp.start({ client: () => createStubSrpClient({ failed: 'unauthorized' }) });
    await s.account.ensureAccountAsSystem();
    expect(await s.sync.syncAsSystem()).toMatchObject({ status: 'failed', reason: 'unauthorized' });
    expect(await rows(s.pool, 'select mode, error from denbi_srp_run')).toEqual([
      { mode: 'sync', error: 'unauthorized' },
    ]);
  });
});

// ----- The logo ------------------------------------------------------------------------------

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10" onload="alert(2)"/></svg>',
);

function response(status: number, body: Uint8Array | null, location?: string): PublicResponse {
  return {
    status,
    location: location ?? null,
    contentLength: body?.byteLength ?? null,
    body: (async function* () {
      if (body) yield await Promise.resolve(body);
    })(),
    cancel: () => {},
  };
}

/** The real fetch over a fake resolver and GET: the hosts below, and a count of the requests. */
function logoWorld() {
  const requests: string[] = [];
  const hosts: Record<string, string[]> = {
    'logos.example.org': ['93.184.215.14'],
    'intranet.example.org': ['10.0.0.8'],
  };
  const pages: Record<string, () => PublicResponse> = {
    'https://logos.example.org/ok.png': () => response(200, PNG),
    'https://logos.example.org/evil.svg': () => response(200, SVG),
    'https://logos.example.org/huge.png': () => response(200, new Uint8Array(9 * 1024 * 1024)),
    'https://logos.example.org/moved.png': () =>
      response(302, null, 'https://intranet.example.org/logo.png'),
  };
  return {
    requests,
    fetchLogo: (url: string) =>
      fetchPublicFile(url, {
        maxBytes: 8 * 1024 * 1024,
        resolve: (host) => {
          const found = hosts[host];
          return found ? Promise.resolve(found) : Promise.reject(new Error('ENOTFOUND'));
        },
        get: (target) => {
          requests.push(target.url.href);
          return Promise.resolve(pages[target.url.href]?.() ?? response(404, null));
        },
      }),
  };
}

describe('syncAsSystem: the logo', () => {
  it('stores a logo once, refuses private addresses, redirects to them and oversized files, and keeps the icon', async () => {
    const logos = logoWorld();
    const answer = {
      records: [
        rec(1, { logo_url: 'https://logos.example.org/ok.png' }),
        rec(2, { logo_url: 'https://127.0.0.1/logo.png' }),
        rec(3, { logo_url: 'https://intranet.example.org/logo.png' }),
        rec(4, { logo_url: 'https://logos.example.org/moved.png' }),
        rec(5, { logo_url: 'https://logos.example.org/huge.png' }),
      ],
    };
    const { s } = await start(answer, { fetchLogo: logos.fetchLogo });
    const report = await s.sync.syncAsSystem();
    if (report.status !== 'ok') throw new Error(JSON.stringify(report));
    expect(report.created).toBe(5);
    const serviceOf = async (n: number) =>
      (
        await rows<{ service_id: string }>(
          s.pool,
          'select service_id from denbi_srp_link where srp_id = $1',
          [idOf(n)],
        )
      )[0]!.service_id;
    expect((await serviceRow(s.pool, await serviceOf(1))).icon_blob_id).not.toBeNull();
    for (const n of [2, 3, 4, 5])
      expect((await serviceRow(s.pool, await serviceOf(n))).icon_blob_id).toBeNull();
    const logoLines = report.problems
      .filter((line) => line.kind === 'logo-failed')
      .map((line) => [line.srpId, line.detail, line.action]);
    expect(logoLines).toEqual([
      [idOf(2), 'the logo could not be fetched: private-address', 'icon kept'],
      [idOf(3), 'the logo could not be fetched: private-address', 'icon kept'],
      [idOf(4), 'the logo could not be fetched: private-address', 'icon kept'],
      [idOf(5), 'the logo could not be fetched: too-large', 'icon kept'],
    ]);
    // No request ever went to a private address; the redirect was not followed.
    expect(logos.requests.sort()).toEqual(
      [
        'https://logos.example.org/huge.png',
        'https://logos.example.org/moved.png',
        'https://logos.example.org/ok.png',
      ].sort(),
    );

    // A second run fetches nothing that was stored, and tries the failed ones again (they changed nothing).
    logos.requests.length = 0;
    const second = await s.sync.syncAsSystem();
    expect(second).toMatchObject({ created: 0, updated: 0 });
    expect(logos.requests).not.toContain('https://logos.example.org/ok.png');
  });

  it('stores an SVG logo only after core.blob removed its script', async () => {
    const logos = logoWorld();
    const { s } = await start(
      { records: [rec(1, { logo_url: 'https://logos.example.org/evil.svg' })] },
      { fetchLogo: logos.fetchLogo },
    );
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ created: 1 });
    const [stored] = await rows<{ mime: string; data: Buffer }>(
      s.pool,
      'select b.mime, b.data from blob_blob b join svc_service s on s.icon_blob_id = b.id',
    );
    expect(stored!.mime).toBe('image/svg+xml');
    const text = stored!.data.toString('utf8');
    expect(text).toContain('<rect');
    expect(text).not.toMatch(/script|onload|alert/i);
  });

  it('keeps the old icon when the new logo is refused by core.blob', async () => {
    const logos = logoWorld();
    const answer = { records: [rec(1, { logo_url: 'https://logos.example.org/ok.png' })] };
    const { s } = await start(answer, {
      fetchLogo: (url) =>
        url.endsWith('ok.png')
          ? logos.fetchLogo(url)
          : Promise.resolve({ status: 'ok', bytes: new TextEncoder().encode('not an image') }),
    });
    await s.sync.syncAsSystem();
    const [linked] = await rows<{ service_id: string }>(
      s.pool,
      'select service_id from denbi_srp_link',
    );
    const serviceId = linked!.service_id;
    const icon = (await serviceRow(s.pool, serviceId)).icon_blob_id;
    expect(icon).not.toBeNull();
    answer.records = [
      rec(1, {
        logo_url: 'https://logos.example.org/broken.png',
        updated_at: '2026-12-08T00:00:00Z',
      }),
    ];
    const report = await s.sync.syncAsSystem();
    expect((report as { problems: { kind: string; detail: string }[] }).problems).toContainEqual(
      expect.objectContaining({ kind: 'logo-failed', action: 'icon kept' }),
    );
    expect((await serviceRow(s.pool, serviceId)).icon_blob_id).toBe(icon);
  });
});

describe('the command srp-sync', () => {
  it('runs the sync and prints its counts', async () => {
    const { s } = await start({ records: [rec(1)] });
    const result = await s.command('srp-sync');
    expect(result.code).toBe(0);
    expect(result.out.join('\n')).toMatch(/Created 1, updated 0, terminated 0, kept 0\./);
    expect(result.out.join('\n')).not.toContain('test-srp-key');
  });

  it('says what to do without a key or an account, and takes no arguments', async () => {
    const s = await srp.start({ key: null });
    expect(await s.command('srp-sync')).toMatchObject({ code: 2 });
    expect((await s.command('srp-sync', ['now'])).code).toBe(2);
    const keyed = await srp.start();
    const failed = await keyed.command('srp-sync');
    expect(failed.code).toBe(1);
    expect(failed.err.join('\n')).toMatch(/no-account.*srp-account/);
  });
});

describe('after the sync created a service', () => {
  it('the matching keeps its service when "new" is decided again, and the dry run treats it as linked', async () => {
    const { s } = await start({ records: [rec(1)] });
    await s.sync.syncAsSystem();
    const [created] = await rows<{ service_id: string }>(
      s.pool,
      'select service_id from denbi_srp_link where srp_id = $1',
      [idOf(1)],
    );
    const admin = await s.actor('admin');
    const decided = await s.matching.decide(admin, idOf(1), 'new');
    expect(decided).toMatchObject({ decision: 'new', serviceId: created!.service_id });
    // The reverse list does not offer the created service: a record links to it.
    const unlinked = await s.matching.listUnlinkedServices(admin, { page: 0, pageSize: 50 });
    expect(unlinked.items.map((row) => row.id)).not.toContain(created!.service_id);
    const dry = await s.srp.dryRunAsSystem();
    expect(dry).toMatchObject({
      status: 'ok',
      summary: { outcomes: { create: 0, update: 1 }, decisions: { new: 1 } },
    });
  });
});

describe('the sprint’s "done when", over the stub', () => {
  it('creates, updates and terminates as the SRP says, and a second run reports everything as kept', async () => {
    const answer = {
      records: [
        rec(1),
        rec(2, { service_name: 'Renamed In The SRP' }),
        rec(3, { status: 'deprecated' }),
        rec(4, { status: 'submitted' }),
      ],
    };
    const linkedFor: Record<string, string> = {};
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        for (const n of [2, 3, 4])
          linkedFor[idOf(n)] = (
            await makeService(pool, { name: `Old ${n}`, provider: w.provider })
          ).id;
      },
    });
    await link(s, linkedFor);
    expect(await s.sync.syncAsSystem()).toMatchObject({
      status: 'ok',
      seen: 4,
      created: 1,
      updated: 1,
      terminated: 1,
      kept: 1,
      identifiers: { set: 2, removed: 0 },
    });
    // The SRP id on the created and the updated service; not on the terminated one, nor on the held one (never approved here).
    const created = await linkOf(s, idOf(1));
    expect(await srpIds(s)).toEqual(
      [
        { service_id: created, value: idOf(1) },
        { service_id: linkedFor[idOf(2)], value: idOf(2) },
      ].sort((a, b) => a.value.localeCompare(b.value)),
    );
    const events = await otherEvents(s.pool);
    const trail = await identifierAudit(s);
    expect(await s.sync.syncAsSystem()).toMatchObject({
      status: 'ok',
      seen: 4,
      created: 0,
      updated: 0,
      terminated: 0,
      kept: 4,
      identifiers: { set: 0, removed: 0 },
      problems: [],
    });
    expect(await otherEvents(s.pool)).toEqual(events);
    expect(await identifierAudit(s)).toEqual(trail);
    expect(
      await rows(
        s.pool,
        'select mode, seen, created, updated, terminated, kept from denbi_srp_run where mode = $1 order by started_at',
        ['sync'],
      ),
    ).toEqual([
      { mode: 'sync', seen: 4, created: 1, updated: 1, terminated: 1, kept: 1 },
      { mode: 'sync', seen: 4, created: 0, updated: 0, terminated: 0, kept: 4 },
    ]);
  });
});

describe('two runs at once', () => {
  it('create one service for a new record, never two', async () => {
    const { s } = await start({ records: [rec(1), rec(2)] });
    const [a, b] = await Promise.all([s.sync.syncAsSystem(), s.sync.syncAsSystem()]);
    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    expect(await rows(s.pool, 'select id from svc_service')).toHaveLength(2);
    expect(
      await rows(s.pool, 'select srp_id from denbi_srp_link where service_id is not null'),
    ).toHaveLength(2);
  });
});

describe('the notice to the provider (plan §9 item 3)', () => {
  /** The notices of the module in the queue: who, and what the text says. */
  const notices = async (pool: Kernel['pool']) =>
    (await mailbox(pool).of('denbi.srp.kpis-changed')).map((mail) => ({
      userId: mail.userId,
      text: mail.text,
    }));

  /** A linked service with the KPI set `tools`, and four people around its provider; returns the one approved, active member. */
  async function linkedWithMembers(answer: { records: Record<string, unknown>[] }) {
    let serviceId = '';
    let member = '';
    const { s, w } = await start(answer, {
      prepare: async (pool, w2) => {
        serviceId = (await makeService(pool, { name: 'Invented Service 1', provider: w2.provider }))
          .id;
        await makeServiceKpis(pool, { serviceId, setId: w2.sets.tools });
        member = (await makeUser(pool)).id;
        await makeMembership(pool, { organisationId: w2.provider, userId: member });
        // A deactivated member, one who only asked to join, and a member of another provider: none is written to.
        const inactive = await makeUser(pool, { status: 'deactivated' });
        await makeMembership(pool, { organisationId: w2.provider, userId: inactive.id });
        const asked = await makeUser(pool);
        await makeMembership(pool, {
          organisationId: w2.provider,
          userId: asked.id,
          state: 'requested',
        });
        const elsewhere = await makeUser(pool);
        await makeMembership(pool, { organisationId: w2.other, userId: elsewhere.id });
      },
    });
    await link(s, { [idOf(1)]: serviceId });
    return { s, w, serviceId, member };
  }

  it('is sent once per KPI change, to the approved members, never on a run without changes or for metadata only', async () => {
    const answer = { records: [rec(1)] };
    const { s, member } = await linkedWithMembers(answer);

    // tools → data (category 3): one notice to the one approved, active member.
    expect(await s.sync.syncAsSystem()).toMatchObject({ updated: 1 });
    const first = await notices(s.pool);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ userId: member });
    // The main set had been there before the sync and nobody's account chose it: it counts as confirmed.
    expect(first[0]!.text).toContain('The confirmed main KPI set of Invented Service 1, Tools,');
    expect(first[0]!.text).toContain('We proposed Data instead.');

    // The same SRP state again: nothing written, nothing sent.
    expect(await s.sync.syncAsSystem()).toMatchObject({ updated: 0 });
    expect(await notices(s.pool)).toHaveLength(1);

    // A new name only: the service is updated, its KPIs are not, and no notice goes out.
    answer.records = [rec(1, { service_name: 'Renamed', updated_at: '2026-12-05T00:00:00Z' })];
    expect(await s.sync.syncAsSystem()).toMatchObject({ updated: 1 });
    expect(await notices(s.pool)).toHaveLength(1);

    // Category 5 joins: the main set stays, its set is an additional one, one more notice that says so.
    answer.records = [
      rec(1, {
        service_name: 'Renamed',
        updated_at: '2026-12-06T00:00:00Z',
        service_categories: [
          { id: 3, name: 'Data' },
          { id: 5, name: 'Training' },
        ],
      }),
    ];
    expect(await s.sync.syncAsSystem()).toMatchObject({ updated: 1 });
    const all = await notices(s.pool);
    expect(all).toHaveLength(2);
    expect(all[1]!.text).toContain('Its main KPI set stays Data.');
    expect(all[1]!.text).toContain('Data is only proposed');
    expect(all[1]!.text).toContain('Training');
    // An inbox item for each, too.
    expect(
      (await inboxRows(s.pool)).filter(
        (row) => row.user_id === member && row.template === 'denbi.srp.kpis-changed',
      ),
    ).toHaveLength(2);
  });

  it('rolls back with the record when its KPI write fails [rollback]', async () => {
    const answer = { records: [rec(1)] };
    let serviceId = '';
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        serviceId = (await makeService(pool, { name: 'Original', provider: w.provider })).id;
        await makeMembership(pool, {
          organisationId: w.provider,
          userId: (await makeUser(pool)).id,
        });
      },
      serviceKpis: (real) => ({
        get: (actor, id) => real.get(actor, id),
        confirmMain: (actor, id, input) => real.confirmMain(actor, id, input),
        set: () => Promise.reject(new Error('refused')),
      }),
    });
    await link(s, { [idOf(1)]: serviceId });
    expect(await s.sync.syncAsSystem()).toMatchObject({ updated: 0, kept: 1 });
    expect(await notices(s.pool)).toEqual([]);
  });

  it('is not sent when the account may not write [denied]', async () => {
    const answer = { records: [rec(1)] };
    const into: { world?: World } = {};
    const s = await srp.start({
      client: () => createStubSrpClient([page(answer.records)]),
      prepare: async (pool) => {
        const settings = await world(pool, into);
        const serviceId = (
          await makeService(pool, { name: 'Invented', provider: into.world!.provider })
        ).id;
        await makeMembership(pool, {
          organisationId: into.world!.provider,
          userId: (await makeUser(pool)).id,
        });
        into.world = { ...into.world!, linked: serviceId } as World;
        return settings;
      },
    });
    await link(s, { [idOf(1)]: (into.world as World & { linked: string }).linked });
    await makeUser(s.pool, { username: 'srp-sync' });
    expect(await s.sync.syncAsSystem()).toMatchObject({ reason: 'account-without-admin' });
    expect(await notices(s.pool)).toEqual([]);
  });

  it('is not sent for a service the sync creates: it had no KPIs to change', async () => {
    const { s } = await start(
      { records: [rec(1)] },
      {
        prepare: async (pool, w) => {
          await makeMembership(pool, {
            organisationId: w.provider,
            userId: (await makeUser(pool)).id,
          });
        },
      },
    );
    expect(await s.sync.syncAsSystem()).toMatchObject({ created: 1 });
    expect(await notices(s.pool)).toEqual([]);
  });
});

describe('the EDAM topics in the Schema.org profile (spec §5.4)', () => {
  /** registry.services' own Schema.org read, which runs every contributor through its builder. */
  const profileOf = async (s: SrpStarted, serviceId: string) =>
    (
      s.kernel.services.get('registry.services') as {
        schemaOrg(actor: unknown, id: string): Promise<Record<string, unknown>>;
      }
    ).schemaOrg(await s.actor('admin'), serviceId);

  const topic = (n: number) => ({
    uri: `http://edamontology.org/topic_${String(n).padStart(4, '0')}`,
    accession: `topic_${n}`,
    label: `Topic ${n}`,
  });

  it('gives a synced service its topics as `category`, which the builder keeps, and never its operations', async () => {
    const { s } = await start({
      records: [
        rec(1, {
          edam_topics: [
            topic(80),
            topic(3),
            // Not a web address: stored, never in the public profile.
            { uri: 'javascript:alert(1)', accession: null, label: 'Bad' },
          ],
        }),
        rec(2, { edam_topics: [] }),
      ],
    });
    await s.sync.syncAsSystem();
    const [one, two] = await rows<{ service_id: string; srp_id: string }>(
      s.pool,
      'select service_id, srp_id from denbi_srp_link order by srp_id',
    );
    const profile = await profileOf(s, one!.service_id);
    expect(profile.category).toEqual([
      'http://edamontology.org/topic_0003',
      'http://edamontology.org/topic_0080',
    ]);
    expect(JSON.stringify(profile)).not.toContain('operation_');
    expect(JSON.stringify(profile)).not.toContain('javascript:');
    // A service without topics gets no `category` at all.
    expect(await profileOf(s, two!.service_id)).not.toHaveProperty('category');
  });

  it('stays within the builder’s limit of 50 items, so many topics never drop the property', async () => {
    const { s } = await start({
      records: [rec(1, { edam_topics: Array.from({ length: 60 }, (_, i) => topic(i + 1)) })],
    });
    await s.sync.syncAsSystem();
    const [one] = await rows<{ service_id: string }>(
      s.pool,
      'select service_id from denbi_srp_link',
    );
    expect(((await profileOf(s, one!.service_id)).category as string[]).length).toBe(50);
  });
});

describe('the SRP id on the service (scheme denbi, ADR-0061)', () => {
  /** Record 1 linked to service A; service B free for a move. */
  async function linked(answer: { records: Record<string, unknown>[] }) {
    const ids: { a?: string; b?: string } = {};
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        ids.a = (await makeService(pool, { name: 'Service A', provider: w.provider })).id;
        ids.b = (await makeService(pool, { name: 'Service B', provider: w.provider })).id;
      },
    });
    await link(s, { [idOf(1)]: ids.a! });
    return { s, a: ids.a!, b: ids.b!, admin: await s.actor('admin') };
  }

  it('is set on a linked approved record’s service, shown on it, and a second run writes nothing', async () => {
    const answer = { records: [rec(1)] };
    const { s, a } = await linked(answer);
    const account = await s.account.stateAsSystem();
    expect(await s.sync.syncAsSystem()).toMatchObject({ identifiers: { set: 1, removed: 0 } });
    expect(await srpIds(s)).toEqual([{ service_id: a, value: idOf(1) }]);
    // Written as the sync's account, which the audit names.
    expect(await identifierAudit(s)).toEqual([
      {
        action: 'registry.services.identifier.set',
        subject_id: a,
        user_id: (account as { userId: string }).userId,
        payload: { scheme: 'denbi', identifier: idOf(1), previous: null },
      },
    ]);
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    expect((await services.get(await s.actor('user'), a)).identifiers).toEqual([
      { scheme: 'denbi', label: 'SRP id', value: idOf(1), editable: false },
    ]);
    expect(await services.findByIdentifierAsSystem('denbi', idOf(1))).toBe(a);

    const trail = await identifierAudit(s);
    const second = await s.sync.syncAsSystem();
    expect(second).toMatchObject({ kept: 1, identifiers: { set: 0, removed: 0 } });
    expect(await identifierAudit(s)).toEqual(trail);
    const [run] = await rows<{ summary: Record<string, unknown> }>(
      s.pool,
      "select summary from denbi_srp_run where mode = 'sync' order by started_at desc limit 1",
    );
    expect(run!.summary).toMatchObject({ identifiersSet: 0, identifiersRemoved: 0 });
  });

  it('is set by the first run after the upgrade on a record whose data did not change', async () => {
    const answer = { records: [rec(1)] };
    const { s, a } = await linked(answer);
    await s.sync.syncAsSystem();
    // As before this release: the record is synced, the service has no identifier yet.
    await s.pool.query('delete from svc_service_identifier');
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ updated: 0, kept: 1, identifiers: { set: 1, removed: 0 } });
    expect(await srpIds(s)).toEqual([{ service_id: a, value: idOf(1) }]);
  });

  it('is set on a service the sync creates', async () => {
    const { s } = await start({ records: [rec(1)] });
    expect(await s.sync.syncAsSystem()).toMatchObject({
      created: 1,
      identifiers: { set: 1, removed: 0 },
    });
    expect(await srpIds(s)).toEqual([{ service_id: await linkOf(s, idOf(1)), value: idOf(1) }]);
  });

  it('is removed when the record is terminated, and kept while it is held or reported', async () => {
    const answer = { records: [rec(1)] };
    const { s, a } = await linked(answer);
    await s.sync.syncAsSystem();
    for (const [status, at] of [
      ['submitted', '2026-12-02T00:00:00Z'],
      ['rejected', '2026-12-03T00:00:00Z'],
      ['a-status-nobody-knows', '2026-12-04T00:00:00Z'],
    ] as const) {
      answer.records = [rec(1, { status, updated_at: at })];
      expect(await s.sync.syncAsSystem(), status).toMatchObject({
        identifiers: { set: 0, removed: 0 },
      });
      expect(await srpIds(s), status).toEqual([{ service_id: a, value: idOf(1) }]);
    }
    answer.records = [rec(1, { status: 'deprecated', updated_at: '2026-12-05T00:00:00Z' })];
    expect(await s.sync.syncAsSystem()).toMatchObject({
      terminated: 1,
      identifiers: { set: 0, removed: 1 },
    });
    expect(await srpIds(s)).toEqual([]);
    expect(await s.sync.syncAsSystem()).toMatchObject({ identifiers: { set: 0, removed: 0 } });
  });

  it('is removed when an admin undoes the link, as that admin', async () => {
    const answer = { records: [rec(1)] };
    const { s, a, admin } = await linked(answer);
    await s.sync.syncAsSystem();
    await s.matching.undo(admin, idOf(1));
    expect(await srpIds(s)).toEqual([]);
    expect((await identifierAudit(s)).at(-1)).toMatchObject({
      action: 'registry.services.identifier.removed',
      subject_id: a,
      user_id: admin.userId,
    });
    // The record is open again: with autoCreate on, the next run creates a service for it and the id goes there, not back to A.
    expect(await s.sync.syncAsSystem()).toMatchObject({
      created: 1,
      identifiers: { set: 1, removed: 0 },
    });
    const created = await linkOf(s, idOf(1));
    expect(created).not.toBe(a);
    expect(await srpIds(s)).toEqual([{ service_id: created, value: idOf(1) }]);
  });

  it('moves with the link when an admin links the record to another service, in the decision’s transaction', async () => {
    const answer = { records: [rec(1)] };
    const { s, a, b, admin } = await linked(answer);
    await s.sync.syncAsSystem();
    await s.matching.decide(admin, idOf(1), 'linked', b);
    expect(await srpIds(s)).toEqual([{ service_id: b, value: idOf(1) }]);
    expect((await identifierAudit(s)).slice(-2).map((row) => [row.action, row.subject_id])).toEqual(
      [
        ['registry.services.identifier.removed', a],
        ['registry.services.identifier.set', b],
      ],
    );
    expect(await s.sync.syncAsSystem()).toMatchObject({ identifiers: { set: 0, removed: 0 } });
  });

  it('leaves the old service when a decision takes the service away, and is not set by a first link', async () => {
    const answer = { records: [rec(1)] };
    const { s, b, admin } = await linked(answer);
    await s.sync.syncAsSystem();
    await s.matching.decide(admin, idOf(1), 'ignored');
    expect(await srpIds(s)).toEqual([]);
    // A first link sets nothing at once: the sync does, knowing the status.
    await s.matching.decide(admin, idOf(1), 'linked', b);
    expect(await srpIds(s)).toEqual([]);
    expect(await s.sync.syncAsSystem()).toMatchObject({ identifiers: { set: 1, removed: 0 } });
    expect(await srpIds(s)).toEqual([{ service_id: b, value: idOf(1) }]);
  });

  it('rolls the decision back with the move when the move is refused [rollback]', async () => {
    const answer = { records: [rec(1)] };
    const { s, a, b, admin } = await linked(answer);
    await s.sync.syncAsSystem();
    // The database refuses the move's insert on the new service: the decision and the removal from A roll back with it.
    await s.pool.query(`
      create or replace function denbi_srp_test_fail() returns trigger as $$
      begin raise exception 'identifier insert refused for this test'; end $$ language plpgsql;
      create trigger denbi_srp_test_fail before insert on svc_service_identifier
        for each row execute function denbi_srp_test_fail();`);
    await expect(s.matching.decide(admin, idOf(1), 'linked', b)).rejects.toThrow();
    await s.pool.query('drop trigger denbi_srp_test_fail on svc_service_identifier');
    expect(await linkOf(s, idOf(1))).toBe(a);
    expect(await srpIds(s)).toEqual([{ service_id: a, value: idOf(1) }]);
  });

  it('reports a record whose SRP id is not a UUID and keeps its link and its writes', async () => {
    const odd = 'legacy-record-1';
    const answer = { records: [rec(1, { id: odd })] };
    let a = '';
    const { s } = await start(answer, {
      prepare: async (pool, w) => {
        a = (await makeService(pool, { name: 'Old', provider: w.provider })).id;
      },
    });
    await link(s, { [odd]: a });
    const report = await s.sync.syncAsSystem();
    expect(report).toMatchObject({ updated: 1, identifiers: { set: 0, removed: 0 } });
    expect(
      (report as { problems: { srpId: string; kind: string; action: string }[] }).problems,
    ).toContainEqual(
      expect.objectContaining({
        srpId: odd,
        kind: 'identifier-failed',
        action: 'SRP id of the service not changed',
      }),
    );
    expect(await srpIds(s)).toEqual([]);
    expect(await linkOf(s, odd)).toBe(a);
  });
});
