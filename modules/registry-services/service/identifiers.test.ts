// The identifiers of a service in other systems (ADR-0061, docs/osiris-publications-plan.md sprint 1) against real Postgres
// with the real authoriser and core.audit: who may set one, the 409 for a value another service holds, the move in the
// caller's transaction and its rollback, the 422s that name the field, the audit entries, the trusted reads, what the service
// view shows, and the registry's refusal of a wrong scheme at start.
import { Conflict, Forbidden, Invalid, NotFound, Unauthorized } from '@scorpion/contracts';
import { makeService } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { fixtureContributor, useServices } from '../test/harness.ts';
import { anonymous, rejection, world } from '../test/world.ts';
import {
  identifierSchemeEntrySchema,
  identifierUrl,
  IDENTIFIER_SCHEME_REGISTRY,
  type IdentifierSchemeEntry,
} from './registries.ts';
import { AUDIT_IDENTIFIER_REMOVED, AUDIT_IDENTIFIER_SET } from './services.ts';

const h = useServices();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ABSENT = '018f3b7e-0000-7000-8000-000000000000';
const ID_1 = '11111111-2222-4333-8444-555555555555';
const ID_2 = '66666666-7777-4888-8999-aaaaaaaaaaaa';

/** Two schemes of a fixture module: one without a link and fixed, one with a link and editable. */
const SCHEMES: IdentifierSchemeEntry[] = [
  { id: 'fixture', label: 'Fixture id', pattern: UUID, editable: false },
  {
    id: 'linked',
    label: 'Linked id',
    pattern: /^[a-z0-9_]{1,40}$/,
    url: 'https://registry.example.org/tool/{value}',
    editable: true,
  },
];
const contributor = (schemes: readonly unknown[] = SCHEMES) =>
  fixtureContributor({
    id: 'fixture.schemes',
    contributes: { [IDENTIFIER_SCHEME_REGISTRY]: schemes },
  });

async function setup() {
  const w = await world(h, { extra: [contributor()], audit: true });
  const second = await makeService(w.pool, { provider: w.provider.id });
  const stored = async () =>
    (
      await w.pool.query<{ service_id: string; scheme: string; value: string; set_by: string }>(
        'select service_id, scheme, value, set_by from svc_service_identifier order by scheme, value',
      )
    ).rows;
  const audit = async () =>
    (
      await w.pool.query<{
        action: string;
        subject_id: string;
        user_id: string;
        payload: Record<string, unknown>;
      }>(
        "select action, subject_id, user_id, payload from audit_event where action like 'registry.services.identifier.%' order by occurred_at, id",
      )
    ).rows;
  return { ...w, second, stored, audit };
}

describe('setIdentifier', () => {
  it('sets, keeps and removes a value as an administrator, with an audit entry for each change [ASVS-8.2.1]', async () => {
    const w = await setup();
    const admin = w.people.admin;
    expect(await w.services.setIdentifier(admin, w.svc.id, 'fixture', ID_1)).toEqual({
      changed: true,
    });
    expect(await w.stored()).toEqual([
      { service_id: w.svc.id, scheme: 'fixture', value: ID_1, set_by: admin.userId },
    ]);
    // The value it holds already: nothing written, no second entry.
    expect(await w.services.setIdentifier(admin, w.svc.id, 'fixture', ID_1)).toEqual({
      changed: false,
    });
    expect(await w.services.setIdentifier(admin, w.svc.id, 'fixture', null)).toEqual({
      changed: true,
    });
    expect(await w.stored()).toEqual([]);
    // Removing what is not there changes nothing either.
    expect(await w.services.setIdentifier(admin, w.svc.id, 'fixture', null)).toEqual({
      changed: false,
    });
    expect(await w.audit()).toEqual([
      {
        action: AUDIT_IDENTIFIER_SET,
        subject_id: w.svc.id,
        user_id: admin.userId,
        payload: { scheme: 'fixture', identifier: ID_1, previous: null },
      },
      {
        action: AUDIT_IDENTIFIER_REMOVED,
        subject_id: w.svc.id,
        user_id: admin.userId,
        payload: { scheme: 'fixture', identifier: null, previous: ID_1 },
      },
    ]);
  });

  it('replaces the value the service holds in a scheme: one value per scheme and service', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1);
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_2);
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'linked', 'tool_1');
    expect((await w.stored()).map((row) => [row.scheme, row.value])).toEqual([
      ['fixture', ID_2],
      ['linked', 'tool_1'],
    ]);
    expect((await w.audit()).at(-2)?.payload).toEqual({
      scheme: 'fixture',
      identifier: ID_2,
      previous: ID_1,
    });
  });

  it.each([
    ['a manager of the provider', 'manager'],
    ['a member of the provider', 'member'],
    ['a reviewer', 'reviewer'],
    ['a signed-in user', 'plain'],
  ] as const)('refuses %s and writes nothing [denied] [ASVS-8.2.1]', async (_who, key) => {
    const w = await setup();
    const error = await rejection(
      w.services.setIdentifier(w.people[key], w.svc.id, 'fixture', ID_1),
    );
    expect(error).toBeInstanceOf(Forbidden);
    expect(await w.stored()).toEqual([]);
    expect(await w.audit()).toEqual([]);
  });

  it('refuses an anonymous caller with 401 [denied]', async () => {
    const w = await setup();
    expect(
      await rejection(w.services.setIdentifier(anonymous, w.svc.id, 'fixture', ID_1)),
    ).toBeInstanceOf(Unauthorized);
  });

  it('answers 409 for a value another service holds, and keeps it there', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1);
    const error = await rejection(
      w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1),
    );
    expect(error).toBeInstanceOf(Conflict);
    expect(error.message).toContain('Fixture id');
    expect(error.message).toContain(w.svc.id);
    expect(await w.stored()).toEqual([
      expect.objectContaining({ service_id: w.svc.id, value: ID_1 }),
    ]);
    // The same value in another scheme is another identifier.
    await w.services.setIdentifier(w.people.admin, w.second.id, 'linked', 'tool_1');
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'linked', 'tool_2');
  });

  it('gives one of two writers of one value at once a 409, never both the value', async () => {
    const w = await setup();
    const results = await Promise.allSettled([
      w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1),
      w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(Conflict);
    expect(await w.stored()).toHaveLength(1);
  });

  it('moves a value in the caller’s transaction: null on the old holder, then the value on the new one', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1);
    await w.kernel.db.tx(async () => {
      await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', null);
      await w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1);
    });
    expect(await w.stored()).toEqual([
      expect.objectContaining({ service_id: w.second.id, value: ID_1 }),
    ]);
    expect((await w.audit()).map((row) => [row.action, row.subject_id])).toEqual([
      [AUDIT_IDENTIFIER_SET, w.svc.id],
      [AUDIT_IDENTIFIER_REMOVED, w.svc.id],
      [AUDIT_IDENTIFIER_SET, w.second.id],
    ]);
  });

  it('sees a service the caller’s transaction created, and leaves nothing when it rolls back [rollback]', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1);
    // A move whose second half fails: the first half rolls back with it, and the old holder keeps the value.
    const failed = await rejection(
      w.kernel.db.tx(async () => {
        await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', null);
        await w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', 'not-a-uuid');
      }),
    );
    expect(failed).toBeInstanceOf(Invalid);
    // A move that fails after both halves: the caller's own failure rolls both back.
    await expect(
      w.kernel.db.tx(async () => {
        await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', null);
        await w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1);
        throw new Error('the caller fails after the move');
      }),
    ).rejects.toThrow('the caller fails after the move');
    expect(await w.stored()).toEqual([
      expect.objectContaining({ service_id: w.svc.id, value: ID_1 }),
    ]);
    expect((await w.audit()).map((row) => row.action)).toEqual([AUDIT_IDENTIFIER_SET]);
  });

  it('answers 422 naming the field for a scheme nobody contributes and for a value the pattern refuses', async () => {
    const w = await setup();
    const unknown = await rejection(
      w.services.setIdentifier(w.people.admin, w.svc.id, 'biotools', 'tool'),
    );
    expect(unknown).toBeInstanceOf(Invalid);
    expect(unknown.errors).toEqual([expect.objectContaining({ path: 'scheme' })]);
    for (const value of ['not-a-uuid', ` ${ID_1}`, `${ID_1}\n`, '', 'x'.repeat(201)]) {
      const refused = await rejection(
        w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', value),
      );
      expect(refused, JSON.stringify(value)).toBeInstanceOf(Invalid);
      expect(refused.errors).toEqual([
        expect.objectContaining({
          path: 'value',
          message: 'This is not the form of a Fixture id.',
        }),
      ]);
    }
    expect(await w.stored()).toEqual([]);
  });

  it('answers 422 for an id that is no UUID and 404 for a service that does not exist', async () => {
    const w = await setup();
    expect(
      await rejection(w.services.setIdentifier(w.people.admin, 'nope', 'fixture', ID_1)),
    ).toBeInstanceOf(Invalid);
    expect(
      await rejection(w.services.setIdentifier(w.people.admin, ABSENT, 'fixture', ID_1)),
    ).toBeInstanceOf(NotFound);
  });

  it('goes with its service when the service is deleted (the foreign key cascades)', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1);
    await w.pool.query('delete from svc_service where id = $1', [w.second.id]);
    expect(await w.stored()).toEqual([]);
  });
});

describe('listIdentifiersAsSystem and findByIdentifierAsSystem', () => {
  it('list the services of a scheme by value and find one by its value', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_2);
    await w.services.setIdentifier(w.people.admin, w.second.id, 'fixture', ID_1);
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'linked', 'tool_1');
    expect(await w.services.listIdentifiersAsSystem('fixture')).toEqual([
      { serviceId: w.second.id, value: ID_1 },
      { serviceId: w.svc.id, value: ID_2 },
    ]);
    expect(await w.services.listIdentifiersAsSystem('linked')).toEqual([
      { serviceId: w.svc.id, value: 'tool_1' },
    ]);
    expect(await w.services.findByIdentifierAsSystem('fixture', ID_1)).toBe(w.second.id);
    expect(await w.services.findByIdentifierAsSystem('linked', 'tool_1')).toBe(w.svc.id);
    // Compared as stored: another case or a value nobody holds finds nothing.
    expect(await w.services.findByIdentifierAsSystem('fixture', ID_2.toUpperCase())).toBe(
      undefined,
    );
    expect(await w.services.findByIdentifierAsSystem('linked', 'tool_9')).toBe(undefined);
    expect(await w.services.findByIdentifierAsSystem('fixture', '')).toBe(undefined);
  });

  it('answer nothing for a scheme no module contributes, even when rows of it are stored', async () => {
    const w = await setup();
    // A row of a scheme whose module left the profile.
    await w.pool.query(
      "insert into svc_service_identifier (service_id, scheme, value) values ($1, 'gone', 'x')",
      [w.svc.id],
    );
    expect(await w.services.listIdentifiersAsSystem('gone')).toEqual([]);
    expect(await w.services.findByIdentifierAsSystem('gone', 'x')).toBe(undefined);
    expect((await w.services.get(w.people.admin, w.svc.id)).identifiers).toEqual([]);
  });
});

describe('the service view', () => {
  it('shows the identifiers of the contributed schemes to every reader, with the link of a scheme that has one', async () => {
    const w = await setup();
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'linked', 'tool_1');
    await w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1);
    const expected = [
      { scheme: 'fixture', label: 'Fixture id', value: ID_1, editable: false },
      {
        scheme: 'linked',
        label: 'Linked id',
        value: 'tool_1',
        url: 'https://registry.example.org/tool/tool_1',
        editable: true,
      },
    ];
    expect((await w.services.get(w.people.plain, w.svc.id)).identifiers).toEqual(expected);
    expect((await w.services.get(w.people.admin, w.svc.id)).identifiers).toEqual(expected);
    expect((await w.services.get(w.people.plain, w.second.id)).identifiers).toEqual([]);
  });

  it('is empty in a profile where no module contributes a scheme', async () => {
    const w = await world(h);
    expect((await w.services.get(w.people.admin, w.svc.id)).identifiers).toEqual([]);
    expect(
      await rejection(w.services.setIdentifier(w.people.admin, w.svc.id, 'fixture', ID_1)),
    ).toBeInstanceOf(Invalid);
  });
});

describe('the registry service.identifierScheme', () => {
  it.each([
    ['an id that is not lower case', { ...SCHEMES[0], id: 'SRP' }],
    ['a pattern without anchors', { ...SCHEMES[0], pattern: /[0-9a-f-]+/ }],
    ['a pattern with the flag g', { ...SCHEMES[0], pattern: /^[0-9]+$/g }],
    ['a pattern given as a string', { ...SCHEMES[0], pattern: '^[0-9]+$' }],
    ['a link that is not https', { ...SCHEMES[1], url: 'http://example.org/{value}' }],
    ['a link without {value}', { ...SCHEMES[1], url: 'https://example.org/tool' }],
    ['a link with {value} twice', { ...SCHEMES[1], url: 'https://example.org/{value}/{value}' }],
    ['no editable flag', { id: 'x', label: 'X', pattern: /^x$/ }],
  ])('refuses %s', (_what, entry) => {
    expect(identifierSchemeEntrySchema.safeParse(entry).success).toBe(false);
  });

  it('accepts the fixture schemes', () => {
    for (const entry of SCHEMES)
      expect(identifierSchemeEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('stops the start for a wrong entry, naming the module, and for a scheme contributed twice', async () => {
    const load = async (schemes: unknown[]) =>
      (await h.build({ extra: [contributor(schemes)] })).start();
    await expect(load([{ ...SCHEMES[0], pattern: /x/ }])).rejects.toThrow(
      /fixture\.schemes: registry "service\.identifierScheme" entry 0\.pattern/,
    );
    await expect(load([SCHEMES[0], SCHEMES[0]])).rejects.toThrow(/"fixture" is contributed twice/);
  });

  it('encodes the value into the link', () => {
    expect(identifierUrl(SCHEMES[1]!, 'a/b c')).toBe('https://registry.example.org/tool/a%2Fb%20c');
    expect(identifierUrl(SCHEMES[0]!, ID_1)).toBe(undefined);
  });
});
