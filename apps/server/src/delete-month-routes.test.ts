// The delete of a month through the whole pipeline (ADR-0041 "Amended: deleting a month"): `DELETE /kpi/ingestion/services/{serviceId}/months/{period}`.
// Session auth with the CSRF header, the plain `kpi.ingestion.measurement.ingest` in the pipeline and the scoped
// `kpi.ingestion.measurement.delete-month` in the service: an approved manager of the provider and Admin may, a member, a stranger and any
// token may not. Every refusal and every bad input is problem+json, never a 500. The grid says who may delete; the public API has no delete.
import {
  makeIndicator,
  makeKpiSet,
  makeMeasurement,
  makeMembership,
  makeOrganisation,
  makeService,
  makeServiceKpis,
} from '@scorpion/testing';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIdentityApp } from './testing/identity-app.ts';

const NOW = new Date('2026-06-15T12:00:00Z');
const app = useIdentityApp({ shared: true });
let started: Awaited<ReturnType<typeof app.start>>;
type Person = Awaited<ReturnType<typeof started.signedIn>>;
const people = {} as Record<'manager' | 'member' | 'otherManager' | 'plain' | 'admin', Person>;
let service: { id: string };
let elsewhere: { id: string };
let indicators: { id: string }[];

beforeAll(async () => {
  started = await app.start({ publicApi: true, kpi: true, ingestion: { clock: () => NOW } });
  const pool = started.kernel.pool;
  people.manager = await started.signedIn('manager-del');
  people.member = await started.signedIn('member-del');
  people.otherManager = await started.signedIn('other-manager-del');
  people.plain = await started.signedIn('plain-del');
  people.admin = await started.signedIn('admin-del', { roles: ['admin'] });
  const mine = await makeOrganisation(pool, { type: 'provider' });
  const theirs = await makeOrganisation(pool, { type: 'provider' });
  const join = (who: Person, organisationId: string, role: 'member' | 'manager') =>
    makeMembership(pool, { organisationId, userId: who.user.id, state: 'approved', role });
  await join(people.manager, mine.id, 'manager');
  await join(people.member, mine.id, 'member');
  await join(people.otherManager, theirs.id, 'manager');
  indicators = [
    await makeIndicator(pool, { name: 'Delete downloads', valueType: 'integer' }),
    await makeIndicator(pool, { name: 'Delete users', valueType: 'integer' }),
  ];
  const set = await makeKpiSet(pool, {
    indicators: indicators.map((indicator) => ({
      indicatorId: indicator.id,
      necessity: 'mandatory',
    })),
  });
  service = await makeService(pool, { provider: mine.id });
  elsewhere = await makeService(pool, { provider: theirs.id });
  await makeServiceKpis(pool, { serviceId: service.id, setId: set.id });
}, 120_000);

const as = (who: Person) => ({ cookie: who.cookie, csrf: who.csrf });
const path = (serviceId: string, period: string) =>
  `/kpi/ingestion/services/${serviceId}/months/${period}`;
const remove = (who: Person | undefined, serviceId: string, period: string) =>
  started.call('DELETE', path(serviceId, period), who ? as(who) : {});
const problem = (reply: { res: Response }) => reply.res.headers.get('content-type') ?? '';
/** Fills one month of the service with a value for each indicator. */
const fill = async (period: string, serviceId = service.id) => {
  for (const indicator of indicators)
    await makeMeasurement(started.kernel.pool, {
      serviceId,
      indicatorId: indicator.id,
      period,
    });
};
const count = async (period: string, serviceId = service.id) =>
  (
    await started.kernel.pool.query<{ n: number }>(
      'select count(*)::int as n from kpii_measurement where service_id = $1 and period = $2',
      [serviceId, period],
    )
  ).rows[0]!.n;

describe('DELETE /kpi/ingestion/services/{serviceId}/months/{period}', () => {
  it('deletes the month for an approved manager and answers the count; the grid then has no value and says who may delete', async () => {
    await fill('2026-01-31');
    await fill('2026-02-28');
    const grid = async (who: Person) =>
      (await started.get(`/kpi/measurements?service=${service.id}&period=2026-01`, as(who)))
        .body as {
        storedCount: number;
        canDeleteMonth: boolean;
        result: { measurement: unknown }[];
      };
    expect(await grid(people.manager)).toMatchObject({ storedCount: 2, canDeleteMonth: true });
    expect(await grid(people.member)).toMatchObject({ storedCount: 2, canDeleteMonth: false });
    expect(await grid(people.plain)).toMatchObject({ canDeleteMonth: false });

    const reply = await remove(people.manager, service.id, '2026-01');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ period: '2026-01-31', deleted: 2 });
    expect(reply.res.headers.get('cache-control')).toBe('no-store');
    const after = await grid(people.manager);
    expect(after.storedCount).toBe(0);
    expect(after.result.every((row) => row.measurement === null)).toBe(true);
    // the next month is untouched
    expect(await count('2026-02-28')).toBe(2);
  });

  it('lets Admin delete, and answers 200 with 0 for a month that has no value (not 404)', async () => {
    await fill('2026-03-31');
    expect((await remove(people.admin, service.id, '2026-03')).body).toEqual({
      period: '2026-03-31',
      deleted: 2,
    });
    const again = await remove(people.admin, service.id, '2026-03');
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ period: '2026-03-31', deleted: 0 });
  });

  it('answers 401 without a session or without the CSRF header, and 403 problem+json to a member, a manager of another provider and a plain user, deleting nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    await fill('2026-04-30');
    const anonymous = await remove(undefined, service.id, '2026-04');
    expect(anonymous.status).toBe(401);
    expect(problem(anonymous)).toContain('application/problem+json');
    const noCsrf = await started.call('DELETE', path(service.id, '2026-04'), {
      cookie: people.manager.cookie,
    });
    expect(noCsrf.status).toBe(401);
    for (const who of ['member', 'otherManager', 'plain'] as const) {
      const reply = await remove(people[who], service.id, '2026-04');
      expect(reply.status, who).toBe(403);
      expect(problem(reply), who).toContain('application/problem+json');
    }
    // a manager is refused on the other provider's service too
    expect((await remove(people.manager, elsewhere.id, '2026-04')).status).toBe(403);
    expect(await count('2026-04-30')).toBe(2);
  });

  it('answers 403 to an access token, even a manager’s that names both permissions [ASVS-8.3.1]', async () => {
    await fill('2026-05-31');
    const made = await started.post('/tokens', {
      ...as(people.manager),
      body: {
        name: 'delete',
        scopes: ['kpi.ingestion.measurement.ingest', 'kpi.ingestion.measurement.delete-month'],
      },
    });
    expect(made.status).toBe(201);
    const { token } = made.body as { token: string };
    const reply = await started.call('DELETE', path(service.id, '2026-05'), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(reply.status).toBe(403);
    expect(problem(reply)).toContain('application/problem+json');
    expect(await count('2026-05-31')).toBe(2);
  });

  it('answers 422 problem+json for a bad month, a future month and an id that is no id, and 404 for no such service; never 500', async () => {
    const cases: [string, string, number][] = [
      [service.id, '2026-13', 422],
      [service.id, 'April', 422],
      [service.id, '2026-04-30', 422],
      [service.id, '2026-07', 422],
      [service.id, '1899-12', 422],
      [service.id, `${'9'.repeat(200)}`, 422],
      ['not-an-id', '2026-04', 422],
      [randomUUID(), '2026-04', 404],
    ];
    for (const [id, period, status] of cases) {
      const reply = await remove(people.admin, id, period);
      expect(reply.status, `${id} ${period}`).toBe(status);
      expect(problem(reply), `${id} ${period}`).toContain('application/problem+json');
    }
  });
});

describe('the public API v1 has no delete of measurements', () => {
  it('lists no DELETE in its OpenAPI document and answers no DELETE /api/v1/measurements', async () => {
    const doc = (await started.getV1('/openapi.json')).body as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const [route, methods] of Object.entries(doc.paths))
      expect(Object.keys(methods), route).not.toContain('delete');
    expect(JSON.stringify(doc)).not.toContain('delete-month');
    const reply = await started.call('DELETE', `/measurements?service=${service.id}`, {
      ...as(people.admin),
      v1: true,
    });
    expect([404, 405]).toContain(reply.status);
  });
});
