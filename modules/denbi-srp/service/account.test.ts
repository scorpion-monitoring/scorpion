// The sync's account (plan §6 item 3, ADR-0052 decision 5, D2): created with Admin in one transaction, found as it is, never
// given a role when found; an account without Admin is refused by the services at its first write, with nothing written.
import { Forbidden } from '@scorpion/contracts';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { makeOrganisation, makeRoleAssignment, makeUser } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { useSrp } from '../test/harness.ts';
import { SYNC_USERNAME } from './account.ts';

const srp = useSrp();

const rolesOf = async (s: Awaited<ReturnType<typeof srp.start>>, userId: string) =>
  (
    await s.pool.query<{ key: string }>(
      'select r.key from authz_role_assignment a join authz_role r on r.id = a.role_id where a.user_id = $1 order by r.key',
      [userId],
    )
  ).rows.map((row) => row.key);

describe('srp-account', () => {
  it('creates srp-sync, active and with Admin, and finds it the second time', async () => {
    const s = await srp.start();
    const first = await s.command('srp-account');
    expect(first.code).toBe(0);
    expect(first.out.join('\n')).toContain('Created the account "srp-sync" with the Admin role.');
    const user = await s.pool.query<{ id: string; status: string }>(
      'select id, status from identity_user where username = $1',
      [SYNC_USERNAME],
    );
    expect(user.rows).toHaveLength(1);
    expect(user.rows[0]!.status).toBe('active');
    expect(await rolesOf(s, user.rows[0]!.id)).toEqual(['admin']);

    const second = await s.command('srp-account');
    expect(second).toMatchObject({
      code: 0,
      out: ['The account "srp-sync" exists, is active and holds Admin: ready.'],
    });
    expect(
      (await s.pool.query('select 1 from identity_user where username = $1', [SYNC_USERNAME])).rows,
    ).toHaveLength(1);
    expect(await s.account.actorAsSystem()).toMatchObject({
      kind: 'user',
      userId: user.rows[0]!.id,
      username: SYNC_USERNAME,
    });
  });

  it('never gives a role to an account it found, and the services refuse that account’s write', async () => {
    const s = await srp.start();
    const found = await makeUser(s.pool, { username: SYNC_USERNAME });
    await makeRoleAssignment(s.pool, found, 'user');
    const { code, err } = await s.command('srp-account');
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('does not hold Admin');
    expect(await rolesOf(s, found.id)).toEqual(['user']);

    // A misconfigured account fails at its first write, and nothing is written.
    const provider = await makeOrganisation(s.pool, { type: 'provider' });
    const actor = (await s.account.actorAsSystem())!;
    const services = s.kernel.services.get('registry.services') as ServicesPublic;
    await expect(
      services.create(actor, {
        slug: 'srp-test',
        name: 'SRP test',
        stage: 'PROD',
        provider: provider.id,
      }),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(await services.findBySlugAsSystem('srp-test')).toBeUndefined();
  });

  it('refuses an account that is deactivated, and changes nothing', async () => {
    const s = await srp.start();
    const found = await makeUser(s.pool, { username: SYNC_USERNAME, status: 'deactivated' });
    const { code, err } = await s.command('srp-account');
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('deactivated or deleted');
    expect(await rolesOf(s, found.id)).toEqual([]);
    expect(await s.account.actorAsSystem()).toBeUndefined();
  });

  it('takes no arguments and shows no password', async () => {
    const s = await srp.start();
    expect(await s.command('srp-account', ['--password', 'x'])).toMatchObject({ code: 2, out: [] });
    const { out } = await s.command('srp-account');
    expect(out.join('\n')).not.toMatch(/password: |[A-Za-z0-9_-]{43}/);
  });

  it('has no actor before the account exists', async () => {
    const s = await srp.start();
    expect(await s.account.actorAsSystem()).toBeUndefined();
  });
});
