// The field mapping of spec §5, pure: one SRP record → the fields of a `registry.services` create or update, the provider,
// the consortia, the KPI set and the sets that give its extras, with the problems found on the way. Every value goes through the same parsers the service
// form uses (registry.organisations' field rules, through its public.ts), so a value Scorpion would refuse is reported here
// and left out, not sent to the service layer to fail there.
//
// What it needs from the database (the organisations of the mappings, the licences Scorpion knows) is passed in, resolved by
// the caller, so this file has no I/O.
import type { SrpSubmission } from '@scorpion/integrations';
import {
  parseContactEmail,
  parseDescription,
  parseName,
  parseUrl,
} from '@scorpion/registry-organisations/public';
import { markdownToText } from '@scorpion/sanitize';
import { categorySets } from './category.ts';
import type { ProblemKind } from './problems.ts';

/** The `sameAs` sources of a record, in the order they are written. */
export const SAME_AS_FIELDS = [
  'biotools_url',
  'github_url',
  'fairsharing_url',
  'other_registry_url',
] as const;

export interface MappingContext {
  /** SRP host institute label (trimmed) → provider organisation id; only entries whose organisation is a provider. */
  institutes: ReadonlyMap<string, string>;
  /** SRP service center id → consortium organisation id; only entries whose organisation is a consortium. */
  serviceCenters: ReadonlyMap<string, string>;
  categorySets: readonly { categoryId: number; kpiSet: string }[];
  /** The contact type of the settings; empty: none. */
  contactType: string;
  /** Licence id in lower case → the SPDX id as Scorpion spells it, for every licence Scorpion knows. */
  licences: ReadonlyMap<string, string>;
}

/** The fields of a `registry.services` create or update (its form keys). A field left out is one Scorpion refused. */
export interface ServiceFields {
  name?: string;
  description?: string | null;
  url?: string | null;
  contactEmail?: string | null;
  contactType: string | null;
  sameAs: string[];
  license?: string | null;
}

export interface MappedRecord {
  fields: ServiceFields;
  /** The provider organisation, or `undefined` when the label is not mapped. */
  provider: string | undefined;
  consortia: string[];
  kpiSet: string | undefined;
  /** The KPI sets of the record's other mapped categories, whose indicators join the service as extras (spec §5.1). */
  extraSets: string[];
  /** The SRP's Markdown, kept for a later Markdown description (spec §9); `description` gets the plain text. */
  markdown: string | null;
  problems: { kind: ProblemKind; detail: string }[];
}

/** The first licence of a record, trimmed, or `undefined` without one. */
export const firstLicence = (record: Pick<SrpSubmission, 'licenses'>): string | undefined =>
  record.licenses.map((id) => id.trim()).find((id) => id !== '');

export function mapRecord(record: SrpSubmission, context: MappingContext): MappedRecord {
  const problems: MappedRecord['problems'] = [];
  const rejected = (field: string, message: string) =>
    problems.push({ kind: 'field-rejected', detail: `${field}: ${message}` });
  const fields: ServiceFields = {
    contactType: context.contactType === '' ? null : context.contactType,
    sameAs: [],
  };

  const name = parseName(record.service_name);
  if (name.ok) fields.name = name.value;
  else rejected('name', name.message);

  const markdown = record.service_description;
  const description = parseDescription(markdown === null ? '' : markdownToText(markdown));
  if (description.ok) fields.description = description.value;
  else rejected('description', description.message);

  if (record.website_url === null) fields.url = null;
  else {
    const url = parseUrl(record.website_url, 'The website');
    if (url.ok) fields.url = url.value;
    else rejected('url', url.message);
  }

  if (record.public_contact_email === null) fields.contactEmail = null;
  else {
    const email = parseContactEmail(record.public_contact_email);
    if (email.ok) fields.contactEmail = email.value;
    else rejected('contactEmail', email.message);
  }

  // Each link on its own, so one bad link leaves the others; duplicates once. Four sources, so never past the limit of 20.
  for (const source of SAME_AS_FIELDS) {
    const value = record[source];
    if (value === null) continue;
    const url = parseUrl(value, 'The link');
    if (!url.ok) rejected(`sameAs (${source})`, url.message);
    else if (!fields.sameAs.includes(url.value)) fields.sameAs.push(url.value);
  }

  const licence = firstLicence(record);
  if (licence === undefined) fields.license = null;
  else {
    const known = context.licences.get(licence.toLowerCase());
    if (known) fields.license = known;
    else rejected('license', 'This is not a licence id this instance knows (SPDX).');
  }
  const licences = new Set(record.licenses.map((id) => id.trim()).filter((id) => id !== ''));
  if (licences.size > 1)
    problems.push({ kind: 'several-licences', detail: [...licences].join(', ') });

  const label = record.host_institute;
  const provider = label === null ? undefined : context.institutes.get(label);
  if (provider === undefined)
    problems.push({
      kind: 'unknown-host-institute',
      detail: label === null ? 'no host institute' : `"${label}"`,
    });

  const consortia: string[] = [];
  const center = record.service_center;
  if (center !== null) {
    const consortium = context.serviceCenters.get(center.id);
    if (consortium) consortia.push(consortium);
    else
      problems.push({
        kind: 'unknown-service-center',
        detail: `${center.id}${center.short_name ? ` (${center.short_name})` : ''}`,
      });
  }

  const category = categorySets(record.service_categories, context.categorySets);
  if (category.kpiSet === undefined)
    problems.push({
      kind: 'no-mapped-category',
      detail:
        record.service_categories.length === 0
          ? 'no category'
          : record.service_categories.map((c) => `${c.id} ${c.name}`).join(', '),
    });

  return {
    fields,
    provider,
    consortia,
    kpiSet: category.kpiSet,
    extraSets: category.extraSets,
    markdown,
    problems,
  };
}
