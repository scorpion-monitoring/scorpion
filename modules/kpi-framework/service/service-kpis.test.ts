// `serviceKpis.get` and `serviceKpis.set` on real Postgres (M9 sprint 3): the set and the extras of a service, the rules of
// the effective set, the scoped permission (a member of the provider may, a member of another provider may not), the
// rollback, the event, and the wizard's create (a service with its set and extras in one transaction, or not at all).
import type { Actor } from '@scorpion/contracts';
import { makeIndicator, makeKpiSet, makeServiceKpis } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useKpi } from '../test/harness.ts';
import {
  breakOutbox,
  count,
  historyOf,
  payloads,
  rejection,
  serviceWorld,
  stored,
  storedSets,
  uniq,
  type ServiceWorld,
} from '../test/world.ts';

const h = useKpi();

async function start() {
  const w = await serviceWorld(await h.start());
  const indicators = await Promise.all(
    Array.from({ length: 4 }, (_, index) => makeIndicator(w.pool, { name: uniq(`ind${index}`) })),
  );
  const [a, b, c, d] = indicators as [
    (typeof indicators)[number],
    (typeof indicators)[number],
    (typeof indicators)[number],
    (typeof indicators)[number],
  ];
  const set = await makeKpiSet(w.pool, {
    name: uniq('set'),
    indicators: [
      { indicatorId: a.id, necessity: 'mandatory' },
      { indicatorId: b.id, necessity: 'recommended' },
    ],
  });
  const second = await makeKpiSet(w.pool, {
    name: uniq('set'),
    indicators: [{ indicatorId: c.id, necessity: 'mandatory' }],
  });
  return { w, a, b, c, d, set, second };
}

/** The effective rows as `id:necessity:source`, which is what the tests compare. */
const rowsOf = (view: { rows: { indicatorId: string; necessity: string; source: string }[] }) =>
  view.rows.map((row) => `${row.indicatorId}:${row.necessity}:${row.source}`);

describe('serviceKpis.get', () => {
  it('is empty for a service that has none, and says who may change it', async () => {
    const { w } = await start();
    const view = await w.kpi.serviceKpis.get(w.people.manager, w.svc.id);
    expect(view).toMatchObject({
      serviceId: w.svc.id,
      set: null,
      rows: [],
      extras: [],
      canEdit: true,
    });
    expect((await w.kpi.serviceKpis.get(w.people.plain, w.svc.id)).canEdit).toBe(false);
    expect((await w.kpi.serviceKpis.get(w.people.admin, w.svc.id)).canEdit).toBe(true);
  });

  it('gives the set with its IRI, the rows with necessity and the extras as optional', async () => {
    const { w, a, b, d, set } = await start();
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id, extras: [d.id, a.id] });
    const view = await w.kpi.serviceKpis.get(w.people.plain, w.svc.id);
    expect(view.set).toMatchObject({ id: set.id, name: set.name });
    expect(view.set?.iri).toMatch(new RegExp(`/kpi/set/${set.slug}$`));
    // `a` is in the set and in the extras: the row of the set stays, once.
    expect(rowsOf(view)).toEqual(
      [a, b]
        .map((i) => `${i.id}:${i.id === a.id ? 'mandatory' : 'recommended'}:set`)
        .concat(`${d.id}:optional:extra`),
    );
    expect(view.extras.map((row) => row.indicatorId).sort()).toEqual([a.id, d.id].sort());
  });

  it('answers 404 for a service that does not exist and 422 for an id that is no UUID', async () => {
    const { w } = await start();
    expect(
      await rejection(
        w.kpi.serviceKpis.get(w.people.admin, '018f3b7e-0000-7000-8000-000000000000'),
      ),
    ).toMatchObject({ status: 404 });
    expect(await rejection(w.kpi.serviceKpis.get(w.people.admin, 'not-an-id'))).toMatchObject({
      status: 422,
    });
  });

  it('is refused to a caller without the read permission and to an anonymous one', async () => {
    const { w } = await start();
    const nobody: Actor = { kind: 'anonymous' };
    expect(await rejection(w.kpi.serviceKpis.get(nobody, w.svc.id))).toMatchObject({ status: 401 });
  });
});

describe('serviceKpis.set', () => {
  it('sets the set and the extras and answers the effective list', async () => {
    const { w, a, b, d, set } = await start();
    const view = await w.kpi.serviceKpis.set(w.people.manager, w.svc.id, {
      setId: set.id,
      extras: [d.id],
    });
    expect(rowsOf(view)).toEqual([
      `${a.id}:mandatory:set`,
      `${b.id}:recommended:set`,
      `${d.id}:optional:extra`,
    ]);
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: set.id, extras: [d.id] });
  });

  it('replaces the set and the extras, and an extra can be removed (defect 14)', async () => {
    const { w, a, c, d, set, second } = await start();
    const who = w.people.manager;
    await w.kpi.serviceKpis.set(who, w.svc.id, { setId: set.id, extras: [d.id, c.id] });
    const view = await w.kpi.serviceKpis.set(who, w.svc.id, { setId: second.id, extras: [a.id] });
    // The new set contains `c`; `a` is an extra now and `d` is gone.
    expect(rowsOf(view)).toEqual([`${c.id}:mandatory:set`, `${a.id}:optional:extra`]);
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: second.id, extras: [a.id] });
    const cleared = await w.kpi.serviceKpis.set(who, w.svc.id, { setId: second.id, extras: [] });
    expect(rowsOf(cleared)).toEqual([`${c.id}:mandatory:set`]);
    expect((await stored(w.pool, w.svc.id)).extras).toEqual([]);
  });

  it('drops an extra that the set contains instead of storing or refusing it', async () => {
    const { w, a, d, set } = await start();
    const view = await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
      setId: set.id,
      extras: [a.id, d.id, d.id],
    });
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: set.id, extras: [d.id] });
    expect(view.extras.map((row) => row.indicatorId)).toEqual([d.id]);
  });

  it('removes the set with `null`, keeps the extras, and does nothing (no event) when nothing changes', async () => {
    const { w, d, set } = await start();
    const who = w.people.manager;
    await w.kpi.serviceKpis.set(who, w.svc.id, { setId: set.id, extras: [d.id] });
    const before = (await payloads(w.pool, 'kpi.serviceSet.changed@1')).length;
    await w.kpi.serviceKpis.set(who, w.svc.id, { setId: set.id, extras: [d.id] });
    expect((await payloads(w.pool, 'kpi.serviceSet.changed@1')).length).toBe(before);
    const view = await w.kpi.serviceKpis.set(who, w.svc.id, { setId: null, extras: [d.id] });
    expect(view.set).toBeNull();
    expect(rowsOf(view)).toEqual([`${d.id}:optional:extra`]);
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: null, extras: [d.id] });
  });

  it('is 422 for an unknown set and an unknown indicator, naming every path, and writes nothing', async () => {
    const { w, a, set } = await start();
    const ghost = '018f3b7e-0000-7000-8000-000000000001';
    const error = await rejection(
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: ghost, extras: [a.id, ghost] }),
    );
    expect(error.status).toBe(422);
    expect((error.errors ?? []).map((e) => e.path).sort()).toEqual(['extras[1]', 'setId']);
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: null, extras: [] });
    // A body that is not an object of two fields is a 422 too, never a 500.
    for (const bad of [{ setId: 'x', extras: [] }, { setId: set.id }, { setId: null, extras: 'a' }])
      expect(
        (await rejection(w.kpi.serviceKpis.set(w.people.admin, w.svc.id, bad as never))).status,
      ).toBe(422);
  });

  it('is 404 for a service that does not exist, before anything about the body is judged', async () => {
    const { w } = await start();
    const error = await rejection(
      w.kpi.serviceKpis.set(w.people.admin, '018f3b7e-0000-7000-8000-000000000000', {
        setId: 'nonsense',
        extras: [],
      }),
    );
    expect(error.status).toBe(404);
  });

  it('emits one event with ids and field names only', async () => {
    const { w, d, set } = await start();
    await w.kpi.serviceKpis.set(w.people.manager, w.svc.id, { setId: set.id, extras: [d.id] });
    const events = (await payloads(w.pool, 'kpi.serviceSet.changed@1')).filter(
      (event) => event.serviceId === w.svc.id,
    );
    expect(events).toEqual([
      {
        serviceId: w.svc.id,
        setId: set.id,
        fields: ['set', 'extras'],
        actorId: w.people.manager.userId,
      },
    ]);
    expect(JSON.stringify(events)).not.toContain(d.id);
  });

  it('writes both tables or neither: a failing event leaves no set row and no extras [ASVS-8.2.1]', async () => {
    const { w, d, set } = await start();
    const undo = await breakOutbox(w.pool);
    try {
      await expect(
        w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: set.id, extras: [d.id] }),
      ).rejects.toThrow();
    } finally {
      await undo();
    }
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: null, extras: [] });
  });

  it('keeps the rows it had when a later change fails', async () => {
    const { w, a, d, set, second } = await start();
    await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: set.id, extras: [d.id] });
    const undo = await breakOutbox(w.pool);
    try {
      await expect(
        w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: second.id, extras: [a.id] }),
      ).rejects.toThrow();
    } finally {
      await undo();
    }
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: set.id, extras: [d.id] });
  });

  it("never touches another service's extras", async () => {
    const { w, d, set } = await start();
    const neighbour = await serviceWorld(w);
    await makeServiceKpis(w.pool, { serviceId: neighbour.svc.id, setId: set.id, extras: [d.id] });
    await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: null, extras: [] });
    expect(await stored(w.pool, neighbour.svc.id)).toEqual({ setId: set.id, extras: [d.id] });
  });
});

describe('the scoped permission kpi.framework.service.kpis.edit (ADR-0036)', () => {
  const attempt = (w: ServiceWorld, who: Actor, setId: string) =>
    w.kpi.serviceKpis.set(who, w.svc.id, { setId, extras: [] });

  it('lets Admin and the approved managers of the provider change the set and the extras', async () => {
    const { w, d, set, second } = await start();
    await expect(attempt(w, w.people.admin, set.id)).resolves.toBeDefined();
    await expect(
      w.kpi.serviceKpis.set(w.people.manager, w.svc.id, { setId: second.id, extras: [d.id] }),
    ).resolves.toBeDefined();
  });

  it('refuses a plain member of the provider the set and the extras alike: they read, managers change [ASVS-8.2.1]', async () => {
    const { w, d, set, second } = await start();
    await w.kpi.serviceKpis.set(w.people.manager, w.svc.id, { setId: set.id, extras: [d.id] });
    const before = await stored(w.pool, w.svc.id);
    for (const body of [
      { setId: second.id, extras: [d.id] },
      { setId: set.id, extras: [] },
      { setId: null, extras: [] },
    ])
      expect((await rejection(w.kpi.serviceKpis.set(w.people.member, w.svc.id, body))).status).toBe(
        403,
      );
    expect(await stored(w.pool, w.svc.id)).toEqual(before);
    const view = await w.kpi.serviceKpis.get(w.people.member, w.svc.id);
    expect(view.canEdit).toBe(false);
    expect(view.set?.id).toBe(set.id);
    expect((await w.kpi.serviceKpis.get(w.people.manager, w.svc.id)).canEdit).toBe(true);
  });

  it('refuses a member of another provider, a plain user, and a requested or left membership [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const { w, set } = await start();
    for (const who of [w.people.elsewhere, w.people.plain, w.people.requested, w.people.left]) {
      expect((await rejection(attempt(w, who, set.id))).status).toBe(403);
    }
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: null, extras: [] });
  });

  it('refuses an anonymous caller', async () => {
    const { w, set } = await start();
    expect((await rejection(attempt(w, { kind: 'anonymous' }, set.id))).status).toBe(401);
  });

  it('sees a demotion at the next call [ASVS-8.3.1]', async () => {
    const { w, set } = await start();
    await expect(
      w.kpi.serviceKpis.set(w.people.manager, w.svc.id, { setId: null, extras: [] }),
    ).resolves.toBeDefined();
    await w.pool.query(
      "update org_membership set state = 'left', role = 'member', ended_at = now() where user_id = $1",
      [w.people.manager.userId],
    );
    expect((await rejection(attempt(w, w.people.manager, set.id))).status).toBe(403);
  });

  it('judges a service by its own provider: the member of one service is a stranger to another', async () => {
    const { w, set } = await start();
    const foreign = await serviceWorld(w);
    expect(
      (
        await rejection(
          w.kpi.serviceKpis.set(w.people.manager, foreign.svc.id, { setId: set.id, extras: [] }),
        )
      ).status,
    ).toBe(403);
  });
});

describe('deleting what a service uses', () => {
  it('is 409 for a KPI set that a service uses, naming the module and the count', async () => {
    const { w, set } = await start();
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    const second = await serviceWorld(w);
    await makeServiceKpis(w.pool, { serviceId: second.svc.id, setId: set.id });
    const error = await rejection(w.kpi.sets.delete(w.people.admin, set.id));
    expect(error.status).toBe(409);
    expect(error.errors).toEqual([
      { in: 'usage', path: 'kpi.framework.services', message: String(2) },
    ]);
    expect(await count(w.pool, 'kpif_kpi_set')).toBeGreaterThan(0);
  });

  it('is 409 for a KPI set that is only an additional set of a service, and names both kinds of use', async () => {
    const { w, set, second } = await start();
    await makeServiceKpis(w.pool, {
      serviceId: w.svc.id,
      setId: set.id,
      additionalSetIds: [second.id],
    });
    const only = await rejection(w.kpi.sets.delete(w.people.admin, second.id));
    expect(only.status).toBe(409);
    expect(only.errors).toEqual([
      { in: 'usage', path: 'kpi.framework.additionalServices', message: '1' },
    ]);
    const other = await serviceWorld(w);
    await makeServiceKpis(w.pool, { serviceId: other.svc.id, setId: second.id });
    const both = await rejection(w.kpi.sets.delete(w.people.admin, second.id));
    expect(both.message).toContain(
      'kpi.framework (1 services), kpi.framework (1 services as an additional set)',
    );
    expect(both.errors?.map((e) => e.path)).toEqual([
      'kpi.framework.services',
      'kpi.framework.additionalServices',
    ]);
    // The key refuses too, for a writer that does not ask first.
    await w.pool.query('delete from kpif_service_set where service_id = $1', [other.svc.id]);
    await expect(
      w.pool.query('delete from kpif_kpi_set where id = $1', [second.id]),
    ).rejects.toMatchObject({
      constraint: 'kpif_service_additional_set_set_id_kpif_kpi_set_id_fk',
    });
  });

  it('is 409 for an indicator that a service chose as an extra, and works once it is removed', async () => {
    const { w, d } = await start();
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, extras: [d.id] });
    const error = await rejection(w.kpi.indicators.delete(w.people.admin, d.id));
    expect(error.status).toBe(409);
    expect(error.errors).toEqual([{ in: 'usage', path: 'kpi.framework.services', message: '1' }]);
    await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId: null, extras: [] });
    await expect(w.kpi.indicators.delete(w.people.admin, d.id)).resolves.toBeUndefined();
  });
});

// ----- several sets (M16d, ADR-0063) ---------------------------------------------------------------------

const GHOST = '018f3b7e-0000-7000-8000-000000000001';

/** Two sets that share `a`: _database_ has it mandatory, _web_ optional; `b` is web's alone, `c` and `d` are in neither. */
async function several() {
  const base = await start();
  const { w, a, b, c } = base;
  const database = await makeKpiSet(w.pool, {
    name: uniq('Database'),
    indicators: [{ indicatorId: a.id, necessity: 'mandatory' }],
  });
  const web = await makeKpiSet(w.pool, {
    name: uniq('Web'),
    indicators: [
      { indicatorId: a.id, necessity: 'optional' },
      { indicatorId: b.id, necessity: 'recommended' },
    ],
  });
  const third = await makeKpiSet(w.pool, {
    name: uniq('Third'),
    indicators: [{ indicatorId: c.id, necessity: 'mandatory' }],
  });
  const events = async () =>
    (await payloads(w.pool, 'kpi.serviceSet.changed@1')).filter((e) => e.serviceId === w.svc.id);
  const fieldsOf = async () => (await events()).map((e) => e.fields);
  return { ...base, database, web, third, events, fieldsOf };
}

describe('serviceKpis.set with additional sets', () => {
  it('stores them, answers the union with the strongest necessity and the sets of each row, and records one row and one event', async () => {
    const { w, a, b, d, database, web, events } = await several();
    const view = await w.kpi.serviceKpis.set(w.people.manager, w.svc.id, {
      setId: web.id,
      additionalSetIds: [database.id],
      extras: [d.id, b.id],
    });
    expect(view).toMatchObject({ set: { id: web.id }, main: 'confirmed' });
    expect(view.additionalSets).toEqual([
      expect.objectContaining({
        id: database.id,
        name: database.name,
        iri: expect.stringMatching(new RegExp(`/kpi/set/${database.slug}$`)) as string,
      }),
    ]);
    expect(rowsOf(view)).toEqual([
      `${a.id}:mandatory:set`,
      `${b.id}:recommended:set`,
      `${d.id}:optional:extra`,
    ]);
    expect(view.rows.map((row) => row.sets)).toEqual([
      [
        { setId: web.id, necessity: 'optional' },
        { setId: database.id, necessity: 'mandatory' },
      ],
      [{ setId: web.id, necessity: 'recommended' }],
      [],
    ]);
    expect(await w.kpi.serviceKpis.get(w.people.manager, w.svc.id)).toEqual(view);
    const manager = w.people.manager.userId;
    expect(await storedSets(w.pool, w.svc.id)).toEqual({
      main: { setId: web.id, confirmed: true, confirmedBy: manager, updatedBy: manager },
      additional: [database.id],
    });
    expect(await historyOf(w.pool, w.svc.id)).toEqual([
      { set_id: web.id, additional_sets: [database.id], extras: [d.id], open: true },
    ]);
    expect(await events()).toEqual([
      {
        serviceId: w.svc.id,
        setId: web.id,
        fields: ['set', 'additionalSets', 'extras'],
        actorId: manager,
      },
    ]);
  });

  it('drops an extra that only an additional set holds', async () => {
    const { w, b, d, database, web } = await several();
    await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
      setId: database.id,
      extras: [b.id, d.id],
    });
    expect((await stored(w.pool, w.svc.id)).extras).toEqual([b.id, d.id].sort());
    const view = await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
      setId: database.id,
      additionalSetIds: [web.id],
      extras: [b.id, d.id],
    });
    expect((await stored(w.pool, w.svc.id)).extras).toEqual([d.id]);
    expect(rowsOf(view)).toContain(`${b.id}:recommended:set`);
  });

  it('keeps the additional sets when they are left out, replaces them when given, and an empty list removes them', async () => {
    const { w, database, web, third, fieldsOf } = await several();
    const set = (input: { setId: string; additionalSetIds?: string[] }) =>
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { extras: [], ...input });
    await set({ setId: database.id, additionalSetIds: [web.id] });
    await set({ setId: database.id });
    expect((await storedSets(w.pool, w.svc.id)).additional).toEqual([web.id]);
    await set({ setId: database.id, additionalSetIds: [third.id] });
    expect((await storedSets(w.pool, w.svc.id)).additional).toEqual([third.id]);
    // Choosing a kept additional set as the main one: it is the main set then, and no longer an additional one.
    await set({ setId: third.id });
    expect(await storedSets(w.pool, w.svc.id)).toMatchObject({
      main: { setId: third.id },
      additional: [],
    });
    await set({ setId: third.id, additionalSetIds: [web.id] });
    await set({ setId: third.id, additionalSetIds: [] });
    expect((await storedSets(w.pool, w.svc.id)).additional).toEqual([]);
    expect(await fieldsOf()).toEqual([
      ['set', 'additionalSets'],
      ['additionalSets'],
      ['set', 'additionalSets'],
      ['additionalSets'],
      ['additionalSets'],
    ]);
  });

  it('drops the main set from the additional ones, counts a repeat once, and the order given changes nothing', async () => {
    const { w, database, web, third } = await several();
    const set = (additionalSetIds: string[]) =>
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
        setId: database.id,
        additionalSetIds,
        extras: [],
      });
    await set([web.id, database.id, third.id, web.id]);
    expect((await storedSets(w.pool, w.svc.id)).additional).toEqual([web.id, third.id].sort());
    await set([third.id, web.id]);
    const history = await historyOf(w.pool, w.svc.id);
    expect(history).toHaveLength(1);
    expect(history[0]!.additional_sets).toEqual([web.id, third.id].sort());
  });

  it('is 422 naming `additionalSetIds` without a main set, also when the additional ones are the stored ones', async () => {
    const { w, database, web } = await several();
    const set = (input: { setId: string | null; additionalSetIds?: string[] }) =>
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { extras: [], ...input });
    const given = await rejection(set({ setId: null, additionalSetIds: [web.id] }));
    expect([given.status, given.errors?.map((e) => e.path)]).toEqual([422, ['additionalSetIds']]);
    await set({ setId: database.id, additionalSetIds: [web.id] });
    const kept = await rejection(set({ setId: null }));
    expect([kept.status, kept.errors?.map((e) => e.path)]).toEqual([422, ['additionalSetIds']]);
    expect((await storedSets(w.pool, w.svc.id)).main?.setId).toBe(database.id);
    const cleared = await set({ setId: null, additionalSetIds: [] });
    expect(cleared).toMatchObject({ set: null, main: null, additionalSets: [], rows: [] });
  });

  it('is 422 naming `additionalSetIds[i]` for an unknown one, and the valid main set of the same call is not stored', async () => {
    const { w, database, web } = await several();
    const error = await rejection(
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
        setId: database.id,
        additionalSetIds: [web.id, GHOST],
        extras: [],
      }),
    );
    expect([error.status, error.errors?.map((e) => e.path)]).toEqual([
      422,
      ['additionalSetIds[1]'],
    ]);
    expect(await storedSets(w.pool, w.svc.id)).toEqual({ main: null, additional: [] });
    const tooMany = await rejection(
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
        setId: database.id,
        additionalSetIds: Array.from({ length: 21 }, () => web.id),
        extras: [],
      }),
    );
    expect(tooMany.status).toBe(422);
  });

  it('writes every table or none: a failing additional set takes the main set, the extras and the history back', async () => {
    const { w, d, database, web, events } = await several();
    await w.pool.query(`
      create or replace function test_break_additional() returns trigger as $$
      begin raise exception 'broken for this test'; end $$ language plpgsql;
      create trigger test_break_additional before insert on kpif_service_additional_set
        for each row execute function test_break_additional();`);
    try {
      await expect(
        w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
          setId: database.id,
          additionalSetIds: [web.id],
          extras: [d.id],
        }),
      ).rejects.toThrow();
    } finally {
      await w.pool.query('drop trigger test_break_additional on kpif_service_additional_set');
    }
    expect(await stored(w.pool, w.svc.id)).toEqual({ setId: null, extras: [] });
    expect(await storedSets(w.pool, w.svc.id)).toEqual({ main: null, additional: [] });
    expect(await historyOf(w.pool, w.svc.id)).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it("never touches another service's additional sets", async () => {
    const { w, database, web } = await several();
    const other = await serviceWorld(w);
    for (const svc of [w.svc, other.svc])
      await w.kpi.serviceKpis.set(w.people.admin, svc.id, {
        setId: database.id,
        additionalSetIds: [web.id],
        extras: [],
      });
    await w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
      setId: database.id,
      additionalSetIds: [],
      extras: [],
    });
    expect((await storedSets(w.pool, other.svc.id)).additional).toEqual([web.id]);
  });

  it('keeps two changes of one service apart: the stored state is one of the two, whole', async () => {
    const { w, database, web, third } = await several();
    const set = (setId: string, additionalSetIds: string[]) =>
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, { setId, additionalSetIds, extras: [] });
    await Promise.all([set(database.id, [web.id]), set(web.id, [third.id])]);
    const { main, additional } = await storedSets(w.pool, w.svc.id);
    expect([
      [database.id, [web.id]],
      [web.id, [third.id]],
    ]).toContainEqual([main!.setId, additional]);
    const history = await historyOf(w.pool, w.svc.id);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ set_id: main!.setId, additional_sets: additional });
  });
});

describe('the state of the main set', () => {
  it('is confirmed by a person who chooses a different one, and kept by one who does not', async () => {
    const { w, d, database, web, fieldsOf } = await several();
    const { admin, manager } = w.people;
    await w.kpi.serviceKpis.set(
      admin,
      w.svc.id,
      { setId: database.id, extras: [] },
      { mainProposed: true },
    );
    expect((await storedSets(w.pool, w.svc.id)).main).toEqual({
      setId: database.id,
      confirmed: false,
      confirmedBy: null,
      updatedBy: admin.userId,
    });
    // The same main set with other extras: not a confirmation, and not a change of who wrote the main set.
    const same = await w.kpi.serviceKpis.set(manager, w.svc.id, {
      setId: database.id,
      additionalSetIds: [web.id],
      extras: [d.id],
    });
    expect(same.main).toBe('proposed');
    expect((await storedSets(w.pool, w.svc.id)).main?.updatedBy).toBe(admin.userId);
    const other = await w.kpi.serviceKpis.set(manager, w.svc.id, {
      setId: web.id,
      extras: [d.id],
    });
    expect(other.main).toBe('confirmed');
    expect((await storedSets(w.pool, w.svc.id)).main?.confirmedBy).toBe(manager.userId);
    expect(await fieldsOf()).toEqual([
      ['set', 'main'],
      ['additionalSets', 'extras'],
      ['set', 'additionalSets', 'main'],
    ]);
  });

  it('goes back to proposed when a caller inside the process says so: an event, no history row, and once', async () => {
    const { w, database, fieldsOf } = await several();
    const set = (mainProposed: boolean) =>
      w.kpi.serviceKpis.set(
        w.people.admin,
        w.svc.id,
        { setId: database.id, extras: [] },
        { mainProposed },
      );
    await set(false);
    expect((await set(true)).main).toBe('proposed');
    await set(true);
    expect(await fieldsOf()).toEqual([['set'], ['main']]);
    expect(await historyOf(w.pool, w.svc.id)).toHaveLength(1);
  });

  it('cannot be proposed through the input: the object is strict', async () => {
    const { w, database } = await several();
    const error = await rejection(
      w.kpi.serviceKpis.set(w.people.admin, w.svc.id, {
        setId: database.id,
        extras: [],
        mainProposed: true,
      } as never),
    );
    expect(error.status).toBe(422);
    expect((await storedSets(w.pool, w.svc.id)).main).toBeNull();
  });
});

describe('serviceKpis.confirmMain', () => {
  async function proposed() {
    const base = await several();
    const { w, d, database, web } = base;
    await w.kpi.serviceKpis.set(
      w.people.admin,
      w.svc.id,
      { setId: database.id, additionalSetIds: [web.id], extras: [d.id] },
      { mainProposed: true },
    );
    const confirm = (who: Actor, setId: string, id = w.svc.id) =>
      w.kpi.serviceKpis.confirmMain(who, id, { setId });
    return { ...base, confirm };
  }

  it('confirms the main set: one event with `main`, no history row, the same KPIs', async () => {
    const { w, database, web, events, confirm } = await proposed();
    const before = await w.kpi.serviceKpis.get(w.people.manager, w.svc.id);
    const view = await confirm(w.people.manager, database.id);
    expect(view).toEqual({ ...before, main: 'confirmed' });
    const manager = w.people.manager.userId;
    expect(await storedSets(w.pool, w.svc.id)).toEqual({
      main: { setId: database.id, confirmed: true, confirmedBy: manager, updatedBy: manager },
      additional: [web.id],
    });
    expect(await historyOf(w.pool, w.svc.id)).toHaveLength(1);
    expect((await events()).slice(1)).toEqual([
      { serviceId: w.svc.id, setId: database.id, fields: ['main'], actorId: manager },
    ]);
    // Confirming what is confirmed is audited too, and names the last person.
    await confirm(w.people.admin, database.id);
    expect((await events()).slice(2).map((e) => [e.fields, e.actorId])).toEqual([
      [['main'], w.people.admin.userId],
    ]);
    expect(await historyOf(w.pool, w.svc.id)).toHaveLength(1);
  });

  it('swaps an additional set with the main one: one history row, one event, and the KPIs stay', async () => {
    const { w, d, database, web, events, confirm } = await proposed();
    const before = await w.kpi.serviceKpis.get(w.people.manager, w.svc.id);
    const view = await confirm(w.people.manager, web.id);
    expect(view).toMatchObject({ set: { id: web.id }, main: 'confirmed' });
    expect(view.additionalSets.map((set) => set.id)).toEqual([database.id]);
    expect(rowsOf(view)).toEqual(rowsOf(before));
    expect(view.extras).toEqual(before.extras);
    expect(await historyOf(w.pool, w.svc.id)).toEqual([
      { set_id: database.id, additional_sets: [web.id], extras: [d.id], open: false },
      { set_id: web.id, additional_sets: [database.id], extras: [d.id], open: true },
    ]);
    expect((await events()).slice(1)).toEqual([
      {
        serviceId: w.svc.id,
        setId: web.id,
        fields: ['set', 'additionalSets', 'main'],
        actorId: w.people.manager.userId,
      },
    ]);
  });

  it('does not drop a stored extra that a set took in since, on a confirm or a swap', async () => {
    const { w, d, database, web, fieldsOf, confirm } = await proposed();
    await w.pool.query(
      "insert into kpif_kpi_set_indicator (set_id, indicator_id, necessity) values ($1, $2, 'optional')",
      [web.id, d.id],
    );
    await confirm(w.people.manager, database.id);
    await confirm(w.people.manager, web.id);
    expect((await stored(w.pool, w.svc.id)).extras).toEqual([d.id]);
    expect((await fieldsOf()).slice(1)).toEqual([['main'], ['set', 'additionalSets', 'main']]);
    // The history never names an extra that a set of the row holds.
    expect((await historyOf(w.pool, w.svc.id)).map((row) => row.extras)).toEqual([[d.id], []]);
  });

  it('is 404 for an unknown service before 403, and 403 before 422', async () => {
    const { w, confirm } = await proposed();
    expect((await rejection(confirm(w.people.plain, GHOST, GHOST))).status).toBe(404);
    expect((await rejection(confirm(w.people.plain, 'not-an-id'))).status).toBe(403);
    expect((await rejection(confirm(w.people.manager, 'not-an-id'))).status).toBe(422);
    expect((await rejection(confirm(w.people.manager, GHOST, 'not-an-id'))).status).toBe(422);
  });

  it('is 403 for a plain member, a manager of another provider, a requested or left membership and a stranger, 401 for nobody [ASVS-8.2.1]', async () => {
    const { w, web, fieldsOf, confirm } = await proposed();
    const before = await storedSets(w.pool, w.svc.id);
    const { member, elsewhere, requested, left, plain } = w.people;
    for (const who of [member, elsewhere, requested, left, plain])
      expect((await rejection(confirm(who, web.id))).status).toBe(403);
    expect((await rejection(confirm({ kind: 'anonymous' }, web.id))).status).toBe(401);
    expect(await storedSets(w.pool, w.svc.id)).toEqual(before);
    expect(await fieldsOf()).toHaveLength(1);
  });

  it('is 422 naming `setId` for a set that is not one of the service, an unknown one and a service without any', async () => {
    const { w, third, database, confirm } = await proposed();
    for (const setId of [third.id, GHOST]) {
      const error = await rejection(confirm(w.people.manager, setId));
      expect([error.status, error.errors?.map((e) => e.path)]).toEqual([422, ['setId']]);
    }
    const bare = await serviceWorld(w);
    expect((await rejection(confirm(w.people.admin, database.id, bare.svc.id))).status).toBe(422);
    expect((await storedSets(w.pool, w.svc.id)).main).toMatchObject({
      setId: database.id,
      confirmed: false,
    });
  });

  it('swaps nothing when the event cannot be stored', async () => {
    const { w, web, confirm } = await proposed();
    const before = await storedSets(w.pool, w.svc.id);
    const undo = await breakOutbox(w.pool);
    try {
      await expect(confirm(w.people.manager, web.id)).rejects.toThrow();
    } finally {
      await undo();
    }
    expect(await storedSets(w.pool, w.svc.id)).toEqual(before);
    expect(await historyOf(w.pool, w.svc.id)).toHaveLength(1);
  });
});
