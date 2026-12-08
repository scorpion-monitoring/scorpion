// The event of denbi.srp: one per run, ids and counts only, never a name or a person. Nothing listens yet.
import { z } from '@scorpion/contracts';

export const RUN_FINISHED_EVENT = 'denbi.srp.run.finished@1';

export const runFinishedSchema = z.strictObject({
  runId: z.uuid(),
  mode: z.enum(['dry', 'sync']),
  /** The adapter's reason code when the SRP could not be read, else `null`. */
  failed: z.string().nullable(),
  seen: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  terminated: z.number().int().nonnegative(),
  problems: z.number().int().nonnegative(),
});
export type RunFinished = z.output<typeof runFinishedSchema>;
