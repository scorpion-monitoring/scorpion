// Approval: a pending account becomes active (approved) or is rejected, which soft-deletes it.
// Approving also gives the account its role, in the same transaction as the status change and the
// event: if the role cannot be given (unknown role, the approver may not assign roles), the account
// stays pending. The route checks the permission, and the service checks it again with
// `core.authz` and the approval resource, so nobody approves or rejects their own account, Admin
// included. The mail to the person is queued in the same transaction, before the event, so a
// rollback sends nothing (core.notifications, ADR 0019).
import type { AvatarHashOf } from './users.ts';
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { Conflict, NotFound, type Actor } from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { ModuleContext } from '@scorpion/kernel';
import { authMethod, LOCAL_PROVIDER, user } from '../db/schema.ts';
import { reviewData, type ReviewData } from '../validation.ts';
import type { User } from '../public.ts';
import type { IdentityMail } from './identity-mail.ts';
import type { MailLinks } from './mail-links.ts';
import { requireUser } from './require-user.ts';
import { DEFAULT_ROLE } from './roles.ts';
import type { SessionService } from './sessions.ts';
import type { IdentitySettings } from './settings.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PendingUser {
  id: string;
  username: string;
  email: string | null;
  createdAt: Date;
  /** The profile picture's SHA-256, or `null`. */
  avatarHash: string | null;
  /** What the provider sent at the sign-in that created the account (ADR 0059); `null` for a password registration. */
  signIn: PendingSignIn | null;
}

export interface PendingSignIn {
  provider: string;
  /** The provider's name on the sign-in button; its id when it is no longer configured. */
  providerName: string;
  displayName?: string;
  /** The address the provider sent, verified or not; the account itself may hold none (`addressInUse`). */
  email?: string;
  emailVerified: boolean;
  /** Another account holds the address the provider sent, so this account was created without it. */
  addressInUse: boolean;
  /** That account's username: only for a caller who may read accounts (`core.identity.user.read`). */
  addressHeldBy?: string;
  claims: ReviewData['claims'];
}

export interface ApprovalService {
  /** Lists accounts waiting for a decision, oldest first. */
  listPending(
    actor: Actor,
    page: { page: number; pageSize: number },
  ): Promise<{ users: PendingUser[]; total: number }>;
  /**
   * Pending → active, and gives the account `options.role` (default `user`) in the same transaction.
   * 404 for an unknown account or role, 409 when it is not pending, 403 for your own account or when
   * the caller may not assign roles (`core.authz.role.assign`).
   */
  approve(actor: Actor, userId: string, options?: { role?: string }): Promise<User['status']>;
  /** Pending → rejected, and soft-deleted. Same refusals as `approve`. */
  reject(actor: Actor, userId: string): Promise<User['status']>;
}

export function createApprovalService(
  ctx: ModuleContext,
  deps: {
    sessions: SessionService;
    authz: AuthzService;
    mail: IdentityMail;
    links: MailLinks;
    avatarHashOf?: AvatarHashOf;
    /** The names of the providers, for the pending list. */
    settings?: IdentitySettings;
  },
): ApprovalService {
  const { authz, mail, links } = deps;
  const avatarHashOf = deps.avatarHashOf ?? (() => Promise.resolve(null));

  async function decide(
    actor: Actor,
    userId: string,
    verb: 'approve' | 'reject',
    role: string = DEFAULT_ROLE,
  ): Promise<User['status']> {
    const { userId: deciderId } = requireUser(actor);
    // The account is the request: the built-in protection of core.authz refuses a decision on your
    // own request whatever roles you hold (403), before anything is looked up.
    await authz.require(actor, `core.identity.user.${verb}`, {
      type: 'user',
      id: userId,
      approval: true,
      requestedBy: userId,
    });
    if (!UUID.test(userId)) throw new NotFound('There is no such user.');

    const status = verb === 'approve' ? 'active' : 'rejected';
    await ctx.db.tx(async (tx) => {
      const changed = await tx
        .update(user)
        .set({
          status,
          // Rejecting soft-deletes: the row stays and the username stays reserved.
          deletedAt: verb === 'reject' ? sql`now()` : undefined,
          updatedAt: sql`now()`,
        })
        .where(and(eq(user.id, userId), eq(user.status, 'pending'), isNull(user.deletedAt)))
        .returning({ id: user.id, username: user.username, email: user.email });
      if (changed.length === 0) {
        const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId));
        if (!existing) throw new NotFound('There is no such user.');
        throw new Conflict('This account is not waiting for approval.');
      }
      // What the provider sent was for this decision only (ADR 0059).
      await tx.update(authMethod).set({ reviewClaims: null }).where(eq(authMethod.userId, userId));
      // The person hears in their own language when they chose one; an account with no address
      // (an OIDC provider that sent none) gets no mail.
      const recipient = changed[0]!.email ? { address: changed[0]!.email, userId } : undefined;
      const locale = recipient ? await mail.preferredLocale(userId) : undefined;
      if (verb === 'approve') {
        // Joins this transaction: a role that cannot be given undoes the approval.
        await authz.assignRole(actor, { userId, roleKey: role });
        if (recipient) {
          await mail.send(
            tx,
            'identity.approved',
            { username: changed[0]!.username, signInUrl: links.signIn() },
            recipient,
            locale,
          );
        }
        await ctx.events.emit('identity.user.approved@1', {
          userId,
          username: changed[0]!.username,
          approvedBy: deciderId,
          role,
        });
      } else {
        if (recipient) {
          await mail.send(
            tx,
            'identity.rejected',
            { username: changed[0]!.username },
            recipient,
            locale,
          );
        }
        await ctx.events.emit('identity.user.rejected@1', {
          userId,
          username: changed[0]!.username,
          rejectedBy: deciderId,
        });
      }
    });
    if (verb === 'reject') await deps.sessions.revokeAll(userId); // a pending account has none; belt and braces
    return status;
  }

  /** The review data of these accounts' provider sign-ins, by account id. */
  async function signInsOf(actor: Actor, userIds: string[]): Promise<Map<string, PendingSignIn>> {
    const result = new Map<string, PendingSignIn>();
    if (userIds.length === 0) return result;
    const methods = await ctx.db
      .select({
        userId: authMethod.userId,
        provider: authMethod.provider,
        review: authMethod.reviewClaims,
        accountEmail: user.email,
      })
      .from(authMethod)
      .innerJoin(user, eq(user.id, authMethod.userId))
      .where(
        and(
          inArray(authMethod.userId, userIds),
          ne(authMethod.provider, LOCAL_PROVIDER),
          isNotNull(authMethod.reviewClaims),
        ),
      )
      .orderBy(asc(authMethod.createdAt));
    if (methods.length === 0) return result;
    const names = new Map(
      ((await deps.settings?.get())?.oidcProviders ?? []).map((p) => [p.id, p.displayName]),
    );
    // Which account holds an address is a fact about another account: its name only for a reader of accounts.
    const mayReadUsers = await authz.can(actor, 'core.identity.user.read');
    for (const method of methods) {
      if (result.has(method.userId)) continue;
      const parsed = reviewData.safeParse(method.review);
      if (!parsed.success) continue;
      const review = parsed.data;
      const addressInUse = review.email !== undefined && method.accountEmail === null;
      let addressHeldBy: string | undefined;
      if (addressInUse && mayReadUsers) {
        const [holder] = await ctx.db
          .select({ username: user.username })
          .from(user)
          .where(
            and(sql`lower(${user.email}) = lower(${review.email})`, ne(user.id, method.userId)),
          )
          .orderBy(sql`${user.emailVerifiedAt} is null`, asc(user.id))
          .limit(1);
        addressHeldBy = holder?.username;
      }
      result.set(method.userId, {
        provider: method.provider,
        providerName: names.get(method.provider) ?? method.provider,
        ...(review.displayName === undefined ? {} : { displayName: review.displayName }),
        ...(review.email === undefined ? {} : { email: review.email }),
        emailVerified: review.emailVerified,
        addressInUse,
        ...(addressHeldBy === undefined ? {} : { addressHeldBy }),
        claims: review.claims,
      });
    }
    return result;
  }

  return {
    async listPending(actor, { page, pageSize }) {
      requireUser(actor);
      await authz.require(actor, 'core.identity.user.list-pending');
      const waiting = and(eq(user.status, 'pending'), isNull(user.deletedAt));
      const users = await ctx.db
        .select({
          id: user.id,
          username: user.username,
          email: user.email,
          createdAt: user.createdAt,
          avatarBlobId: user.avatarBlobId,
        })
        .from(user)
        .where(waiting)
        .orderBy(asc(user.createdAt), asc(user.id))
        .limit(pageSize)
        .offset(page * pageSize);
      const [total] = await ctx.db.select({ value: count() }).from(user).where(waiting);
      const signIns = await signInsOf(
        actor,
        users.map((row) => row.id),
      );
      return {
        users: await Promise.all(
          users.map(async ({ avatarBlobId, ...row }) => ({
            ...row,
            avatarHash: avatarBlobId ? await avatarHashOf(avatarBlobId) : null,
            signIn: signIns.get(row.id) ?? null,
          })),
        ),
        total: total?.value ?? 0,
      };
    },
    approve: (actor, userId, options) => decide(actor, userId, 'approve', options?.role),
    reject: (actor, userId) => decide(actor, userId, 'reject'),
  };
}
