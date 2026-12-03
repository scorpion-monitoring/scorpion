// Creating accounts from OIDC logins and linking identities: provisioning, what a first sign-in does
// when an account holds the address, linking from the profile, and the rollback of the writes.
import { ANONYMOUS, Conflict, Forbidden, Unauthorized } from '@scorpion/contracts';
import { makeAuthMethod, makeRoleAssignment, makeUser } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { makeMember } from '../test/harness.ts';
import { failOutbox, tokenFrom } from '../test/mail.ts';
import { hashMailToken } from './mail-tokens.ts';
import { ProviderUnavailable } from './oidc-errors.ts';
import {
  count,
  flow,
  fresh,
  idp,
  rows,
  sessionActorFor,
  settingsWith,
  start,
} from '../test/oidc.ts';

describe('the first login (provisioning)', () => {
  it('creates a pending user and its identity, emits registered@1, and starts no session [ASVS-7.6.2]', async () => {
    const { kernel, identity: id } = await start();
    const input = await flow(
      id,
      fresh({ preferredUsername: 'Maria Curie', email: 'maria@example.org' }),
    );
    await expect(id.oidc.complete(input)).rejects.toBeInstanceOf(Forbidden);

    const [user] = await rows(kernel, 'select * from identity_user');
    expect(user).toMatchObject({
      username: 'maria-curie',
      email: 'maria@example.org',
      status: 'pending',
    });
    expect(user!.email_verified_at).toBeInstanceOf(Date);
    // Nothing marks this account as an administrator, and nothing can: the column is written by bootstrap only.
    expect(Object.values(user!).filter((value) => value === true)).toEqual([]);
    expect(
      await rows(kernel, 'select provider, subject, password_hash from identity_auth_method'),
    ).toEqual([{ provider: 'stub', subject: expect.any(String) as unknown, password_hash: null }]);
    expect(await count(kernel, 'identity_session')).toBe(0);
    expect(await rows(kernel, 'select name, payload from kernel_outbox')).toEqual([
      {
        name: 'identity.user.registered@1',
        payload: { userId: user!.id, username: 'maria-curie', status: 'pending' },
      },
    ]);
  });

  it('starts a session when the approval policy activates the account', async () => {
    const seen: unknown[] = [];
    const policy = {
      id: 'test.auto',
      version: '1.0.0',
      contributes: {
        'auth.approvalPolicy': [
          {
            id: 'auto',
            decide: (registration: unknown) => {
              seen.push(registration);
              return { status: 'active' };
            },
          },
        ],
      },
    };
    const { kernel, identity: id } = await start({
      settings: settingsWith({ approvalPolicy: 'auto' }),
      extraModule: { id: 'test.auto', manifest: policy },
    });
    const done = await id.oidc.complete(
      await flow(id, fresh({ preferredUsername: 'quick', email: 'q@example.org' })),
    );
    expect(done).toMatchObject({
      kind: 'login',
      sessionId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as string,
    });
    expect(seen).toEqual([
      { username: 'quick', email: 'q@example.org', emailVerified: true, provider: 'stub' },
    ]);
    expect(await count(kernel, 'identity_session')).toBe(1);
    // The account holds the default role from the start: the role is given by the system, in the
    // transaction that created the account.
    expect(await rows(kernel, 'select name, payload from kernel_outbox order by id')).toEqual([
      {
        name: 'authz.role.assigned@1',
        payload: expect.objectContaining({ roleKey: 'user', actorId: null }) as unknown,
      },
      {
        name: 'identity.user.registered@1',
        payload: expect.objectContaining({ username: 'quick', status: 'active' }) as unknown,
      },
      // The sign-in itself, in the transaction that made the session (M12a sprint 5); no provider token, subject or session id.
      {
        name: 'identity.session.created@1',
        payload: {
          userId: expect.any(String) as string,
          username: 'quick',
          method: 'oidc',
          ip: null,
        },
      },
    ]);
    expect(
      await rows(
        kernel,
        `select r.key from authz_role_assignment a join authz_role r on r.id = a.role_id`,
      ),
    ).toEqual([{ key: 'user' }]);
  });

  it('puts the client address the pipeline resolved on the sign-in event, and nothing of the provider [ASVS-6.3.1]', async () => {
    const policy = {
      id: 'test.auto',
      version: '1.0.0',
      contributes: {
        'auth.approvalPolicy': [{ id: 'auto', decide: () => ({ status: 'active' }) }],
      },
    };
    const { kernel, identity: id } = await start({
      settings: settingsWith({ approvalPolicy: 'auto' }),
      extraModule: { id: 'test.auto', manifest: policy },
    });
    const input = await flow(id, fresh({ preferredUsername: 'wherefrom', email: 'w@example.org' }));
    await id.oidc.complete({ ...input, clientIp: '203.0.113.9' });
    const [event] = (
      await rows(
        kernel,
        "select payload from kernel_outbox where name = 'identity.session.created@1'",
      )
    ).map((row) => row.payload);
    expect(event).toEqual({
      userId: expect.any(String) as string,
      username: 'wherefrom',
      method: 'oidc',
      ip: '203.0.113.9',
    });
  });

  it('keeps an address the provider does not vouch for unverified, and mails a link to verify it', async () => {
    const { kernel, identity: id, mail } = await start();
    const values = [false, 'true', 1, undefined];
    for (const [i, emailVerified] of values.entries()) {
      const login = fresh({ email: `unvouched${i}@example.org`, emailVerified });
      await expect(id.oidc.complete(await flow(id, login))).rejects.toBeInstanceOf(Forbidden);
    }
    const users = await rows(
      kernel,
      'select email, email_verified_at from identity_user order by email',
    );
    expect(users).toEqual(
      values.map((_, i) => ({ email: `unvouched${i}@example.org`, email_verified_at: null })),
    );
    const verifications = await mail.of('identity.email-verification');
    expect(verifications.map((m) => m.to).sort()).toEqual(users.map((u) => u.email));

    // The person confirms the address with the link: from then on it is verified.
    await id.recovery.confirmEmail({ token: tokenFrom(verifications[0]) });
    const confirmed = await rows(
      kernel,
      'select email from identity_user where email_verified_at is not null',
    );
    expect(confirmed).toEqual([{ email: verifications[0]!.to }]);
  });

  it('gives a second person with the same preferred name a different, stable username', async () => {
    const { kernel, identity: id } = await start();
    await expect(
      id.oidc.complete(await flow(id, fresh({ preferredUsername: 'sam' }))),
    ).rejects.toBeInstanceOf(Forbidden);
    await expect(
      id.oidc.complete(await flow(id, fresh({ preferredUsername: 'sam' }))),
    ).rejects.toBeInstanceOf(Forbidden);
    const names = (
      await rows(kernel, 'select username from identity_user order by created_at')
    ).map((r) => r.username);
    expect(names[0]).toBe('sam');
    expect(names[1]).toMatch(/^sam-[0-9a-f]{4}$/);
  });

  it('is a 409 when the username cannot be made unique, never a 500', async () => {
    const { kernel, identity: id } = await start();
    const login = fresh({ preferredUsername: 'taken' });
    const { usernameCandidates } = await import('./username.ts');
    for (const name of usernameCandidates('taken', 'stub', login.subject!)) {
      await makeMember(kernel.pool, { username: name });
    }
    await expect(id.oidc.complete(await flow(id, login))).rejects.toBeInstanceOf(Conflict);
    expect(await count(kernel, 'identity_auth_method')).toBe(0);
  });

  it('never sets the bootstrap marker and does not end the first-run bootstrap while the account is pending', async () => {
    const { kernel, identity: id } = await start();
    await expect(id.oidc.complete(await flow(id, fresh()))).rejects.toBeInstanceOf(Forbidden);
    // The install still has no active user, so its first-run token (issued at start-up) stays good.
    expect(
      await rows(
        kernel,
        'select 1 from identity_first_run_token where redeemed_at is null and expires_at > now()',
      ),
    ).toHaveLength(1);
    expect(await count(kernel, 'identity_user')).toBe(1);
  });

  describe('the mail to the administrators', () => {
    async function withAdmin(options: Parameters<typeof start>[0] = {}) {
      const started = await start(options);
      const admin = await makeUser(started.kernel.pool, {
        username: 'root',
        email: 'root@example.org',
        status: 'active',
      });
      await makeRoleAssignment(started.kernel.pool, admin, 'admin');
      return started;
    }

    it('tells every administrator that a pending account waits for review, as a password registration does', async () => {
      const { identity: id, mail } = await withAdmin();
      const login = fresh({ preferredUsername: 'Maria Curie', email: 'maria@example.org' });
      await expect(id.oidc.complete(await flow(id, login))).rejects.toBeInstanceOf(Forbidden);
      const [request, ...more] = await mail.of('identity.registration-request');
      expect(more).toEqual([]);
      expect(request).toMatchObject({
        to: 'root@example.org',
        subject: 'Registration request from maria-curie',
      });
      expect(request!.text).toContain('maria-curie (maria@example.org)');
      expect(request!.text).toContain('/admin/users/pending');
    });

    it('leaves out the address when the provider sent none', async () => {
      const { identity: id, mail } = await withAdmin();
      const login = fresh({ preferredUsername: 'anon', email: undefined, emailVerified: false });
      await expect(id.oidc.complete(await flow(id, login))).rejects.toBeInstanceOf(Forbidden);
      const [request] = await mail.of('identity.registration-request');
      expect(request!.text).toContain('anon registered on');
      expect(request!.text).not.toContain('@example.org');
    });

    it('sends nothing when the approval policy activates the account at once', async () => {
      const policy = {
        id: 'test.auto',
        version: '1.0.0',
        contributes: {
          'auth.approvalPolicy': [{ id: 'auto', decide: () => ({ status: 'active' }) }],
        },
      };
      const { identity: id, mail } = await withAdmin({
        settings: settingsWith({ approvalPolicy: 'auto' }),
        extraModule: { id: 'test.auto', manifest: policy },
      });
      await id.oidc.complete(await flow(id, fresh()));
      expect(await mail.of('identity.registration-request')).toEqual([]);
    });

    it('sends nothing when the account cannot be written (rollback)', async () => {
      const { kernel, identity: id, mail } = await withAdmin();
      await failOutbox(kernel);
      await expect(id.oidc.complete(await flow(id, fresh()))).rejects.toThrow();
      expect(await mail.all()).toEqual([]);
    });
  });

  describe('a provider that sends few claims (ADR 0059)', () => {
    const mapped = (over: Record<string, unknown> = {}) =>
      settingsWith({
        oidcProviders: [
          {
            ...idp.provider(),
            usernameClaim: 'name',
            displayNameClaims: ['name', 'given_name family_name'],
            reviewClaims: ['voperson_id', 'schac_home_organization', 'missing'],
            ...over,
          },
        ],
      });
    const sparse = (over: Record<string, unknown> = {}) =>
      fresh({
        preferredUsername: undefined,
        emailVerified: undefined,
        claims: {
          name: 'Ada Lovelace',
          voperson_id: 'ab12cd@community.example.org',
          schac_home_organization: 'example.edu',
        },
        ...over,
      });

    it('makes the username and the display name from the mapped claims and keeps what approvers see', async () => {
      const { kernel, identity: id } = await start({ settings: mapped() });
      const login = sparse({ email: 'ada@example.org' });
      await expect(id.oidc.complete(await flow(id, login))).rejects.toBeInstanceOf(Forbidden);
      const [user] = await rows(
        kernel,
        'select username, display_name, email, email_verified_at, status from identity_user',
      );
      expect(user).toEqual({
        username: 'ada-lovelace',
        display_name: 'Ada Lovelace',
        email: 'ada@example.org',
        email_verified_at: null,
        status: 'pending',
      });
      const [method] = await rows(kernel, 'select review_claims from identity_auth_method');
      expect(method!.review_claims).toEqual({
        displayName: 'Ada Lovelace',
        email: 'ada@example.org',
        emailVerified: false,
        claims: [
          { name: 'voperson_id', value: 'ab12cd@community.example.org' },
          { name: 'schac_home_organization', value: 'example.edu' },
        ],
      });
    });

    it('behaves as before without a mapping: preferred_username, no display name', async () => {
      const { kernel, identity: id } = await start();
      await expect(
        id.oidc.complete(
          await flow(id, fresh({ preferredUsername: 'plain', claims: { name: 'X Y' } })),
        ),
      ).rejects.toBeInstanceOf(Forbidden);
      expect(await rows(kernel, 'select username, display_name from identity_user')).toEqual([
        { username: 'plain', display_name: null },
      ]);
    });

    it('creates the account without an address another account holds, and tells that holder without a token [ASVS-6.8.1]', async () => {
      const { kernel, identity: id, mail } = await start({ settings: mapped() });
      const holder = await makeUser(kernel.pool, {
        username: 'ada',
        email: 'held@example.org',
        status: 'active',
      });
      const outcome = await id.oidc
        .complete(await flow(id, sparse({ email: 'held@example.org' })))
        .catch((e: unknown) => e);
      // The same outcome as for an address nobody holds: the browser learns nothing about the holder.
      const free = await id.oidc
        .complete(await flow(id, sparse({ email: 'free@example.org' })))
        .catch((e: unknown) => e);
      expect(outcome).toBeInstanceOf(Forbidden);
      expect(free).toBeInstanceOf(Forbidden);
      expect((outcome as Forbidden).message).toBe((free as Forbidden).message);

      const created = await rows(
        kernel,
        `select u.email, m.review_claims from identity_user u
           join identity_auth_method m on m.user_id = u.id
          where u.id <> $1 order by u.created_at`,
        [holder.id],
      );
      expect(created[0]).toMatchObject({
        email: null,
        review_claims: expect.objectContaining({ email: 'held@example.org' }) as unknown,
      });
      // No link mail and no token for an address the provider did not vouch for.
      expect(await mail.of('identity.oidc-link')).toEqual([]);
      expect(
        await rows(kernel, `select 1 from identity_mail_token where purpose = 'oidc-link'`),
      ).toEqual([]);
      const [notice, ...more] = await mail.of('identity.oidc-address-in-use');
      expect(more).toEqual([]);
      expect(notice).toMatchObject({ to: 'held@example.org' });
      expect(notice!.text).toContain('Stub provider');
      expect(notice!.text).toContain('/profile');
      expect(notice!.text).not.toContain('#token=');
      expect(await mail.of('identity.email-verification')).toHaveLength(1); // the free address only
    });

    it('tells the approvers what the provider sent, with the address marked as not confirmed', async () => {
      const { kernel, identity: id, mail } = await start({ settings: mapped() });
      const admin = await makeUser(kernel.pool, {
        username: 'root',
        email: 'root@example.org',
        status: 'active',
      });
      await makeRoleAssignment(kernel.pool, admin, 'admin');
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'ada@example.org' }))),
      ).rejects.toBeInstanceOf(Forbidden);
      const [request] = await mail.of('identity.registration-request');
      expect(request!.text).toContain('ada-lovelace (ada@example.org, not confirmed) registered');
      expect(request!.text).toContain('They signed in with Stub provider, which sent:');
      expect(request!.text).toContain('Name: Ada Lovelace');
      expect(request!.text).toContain('voperson_id: ab12cd@community.example.org');
      expect(request!.text).toContain('schac_home_organization: example.edu');
    });

    it('keeps nothing for the approvers when the approval policy activates the account at once', async () => {
      const policy = {
        id: 'test.auto',
        version: '1.0.0',
        contributes: {
          'auth.approvalPolicy': [{ id: 'auto', decide: () => ({ status: 'active' }) }],
        },
      };
      const { kernel, identity: id } = await start({
        settings: settingsWith({
          approvalPolicy: 'auto',
          oidcProviders: [{ ...idp.provider(), reviewClaims: ['voperson_id'] }],
        }),
        extraModule: { id: 'test.auto', manifest: policy },
      });
      const done = await id.oidc.complete(await flow(id, sparse({ email: 'quick@example.org' })));
      expect(done).toMatchObject({ kind: 'login' });
      expect(await rows(kernel, 'select review_claims from identity_auth_method')).toEqual([
        { review_claims: null },
      ]);
    });

    describe('userinfo', () => {
      const withUserinfo = (over: Record<string, unknown> = {}) =>
        mapped({ userinfo: true, ...over });
      const onlyInUserinfo = (over: Record<string, unknown> = {}) =>
        fresh({
          preferredUsername: undefined,
          email: undefined,
          emailVerified: undefined,
          claims: {},
          userinfo: {
            name: 'Grace Hopper',
            email: 'grace@example.org',
            voperson_id: 'gh@community.example.org',
          },
          ...over,
        });

      it('fills what the id_token lacks from userinfo at a first sign-in', async () => {
        const { kernel, identity: id } = await start({ settings: withUserinfo() });
        await expect(id.oidc.complete(await flow(id, onlyInUserinfo()))).rejects.toBeInstanceOf(
          Forbidden,
        );
        const [user] = await rows(
          kernel,
          'select username, display_name, email, email_verified_at from identity_user',
        );
        expect(user).toEqual({
          username: 'grace-hopper',
          display_name: 'Grace Hopper',
          email: 'grace@example.org',
          email_verified_at: null,
        });
        expect(idp.requests.userinfo).toBeGreaterThan(0);
      });

      it('keeps the id_token value when both send a claim', async () => {
        const { kernel, identity: id } = await start({ settings: withUserinfo() });
        await expect(
          id.oidc.complete(await flow(id, onlyInUserinfo({ claims: { name: 'Token Name' } }))),
        ).rejects.toBeInstanceOf(Forbidden);
        expect(await rows(kernel, 'select display_name from identity_user')).toEqual([
          { display_name: 'Token Name' },
        ]);
      });

      it('refuses the sign-in when userinfo names another subject [ASVS-10.5.2]', async () => {
        const { kernel, identity: id } = await start({ settings: withUserinfo() });
        idp.faults = { userinfoSubject: 'somebody-else' };
        try {
          await expect(id.oidc.complete(await flow(id, onlyInUserinfo()))).rejects.toMatchObject({
            reason: 'userinfo-subject',
          });
        } finally {
          idp.faults = {};
        }
        expect(await count(kernel, 'identity_user')).toBe(0);
      });

      it.each([
        ['userinfo fails', () => (idp.fail.userinfo = true)],
        ['the answer is a signed JWT', () => (idp.faults = { userinfoAsJwt: true })],
        ['the provider names no userinfo endpoint', () => (idp.offerUserinfo = false)],
      ])('is a ProviderUnavailable when %s, and creates nothing', async (_name, fault) => {
        const { kernel, identity: id } = await start({ settings: withUserinfo() });
        fault();
        try {
          await expect(id.oidc.complete(await flow(id, onlyInUserinfo()))).rejects.toBeInstanceOf(
            ProviderUnavailable,
          );
        } finally {
          idp.fail.userinfo = false;
          idp.faults = {};
          idp.offerUserinfo = true;
        }
        expect(await count(kernel, 'identity_user')).toBe(0);
      });

      it('does not ask userinfo for an identity that is known, nor when the setting is off', async () => {
        const { kernel, identity: id } = await start({ settings: withUserinfo() });
        const user = await makeMember(kernel.pool);
        await makeAuthMethod(kernel.pool, user, { provider: 'stub', subject: 'known-sub' });
        const before = idp.requests.userinfo;
        await id.oidc.complete(await flow(id, fresh({ subject: 'known-sub' })));
        expect(idp.requests.userinfo).toBe(before);

        const off = await start({ settings: mapped() });
        await expect(
          off.identity.oidc.complete(await flow(off.identity, onlyInUserinfo())),
        ).rejects.toBeInstanceOf(Forbidden);
        expect(idp.requests.userinfo).toBe(before);
      });
    });

    it('reaches a provider whose discovery answers with a same-origin redirect', async () => {
      const { identity: id } = await start({ settings: mapped() });
      idp.redirectDiscovery = true;
      try {
        await expect(id.oidc.complete(await flow(id, sparse()))).rejects.toBeInstanceOf(Forbidden);
      } finally {
        idp.redirectDiscovery = false;
      }
    });

    it('does not tell a holder whose account is closed', async () => {
      const { kernel, identity: id, mail } = await start({ settings: mapped() });
      await makeUser(kernel.pool, {
        username: 'gone',
        email: 'gone@example.org',
        status: 'deactivated',
      });
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'gone@example.org' }))),
      ).rejects.toBeInstanceOf(Forbidden);
      expect(await mail.of('identity.oidc-address-in-use')).toEqual([]);
    });

    it('with trustEmail, takes the address as verified: no verification mail, and a held one starts the mail-confirmed link', async () => {
      const {
        kernel,
        identity: id,
        mail,
      } = await start({
        settings: mapped({ trustEmail: true }),
      });
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'trusted@example.org' }))),
      ).rejects.toBeInstanceOf(Forbidden);
      const [user] = await rows(kernel, 'select email, email_verified_at from identity_user');
      expect(user!.email).toBe('trusted@example.org');
      expect(user!.email_verified_at).toBeInstanceOf(Date);
      expect(await mail.of('identity.email-verification')).toEqual([]);

      await makeUser(kernel.pool, {
        username: 'holder',
        email: 'holder@example.org',
        status: 'active',
      });
      const done = await id.oidc.complete(await flow(id, sparse({ email: 'holder@example.org' })));
      expect(done).toEqual({ kind: 'check-mail' });
      expect(await mail.of('identity.oidc-link')).toHaveLength(1);
      expect(await mail.of('identity.oidc-address-in-use')).toEqual([]);
    });

    it('without trustEmail, an address that is held starts no link even when the provider is otherwise mapped', async () => {
      const { kernel, identity: id } = await start({ settings: mapped({ trustEmail: false }) });
      await makeUser(kernel.pool, {
        username: 'holder',
        email: 'holder@example.org',
        status: 'active',
      });
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'holder@example.org' }))),
      ).rejects.toBeInstanceOf(Forbidden);
    });

    it('rolls back the account, its review data, the verification token and the mails when the event cannot be written', async () => {
      const { kernel, identity: id, mail } = await start({ settings: mapped() });
      await makeUser(kernel.pool, {
        username: 'holder',
        email: 'held@example.org',
        status: 'active',
      });
      await failOutbox(kernel);
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'new@example.org' }))),
      ).rejects.toThrow();
      await expect(
        id.oidc.complete(await flow(id, sparse({ email: 'held@example.org' }))),
      ).rejects.toThrow();
      expect(await count(kernel, 'identity_user')).toBe(1); // the holder
      expect(await count(kernel, 'identity_auth_method')).toBe(0);
      expect(await count(kernel, 'identity_mail_token')).toBe(0);
      expect(await mail.all()).toEqual([]);
    });
  });

  describe('rollback', () => {
    it('leaves no user, no identity and no event when writing the identity fails', async () => {
      const { kernel, identity: id } = await start();
      await kernel.pool.query(`
        create function identity_test_fail() returns trigger language plpgsql as
          $$ begin raise exception 'disk on fire'; end $$;
        create trigger identity_test_fail before insert on identity_auth_method
          for each row execute function identity_test_fail();`);
      await expect(id.oidc.complete(await flow(id, fresh()))).rejects.toThrow();
      expect(await count(kernel, 'identity_user')).toBe(0);
      expect(await count(kernel, 'identity_auth_method')).toBe(0);
      expect(await count(kernel, 'kernel_outbox')).toBe(0);
      expect(await count(kernel, 'identity_session')).toBe(0);
    });

    it('leaves no user and no identity when the event cannot be written', async () => {
      const { kernel, identity: id } = await start();
      await kernel.pool.query(`
        create function identity_test_fail() returns trigger language plpgsql as
          $$ begin raise exception 'outbox on fire'; end $$;
        create trigger identity_test_fail before insert on kernel_outbox
          for each row execute function identity_test_fail();`);
      await expect(id.oidc.complete(await flow(id, fresh()))).rejects.toThrow();
      expect(await count(kernel, 'identity_user')).toBe(0);
      expect(await count(kernel, 'identity_auth_method')).toBe(0);
    });
  });
});

// A first sign-in whose verified address an account holds no longer links and no longer signs in
// (ADR 0026, ASVS 6.8.1): the account's own mailbox is asked instead. The confirmation is tested in
// oidc-link.test.ts.
describe('a first sign-in with an address that an account holds', () => {
  const holds = (
    kernel: Parameters<typeof count>[0],
    over: Parameters<typeof makeMember>[1] = {},
  ) => makeMember(kernel.pool, { email: 'ann@example.org', emailVerified: true, ...over });

  it('links nothing and signs nobody in, and mails a link to the account that holds the address [ASVS-6.8.1]', async () => {
    const { kernel, identity: id, mail } = await start();
    const user = await holds(kernel);
    const done = await id.oidc.complete(await flow(id, fresh({ email: 'ANN@example.org' })));

    expect(done).toEqual({ kind: 'check-mail' });
    expect(await count(kernel, 'identity_user')).toBe(1);
    expect(await count(kernel, 'identity_auth_method')).toBe(0);
    expect(await count(kernel, 'identity_session')).toBe(0);
    // One mail, to the address the account has (not the provider's spelling), carrying the link.
    const sent = await mail.of('identity.oidc-link');
    expect(sent.map((m) => m.to)).toEqual(['ann@example.org']);
    expect(sent[0]!.text).toContain('Stub provider');
    expect(sent[0]!.text).toMatch(/\/link-sign-in#token=sol_[A-Za-z0-9_-]{43}/);
    // The event says a link was asked for, and nothing was linked.
    expect(await rows(kernel, 'select name, payload from kernel_outbox')).toEqual([
      {
        name: 'identity.authMethod.linkRequested@1',
        payload: { userId: user.id, username: user.username, provider: 'stub' },
      },
    ]);
  });

  it('stores only a hash of the token, for the account, the provider and the subject, for 10 minutes', async () => {
    const { kernel, identity: id, mail } = await start();
    const user = await holds(kernel);
    const login = fresh({ email: 'ann@example.org', subject: 'attacker-sub' });
    await id.oidc.complete(await flow(id, login));

    const token = tokenFrom((await mail.of('identity.oidc-link'))[0]);
    const [row] = await rows(
      kernel,
      `select user_id, purpose, secret_hash, email, provider, subject,
              extract(epoch from expires_at - created_at)::int as seconds
         from identity_mail_token`,
    );
    expect(row).toMatchObject({
      user_id: user.id,
      purpose: 'oidc-link',
      email: null,
      provider: 'stub',
      subject: 'attacker-sub',
      seconds: 600,
    });
    expect(row!.secret_hash).toBe(hashMailToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('never takes over an account whose address nobody confirmed, and links nothing', async () => {
    const { kernel, identity: id } = await start();
    await holds(kernel, { emailVerified: false });
    const done = await id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org' })));
    expect(done).toEqual({ kind: 'check-mail' });
    expect(await count(kernel, 'identity_user')).toBe(1);
    expect(await count(kernel, 'identity_auth_method')).toBe(0);
    expect(await count(kernel, 'identity_session')).toBe(0);
  });

  it('gives the same answer whatever the matching account is, and mails only the ones that can use it [ASVS-6.8.1]', async () => {
    // [state of the account, whether a mail goes out]
    const cases: [string, Parameters<typeof makeMember>[1], boolean][] = [
      ['active and confirmed', {}, true],
      ['active, address not confirmed', { emailVerified: false }, true],
      ['pending', { status: 'pending' }, true],
      ['rejected', { status: 'rejected', deleted: true }, false],
      ['deleted', { deleted: true }, false],
    ];
    for (const [name, over, mailed] of cases) {
      const { kernel, identity: id, mail } = await start();
      await holds(kernel, over);
      const done = await id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org' })));
      expect(done, name).toEqual({ kind: 'check-mail' });
      expect(await mail.of('identity.oidc-link'), name).toHaveLength(mailed ? 1 : 0);
      expect(await count(kernel, 'identity_auth_method'), name).toBe(0);
      expect(await count(kernel, 'identity_session'), name).toBe(0);
    }
  });

  it('spends the mail budget of the address, and answers the same when it is spent', async () => {
    const { kernel, identity: id, mail } = await start();
    await holds(kernel);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const done = await id.oidc.complete(
        await flow(id, fresh({ email: 'ann@example.org', subject: `s-${attempt}` })),
      );
      expect(done).toEqual({ kind: 'check-mail' });
    }
    // 3 mails an hour for the address; the other two attempts looked the same and sent nothing.
    expect(await mail.of('identity.oidc-link')).toHaveLength(3);
    expect(await count(kernel, 'identity_auth_method')).toBe(0);
  });

  it('keeps one outstanding link per account: a new attempt replaces the older token', async () => {
    const { kernel, identity: id, mail } = await start();
    await holds(kernel);
    await id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org', subject: 'one' })));
    await id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org', subject: 'two' })));
    expect(await rows(kernel, 'select subject from identity_mail_token')).toEqual([
      { subject: 'two' },
    ]);
    expect(await mail.of('identity.oidc-link')).toHaveLength(2);
  });

  it('sends no mail for an address the provider did not vouch for, and links nothing', async () => {
    const { kernel, identity: id, mail } = await start();
    await holds(kernel);
    await expect(
      id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org', emailVerified: false }))),
    ).rejects.toBeInstanceOf(Forbidden); // a new, pending account without an address
    expect(await mail.of('identity.oidc-link')).toEqual([]);
    expect(await count(kernel, 'identity_user')).toBe(2);
    expect(await count(kernel, 'identity_auth_method')).toBe(1);
  });

  it('still creates a pending account for an address that no account holds', async () => {
    const { kernel, identity: id, mail } = await start();
    await holds(kernel);
    await expect(
      id.oidc.complete(await flow(id, fresh({ email: 'someone-else@example.org' }))),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(await count(kernel, 'identity_user')).toBe(2);
    expect(await mail.of('identity.oidc-link')).toEqual([]);
  });

  it('does not touch an identity that is known: it signs in as before', async () => {
    const { kernel, identity: id } = await start();
    const user = await holds(kernel);
    await makeAuthMethod(kernel.pool, user, { provider: 'stub', subject: 'known-sub' });
    const done = await id.oidc.complete(await flow(id, fresh({ subject: 'known-sub' })));
    expect(done).toMatchObject({ kind: 'login' });
  });

  describe('rollback', () => {
    it('stores no token and sends no mail when the event cannot be written', async () => {
      const { kernel, identity: id, mail } = await start();
      await holds(kernel);
      await failOutbox(kernel);
      await expect(
        id.oidc.complete(await flow(id, fresh({ email: 'ann@example.org' }))),
      ).rejects.toThrow();
      expect(await count(kernel, 'identity_mail_token')).toBe(0);
      expect(await mail.of('identity.oidc-link')).toEqual([]);
      expect(await count(kernel, 'identity_auth_method')).toBe(0);
    });
  });
});

describe('linking from the profile', () => {
  it('adds the identity to the signed-in user, emits linked@1, and starts no session', async () => {
    const { kernel, identity: id } = await start();
    const user = await makeMember(kernel.pool);
    const input = await flow(
      id,
      fresh({ subject: 'profile-sub', email: 'other@example.org' }),
      await sessionActorFor(id, user),
    );
    expect(await id.oidc.complete(input)).toEqual({ kind: 'linked' });
    expect(
      await rows(
        kernel,
        "select user_id, subject from identity_auth_method where provider = 'stub'",
      ),
    ).toEqual([{ user_id: user.id, subject: 'profile-sub' }]);
    // The caller's own session is the only one: linking starts none.
    expect(await count(kernel, 'identity_session')).toBe(1);
    expect(await rows(kernel, 'select name, payload from kernel_outbox')).toEqual([
      {
        name: 'identity.authMethod.linked@1',
        payload: { userId: user.id, username: user.username, provider: 'stub', via: 'profile' },
      },
    ]);
  });

  it('can then be used to sign in', async () => {
    const { kernel, identity: id } = await start();
    const user = await makeMember(kernel.pool);
    await id.oidc.complete(
      await flow(id, fresh({ subject: 'profile-sub' }), await sessionActorFor(id, user)),
    );
    const done = await id.oidc.complete(await flow(id, fresh({ subject: 'profile-sub' })));
    const resolved = await id.sessions.resolve((done as { sessionId: string }).sessionId);
    expect(resolved?.userId).toBe(user.id);
  });

  it('refuses an anonymous caller (401) and a token caller (403), and stores no state', async () => {
    const { kernel, identity: id } = await start();
    const user = await makeMember(kernel.pool);
    await expect(id.oidc.startLink(ANONYMOUS, 'stub')).rejects.toBeInstanceOf(Unauthorized);
    await expect(
      id.oidc.startLink(
        {
          kind: 'user',
          userId: user.id,
          username: user.username,
          roles: [],
          via: 'token',
          scopes: [],
        },
        'stub',
      ),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(await count(kernel, 'identity_login_state')).toBe(0);
  });

  it('is a 409 when the identity belongs to another user [ASVS-10.5.2]', async () => {
    const { kernel, identity: id } = await start();
    const owner = await makeMember(kernel.pool);
    await makeAuthMethod(kernel.pool, owner, { provider: 'stub', subject: 'shared-sub' });
    const thief = await makeMember(kernel.pool);
    await expect(
      id.oidc.complete(
        await flow(id, fresh({ subject: 'shared-sub' }), await sessionActorFor(id, thief)),
      ),
    ).rejects.toBeInstanceOf(Conflict);
    expect(
      await rows(kernel, "select user_id from identity_auth_method where provider = 'stub'"),
    ).toEqual([{ user_id: owner.id }]);
  });

  it('is a 409 when the user already has this provider', async () => {
    const { kernel, identity: id } = await start();
    const user = await makeMember(kernel.pool);
    await makeAuthMethod(kernel.pool, user, { provider: 'stub', subject: 'first' });
    await expect(
      id.oidc.complete(
        await flow(id, fresh({ subject: 'second' }), await sessionActorFor(id, user)),
      ),
    ).rejects.toBeInstanceOf(Conflict);
  });

  describe('taking the identity over from a duplicate account (ADR 0059)', () => {
    /** A duplicate a first sign-in created: its only way in is the identity at the stub provider. */
    async function duplicate(
      kernel: { pool: Parameters<typeof makeUser>[0] },
      over: Parameters<typeof makeUser>[1] = { status: 'pending' },
    ) {
      const dup = await makeUser(kernel.pool, { email: 'dup@example.org', ...over });
      await makeAuthMethod(kernel.pool, dup, {
        provider: 'stub',
        subject: 'dup-sub',
        reviewClaims: { emailVerified: false, claims: [] },
      });
      return dup;
    }

    it.each([
      ['pending', { status: 'pending' }],
      ['rejected', { status: 'rejected', deleted: true }],
    ] as const)(
      'moves the identity from a %s duplicate and withdraws it [ASVS-10.5.2]',
      async (_name, over) => {
        const { kernel, identity: id } = await start();
        const dup = await duplicate(kernel, over);
        const user = await makeMember(kernel.pool);
        const done = await id.oidc.complete(
          await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user)),
        );
        expect(done).toEqual({ kind: 'linked' });
        expect(
          await rows(
            kernel,
            "select user_id, review_claims from identity_auth_method where provider = 'stub'",
          ),
        ).toEqual([{ user_id: user.id, review_claims: null }]);
        const [withdrawn] = await rows(
          kernel,
          'select status, deleted_at from identity_user where id = $1',
          [dup.id],
        );
        expect(withdrawn!.status).toBe('rejected');
        expect(withdrawn!.deleted_at).toBeInstanceOf(Date);
        expect(await rows(kernel, 'select name, payload from kernel_outbox order by id')).toEqual([
          {
            name: 'identity.authMethod.linked@1',
            payload: { userId: user.id, username: user.username, provider: 'stub', via: 'profile' },
          },
          {
            name: 'identity.authMethod.moved@1',
            payload: {
              userId: user.id,
              username: user.username,
              provider: 'stub',
              fromUserId: dup.id,
              fromUsername: dup.username,
            },
          },
        ]);
      },
    );

    it.each([
      ['active', { status: 'active' }],
      ['deactivated', { status: 'deactivated' }],
      ['deleted while active', { status: 'active', deleted: true }],
    ] as const)('never takes it from an account that is %s [ASVS-10.5.2]', async (_name, over) => {
      const { kernel, identity: id } = await start();
      const dup = await duplicate(kernel, over);
      const user = await makeMember(kernel.pool);
      await expect(
        id.oidc.complete(
          await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user)),
        ),
      ).rejects.toBeInstanceOf(Conflict);
      expect(
        await rows(kernel, "select user_id from identity_auth_method where provider = 'stub'"),
      ).toEqual([{ user_id: dup.id }]);
      expect(await count(kernel, 'kernel_outbox')).toBe(0);
    });

    it.each([
      ['a password', { provider: 'local' }],
      ['another provider', { provider: 'other', subject: 'other-sub' }],
    ])('never takes it from a duplicate that also has %s', async (_name, method) => {
      const { kernel, identity: id } = await start();
      const dup = await duplicate(kernel);
      await makeAuthMethod(kernel.pool, dup, method);
      const user = await makeMember(kernel.pool);
      await expect(
        id.oidc.complete(
          await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user)),
        ),
      ).rejects.toBeInstanceOf(Conflict);
      const [kept] = await rows(kernel, 'select status from identity_user where id = $1', [dup.id]);
      expect(kept!.status).toBe('pending');
    });

    it('is a 409 when the signed-in account already has a sign-in at that provider', async () => {
      const { kernel, identity: id } = await start();
      const dup = await duplicate(kernel);
      const user = await makeMember(kernel.pool);
      await makeAuthMethod(kernel.pool, user, { provider: 'stub', subject: 'own-sub' });
      await expect(
        id.oidc.complete(
          await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user)),
        ),
      ).rejects.toBeInstanceOf(Conflict);
      const [kept] = await rows(kernel, 'select status from identity_user where id = $1', [dup.id]);
      expect(kept!.status).toBe('pending');
    });

    it('races an approval of the duplicate: exactly one of them wins', async () => {
      const { kernel, identity: id } = await start();
      const admin = await makeMember(kernel.pool);
      await makeRoleAssignment(kernel.pool, admin, 'admin');
      const dup = await duplicate(kernel);
      const user = await makeMember(kernel.pool);
      const input = await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user));
      const adminActor = await sessionActorFor(id, admin);
      const [link, approval] = await Promise.allSettled([
        id.oidc.complete(input),
        id.approval.approve(adminActor, dup.id),
      ]);
      expect([link.status, approval.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const [method] = await rows(
        kernel,
        "select user_id from identity_auth_method where provider = 'stub'",
      );
      const [after] = await rows(kernel, 'select status from identity_user where id = $1', [
        dup.id,
      ]);
      if (link.status === 'fulfilled') {
        expect(method!.user_id).toBe(user.id);
        expect(after!.status).toBe('rejected');
      } else {
        expect(method!.user_id).toBe(dup.id);
        expect(after!.status).toBe('active');
      }
    });

    it('rolls back: the identity stays with the duplicate when the event cannot be written', async () => {
      const { kernel, identity: id } = await start();
      const dup = await duplicate(kernel);
      const user = await makeMember(kernel.pool);
      const input = await flow(id, fresh({ subject: 'dup-sub' }), await sessionActorFor(id, user));
      await failOutbox(kernel);
      await expect(id.oidc.complete(input)).rejects.toThrow();
      expect(
        await rows(kernel, "select user_id from identity_auth_method where provider = 'stub'"),
      ).toEqual([{ user_id: dup.id }]);
      const [kept] = await rows(
        kernel,
        'select status, deleted_at from identity_user where id = $1',
        [dup.id],
      );
      expect(kept).toEqual({ status: 'pending', deleted_at: null });
    });

    it('lets a person who signed in first add the provider from their existing account, and sign in with it', async () => {
      const { kernel, identity: id } = await start();
      const user = await makeMember(kernel.pool);
      // The first sign-in at the provider creates a pending duplicate.
      await expect(
        id.oidc.complete(
          await flow(
            id,
            fresh({ subject: 'first-sub', email: 'mine@example.org', emailVerified: false }),
          ),
        ),
      ).rejects.toBeInstanceOf(Forbidden);
      expect(await count(kernel, 'identity_user')).toBe(2);
      // Its unverified address has a verification token waiting.
      expect(await count(kernel, 'identity_mail_token')).toBe(1);
      // Signed in to the existing account, they add the provider.
      expect(
        await id.oidc.complete(
          await flow(id, fresh({ subject: 'first-sub' }), await sessionActorFor(id, user)),
        ),
      ).toEqual({ kind: 'linked' });
      // The duplicate's open tokens went with it.
      expect(await count(kernel, 'identity_mail_token')).toBe(0);
      const done = await id.oidc.complete(await flow(id, fresh({ subject: 'first-sub' })));
      const resolved = await id.sessions.resolve((done as { sessionId: string }).sessionId);
      expect(resolved?.userId).toBe(user.id);
      // The duplicate left the pending list.
      expect(
        await rows(
          kernel,
          "select 1 from identity_user where status = 'pending' and deleted_at is null",
        ),
      ).toEqual([]);
    });
  });

  it('links nothing for a user who was deleted after starting', async () => {
    const { kernel, identity: id } = await start();
    const user = await makeMember(kernel.pool);
    const input = await flow(id, fresh(), await sessionActorFor(id, user));
    await kernel.pool.query('update identity_user set deleted_at = now() where id = $1', [user.id]);
    await expect(id.oidc.complete(input)).rejects.toBeInstanceOf(Unauthorized);
    expect(await count(kernel, 'identity_auth_method')).toBe(0);
  });
});
