// Adds an identity at a provider to an account: the one write that every way of linking uses, the
// profile (signed in, after a recent authentication), the confirmation of the mail (ADR 0026) and the
// claim of a migrated account (ADR 0053). The profile may also take an identity over from a
// duplicate account that a first sign-in created and nobody approved (ADR 0059).
import { and, eq, ne, sql } from 'drizzle-orm';
import { Conflict } from '@scorpion/contracts';
import { ids, type DbTx, type ModuleContext } from '@scorpion/kernel';
import { authMethod, mailToken, user } from '../db/schema.ts';

export type LinkedVia = 'email' | 'profile' | 'claim';

/**
 * Inserts the auth method and emits `identity.authMethod.linked@1`, in the caller's transaction. 409
 * when the identity belongs to an account already, or the account already has a sign-in at that
 * provider.
 */
export async function addIdentityIn(
  ctx: ModuleContext,
  tx: DbTx,
  account: { id: string; username: string },
  provider: string,
  subject: string,
  via: LinkedVia,
): Promise<void> {
  const [sameSubject] = await tx
    .select({ id: authMethod.id })
    .from(authMethod)
    .where(and(eq(authMethod.provider, provider), eq(authMethod.subject, subject)))
    .limit(1);
  const [sameProvider] = await tx
    .select({ id: authMethod.id })
    .from(authMethod)
    .where(and(eq(authMethod.userId, account.id), eq(authMethod.provider, provider)))
    .limit(1);
  if (sameSubject || sameProvider) {
    throw new Conflict('This sign-in is already linked to an account.');
  }
  await tx.insert(authMethod).values({ id: ids.uuidv7(), userId: account.id, provider, subject });
  await ctx.events.emit('identity.authMethod.linked@1', {
    userId: account.id,
    username: account.username,
    provider,
    via,
  });
}

/** The statuses of an account an identity may be taken from: never approved, so it holds nothing. */
const TAKEOVER_STATUSES: ReadonlySet<string> = new Set(['pending', 'rejected']);

/**
 * The link from the profile (ADR 0059): adds the identity to `account`, and when another account
 * holds it, moves it from there if that account is `pending` or `rejected` and has no other way to
 * sign in. That account is then withdrawn: soft-deleted and `rejected`, its review data and open
 * mail tokens gone. The caller has just signed in at the provider in `account`'s recently
 * authenticated session, so the identity is theirs; nothing is ever taken from an account that was
 * approved. 409 otherwise, as `addIdentityIn`. In the caller's transaction; the rows are locked, so
 * an approval of the other account at the same moment either wins or sees it withdrawn.
 */
export async function linkFromProfileIn(
  ctx: ModuleContext,
  tx: DbTx,
  account: { id: string; username: string },
  provider: string,
  subject: string,
): Promise<'linked' | 'moved'> {
  const [held] = await tx
    .select({ id: authMethod.id, userId: authMethod.userId })
    .from(authMethod)
    .where(and(eq(authMethod.provider, provider), eq(authMethod.subject, subject)))
    .for('update');
  if (!held || held.userId === account.id) {
    await addIdentityIn(ctx, tx, account, provider, subject, 'profile');
    return 'linked';
  }
  const refuse = () => new Conflict('This sign-in is already linked to an account.');
  const [holder] = await tx
    .select({ id: user.id, username: user.username, status: user.status })
    .from(user)
    .where(eq(user.id, held.userId))
    .for('update');
  if (!holder || !TAKEOVER_STATUSES.has(holder.status)) throw refuse();
  const [otherWay] = await tx
    .select({ id: authMethod.id })
    .from(authMethod)
    .where(and(eq(authMethod.userId, holder.id), ne(authMethod.id, held.id)))
    .limit(1);
  if (otherWay) throw refuse();
  const [sameProvider] = await tx
    .select({ id: authMethod.id })
    .from(authMethod)
    .where(and(eq(authMethod.userId, account.id), eq(authMethod.provider, provider)))
    .limit(1);
  if (sameProvider) throw refuse();

  await tx
    .update(authMethod)
    .set({ userId: account.id, reviewClaims: null, lastLoginAt: null })
    .where(eq(authMethod.id, held.id));
  await tx
    .update(user)
    .set({
      status: 'rejected',
      deletedAt: sql`coalesce(${user.deletedAt}, now())`,
      updatedAt: sql`now()`,
    })
    .where(eq(user.id, holder.id));
  await tx.delete(mailToken).where(eq(mailToken.userId, holder.id));
  await ctx.events.emit('identity.authMethod.linked@1', {
    userId: account.id,
    username: account.username,
    provider,
    via: 'profile',
  });
  await ctx.events.emit('identity.authMethod.moved@1', {
    userId: account.id,
    username: account.username,
    provider,
    fromUserId: holder.id,
    fromUsername: holder.username,
  });
  return 'moved';
}
