// The settings of osiris (docs/osiris-publications-plan.md §5). Nothing secret lives here: the Portfolio API key is the secret
// `osiris.api-key` of the secrets store (`pnpm scorpion set-secret osiris.api-key`), never a setting. The OSIRIS docs name no
// host, so the address starts empty: without it (or without the key) the module reads nothing.
//
// `holdShare` and `holdMinimum` (the circuit breaker of the import) come with the import in sprint 3.
import { z } from '@scorpion/contracts';
import { osirisBaseUrlProblem } from '@scorpion/integrations';

/** The form of a scheme id of registry.services' `service.identifierScheme` (ADR-0061). */
const SCHEME_ID = /^[a-z][a-z0-9-]{0,31}$/;

export const settingsSchema = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .max(500)
    .superRefine((value, issue) => {
      if (value === '') return;
      const problem = osirisBaseUrlProblem(value);
      if (problem) issue.addIssue({ code: 'custom', message: `The address ${problem}.` });
    })
    .default('')
    .meta({
      title: 'OSIRIS address',
      description:
        'The address of the OSIRIS instance, https only, with the path before /portfolio/ if there is one. Empty: nothing is read.',
      group: 'OSIRIS',
      order: 1,
    }),
  identifierScheme: z
    .string()
    .trim()
    .regex(SCHEME_ID, 'must be a scheme id such as denbi')
    .default('denbi')
    .meta({
      title: 'Identifier scheme',
      description:
        'The identifier of a service that is its OSIRIS infrastructure id: a scheme of the service identifiers (denbi: the SRP id).',
      group: 'OSIRIS',
      order: 2,
    }),
  refetchAfterDays: z.number().int().min(1).max(3650).default(30).meta({
    title: 'Read a publication again after (days)',
    description:
      'A publication read without a DOI, not found or failed is read again after this many days (OSIRIS may gain the DOI later). One read with a DOI is never read again.',
    group: 'OSIRIS',
    order: 3,
  }),
  runRetentionDays: z.number().int().min(1).max(3650).default(90).meta({
    title: 'Keep run reports (days)',
    description: 'Runs and their problem lines older than this are deleted at the next run.',
    group: 'Reports',
    order: 1,
  }),
});

export type OsirisSettings = z.output<typeof settingsSchema>;
