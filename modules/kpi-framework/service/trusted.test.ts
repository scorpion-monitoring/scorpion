// `effectiveIndicatorsAsSystem` on real Postgres (M10 sprint 2): the effective rows of a service with the bounds of each indicator,
// read without a permission check. It is the same set `serviceKpis.get` answers with, so a test compares the two.
import { makeIndicator, makeKpiSet, makeServiceKpis } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useKpi } from '../test/harness.ts';
import { serviceWorld, uniq } from '../test/world.ts';

const h = useKpi();

describe('effectiveIndicatorsAsSystem', () => {
  it('is empty for a service without KPIs and for an id that is no service', async () => {
    const w = await serviceWorld(await h.start());
    expect(await w.kpi.effectiveIndicatorsAsSystem(w.svc.id)).toEqual([]);
    expect(await w.kpi.effectiveIndicatorsAsSystem('0198f3a8-5b21-7d40-9c1e-2a7f6b3d9e10')).toEqual(
      [],
    );
  });

  it('gives the rows of the set and the extras with value type, unit, necessity, source and bounds, as serviceKpis.get orders them', async () => {
    const w = await serviceWorld(await h.start());
    const bounded = await makeIndicator(w.pool, {
      name: uniq('Bounded'),
      valueType: 'integer',
      min: 0,
      max: 500,
      unit: 'count',
    });
    const free = await makeIndicator(w.pool, {
      name: uniq('Free'),
      valueType: 'float',
      thematic: 'Technical',
    });
    const extra = await makeIndicator(w.pool, { name: uniq('Extra'), valueType: 'duration' });
    const set = await makeKpiSet(w.pool, {
      name: uniq('set'),
      indicators: [
        { indicatorId: bounded.id, necessity: 'mandatory' },
        { indicatorId: free.id, necessity: 'recommended' },
      ],
    });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id, extras: [extra.id] });

    const rows = await w.kpi.effectiveIndicatorsAsSystem(w.svc.id);
    const view = await w.kpi.serviceKpis.get(w.people.manager, w.svc.id);
    expect(rows.map((row) => row.indicatorId)).toEqual(view.rows.map((row) => row.indicatorId));
    const byId = new Map(rows.map((row) => [row.indicatorId, row]));
    expect(byId.get(bounded.id)).toMatchObject({
      name: bounded.name,
      valueType: 'integer',
      unit: 'count',
      thematic: 'Usage',
      necessity: 'mandatory',
      source: 'set',
      min: 0,
      max: 500,
    });
    expect(byId.get(free.id)).toMatchObject({
      necessity: 'recommended',
      thematic: 'Technical',
      min: null,
      max: null,
    });
    expect(byId.get(extra.id)).toMatchObject({
      valueType: 'duration',
      necessity: 'optional',
      source: 'extra',
    });
    // nothing of a measurement and nothing the effective set does not carry
    expect(Object.keys(rows[0]!).sort()).toEqual(
      [
        'indicatorId',
        'max',
        'min',
        'name',
        'necessity',
        'source',
        'thematic',
        'unit',
        'valueType',
      ].sort(),
    );
  });

  it('never leaks the KPIs of another service', async () => {
    const w = await serviceWorld(await h.start());
    const mine = await makeIndicator(w.pool, { name: uniq('Mine') });
    const theirs = await makeIndicator(w.pool, { name: uniq('Theirs') });
    const other = await serviceWorld(w);
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, extras: [mine.id] });
    await makeServiceKpis(w.pool, { serviceId: other.svc.id, extras: [theirs.id] });
    expect((await w.kpi.effectiveIndicatorsAsSystem(w.svc.id)).map((row) => row.name)).toEqual([
      mine.name,
    ]);
  });
});

describe('indicatorsByIdAsSystem', () => {
  it('gives name, IRI, value type and unit of the indicators asked for, a dropped one too, and leaves out what is no indicator', async () => {
    const w = await serviceWorld(await h.start());
    const a = await makeIndicator(w.pool, {
      name: uniq('A'),
      valueType: 'percentage',
      unit: 'percent',
      thematic: 'Satisfaction',
    });
    const b = await makeIndicator(w.pool, {
      name: uniq('B'),
      valueType: 'text',
      qualitative: true,
    });
    const rows = await w.kpi.indicatorsByIdAsSystem([
      a.id,
      b.id,
      a.id,
      'not-an-id',
      '0198f3a8-5b21-7d40-9c1e-2a7f6b3d9e10',
    ]);
    expect(rows.map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
    const first = rows.find((row) => row.id === a.id)!;
    expect(first).toMatchObject({
      name: a.name,
      valueType: 'percentage',
      unit: 'percent',
      thematic: 'Satisfaction',
    });
    expect(first.iri).toMatch(/\/kpi\/indicator\//);
    expect(Object.keys(first).sort()).toEqual([
      'id',
      'iri',
      'name',
      'thematic',
      'unit',
      'valueType',
    ]);
    expect(await w.kpi.indicatorsByIdAsSystem([])).toEqual([]);
  });
});

describe('evaluationOfServiceAsSystem', () => {
  it('is null for a service with no set and for an id that is no service', async () => {
    const w = await serviceWorld(await h.start());
    expect(await w.kpi.evaluationOfServiceAsSystem(w.svc.id)).toBeNull();
    expect(
      await w.kpi.evaluationOfServiceAsSystem('0198f3a8-5b21-7d40-9c1e-2a7f6b3d9e10'),
    ).toBeNull();
    expect(await w.kpi.evaluationOfServiceAsSystem('not-an-id')).toBeNull();
  });

  it('gives the set and no headline for a set with no evaluation', async () => {
    const w = await serviceWorld(await h.start());
    const one = await makeIndicator(w.pool, { name: uniq('One') });
    const set = await makeKpiSet(w.pool, {
      name: uniq('set'),
      indicators: [{ indicatorId: one.id, necessity: 'mandatory' }],
    });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    expect(await w.kpi.evaluationOfServiceAsSystem(w.svc.id)).toEqual({
      setId: set.id,
      mainProposed: false,
      headline: null,
    });
  });

  it('gives the headline with its name, value type, unit and aggregate, and nothing else', async () => {
    const w = await serviceWorld(await h.start());
    const head = await makeIndicator(w.pool, {
      name: uniq('Head'),
      valueType: 'integer',
      unit: 'count',
    });
    const set = await makeKpiSet(w.pool, {
      name: uniq('set'),
      indicators: [{ indicatorId: head.id, necessity: 'mandatory' }],
      evaluation: { indicatorId: head.id, aggregate: 'sum' },
    });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    const found = await w.kpi.evaluationOfServiceAsSystem(w.svc.id);
    expect(found).toEqual({
      setId: set.id,
      mainProposed: false,
      headline: {
        indicatorId: head.id,
        name: head.name,
        valueType: 'integer',
        unit: 'count',
        aggregate: 'sum',
      },
    });
    expect(Object.keys(found!.headline!).sort()).toEqual([
      'aggregate',
      'indicatorId',
      'name',
      'unit',
      'valueType',
    ]);
  });

  it('says when the main set is only proposed, until somebody confirms it', async () => {
    const w = await serviceWorld(await h.start());
    const set = await makeKpiSet(w.pool, { name: uniq('set') });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id, mainProposed: true });
    const proposed = async () => (await w.kpi.evaluationOfServiceAsSystem(w.svc.id))?.mainProposed;
    expect(await proposed()).toBe(true);
    await w.kpi.serviceKpis.confirmMain(w.people.manager, w.svc.id, { setId: set.id });
    expect(await proposed()).toBe(false);
  });

  it('reads as no headline when the headline indicator left the set, as the set service removes the evaluation with it', async () => {
    const w = await serviceWorld(await h.start());
    const head = await makeIndicator(w.pool, { name: uniq('Head'), valueType: 'integer' });
    const keep = await makeIndicator(w.pool, { name: uniq('Keep'), valueType: 'integer' });
    const set = await makeKpiSet(w.pool, {
      name: uniq('set'),
      indicators: [
        { indicatorId: head.id, necessity: 'mandatory' },
        { indicatorId: keep.id, necessity: 'mandatory' },
      ],
      evaluation: { indicatorId: head.id, aggregate: 'sum' },
    });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    await w.kpi.sets.setIndicators(w.people.admin, set.id, {
      indicators: [{ indicatorId: keep.id, necessity: 'mandatory' }],
    });
    expect(await w.kpi.evaluationOfServiceAsSystem(w.svc.id)).toEqual({
      setId: set.id,
      mainProposed: false,
      headline: null,
    });
  });
});

describe('servicesOfSetAsSystem', () => {
  it('lists the services of a set by id, and nothing for a set no service has, an unknown set or a bad id', async () => {
    const w = await serviceWorld(await h.start());
    const other = await serviceWorld(w);
    const lonely = await makeKpiSet(w.pool, { name: uniq('lonely') });
    const set = await makeKpiSet(w.pool, { name: uniq('set') });
    const elsewhere = await makeKpiSet(w.pool, { name: uniq('elsewhere') });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    await makeServiceKpis(w.pool, { serviceId: other.svc.id, setId: set.id });
    const third = await serviceWorld(w);
    await makeServiceKpis(w.pool, { serviceId: third.svc.id, setId: elsewhere.id });
    expect(await w.kpi.servicesOfSetAsSystem(set.id)).toEqual([w.svc.id, other.svc.id].sort());
    expect(await w.kpi.servicesOfSetAsSystem(lonely.id)).toEqual([]);
    expect(await w.kpi.servicesOfSetAsSystem('0198f3a8-5b21-7d40-9c1e-2a7f6b3d9e10')).toEqual([]);
    expect(await w.kpi.servicesOfSetAsSystem('x')).toEqual([]);
  });
});

describe('servicesOfSetAsSystem with additional sets (M16d, D6)', () => {
  it('lists a service that has the set as an additional one, and once when it has it both ways', async () => {
    const w = await serviceWorld(await h.start());
    const [asAdditional, both, neither] = [
      await serviceWorld(w),
      await serviceWorld(w),
      await serviceWorld(w),
    ];
    const set = await makeKpiSet(w.pool, { name: uniq('set') });
    const main = await makeKpiSet(w.pool, { name: uniq('main') });
    await makeServiceKpis(w.pool, { serviceId: w.svc.id, setId: set.id });
    await makeServiceKpis(w.pool, {
      serviceId: asAdditional.svc.id,
      setId: main.id,
      additionalSetIds: [set.id],
    });
    // The writer never stores the main set among the additional ones; the read does not rely on it.
    await makeServiceKpis(w.pool, {
      serviceId: both.svc.id,
      setId: set.id,
      additionalSetIds: [set.id],
    });
    await makeServiceKpis(w.pool, { serviceId: neither.svc.id, setId: main.id });
    expect(await w.kpi.servicesOfSetAsSystem(set.id)).toEqual(
      [w.svc.id, asAdditional.svc.id, both.svc.id].sort(),
    );
  });
});

describe('mainStateAsSystem', () => {
  it('says whether the main set is confirmed, by whom and who last wrote it; null without one or for a bad id', async () => {
    const w = await serviceWorld(await h.start());
    const set = await makeKpiSet(w.pool, { name: uniq('set') });
    const other = await makeKpiSet(w.pool, { name: uniq('other') });
    const { admin, manager } = w.people;
    expect(await w.kpi.mainStateAsSystem(w.svc.id)).toBeNull();
    expect(await w.kpi.mainStateAsSystem('x')).toBeNull();
    await w.kpi.serviceKpis.set(
      admin,
      w.svc.id,
      { setId: set.id, extras: [] },
      { mainProposed: true },
    );
    expect(await w.kpi.mainStateAsSystem(w.svc.id)).toEqual({
      setId: set.id,
      confirmed: false,
      confirmedBy: null,
      updatedBy: admin.userId,
    });
    // Another person's additional set does not make them the one who wrote the main set.
    await w.kpi.serviceKpis.set(manager, w.svc.id, {
      setId: set.id,
      additionalSetIds: [other.id],
      extras: [],
    });
    expect((await w.kpi.mainStateAsSystem(w.svc.id))?.updatedBy).toBe(admin.userId);
    await w.kpi.serviceKpis.confirmMain(manager, w.svc.id, { setId: set.id });
    expect(await w.kpi.mainStateAsSystem(w.svc.id)).toEqual({
      setId: set.id,
      confirmed: true,
      confirmedBy: manager.userId,
      updatedBy: manager.userId,
    });
  });
});

describe('the other readers of a service with several sets', () => {
  it('give the union to the effective list and the main set alone to the headline', async () => {
    const w = await serviceWorld(await h.start());
    const a = await makeIndicator(w.pool, { name: uniq('a') });
    const main = await makeKpiSet(w.pool, {
      name: uniq('main'),
      indicators: [{ indicatorId: a.id, necessity: 'optional' }],
    });
    const additional = await makeKpiSet(w.pool, {
      name: uniq('additional'),
      indicators: [{ indicatorId: a.id, necessity: 'mandatory' }],
      evaluation: { indicatorId: a.id, aggregate: 'sum' },
    });
    await makeServiceKpis(w.pool, {
      serviceId: w.svc.id,
      setId: main.id,
      additionalSetIds: [additional.id],
    });
    const rows = await w.kpi.effectiveIndicatorsAsSystem(w.svc.id);
    expect(rows.map((row) => [row.indicatorId, row.necessity])).toEqual([[a.id, 'mandatory']]);
    expect(rows[0]).not.toHaveProperty('sets');
    expect(await w.kpi.evaluationOfServiceAsSystem(w.svc.id)).toEqual({
      setId: main.id,
      mainProposed: false,
      headline: null,
    });
  });
});
