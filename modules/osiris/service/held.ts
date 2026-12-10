// The removals the hold limit kept back (docs/osiris-publications-plan.md §9 item 4). An admin decides them per run and service:
// `releaseHeld` removes the publications through bibliometrics **as that admin**, so the audit names a person; `dismissHeld`
// keeps them and turns their import rows into `owned: false`, so the import never removes them.
//
// A held removal that is no longer what it was when the run held it is left alone (`stale`): its import row is gone, is no
// longer owned, points to another publication, or was seen by a later run (OSIRIS lists the activity again). Run ids are
// UUIDv7, so "later" is the order of the ids.
//
// Both check `osiris.admin` here, and sprint 4's routes check it again. Each decision is one transaction with its audit entry:
// bibliometrics' own `tx()` joins it as a savepoint, so a failure rolls every removal of the decision back.
import {
  Conflict,
  Invalid,
  NotFound,
  type Actor,
  type FieldProblem,
  type UserActor,
} from '@scorpion/contracts';
import type { AuthzService } from '@scorpion/core-authz/public';
import type { AuditActor, ModuleContext } from '@scorpion/kernel';
import { and, eq, isNull } from 'drizzle-orm';
import { heldRemoval, importRow } from '../db/schema.ts';
import type { PublicationWrites } from './import.ts';
import type { HeldDecision } from './kinds.ts';
import { PERMISSION_ADMIN } from './permissions.ts';

/** What a decision did. `gone`: a person had removed the publication already. `stale`: left alone (see above). */
export interface HeldOutcome {
  /** `releaseHeld`: publications removed. */
  removed: number;
  /** `dismissHeld`: publications kept, their import rows no longer owned. */
  kept: number;
  gone: number;
  stale: number;
}

export interface HeldService {
  /** Removes the publications a run held for a service, as the actor. Needs `osiris.admin`; 404 when none is held, 409 when decided. */
  releaseHeld(actor: Actor, runId: string, serviceId: string): Promise<HeldOutcome>;
  /** Keeps them, and the import never removes them. Needs `osiris.admin`; the same answers. */
  dismissHeld(actor: Actor, runId: string, serviceId: string): Promise<HeldOutcome>;
}

export interface HeldDeps {
  authz: Pick<AuthzService, 'require'>;
  publications: Pick<PublicationWrites, 'remove'>;
  clock?: () => Date;
}

/** The audit actions; subject the run (`osiris.run`), payload the service and the counts. */
export const AUDIT_RELEASED = 'osiris.held.released';
export const AUDIT_DISMISSED = 'osiris.held.dismissed';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auditActor(actor: UserActor): AuditActor {
  return actor.via === 'token'
    ? { kind: 'token', userId: actor.userId, tokenId: actor.tokenId ?? null }
    : { kind: 'user', userId: actor.userId };
}

export function createHeldService(
  ctx: Pick<ModuleContext, 'db' | 'audit'>,
  deps: HeldDeps,
): HeldService {
  const clock = deps.clock ?? (() => new Date());

  async function decide(
    actor: Actor,
    rawRunId: string,
    rawServiceId: string,
    decision: HeldDecision,
  ): Promise<HeldOutcome> {
    await deps.authz.require(actor, PERMISSION_ADMIN);
    const caller = actor as UserActor;
    const problems: FieldProblem[] = [];
    if (!UUID.test(rawRunId))
      problems.push({ in: 'path', path: 'runId', message: 'must be the id of a run' });
    if (!UUID.test(rawServiceId))
      problems.push({ in: 'path', path: 'serviceId', message: 'must be the id of a service' });
    if (problems.length > 0) throw new Invalid('The request is not valid.', problems);
    const runId = rawRunId.toLowerCase();
    const serviceId = rawServiceId.toLowerCase();

    return ctx.db.tx(async (tx) => {
      const held = await tx
        .select()
        .from(heldRemoval)
        .where(and(eq(heldRemoval.runId, runId), eq(heldRemoval.serviceId, serviceId)))
        .for('update');
      if (held.length === 0) throw new NotFound('This run held no removal of that service.');
      const open = held.filter((line) => line.decision === null);
      if (open.length === 0) throw new Conflict('These held removals were decided already.');

      const outcome: HeldOutcome = { removed: 0, kept: 0, gone: 0, stale: 0 };
      for (const line of open) {
        const at = and(
          eq(importRow.serviceId, serviceId),
          eq(importRow.activityId, line.activityId),
        );
        const [row] = await tx.select().from(importRow).where(at).for('update');
        if (
          !row ||
          !row.owned ||
          row.publicationId !== line.publicationId ||
          row.lastSeenRun > runId
        ) {
          outcome.stale += 1;
          continue;
        }
        if (decision === 'dismissed') {
          await tx.update(importRow).set({ owned: false }).where(at);
          outcome.kept += 1;
          continue;
        }
        try {
          await deps.publications.remove(caller, serviceId, line.publicationId);
          outcome.removed += 1;
        } catch (error) {
          if (!(error instanceof NotFound)) throw error;
          outcome.gone += 1;
        }
        await tx.delete(importRow).where(at);
      }
      await tx
        .update(heldRemoval)
        .set({ decision, decidedAt: clock(), decidedBy: caller.userId })
        .where(
          and(
            eq(heldRemoval.runId, runId),
            eq(heldRemoval.serviceId, serviceId),
            isNull(heldRemoval.decision),
          ),
        );
      await ctx.audit({
        action: decision === 'released' ? AUDIT_RELEASED : AUDIT_DISMISSED,
        outcome: 'ok',
        actor: auditActor(caller),
        subject: { type: 'osiris.run', id: runId },
        payload: { serviceId, ...outcome },
      });
      return outcome;
    });
  }

  return {
    releaseHeld: (actor, runId, serviceId) => decide(actor, runId, serviceId, 'released'),
    dismissHeld: (actor, runId, serviceId) => decide(actor, runId, serviceId, 'dismissed'),
  };
}
