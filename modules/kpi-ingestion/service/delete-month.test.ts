// `deleteMonth` (ADR-0041 "Amended: deleting a month"): every value of one service in one month, deleted by Admin or an approved manager
// of the service's provider, scoped to the service and the month, with the event `measurement.deleted@1` and the audit entries that keep
// the values, all in one transaction. Real Postgres, the real authoriser and the real core.audit.
import { randomUUID } from 'node:crypto';
import { Forbidden, Unauthorized, type Actor, type UserActor } from '@scorpion/contracts';
import { makeIndicator, makeMeasurement, makeService, makeServiceKpis } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useKpi } from '../test/harness.ts';
import {
  breakInserts,
  breakOutbox,
  ingestionWorld,
  payloads,
  rejection,
  stored,
  uniq,
} from '../test/world.ts';
import { joinAuditParts, type AuditValue } from './audit-parts.ts';
import { AUDIT_MONTH_DELETED } from './measurements.ts';

const h = useKpi();
const EVENT = 'measurement.deleted@1';
const anonymous: Actor = { kind: 'anonymous' };

/**
 * The world of the other ingestion tests, with core.audit, a second service of the same provider and values in three months of both
 * services: April 2026 is the month deleted, March and May its neighbours. April also holds a value of an indicator the service has since
 * dropped (`outside`), which the grid does not show and the delete still deletes.
 */
async function world() {
  const w = await ingestionWorld(await h.start({ audit: true }));
  const sibling = await makeService(w.pool, { provider: w.provider.id });
  const siblingIndicator = await makeIndicator(w.pool, {
    name: uniq('Sibling'),
    valueType: 'integer',
  });
  await makeServiceKpis(w.pool, {
    serviceId: sibling.id,
    setId: null,
    extras: [siblingIndicator.id],
  });
  for (const month of ['2026-03', '2026-04', '2026-05'])
    await w.submit(
      [
        w.row(w.ind.downloads, month, 10),
        w.row(w.ind.share, month, 50),
        w.row(w.ind.note, month, `Note of ${month}`),
      ],
      w.people.admin,
    );
  await makeMeasurement(w.pool, {
    serviceId: w.svc.id,
    indicatorId: w.ind.outside.id,
    period: '2026-04-30',
    valueNumeric: 7,
  });
  for (const period of ['2026-03-31', '2026-04-30'])
    await makeMeasurement(w.pool, {
      serviceId: sibling.id,
      indicatorId: siblingIndicator.id,
      period,
    });
  // A manager of the other provider. A manager of this one who is pending, rejected or gone is a row in that state: only an approved row
  // may have the role manager (`org_membership_manager_approved_check`), so those are the world's `requested`, `rejected` and `left`,
  // and a removed row is tested below.
  const people = { ...w.people, managerElsewhere: await w.actor('user') };
  await w.join(people.managerElsewhere, w.other.id, 'approved', 'manager');
  const remove = (who: Actor, period = '2026-04', serviceId = w.svc.id) =>
    w.ingestion.measurements.deleteMonth(who, { serviceId, period });
  const months = async (serviceId: string) =>
    (await stored(w.pool, serviceId)).map((row) => row.period).sort();
  return { ...w, sibling, people, remove, months };
}

/** The audit entries of deleted months, oldest first. */
async function auditRows(pool: {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}) {
  const { rows } = await pool.query(
    `select user_id, token_id, actor_kind, subject_type, subject_id, payload, truncated
       from audit_event where action = $1 order by id`,
    [AUDIT_MONTH_DELETED],
  );
  return rows as {
    user_id: string | null;
    token_id: string | null;
    actor_kind: string;
    subject_type: string;
    subject_id: string;
    truncated: boolean;
    payload: {
      serviceId: string;
      period: string;
      count: number;
      part: number;
      parts: number;
      values: AuditValue[];
    };
  }[];
}

const ALL = [
  '2026-03-31',
  '2026-03-31',
  '2026-03-31',
  '2026-04-30',
  '2026-04-30',
  '2026-04-30',
  '2026-04-30',
];

describe('who may delete a month [ASVS-8.2.1] [ASVS-8.3.1]', () => {
  it('lets an approved manager of the provider delete the month', async () => {
    const w = await world();
    expect(await w.remove(w.people.manager)).toEqual({ period: '2026-04-30', deleted: 4 });
    expect(await w.months(w.svc.id)).not.toContain('2026-04-30');
  });

  it('lets Admin delete the month', async () => {
    const w = await world();
    expect(await w.remove(w.people.admin)).toEqual({ period: '2026-04-30', deleted: 4 });
  });

  it('refuses an anonymous caller (401) and a plain member, a manager of another provider, a pending, rejected or left membership, a person with no membership and a Reviewer (403), deleting nothing', async () => {
    const w = await world();
    await expect(w.remove(anonymous)).rejects.toBeInstanceOf(Unauthorized);
    const denied = [
      'member',
      'managerElsewhere',
      'requested',
      'rejected',
      'left',
      'plain',
      'reviewer',
    ] as const;
    for (const who of denied)
      await expect(w.remove(w.people[who]), who).rejects.toBeInstanceOf(Forbidden);
    expect(await w.months(w.svc.id)).toEqual(
      [...ALL, '2026-05-31', '2026-05-31', '2026-05-31'].sort(),
    );
    expect(await payloads(w.pool, EVENT)).toEqual([]);
    expect(await auditRows(w.pool)).toEqual([]);
  });

  it('refuses a manager demoted to member, and a manager whose membership was removed, at the very next call', async () => {
    const w = await world();
    const pick = async (role: string) =>
      w.pool.query(
        'update org_membership set role = $3 where organisation_id = $1 and user_id = $2',
        [w.provider.id, w.people.manager.userId, role],
      );
    await pick('member');
    await expect(w.remove(w.people.manager)).rejects.toBeInstanceOf(Forbidden);
    await pick('manager');
    expect((await w.remove(w.people.manager, '2026-05')).deleted).toBe(3);
    await w.pool.query('delete from org_membership where organisation_id = $1 and user_id = $2', [
      w.provider.id,
      w.people.manager.userId,
    ]);
    await expect(w.remove(w.people.manager)).rejects.toBeInstanceOf(Forbidden);
  });

  it('refuses a manager on the other provider’s service, and a stranger whether or not the service exists; Admin learns 404 [ASVS-8.2.2]', async () => {
    const w = await world();
    await expect(w.remove(w.people.manager, '2026-04', w.elsewhereSvc.id)).rejects.toBeInstanceOf(
      Forbidden,
    );
    const unknown = randomUUID();
    await expect(w.remove(w.people.plain, '2026-04', unknown)).rejects.toBeInstanceOf(Forbidden);
    await expect(w.remove(w.people.manager, '2026-04', unknown)).rejects.toBeInstanceOf(Forbidden);
    await expect(w.remove(w.people.plain, '2026-04', 'not-an-id')).rejects.toBeInstanceOf(
      Forbidden,
    );
    expect((await rejection(w.remove(w.people.admin, '2026-04', unknown))).status).toBe(404);
  });

  it('refuses an access token, even an Admin’s or a manager’s that names every scope [ASVS-8.3.1]', async () => {
    const w = await world();
    const token = (owner: UserActor): UserActor => ({
      ...owner,
      via: 'token',
      tokenId: randomUUID(),
      scopes: ['kpi.ingestion.measurement.ingest', 'kpi.ingestion.measurement.delete-month'],
    });
    await expect(w.remove(token(w.people.manager))).rejects.toBeInstanceOf(Forbidden);
    await expect(w.remove(token(w.people.admin))).rejects.toBeInstanceOf(Forbidden);
    expect(await w.months(w.svc.id)).toContain('2026-04-30');
  });
});

describe('what a delete deletes', () => {
  it('deletes every value of the service in that month, a dropped indicator’s too, and leaves the neighbour months and the other service alone [ASVS-8.2.2]', async () => {
    const w = await world();
    const siblingBefore = await w.months(w.sibling.id);
    const elsewhereBefore = await stored(w.pool, w.elsewhereSvc.id);
    expect((await w.remove(w.people.manager)).deleted).toBe(4);
    expect(await w.months(w.svc.id)).toEqual([
      '2026-03-31',
      '2026-03-31',
      '2026-03-31',
      '2026-05-31',
      '2026-05-31',
      '2026-05-31',
    ]);
    expect(await w.months(w.sibling.id)).toEqual(siblingBefore);
    expect(siblingBefore).toContain('2026-04-30');
    expect(await stored(w.pool, w.elsewhereSvc.id)).toEqual(elsewhereBefore);
  });

  it('takes a month as YYYY-MM or as any day of it', async () => {
    const w = await world();
    expect((await w.remove(w.people.manager, '2026-04-02')).deleted).toBe(4);
  });

  it('answers 0 for a month that has no value, and writes no event and no audit entry (decided: not a 404)', async () => {
    const w = await world();
    expect(await w.remove(w.people.manager, '2026-01')).toEqual({
      period: '2026-01-31',
      deleted: 0,
    });
    // The same delete twice: the second finds nothing, which is no error either.
    expect((await w.remove(w.people.manager)).deleted).toBe(4);
    expect((await w.remove(w.people.manager)).deleted).toBe(0);
    expect(await payloads(w.pool, EVENT)).toHaveLength(1);
    expect(await auditRows(w.pool)).toHaveLength(1);
  });

  it('answers 422 for a bad, impossible or future month, and for an id that is not one; 404 for no such service', async () => {
    const w = await world();
    for (const period of ['2026-13', '2026', 'April', '', '2026-04-31', '2026-07', '1899-12'])
      expect((await rejection(w.remove(w.people.admin, period))).status, period).toBe(422);
    const bad = await rejection(w.remove(w.people.admin, '2026-13'));
    expect(bad.errors).toEqual([expect.objectContaining({ in: 'path', path: 'period' })]);
    const notId = await rejection(w.remove(w.people.admin, '2026-04', 'not-an-id'));
    expect(notId.status).toBe(422);
    expect(notId.errors).toEqual([expect.objectContaining({ in: 'path', path: 'serviceId' })]);
    expect((await rejection(w.remove(w.people.admin, '2026-04', randomUUID()))).status).toBe(404);
    expect(await w.months(w.svc.id)).toContain('2026-04-30');
  });

  it('leaves the reminder record of the month alone, so a mailed month is not mailed again', async () => {
    const w = await world();
    await w.pool.query(
      'insert into kpii_reminder_sent (provider_id, period, recipients, services) values ($1, $2, 1, 1)',
      [w.provider.id, '2026-04-30'],
    );
    await w.remove(w.people.manager);
    const { rows } = await w.pool.query('select 1 from kpii_reminder_sent where provider_id = $1', [
      w.provider.id,
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe('the event and the audit trail of a delete', () => {
  it('emits measurement.deleted@1 with the service, the month, the count and the person, and no value', async () => {
    const w = await world();
    await w.remove(w.people.manager);
    expect(await payloads(w.pool, EVENT)).toEqual([
      { serviceId: w.svc.id, period: '2026-04-30', count: 4, actorId: w.people.manager.userId },
    ]);
  });

  it('writes an audit entry with who, the service, the month, the count and every deleted value, enough to rebuild the month', async () => {
    const w = await world();
    const before = (await stored(w.pool, w.svc.id)).filter((row) => row.period === '2026-04-30');
    await w.remove(w.people.manager);
    const rows = await auditRows(w.pool);
    expect(rows).toHaveLength(1);
    const [entry] = rows;
    expect(entry).toMatchObject({
      actor_kind: 'user',
      user_id: w.people.manager.userId,
      token_id: null,
      subject_type: 'service',
      subject_id: w.svc.id,
      truncated: false,
    });
    expect(entry!.payload).toMatchObject({
      serviceId: w.svc.id,
      period: '2026-04-30',
      count: 4,
      part: 1,
      parts: 1,
    });
    const rebuilt = joinAuditParts([entry!.payload.values]);
    const asStored = before
      .map((row) => ({
        indicatorId: row.indicator_id,
        numeric: row.value_numeric,
        text: row.value_text,
      }))
      .sort((a, b) => (a.indicatorId < b.indicatorId ? -1 : 1));
    expect(rebuilt).toEqual(asStored);
    // The note's text is there in full, not redacted by the trail.
    expect(JSON.stringify(entry!.payload)).toContain('Note of 2026-04');
    expect(JSON.stringify(entry!.payload)).not.toContain('[redacted]');
  });

  it('writes as many entries as the trail’s size limit needs, none of them cut, for a month of 200 values and a long text', async () => {
    const w = await world();
    for (let i = 0; i < 199; i++) {
      const indicator = await makeIndicator(w.pool, { name: uniq('Bulk'), valueType: 'integer' });
      await makeMeasurement(w.pool, {
        serviceId: w.svc.id,
        indicatorId: indicator.id,
        period: '2026-02-28',
        valueNumeric: `${i}.125`,
      });
    }
    const long = 'Ünïcödé 🦂 '.repeat(400).slice(0, 4000);
    await makeMeasurement(w.pool, {
      serviceId: w.svc.id,
      indicatorId: w.ind.note.id,
      period: '2026-02-28',
      valueText: long,
    });
    const before = (await stored(w.pool, w.svc.id)).filter((row) => row.period === '2026-02-28');
    expect((await w.remove(w.people.admin, '2026-02')).deleted).toBe(200);
    const rows = await auditRows(w.pool);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map((row) => row.payload.part)).toEqual(rows.map((_, index) => index + 1));
    for (const row of rows) {
      expect(row.truncated).toBe(false);
      expect(row.payload.parts).toBe(rows.length);
      expect(row.payload.count).toBe(200);
    }
    const rebuilt = joinAuditParts(rows.map((row) => row.payload.values));
    expect(rebuilt).toHaveLength(200);
    expect(rebuilt.find((value) => value.indicatorId === w.ind.note.id)?.text).toBe(long);
    const asStored = before
      .map((row) => ({
        indicatorId: row.indicator_id,
        numeric: row.value_numeric,
        text: row.value_text,
      }))
      .sort((a, b) => (a.indicatorId < b.indicatorId ? -1 : 1));
    expect(rebuilt).toEqual(asStored);
  });
});

describe('a delete is all or nothing', () => {
  it('deletes nothing when the event cannot be stored', async () => {
    const w = await world();
    const undo = await breakOutbox(w.pool);
    await expect(w.remove(w.people.manager)).rejects.toThrow();
    await undo();
    expect(await w.months(w.svc.id)).toContain('2026-04-30');
    expect(
      (await stored(w.pool, w.svc.id)).filter((row) => row.period === '2026-04-30'),
    ).toHaveLength(4);
    expect(await auditRows(w.pool)).toEqual([]);
  });

  it('deletes nothing and emits nothing when the audit entry cannot be written', async () => {
    const w = await world();
    const undo = await breakInserts(w.pool, 'audit_event');
    await expect(w.remove(w.people.manager)).rejects.toThrow();
    await undo();
    expect(
      (await stored(w.pool, w.svc.id)).filter((row) => row.period === '2026-04-30'),
    ).toHaveLength(4);
    expect(await payloads(w.pool, EVENT)).toEqual([]);
  });
});

describe('the grid says whether the caller may delete the month, and how many values it would delete', () => {
  it('says yes to Admin and an approved manager, no to a member, a stranger and a token, and counts a dropped indicator’s value [ASVS-8.2.1]', async () => {
    const w = await world();
    const grid = (who: Actor, period = '2026-04') => w.ingestion.reads.grid(who, w.svc.id, period);
    for (const who of ['admin', 'manager'] as const)
      expect((await grid(w.people[who])).canDeleteMonth, who).toBe(true);
    for (const who of ['member', 'managerElsewhere', 'plain', 'left'] as const)
      expect((await grid(w.people[who])).canDeleteMonth, who).toBe(false);
    const token: UserActor = {
      ...w.people.manager,
      via: 'token',
      scopes: ['kpi.ingestion.measurement.read', 'kpi.ingestion.measurement.delete-month'],
    };
    expect((await grid(token)).canDeleteMonth).toBe(false);
    // three values of the KPI set on the grid, and the dropped indicator's fourth
    const april = await grid(w.people.manager);
    expect(april.rows.filter((row) => row.measurement !== null)).toHaveLength(3);
    expect(april.storedCount).toBe(4);
    await w.remove(w.people.manager);
    const after = await grid(w.people.manager);
    expect(after.storedCount).toBe(0);
    expect(after.rows.every((row) => row.measurement === null)).toBe(true);
  });
});
