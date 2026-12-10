// The CLI commands of denbi.srp. Entry points like routes: they call the module's service and hold no logic of their own.
// Nothing here prints the SRP key: the service reads it from the secrets store and hands it only to the adapter.
import type { CommandDef } from '@scorpion/kernel';
import type { AccountService } from './account.ts';
import type { SrpService } from './dry-run.ts';
import { API_KEY_SECRET } from './permissions.ts';
import { formatDryRun, formatSync } from './report.ts';
import type { SyncService } from './sync.ts';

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

export function createAccountCommand(accounts: () => AccountService): CommandDef {
  return {
    name: 'srp-account',
    usage: 'srp-account',
    description:
      'Find or create the account the SRP sync writes as (srp-sync, with the Admin role). Never gives a role to an account it finds.',
    async run(args, io) {
      if (args.length > 0) {
        io.err('Usage: scorpion srp-account (it takes no arguments)');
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
            `The account "${result.username}" exists but does not hold Admin, so the sync's writes would be refused. Nothing was changed: give it the role in the administration of users, or remove the account and run this again.`,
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

export function createSyncCommand(service: () => SyncService): CommandDef {
  return {
    name: 'srp-sync',
    usage: 'srp-sync',
    description:
      'Run the SRP sync now (the job denbi.srp.sync does the same every day): write every changed SRP record to its service, store the run and print its report.',
    async run(args, io) {
      if (args.length > 0) {
        io.err('Usage: scorpion srp-sync (it takes no arguments)');
        return 2;
      }
      const report = await service().syncAsSystem();
      if (report.status === 'no-key') {
        io.err(
          `No SRP key is stored, so nothing was done. Store it first: scorpion set-secret ${API_KEY_SECRET} (the value is asked for).`,
        );
        return 2;
      }
      if (report.status === 'failed') {
        const hint = report.reason.startsWith('account')
          ? ' Check the account with: scorpion srp-account.'
          : report.reason === 'no-account'
            ? ' Create the account first: scorpion srp-account.'
            : '';
        io.err(
          `The sync stopped before it wrote anything: ${report.reason}. Run ${report.runId} is stored with that reason.${hint}`,
        );
        return 1;
      }
      for (const line of formatSync(report)) io.out(line);
      return 0;
    },
  };
}
