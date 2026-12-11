// The run report (docs/osiris-publications-plan.md §10 item 1) and "From OSIRIS" on the publications list (item 2), against
// real Postgres, the real authoriser, registry.services and bibliometrics, with the stubbed OSIRIS: the runs newest first with
// their open held removals, one run's problems by kind with the services' names, the held sets per service with the
// publications' DOIs and titles and what was decided, the permission on every read, and the origin bibliometrics' list shows
// for an owned, a linked and a kept publication.
import { NotFound, Forbidden, Unauthorized, type Actor } from '@scorpion/contracts';
import { makePublication } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useOsiris } from '../test/harness.ts';
import {
  ALIGNER,
  BROWSER,
  doiOf,
  fixtureOf,
  publicationsOf,
  rows,
  run,
  start,
  type Started,
} from '../test/world.ts';
import { ALSO_IN_OSIRIS, FROM_OSIRIS } from './origin.ts';

const osiris = useOsiris();

const publications = (w: Started, serviceId?: string) =>
  rows<{ id: string; service_id: string; doi: string; added_by: string | null }>(
    w.s.pool,
    `select id, service_id, doi, added_by from biblio_publication ${serviceId ? 'where service_id = $1' : ''} order by service_id, doi`,
    serviceId ? [serviceId] : [],
  );

const anonymous: Actor = { kind: 'anonymous' };
const page = (pageSize = 20, n = 0) => ({ page: n, pageSize });

/** Two runs: five publications imported for the aligner (and one with a person's DOI for the browser), then an empty list. */
async function reportWorld() {
  const w = await start(
    osiris,
    fixtureOf({
      [ALIGNER]: publicationsOf([1, 2, 3, 4, 5]),
      [BROWSER]: [{ n: 9 }, { n: 10, doi: null }],
    }),
  );
  const first = await run(w);
  w.serve(fixtureOf({ [ALIGNER]: [], [BROWSER]: [{ n: 9 }, { n: 10, doi: null }] }));
  const second = await run(w);
  return { w, first: first.runId, second: second.runId, admin: w.s.actorOf(w.admin) };
}

describe('the runs', () => {
  it('lists the runs newest first with their counts and the held removals that wait', async () => {
    const { w, first, second, admin } = await reportWorld();
    const listed = await w.s.reports.listRuns(admin, page());
    expect(listed.totalCount).toBe(2);
    expect(listed.items.map((r) => r.id)).toEqual([second, first]);
    expect(listed.items[0]).toMatchObject({ mode: 'import', held: 5, heldOpen: 5, removed: 0 });
    expect(listed.items[1]).toMatchObject({ mode: 'import', added: 6, held: 0, heldOpen: 0 });
    expect((await w.s.reports.listRuns(admin, page(1, 1))).items.map((r) => r.id)).toEqual([first]);

    await w.s.held.dismissHeld(admin, second, w.aligner);
    expect((await w.s.reports.listRuns(admin, page())).items[0]!.heldOpen).toBe(0);
  });

  it('answers one run’s problems by kind with the names of the services; a kind filters; 404 for no such run', async () => {
    const { w, second, admin } = await reportWorld();
    const all = await w.s.reports.listProblems(admin, second, page(50));
    expect(all.run).toMatchObject({ id: second, held: 5 });
    expect(all.kinds).toEqual([
      { kind: 'no-doi', lines: 1 },
      { kind: 'removals-held', lines: 1 },
    ]);
    expect(all.items.map((line) => line.kind)).toEqual(['no-doi', 'removals-held']);
    const held = all.items[1]!;
    expect(held).toMatchObject({
      serviceId: w.aligner,
      infrastructureId: ALIGNER,
      activityId: null,
    });
    expect(held.service?.id).toBe(w.aligner);
    const filtered = await w.s.reports.listProblems(admin, second, {
      ...page(50),
      kind: 'removals-held',
    });
    expect(filtered.totalCount).toBe(1);
    expect(filtered.kinds).toHaveLength(2);
    await expect(
      w.s.reports.listProblems(admin, crypto.randomUUID(), page()),
    ).rejects.toBeInstanceOf(NotFound);
    await expect(w.s.reports.listProblems(admin, 'run', page())).rejects.toBeInstanceOf(NotFound);
  });

  it('answers the held removals per service with the DOIs and titles, and what was decided', async () => {
    const { w, first, second, admin } = await reportWorld();
    const before = await w.s.reports.listHeld(admin, second, page());
    expect(before.totalCount).toBe(1);
    const [set] = before.items;
    expect(set).toMatchObject({ serviceId: w.aligner, decision: null, decidedAt: null });
    expect(set!.service?.id).toBe(w.aligner);
    expect(set!.publications.map((p) => p.doi).sort()).toEqual(
      [1, 2, 3, 4, 5].map((n) => doiOf(n)),
    );
    expect(set!.publications.every((p) => p.title === `Title of ${p.doi}`)).toBe(true);
    expect((await w.s.reports.listHeld(admin, first, page())).items).toEqual([]);

    await w.s.held.releaseHeld(admin, second, w.aligner);
    const [after] = (await w.s.reports.listHeld(admin, second, page())).items;
    expect(after).toMatchObject({ decision: 'released', decidedBy: w.admin.id });
    expect(after!.decidedAt).toBeInstanceOf(Date);
    // The publications are gone: no DOI to show any more.
    expect(after!.publications.map((p) => p.doi)).toEqual(Array(5).fill(null));
    await expect(w.s.reports.listHeld(admin, crypto.randomUUID(), page())).rejects.toBeInstanceOf(
      NotFound,
    );
  });

  it('refuses every read to a caller without osiris.admin (403) and an anonymous one (401) [ASVS-8.2.1]', async () => {
    const { w, second } = await reportWorld();
    const plain = w.s.actorOf(w.plain);
    const reads = [
      (who: Actor) => w.s.reports.listRuns(who, page()),
      (who: Actor) => w.s.reports.listProblems(who, second, page()),
      (who: Actor) => w.s.reports.listHeld(who, second, page()),
    ];
    for (const read of reads) {
      await expect(read(plain)).rejects.toBeInstanceOf(Forbidden);
      await expect(read(anonymous)).rejects.toBeInstanceOf(Unauthorized);
    }
  });
});

describe('"From OSIRIS" on the publications list', () => {
  const listOf = async (w: Awaited<ReturnType<typeof start>>, serviceId: string) => {
    const biblio = w.s.kernel.services.get('bibliometrics') as {
      publications: {
        list(
          actor: Actor,
          serviceId: string,
          page: { page: number; pageSize: number },
        ): Promise<{
          items: { doi: string; origins: { source: string; label: { en: string } }[] }[];
        }>;
      };
    };
    const listed = await biblio.publications.list(w.s.actorOf(w.plain), serviceId, page(50));
    return Object.fromEntries(listed.items.map((item) => [item.doi, item.origins]));
  };

  it('labels what the import added "From OSIRIS", a person’s publication OSIRIS lists too "Also in OSIRIS", and others not', async () => {
    const w = await start(osiris, fixtureOf({ [ALIGNER]: publicationsOf([1, 2]), [BROWSER]: [] }));
    // The person's DOI 2 is on the service before the import: linked, not owned. DOI 7 is theirs alone.
    await makePublication(w.s.pool, { serviceId: w.aligner, doi: doiOf(2) });
    await makePublication(w.s.pool, { serviceId: w.aligner, doi: '10.5555/theirs.7' });
    await run(w);
    expect(await listOf(w, w.aligner)).toEqual({
      [doiOf(1)]: [{ source: 'osiris', ...FROM_OSIRIS }],
      [doiOf(2)]: [{ source: 'osiris', ...ALSO_IN_OSIRIS }],
      '10.5555/theirs.7': [],
    });
    // Another service's list knows nothing of the aligner's imports.
    await makePublication(w.s.pool, { serviceId: w.browser, doi: doiOf(1) });
    expect(await listOf(w, w.browser)).toEqual({ [doiOf(1)]: [] });
  });

  it('shows no label on a publication whose held removal an admin kept', async () => {
    const w = await start(osiris, fixtureOf({ [ALIGNER]: publicationsOf([1, 2, 3, 4, 5]) }));
    await run(w);
    w.serve(fixtureOf({ [ALIGNER]: [] }));
    const held = await run(w);
    await w.s.held.dismissHeld(w.s.actorOf(w.admin), held.runId, w.aligner);
    const labels = await listOf(w, w.aligner);
    expect(Object.values(labels)).toEqual(Array(5).fill([]));
    expect(await publications(w, w.aligner)).toHaveLength(5);
  });
});
