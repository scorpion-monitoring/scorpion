// The CLI commands of osiris. Entry points like routes: they call the module's service and hold no logic of their own. Nothing
// here prints the OSIRIS key: the service reads it from the secrets store and hands it only to the adapter.
import type { CommandDef } from '@scorpion/kernel';
import type { AccountService } from './account.ts';
import type { DryRunService } from './dry-run.ts';
import { API_KEY_SECRET } from './permissions.ts';
import { formatDryRun } from './report.ts';

export function createDryRunCommand(service: () => DryRunService): CommandDef {
  return {
    name: 'osiris-dry-run',
    usage: 'osiris-dry-run',
    description:
      'Read the activities OSIRIS lists for every service with an identifier of the configured scheme, store the run and print its counts. Writes no publication.',
    async run(args, io) {
      if (args.length > 0) {
        io.err('Usage: scorpion osiris-dry-run (it takes no arguments)');
        return 2;
      }
      const report = await service().dryRunAsSystem();
      switch (report.status) {
        case 'no-base-url':
          io.err(
            'No OSIRIS address is set, so nothing was read. Set it in the settings of osiris (OSIRIS address).',
          );
          return 2;
        case 'no-key':
          io.err(
            `No OSIRIS key is stored, so nothing was read. Store it first: scorpion set-secret ${API_KEY_SECRET} (the value is asked for).`,
          );
          return 2;
        case 'failed':
          io.err(
            `OSIRIS could not be read: ${report.reason}. Run ${report.runId} is stored with that reason; nothing else was written.`,
          );
          return 1;
        case 'ok':
          for (const line of formatDryRun(report)) io.out(line);
          return 0;
      }
    },
  };
}

export function createAccountCommand(accounts: () => AccountService): CommandDef {
  return {
    name: 'osiris-account',
    usage: 'osiris-account',
    description:
      'Find or create the account the OSIRIS import writes as (osiris-sync, with the Admin role). Never gives a role to an account it finds.',
    async run(args, io) {
      if (args.length > 0) {
        io.err('Usage: scorpion osiris-account (it takes no arguments)');
        return 2;
      }
      const result = await accounts().ensureAccountAsSystem();
      switch (result.state) {
        case 'created':
          io.out(
            `Created the account "${result.username}" with the Admin role. Its password is random and shown nowhere: nobody signs in as it.`,
          );
          return 0;
        case 'found':
          io.out(`The account "${result.username}" exists, is active and holds Admin: ready.`);
          return 0;
        case 'found-without-admin':
          io.err(
            `The account "${result.username}" exists but does not hold Admin, so the import's writes would be refused. Nothing was changed: give it the role in the administration of users, or remove the account and run this again.`,
          );
          return 1;
        case 'found-inactive':
          io.err(
            `The account "${result.username}" exists but is deactivated or deleted, so it cannot write. Nothing was changed.`,
          );
          return 1;
      }
    },
  };
}
