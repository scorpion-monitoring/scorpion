// The dry run (docs/osiris-publications-plan.md §8 item 4, §5 "One service in one run" steps 1 to 3): reads the services with an
// identifier of the scheme the settings name (through registry.services, never denbi.srp), the infrastructures OSIRIS lists, and
// for each service found its activities and the details of the publications the cache does not hold yet (`read.ts`, shared with
// the import). It stores a run of mode `dry` with its problems, emits `osiris.run.finished` and prints the counts. It writes no
// publication and no service: its only writes are this module's own tables (the activity cache, which is not a write to any
// service, and the run).
//
// Without the key or the address it does nothing: no request, no run row. A failure to read the infrastructure list stores the
// run with its reason; a failure of one service's list skips that service and the run goes on.
import type { OsirisClient, OsirisFailure } from '@scorpion/integrations';
import { ids, type ModuleContext } from '@scorpion/kernel';
import type { ServicesPublic } from '@scorpion/registry-services/public';
import type { OsirisSettings } from '../settings-schema.ts';
import type { ProblemLine } from './kinds.ts';
import { countsOf, readOsiris, zeroSummary, type DryRunSummary } from './read.ts';
import { storeRun } from './run-store.ts';

export type { DryRunSummary } from './read.ts';

export interface ClientConfig {
  baseUrl: string;
  apiKey: string;
}

/** What a run needs to read OSIRIS; the import adds what it needs to write. */
export interface DryRunDeps {
  settings: () => Promise<OsirisSettings>;
  /** The Portfolio key from the secrets store (a trusted read), or `undefined` when none is stored. */
  apiKey: () => Promise<string | undefined>;
  client: (config: ClientConfig) => OsirisClient;
  services: Pick<ServicesPublic, 'listIdentifiersAsSystem'>;
  clock?: () => Date;
}

export type DryRunReport =
  | { status: 'no-key' }
  | { status: 'no-base-url' }
  | { status: 'failed'; runId: string; reason: OsirisFailure }
  | { status: 'ok'; runId: string; summary: DryRunSummary; problems: ProblemLine[] };

export interface DryRunService {
  /**
   * Reads OSIRIS and stores a run of mode `dry` with its problems; writes no publication. **A trusted method**: it checks no
   * permission and no route calls it. Its one caller is the command `osiris-dry-run` (an operator with a shell).
   */
  dryRunAsSystem(): Promise<DryRunReport>;
}

/**
 * The start of every run: the settings, then the address and the key. Without either it answers which one is missing and
 * opens no client: the caller makes no request and stores no run.
 */
export async function openClient(
  deps: Pick<DryRunDeps, 'settings' | 'apiKey' | 'client'>,
): Promise<
  | { status: 'no-base-url' | 'no-key' }
  | { status: 'ready'; settings: OsirisSettings; client: OsirisClient }
> {
  const settings = await deps.settings();
  if (settings.baseUrl === '') return { status: 'no-base-url' };
  const apiKey = await deps.apiKey();
  if (apiKey === undefined || apiKey.trim() === '') return { status: 'no-key' };
  return {
    status: 'ready',
    settings,
    client: deps.client({ baseUrl: settings.baseUrl, apiKey }),
  };
}

export function createDryRunService(
  ctx: Pick<ModuleContext, 'db' | 'events'>,
  deps: DryRunDeps,
): DryRunService {
  const clock = deps.clock ?? (() => new Date());

  return {
    async dryRunAsSystem() {
      const opened = await openClient(deps);
      if (opened.status !== 'ready') return { status: opened.status };
      const { settings, client } = opened;
      const runId = ids.uuidv7();
      const startedAt = clock();
      const summary = zeroSummary(settings.identifierScheme);
      const problems: ProblemLine[] = [];
      const store = (error: string | null) =>
        storeRun(ctx, {
          runId,
          mode: 'dry',
          startedAt,
          finishedAt: clock(),
          retentionDays: settings.runRetentionDays,
          error,
          counts: countsOf(summary),
          problems,
          summary,
        });

      const holders = await deps.services.listIdentifiersAsSystem(settings.identifierScheme);
      const read = await readOsiris(ctx, {
        settings,
        client,
        holders,
        startedAt,
        clock,
        summary,
        problems,
      });
      if (read.status === 'failed') {
        await store(read.reason);
        return { status: 'failed', runId, reason: read.reason };
      }
      await store(null);
      return { status: 'ok', runId, summary, problems };
    },
  };
}
