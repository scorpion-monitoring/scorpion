// The mappings page (plan §9 item 1) against real Postgres with the invented fixture snapshot of the SRP (no network): what the
// last run saw without a mapping, compared with the settings as they are now; the warnings of the two empty "new service"
// settings; and the module's `settings.check`, which every save through core.settings passes (the page's picker saves through
// core.settings' `update` with the version it read, as `PUT /settings/denbi.srp` does).
import { Conflict, Forbidden, Invalid, type Actor } from '@scorpion/contracts';
import { createStubSrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import type { Kernel } from '@scorpion/kernel';
import { makeKpiSet, makeOrganisation } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useSrp, type SrpStarted } from '../test/harness.ts';

const srp = useSrp();

const ALIGNER = 'a0000000-0000-4000-8000-000000000001';
const EXC = 'c0000000-0000-4000-8000-0000000000e1';

interface View {
  version: number;
  values: Record<string, unknown>;
}

/** core.settings' admin service as its routes use it (the bundle the module registers). */
const settingsOf = (s: SrpStarted) =>
  (
    s.kernel.services.get('core.settings') as {
      settings: {
        get(actor: Actor, moduleId: string): Promise<View>;
        update(actor: Actor, moduleId: string, input: View): Promise<View>;
      };
    }
  ).settings;

interface World {
  provider: string;
  other: string;
  consortium: string;
}

/** A provider, a second provider and a consortium; the settings `extra` replaces. */
async function start(extra: (w: World) => Record<string, unknown> = () => ({})) {
  const into: { world?: World } = {};
  const s = await srp.start({
    client: () => createStubSrpClient(SRP_FIXTURE_PAGES),
    prepare: async (pool: Kernel['pool']) => {
      const w: World = {
        provider: (await makeOrganisation(pool, { type: 'provider', name: 'Exampleton' })).id,
        other: (await makeOrganisation(pool, { type: 'provider', name: 'Other provider' })).id,
        consortium: (await makeOrganisation(pool, { type: 'consortium', name: 'Example C' })).id,
      };
      await makeKpiSet(pool, { slug: 'data', name: 'Data' });
      into.world = w;
      return extra(w);
    },
  });
  return { s, w: into.world! };
}

const centerId = async (s: SrpStarted, shortName: string) => {
  const view = await s.mappings.unmapped(await s.actor('admin'));
  return view.serviceCenters.find((row) => row.shortName === shortName)?.id;
};

describe('mappings.unmapped', () => {
  it('lists only what the last run saw without a mapping, with its records, against the settings as they are now', async () => {
    const { s, w } = await start((w) => ({
      institutes: [
        { label: 'University of Exampleton', organisationId: w.provider },
        // A consortium where a provider belongs: stored before the check existed, listed as invalid.
        { label: 'IIB', organisationId: w.consortium },
      ],
      categorySets: [
        { categoryId: 3, kpiSet: 'data' },
        { categoryId: 7, kpiSet: 'no-such-set' },
      ],
    }));
    const admin = await s.actor('admin');
    expect(await s.mappings.unmapped(admin)).toMatchObject({ run: null, institutes: [] });

    await s.srp.dryRunAsSystem();
    const view = await s.mappings.unmapped(admin);
    expect(view.run).toMatchObject({ mode: 'dry' });
    expect(view.institutes).toEqual([
      { label: 'Institute of Imaginary Biology', records: 2, state: 'unmapped' },
      { label: 'Example Unknown Institute', records: 1, state: 'unmapped' },
      { label: 'Exampleton University Hospital', records: 1, state: 'unmapped' },
      { label: 'IIB', records: 1, state: 'invalid' },
    ]);
    expect(view.categories.map((row) => [row.id, row.state])).toEqual([
      [5, 'unmapped'],
      [7, 'invalid'],
      [12, 'unmapped'],
    ]);
    expect(view.serviceCenters.map((row) => [row.shortName, row.state])).toEqual([
      ['EXC', 'unmapped'],
      ['IMC', 'unmapped'],
      ['UNK', 'unmapped'],
    ]);
    // A run stored before M16d, whose summary counted `withExtras`, reads the same.
    await s.pool.query(
      `update denbi_srp_run set summary = (summary - 'severalSets') || '{"withExtras": 1}'::jsonb`,
    );
    expect(await s.mappings.unmapped(admin)).toEqual(view);

    // Mapped through core.settings: the row goes at once, without another run.
    const settings = settingsOf(s);
    const now = await settings.get(admin, 'denbi.srp');
    const exc = (await centerId(s, 'EXC'))!;
    await settings.update(admin, 'denbi.srp', {
      version: now.version,
      values: {
        ...now.values,
        institutes: [
          ...(now.values.institutes as unknown[]),
          { label: 'Institute of Imaginary Biology', organisationId: w.other },
        ],
        serviceCenters: [{ serviceCenterId: exc, organisationId: w.consortium }],
      },
    });
    const after = await s.mappings.unmapped(admin);
    expect(after.institutes.map((row) => row.label)).not.toContain(
      'Institute of Imaginary Biology',
    );
    expect(after.serviceCenters.map((row) => row.shortName)).toEqual(['IMC', 'UNK']);
  });

  it('comes from the newest run that read the SRP: a sync counts, a failed run does not', async () => {
    let fail = false;
    const s = await srp.start({
      client: () =>
        fail ? createStubSrpClient({ failed: 'timeout' }) : createStubSrpClient(SRP_FIXTURE_PAGES),
    });
    await s.account.ensureAccountAsSystem();
    await s.sync.syncAsSystem();
    const admin = await s.actor('admin');
    const first = await s.mappings.unmapped(admin);
    expect(first.run).toMatchObject({ mode: 'sync' });
    expect(first.institutes.length).toBeGreaterThan(0);
    fail = true;
    await s.srp.dryRunAsSystem();
    expect((await s.mappings.unmapped(admin)).run?.id).toBe(first.run!.id);
  });

  it('warns about an empty stage or contact type only while records would be created or written', async () => {
    const { s } = await start((w) => ({
      institutes: [{ label: 'University of Exampleton', organisationId: w.provider }],
    }));
    const admin = await s.actor('admin');
    await s.srp.dryRunAsSystem();
    // autoCreate off, nothing decided: nothing would be created or written.
    expect((await s.mappings.unmapped(admin)).warnings).toEqual({
      newServiceStage: null,
      contactType: null,
    });

    // One approved record decided "new": it would be created, and written.
    await s.matching.decide(admin, ALIGNER, 'new');
    expect((await s.mappings.unmapped(admin)).warnings).toEqual({
      newServiceStage: 1,
      contactType: 1,
    });

    // With autoCreate on, every approved record without a decision would be created too (4 approved in the snapshot).
    const settings = settingsOf(s);
    const now = await settings.get(admin, 'denbi.srp');
    await settings.update(admin, 'denbi.srp', {
      version: now.version,
      values: { ...now.values, autoCreate: true, contactType: 'helpdesk' },
    });
    expect((await s.mappings.unmapped(admin)).warnings).toEqual({
      newServiceStage: 4,
      contactType: null,
    });
  });

  it('refuses a plain User and a person without a role [denied]', async () => {
    const { s } = await start();
    await s.srp.dryRunAsSystem();
    for (const actor of [await s.actor('user'), await s.actor()])
      await expect(s.mappings.unmapped(actor)).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('the settings check of denbi.srp (ADR-0057)', () => {
  /** Saves `change` over the stored settings with the version read now (or `version`). */
  async function save(
    s: SrpStarted,
    actor: Actor,
    change: (values: Record<string, unknown>) => Record<string, unknown>,
    version?: number,
  ) {
    const settings = settingsOf(s);
    const now = await settings.get(await s.actor('admin'), 'denbi.srp');
    return settings.update(actor, 'denbi.srp', {
      version: version ?? now.version,
      values: change(now.values),
    });
  }

  it('saves a provider for an institute and a consortium for a center', async () => {
    const { s, w } = await start();
    const admin = await s.actor('admin');
    const before = (await settingsOf(s).get(admin, 'denbi.srp')).version;
    const saved = await save(s, admin, (values) => ({
      ...values,
      institutes: [{ label: 'IIB', organisationId: w.other }],
      serviceCenters: [{ serviceCenterId: EXC, organisationId: w.consortium }],
    }));
    expect(saved.version).toBe(before + 1);
    expect(saved.values).toMatchObject({
      institutes: [{ label: 'IIB', organisationId: w.other }],
      serviceCenters: [{ serviceCenterId: EXC, organisationId: w.consortium }],
    });
  });

  it('refuses an organisation of the wrong type, or one that does not exist, at its row (422), and writes nothing', async () => {
    const { s, w } = await start();
    const admin = await s.actor('admin');
    const before = (await settingsOf(s).get(admin, 'denbi.srp')).version;
    const refused = async (values: Record<string, unknown>, path: string, message: string) => {
      const error = await save(s, admin, (now) => ({ ...now, ...values })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Invalid);
      expect((error as Invalid).errors).toEqual([{ in: 'body', path, message }]);
    };
    await refused(
      { institutes: [{ label: 'IIB', organisationId: w.consortium }] },
      'values.institutes.0.organisationId',
      'is not a provider',
    );
    await refused(
      { serviceCenters: [{ serviceCenterId: EXC, organisationId: w.provider }] },
      'values.serviceCenters.0.organisationId',
      'is not a consortium',
    );
    await refused(
      {
        institutes: [
          { label: 'IIB', organisationId: w.other },
          { label: 'FZJ', organisationId: '99999999-9999-4999-8999-999999999999' },
        ],
      },
      'values.institutes.1.organisationId',
      'names no organisation',
    );
    expect((await settingsOf(s).get(admin, 'denbi.srp')).version).toBe(before);
  });

  it('asks only about the rows that changed, so a stored row of a deleted organisation never blocks another save', async () => {
    const { s, w } = await start((w) => ({
      institutes: [{ label: 'IIB', organisationId: w.consortium }],
    }));
    const admin = await s.actor('admin');
    const saved = await save(s, admin, (values) => ({ ...values, contactType: 'helpdesk' }));
    expect(saved.values).toMatchObject({ contactType: 'helpdesk' });
    // Adding another row is checked, the old one still is not.
    await save(s, admin, (values) => ({
      ...values,
      institutes: [
        ...(values.institutes as unknown[]),
        { label: 'FZJ', organisationId: w.provider },
      ],
    }));
  });

  it('refuses a stale version (409) and writes nothing', async () => {
    const { s, w } = await start();
    const admin = await s.actor('admin');
    await save(s, admin, (values) => ({ ...values, contactType: 'helpdesk' }));
    await expect(
      save(
        s,
        admin,
        (values) => ({ ...values, institutes: [{ label: 'IIB', organisationId: w.other }] }),
        // The version before the save above.
        (await settingsOf(s).get(admin, 'denbi.srp')).version - 1,
      ),
    ).rejects.toBeInstanceOf(Conflict);
    expect((await settingsOf(s).get(admin, 'denbi.srp')).values).toMatchObject({
      institutes: [],
    });
  });

  it('refuses a plain User (403) [denied]', async () => {
    const { s, w } = await start();
    await expect(
      save(s, await s.actor('user'), (values) => ({
        ...values,
        institutes: [{ label: 'IIB', organisationId: w.other }],
      })),
    ).rejects.toBeInstanceOf(Forbidden);
  });
});
