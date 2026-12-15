// The settings of denbi.srp (docs/srp-sync-plan.md §4). Nothing secret lives here: the SRP's admin key is the secret
// `denbi.srp.api-key` of the secrets store (`pnpm scorpion set-secret denbi.srp.api-key`), never a setting.
//
// The mappings are lists of pairs, not JSON objects: the settings form draws a list of objects (one row per pair, editable)
// but keeps a record as it is and never edits it. Each list refuses a key named twice. No institute, category, centre or
// status is hard-coded: the defaults of `statusActions` are the SRP's statuses of 2026-12-08 (spec §3), and an operator
// changes them here.
import { z } from '@scorpion/contracts';
import { SRP_AUTH_SCHEMES, srpBaseUrlProblem } from '@scorpion/integrations';

/** What the sync does with a record in a status (spec §3). */
export const STATUS_ACTIONS = ['update', 'hold', 'report', 'terminate'] as const;
export type StatusAction = (typeof STATUS_ACTIONS)[number];

export const DEFAULT_STATUS_ACTIONS: { status: string; action: StatusAction }[] = [
  { status: 'approved', action: 'update' },
  { status: 'submitted', action: 'hold' },
  { status: 'under_review', action: 'hold' },
  { status: 'draft', action: 'hold' },
  { status: 'rejected', action: 'report' },
  { status: 'deprecated', action: 'terminate' },
];

/** A list of pairs whose `key` is unique (compared without case for texts). */
const uniqueBy = <T extends z.ZodType<Record<string, unknown>>>(
  item: T,
  key: string,
  max: number,
) =>
  z
    .array(item)
    .max(max)
    .superRefine((rows, issue) => {
      const seen = new Set<string>();
      rows.forEach((row, index) => {
        const value = String(row[key]).toLowerCase();
        if (seen.has(value))
          issue.addIssue({
            code: 'custom',
            path: [index, key],
            message: 'is named twice in this list',
          });
        seen.add(value);
      });
    });

const statusActionRow = z.strictObject({
  status: z.string().trim().min(1).max(64).meta({ title: 'SRP status' }),
  action: z.enum(STATUS_ACTIONS).meta({
    title: 'Action',
    description:
      'update: write the service (create it when it is not linked and new services are on); hold: keep it as it is; report: keep it and list it in the report; terminate: set its stage to terminated (nothing is deleted).',
  }),
});

const categoryRow = z.strictObject({
  categoryId: z.number().int().nonnegative().meta({ title: 'SRP category id' }),
  kpiSet: z.string().trim().min(1).max(64).meta({ title: 'KPI set (slug)' }),
});

const instituteRow = z.strictObject({
  label: z.string().trim().min(1).max(500).meta({ title: 'Host institute (as the SRP writes it)' }),
  organisationId: z.uuid().meta({ title: 'Provider (organisation id)' }),
});

const serviceCenterRow = z.strictObject({
  serviceCenterId: z.string().trim().min(1).max(64).meta({ title: 'SRP service center id' }),
  organisationId: z.uuid().meta({ title: 'Consortium (organisation id)' }),
});

export const settingsSchema = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .max(500)
    .superRefine((value, issue) => {
      const problem = srpBaseUrlProblem(value);
      if (problem) issue.addIssue({ code: 'custom', message: `The address ${problem}.` });
    })
    .default('https://service-registry.bi.denbi.de')
    .meta({
      title: 'SRP address',
      description: 'The address of the Service Registration Platform, https only.',
      group: 'SRP',
      order: 1,
    }),
  authScheme: z.enum(SRP_AUTH_SCHEMES).default('AdminKey').meta({
    title: 'Key scheme',
    description:
      'How the admin key is sent: "Authorization: AdminKey <key>" or "Authorization: ApiKey <key>". The SRP documents both; use the one its administrators confirm.',
    group: 'SRP',
    order: 2,
  }),
  autoCreate: z.boolean().default(false).meta({
    title: 'Create new services',
    description:
      'On: an approved SRP record without a link creates a service. Keep it off until every existing service is matched, or the first run creates a duplicate of every service whose name differs.',
    group: 'SRP',
    order: 3,
  }),
  statusActions: uniqueBy(statusActionRow, 'status', 50)
    .default(() => DEFAULT_STATUS_ACTIONS.map((row) => ({ ...row })))
    .meta({
      title: 'Status actions',
      description:
        'What the sync does with a record in each SRP status. A status that is not listed is never written and is reported.',
      group: 'Mappings',
      order: 1,
    }),
  categorySets: uniqueBy(categoryRow, 'categoryId', 200).default([]).meta({
    title: 'Categories and KPI sets',
    description:
      'Which KPI set each SRP category gives a service. A service gets the set of every mapped category of its record: one is its main set, the others are additional sets. Leave out a category that gives no KPI set (Toolbox).',
    group: 'Mappings',
    order: 2,
  }),
  institutes: uniqueBy(instituteRow, 'label', 500).default([]).meta({
    title: 'Host institutes and providers',
    description:
      'Which provider each host institute label of the SRP stands for. Several labels may name one provider. A label that is not listed is never guessed: the service is not created, or keeps its provider.',
    group: 'Mappings',
    order: 3,
  }),
  serviceCenters: uniqueBy(serviceCenterRow, 'serviceCenterId', 100).default([]).meta({
    title: 'Service centers and consortia',
    description:
      'Which consortium each SRP service center stands for. An unknown center does not block: the service is written without that consortium.',
    group: 'Mappings',
    order: 4,
  }),
  contactType: z.string().trim().max(64).default('').meta({
    title: 'Contact type',
    description:
      'The contact type written next to the contact address of every synced service. Empty: none.',
    group: 'New services',
    order: 1,
  }),
  newServiceStage: z.string().trim().max(64).default('').meta({
    title: 'Stage of a new service',
    description: 'The stage (a key of the stage vocabulary) a created service gets.',
    group: 'New services',
    order: 2,
  }),
  newServicePublic: z.boolean().default(false).meta({
    title: 'Publish new services',
    description: 'On: a created service is made public. Off: it starts private.',
    group: 'New services',
    order: 3,
  }),
  terminatedStage: z.string().trim().min(1).max(64).default('TERM').meta({
    title: 'Stage of a terminated service',
    description:
      'The stage (a key of the stage vocabulary) a linked service gets when its SRP status says terminate. Nothing is deleted.',
    group: 'Mappings',
    order: 5,
  }),
  runRetentionDays: z.number().int().min(1).max(3650).default(90).meta({
    title: 'Keep run reports (days)',
    description: 'Runs and their problem lines older than this are deleted at the next run.',
    group: 'Reports',
    order: 1,
  }),
});

export type SrpSettings = z.output<typeof settingsSchema>;
