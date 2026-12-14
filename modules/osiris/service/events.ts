// The event of osiris: one per run, dry or import, emitted through the outbox in the transaction that stores the run. Ids and
// counts only, never a name, a title, a DOI or a person. Nothing listens yet.
import { z } from '@scorpion/contracts';
import { RUN_MODES } from './kinds.ts';

export const RUN_FINISHED_EVENT = 'osiris.run.finished@1';

const count = z.number().int().nonnegative();

export const runFinishedSchema = z.strictObject({
  runId: z.uuid(),
  mode: z.enum(RUN_MODES),
  /** Why the run stopped before it read the services (the adapter's reason code, or the account's problem), else `null`. */
  failed: z.string().nullable(),
  services: count,
  found: count,
  skipped: count,
  publications: count,
  added: count,
  removed: count,
  held: count,
  idFallbacks: count,
  problems: count,
});
export type RunFinished = z.output<typeof runFinishedSchema>;
