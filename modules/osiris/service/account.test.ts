// The import's account (docs/osiris-publications-plan.md §8 item 3, decision D5, ADR-0052 decision 5): created with Admin in one
// transaction, found as it is, never given a role when found; an account without Admin is refused by the services at its first
// write, with nothing written.
import { Forbidden } from '@scorpion/contracts';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { makeOrganisation, makeRoleAssignment, makeUser } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useOsiris } from '../test/harness.ts';
import { SYNC_USERNAME } from './account.ts';

const osiris = useOsiris();

const rolesOf = async (s: Awaited<ReturnType<typeof osiris.start>>, userId: string) =>
  (
    await s.pool.query<{ key: string }>(
      'select r.key from authz_role_assignment a join authz_role r on r.id = a.role_id where a.user_id = $1 order by r.key',
      [userId],
    )
  ).rows.map((row) => row.key);

describe('osiris-account', () => {
  it('creates osiris-sync, active and with Admin, and finds it the second time', async () => {
    const s = await osiris.start();
    const first = await s.command('osiris-account');
    expect(first.code).toBe(0);
    expect(first.out.join('\n')).toContain(
      'Created the account "osiris-sync" with the Admin role.',
    );
    const user = await s.pool.query<{ id: string; status: string }>(
      'select id, status from identity_user where username = $1',
      [SYNC_USERNAME],
    );
    expect(user.rows).toHaveLength(1);
    expect(user.rows[0]!.status).toBe('active');
    expect(await rolesOf(s, user.rows[0]!.id)).toEqual(['admin']);

    const second = await s.command('osiris-account');
    expect(second).toMatchObject({
      code: 0,
      out: ['The account "osiris-sync" exists, is active and holds Admin: ready.'],
    });
    expect(
      (await s.pool.query('select 1 from identity_user where username = $1', [SYNC_USERNAME])).rows,
    ).toHaveLength(1);
    expect(await s.account.actorAsSystem()).toMatchObject({
      kind: 'user',
      userId: user.rows[0]!.id,
      username: SYNC_USERNAME,
    });
    expect(await s.account.stateAsSystem()).toMatchObject({ state: 'found' });
  });

  it('never gives a role to an account it found, and the services refuse that account’s write', async () => {
    const s = await osiris.start();
    const found = await makeUser(s.pool, { username: SYNC_USERNAME });
    await makeRoleAssignment(s.pool, found, 'user');
    const { code, err } = await s.command('osiris-account');
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('does not hold Admin');
    expect(await rolesOf(s, found.id)).toEqual(['user']);
    expect(await s.account.stateAsSystem()).toMatchObject({ state: 'found-without-admin' });

    // A misconfigured account fails at its first write, and nothing is written.
    const provider = await makeOrganisation(s.pool, { type: 'provider' });
    const actor = (await s.account.actorAsSystem())!;
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    await expect(
      services.create(actor, {
        slug: 'osiris-test',
        name: 'OSIRIS test',
        stage: 'PROD',
        provider: provider.id,
      }),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(await services.findBySlugAsSystem('osiris-test')).toBeUndefined();
  });

  it('refuses an account that is deactivated, and changes nothing', async () => {
    const s = await osiris.start();
    const found = await makeUser(s.pool, { username: SYNC_USERNAME, status: 'deactivated' });
    const { code, err } = await s.command('osiris-account');
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('deactivated or deleted');
    expect(await rolesOf(s, found.id)).toEqual([]);
    expect(await s.account.actorAsSystem()).toBeUndefined();
    expect(await s.account.stateAsSystem()).toMatchObject({ state: 'found-inactive' });
  });

  it('takes no arguments and shows no password', async () => {
    const s = await osiris.start();
    expect(await s.command('osiris-account', ['--password', 'x'])).toMatchObject({
      code: 2,
      out: [],
    });
    const { out } = await s.command('osiris-account');
    expect(out.join('\n')).not.toMatch(/password: |[A-Za-z0-9_-]{43}/);
  });

  it('has no actor before the account exists', async () => {
    const s = await osiris.start();
    expect(await s.account.actorAsSystem()).toBeUndefined();
    expect(await s.account.stateAsSystem()).toBeUndefined();
  });
});
