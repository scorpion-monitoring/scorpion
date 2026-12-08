// The CLI commands of denbi.srp. Entry points like routes: they call the module's service and hold no logic of their own.
// Nothing here prints the SRP key: the service reads it from the secrets store and hands it only to the adapter.
import type { CommandDef } from '@scorpion/kernel';
import type { SrpService } from './dry-run.ts';
import { API_KEY_SECRET } from './permissions.ts';
import { formatDryRun } from './report.ts';

export function createDryRunCommand(service: () => SrpService): CommandDef {
  return {
    name: 'srp-dry-run',
    usage: 'srp-dry-run',
    description:
      'Read every record of the SRP, map and match it as the sync would, store the run and print its report. Writes no service.',
    async run(args, io) {
      if (args.length > 0) {
        io.err('Usage: scorpion srp-dry-run (it takes no arguments)');
        return 2;
      }
      const report = await service().dryRunAsSystem();
      if (report.status === 'no-key') {
        io.err(
          `No SRP key is stored. Store it first: scorpion set-secret ${API_KEY_SECRET} (the value is asked for).`,
        );
        return 2;
      }
      if (report.status === 'failed') {
        io.err(
          `The SRP could not be read: ${report.reason}. Run ${report.runId} is stored without records; nothing else was written.`,
        );
        return 1;
      }
      for (const line of formatDryRun(report)) io.out(line);
      return 0;
    },
  };
}
