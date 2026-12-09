// The account the sync writes as (plan §6 item 3, decision D2). Scorpion has no system actor: trusted code writes through the
// services as a named account, as the legacy migration does (ADR-0052 decision 5), so every write passes the same permission
// check as a request and the audit trail names the sync as its author.
//
// `srp-sync` is found by its username or created as `create-admin` makes the first administrator: active, with the Admin role,
// in one transaction, with a random password shown nowhere, so nobody signs in as it. A found account is used as it is and
// never given a role: an account of that name without Admin (made by somebody else) gains nothing, and the services refuse its
// first write. A module cannot contribute a narrower role yet (core.authz seeds three fixed roles); the maintainer chose
// Admin for now (D2, 2026-12-08), and the backlog holds the narrow role.
import { randomBytes } from 'node:crypto';
import type { UserActor } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { Db } from '@scorpion/kernel';

export const SYNC_USERNAME = 'srp-sync';
/** The Admin role of core.authz. */
export const ADMIN_ROLE = 'admin';

export type AccountState =
  /** Created now, with the Admin role. */
  | 'created'
  /** Found, active, holds Admin: ready. */
  | 'found'
  /** Found, active, without Admin: the services will refuse its writes. Nothing was changed. */
  | 'found-without-admin'
  /** Found, but deactivated or deleted: it cannot write. Nothing was changed. */
  | 'found-inactive';

export interface AccountResult {
  state: AccountState;
  username: string;
  userId: string;
}

export interface AccountService {
  /**
   * Finds or creates the sync's account. **A trusted method**: it checks no permission and no route calls it; its one caller is
   * the command `srp-account` (an operator with a shell).
   */
  ensureAccountAsSystem(): Promise<AccountResult>;
  /** The actor the sync writes as, or `undefined` when the account does not exist or cannot write. */
  actorAsSystem(): Promise<UserActor | undefined>;
  /** The account as it is, without creating it: `undefined` when there is none. **Trusted**; for the sync's start. */
  stateAsSystem(): Promise<AccountResult | undefined>;
}

export interface AccountDeps {
  db: Db;
  identity: Pick<IdentityService, 'users'>;
  authz: Pick<AuthzService, 'assignRoleAsSystem' | 'listHoldersAsSystem'>;
}

const actorOf = (user: { id: string; username: string }): UserActor => ({
  kind: 'user',
  userId: user.id,
  username: user.username,
  roles: [],
  via: 'session',
});

export function createAccountService(deps: AccountDeps): AccountService {
  const holdsAdmin = async (userId: string) =>
    (await deps.authz.listHoldersAsSystem(deps.db, ADMIN_ROLE)).includes(userId);

  async function find(): Promise<AccountResult | undefined> {
    const found = await deps.identity.users.findByUsername(SYNC_USERNAME);
    if (!found) return undefined;
    const base = { username: found.username, userId: found.id };
    if (found.status !== 'active' || found.deletedAt !== null)
      return { ...base, state: 'found-inactive' };
    return { ...base, state: (await holdsAdmin(found.id)) ? 'found' : 'found-without-admin' };
  }

  return {
    async ensureAccountAsSystem() {
      const found = await find();
      if (found) return found;
      const user = await deps.db.tx(async (tx) => {
        const created = await deps.identity.users.createUser({
          username: SYNC_USERNAME,
          status: 'active',
          auth: { provider: 'local', password: randomBytes(32).toString('base64url') },
        });
        await deps.authz.assignRoleAsSystem(tx, { userId: created.id, roleKey: ADMIN_ROLE });
        return created;
      });
      return { state: 'created', username: user.username, userId: user.id };
    },

    stateAsSystem: find,

    async actorAsSystem() {
      const found = await find();
      if (!found || found.state === 'found-inactive') return undefined;
      return actorOf({ id: found.userId, username: found.username });
    },
  };
}
