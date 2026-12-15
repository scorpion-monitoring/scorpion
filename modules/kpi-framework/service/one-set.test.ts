// A service with one KPI set and no additional sets gives exactly what it gave before a service could have several
// (M16d, ADR-0063; plan §4): the effective list, the history row and the event, whole and with `toEqual`, so a field that
// appears, disappears or changes its place is seen. The test was written against the code before the change and passed there;
// what it compares may not be edited to make a change pass.
import { makeIndicator, makeKpiSet } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useKpi } from '../test/harness.ts';
import { payloads, serviceWorld, uniq } from '../test/world.ts';

const h = useKpi();

async function start() {
  const w = await serviceWorld(await h.start());
  const tag = uniq('one');
  const [a, b, c, d] = await Promise.all(
    ['Alpha', 'beta', 'Gamma', 'delta'].map((name) =>
      makeIndicator(w.pool, { name: `${name} ${tag}`, unit: 'count' }),
    ),
  );
  const first = await makeKpiSet(w.pool, {
    name: uniq('first'),
    indicators: [
      { indicatorId: b!.id, necessity: 'optional' },
      { indicatorId: a!.id, necessity: 'mandatory' },
    ],
  });
  const second = await makeKpiSet(w.pool, {
    name: uniq('second'),
    indicators: [{ indicatorId: c!.id, necessity: 'recommended' }],
  });
  const history = async () =>
    (
      await w.pool.query<Record<string, unknown>>(
        `select set_id, extras, valid_to is null as open, changed_by
           from kpif_service_kpi_history where service_id = $1 order by valid_from`,
        [w.svc.id],
      )
    ).rows;
  const events = async () =>
    (await payloads(w.pool, 'kpi.serviceSet.changed@1')).filter((e) => e.serviceId === w.svc.id);
  return { w, a: a!, b: b!, c: c!, d: d!, first, second, history, events };
}

describe('a service with one KPI set is unchanged (M16d)', () => {
  it('gives the same effective list to the service, to the trusted read and for a month', async () => {
    const { w, a, b, d, first } = await start();
    const by = w.people.manager;
    const view = await w.kpi.serviceKpis.set(by, w.svc.id, { setId: first.id, extras: [d.id] });
    const row = (i: typeof a, necessity: string, source: string) => ({
      indicatorId: i.id,
      slug: i.slug,
      name: i.name,
      valueType: 'integer',
      unit: 'count',
      thematic: 'Usage',
      qualitative: false,
      necessity,
      source,
    });
    const expected = [
      row(a, 'mandatory', 'set'),
      row(b, 'optional', 'set'),
      row(d, 'optional', 'extra'),
    ];
    const without = (rows: readonly object[], ...fields: string[]) =>
      rows.map((entry) =>
        Object.fromEntries(Object.entries(entry).filter(([key]) => !fields.includes(key))),
      );
    // `sets` is the one field a row gained: which sets hold it. Everything else is compared whole.
    expect(without(view.rows, 'sets')).toEqual(expected);
    const month = new Date().toISOString().slice(0, 7);
    expect(without((await w.kpi.kpisInPeriod(w.svc.id, month))!.rows, 'sets')).toEqual(expected);
    expect(await w.kpi.effectiveIndicatorsAsSystem(w.svc.id)).toEqual(
      without(expected, 'slug', 'qualitative').map((entry) => ({ ...entry, min: null, max: null })),
    );
  });

  it('writes the same history rows and the same events for a set, its extras, another set and none', async () => {
    const { w, c, d, first, second, history, events } = await start();
    const by = w.people.manager;
    const set = (setId: string | null, extras: string[]) =>
      w.kpi.serviceKpis.set(by, w.svc.id, { setId, extras });
    await set(first.id, []);
    await set(first.id, []); // nothing changed: no row and no event
    await set(first.id, [c.id, d.id]);
    await set(second.id, [c.id, d.id]); // the new set holds `c`, so it is no extra any more
    await set(null, [d.id]);
    const line = (setId: string | null, extras: string[], open = false) => ({
      set_id: setId,
      extras: [...extras].sort(),
      open,
      changed_by: by.userId,
    });
    expect(await history()).toEqual([
      line(first.id, []),
      line(first.id, [c.id, d.id]),
      line(second.id, [d.id]),
      line(null, [d.id], true),
    ]);
    const event = (setId: string | null, fields: string[]) => ({
      serviceId: w.svc.id,
      setId,
      fields,
      actorId: by.userId,
    });
    expect(await events()).toEqual([
      event(first.id, ['set']),
      event(first.id, ['extras']),
      event(second.id, ['set', 'extras']),
      event(null, ['set']),
    ]);
  });
});
