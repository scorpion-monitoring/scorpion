// The registry `biblio.publicationOrigin` (docs/osiris-publications-plan.md §10 item 2): the list of a service's publications
// shows where another module put a publication from, asked with the service's id and the page's publication ids only. Two
// entries answer for one publication: both show, in registry order. A wrong answer, an entry that throws or answers for a
// publication it was not asked about never breaks the list. Two entries with one id stop the start. And the trusted read of
// publications by id that the OSIRIS report uses (`findByIdsAsSystem`).
import { makeDoiMetadata, makePublication } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import {
  uniqueDoi,
  useBibliometrics,
  world,
  type BiblioStarted,
  type FixtureModule,
} from '../test/harness.ts';
import { PUBLICATION_ORIGIN_REGISTRY, type PublicationOrigin } from './origins.ts';

const h = useBibliometrics();

/** A module that contributes an origin entry answering with `answer`; it records what it was asked. */
function originModule(
  id: string,
  answer: (serviceId: string, ids: readonly string[]) => Promise<readonly PublicationOrigin[]>,
  asked: { serviceId: string; ids: readonly string[] }[] = [],
): FixtureModule {
  return {
    manifest: {
      id: `fixture.${id}`,
      version: '0.1.0',
      contributes: {
        [PUBLICATION_ORIGIN_REGISTRY]: [
          {
            id,
            origins: (serviceId: string, ids: readonly string[]) => {
              asked.push({ serviceId, ids: [...ids] });
              return answer(serviceId, ids);
            },
          },
        ],
      },
    },
    packageJson: {
      name: `@scorpion/fixture-${id}`,
      version: '0.0.0',
      dependencies: { '@scorpion/bibliometrics': 'workspace:*' },
    },
  };
}

const label = (en: string, de?: string) => (de === undefined ? { en } : { en, de });

async function listOf(w: Awaited<ReturnType<typeof world>>, actor = w.people.plain) {
  return w.biblio.publications.list(actor, w.svc.id, { page: 0, pageSize: 50 });
}

describe('the origins of publications on the list', () => {
  it('shows what an entry answers for its publications, and nothing for the others; the entry sees the ids of the page only', async () => {
    const asked: { serviceId: string; ids: readonly string[] }[] = [];
    let imported = '';
    const s: BiblioStarted = await h.start({
      extra: [
        originModule(
          'mirror',
          (_serviceId, ids) =>
            Promise.resolve(
              ids
                .filter((id) => id === imported)
                .map((publicationId) => ({
                  publicationId,
                  label: label('From the mirror', 'Aus dem Spiegel'),
                  hint: label('Change it in the mirror.'),
                })),
            ),
          asked,
        ),
      ],
    });
    const w = await world(s);
    const mine = await makePublication(w.pool, { serviceId: w.svc.id, doi: uniqueDoi('mine') });
    const theirs = await makePublication(w.pool, {
      serviceId: w.svc.id,
      doi: uniqueDoi('theirs'),
    });
    imported = theirs.id;

    const page = await listOf(w);
    const byId = new Map(page.items.map((item) => [item.id, item.origins]));
    expect(byId.get(theirs.id)).toEqual([
      {
        source: 'mirror',
        label: { en: 'From the mirror', de: 'Aus dem Spiegel' },
        hint: { en: 'Change it in the mirror.' },
      },
    ]);
    expect(byId.get(mine.id)).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.serviceId).toBe(w.svc.id);
    expect([...asked[0]!.ids].sort()).toEqual([mine.id, theirs.id].sort());
  });

  it('shows both labels when two entries answer for one publication, in registry order, one per entry', async () => {
    let target = '';
    const answer = (name: string) => () =>
      Promise.resolve([
        { publicationId: target, label: label(`${name} 1`), hint: label('h') },
        // A second answer of the same entry for the same publication is dropped.
        { publicationId: target, label: label(`${name} 2`), hint: label('h') },
      ]);
    const w = await world(
      await h.start({
        extra: [originModule('first', answer('first')), originModule('second', answer('second'))],
      }),
    );
    target = (await makePublication(w.pool, { serviceId: w.svc.id, doi: uniqueDoi('two') })).id;
    const [item] = (await listOf(w)).items;
    expect(item!.origins.map((origin) => [origin.source, origin.label.en])).toEqual([
      ['first', 'first 1'],
      ['second', 'second 1'],
    ]);
  });

  it('drops an answer for a publication it was not asked about, one of a wrong shape, and an entry that throws', async () => {
    let target = '';
    const w = await world(
      await h.start({
        extra: [
          originModule('broken', () => Promise.reject(new Error('the entry broke'))),
          originModule('sloppy', () =>
            Promise.resolve([
              // Not on this page (another service's publication, or made up).
              {
                publicationId: '00000000-0000-4000-8000-000000000000',
                label: label('Elsewhere'),
                hint: label('h'),
              },
              // A label of a wrong shape.
              { publicationId: target, label: { en: '' }, hint: label('h') },
            ] as PublicationOrigin[]),
          ),
          originModule('good', () =>
            Promise.resolve([{ publicationId: target, label: label('Good'), hint: label('h') }]),
          ),
        ],
      }),
    );
    target = (await makePublication(w.pool, { serviceId: w.svc.id, doi: uniqueDoi('one') })).id;
    const page = await listOf(w);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.origins.map((origin) => origin.source)).toEqual(['good']);
  });

  it('asks no entry for a service without publications, and shows none without an entry', async () => {
    const asked: { serviceId: string; ids: readonly string[] }[] = [];
    const w = await world(
      await h.start({ extra: [originModule('quiet', () => Promise.resolve([]), asked)] }),
    );
    expect((await listOf(w)).items).toEqual([]);
    expect(asked).toEqual([]);

    const plain = await world(await h.start());
    await makePublication(plain.pool, { serviceId: plain.svc.id, doi: uniqueDoi('plain') });
    expect((await listOf(plain)).items[0]!.origins).toEqual([]);
  });

  it('stops the start when two entries have one id', async () => {
    const twice = originModule('twice', () => Promise.resolve([]));
    await expect(
      h.start({
        extra: [
          twice,
          {
            ...twice,
            manifest: { ...twice.manifest, id: 'fixture.second' },
            packageJson: { ...twice.packageJson, name: '@scorpion/fixture-second' },
          },
        ],
      }),
    ).rejects.toThrow('two publication origins have the id "twice"');
  });
});

describe('finding publications by id (trusted)', () => {
  it("answers the DOI and the looked-up title of the service's own publications, never another service's", async () => {
    const w = await world(await h.start());
    const titled = await makePublication(w.pool, { serviceId: w.svc.id, doi: uniqueDoi('titled') });
    await makeDoiMetadata(w.pool, { doi: titled.doi, title: 'A looked-up title' });
    const bare = await makePublication(w.pool, { serviceId: w.svc.id, doi: uniqueDoi('bare') });
    const theirs = await makePublication(w.pool, {
      serviceId: w.elsewhereSvc.id,
      doi: uniqueDoi('theirs'),
    });
    const found = await w.biblio.publications.findByIdsAsSystem(w.svc.id.toUpperCase(), [
      titled.id.toUpperCase(),
      bare.id,
      theirs.id,
      'not-a-uuid',
      '00000000-0000-4000-8000-000000000000',
    ]);
    expect(Object.fromEntries(found)).toEqual({
      [titled.id]: { doi: titled.doi, title: 'A looked-up title' },
      [bare.id]: { doi: bare.doi, title: null },
    });
    expect(await w.biblio.publications.findByIdsAsSystem('not-a-uuid', [titled.id])).toEqual(
      new Map(),
    );
    expect(await w.biblio.publications.findByIdsAsSystem(w.svc.id, [])).toEqual(new Map());
  });
});
