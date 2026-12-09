// Spec §5, table-driven over the invented SRP fixtures: one record → the fields of a registry.services write, the provider,
// the consortia, the KPI set and the problems.
import { parseSubmissionsPage, type SrpSubmission } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import { describe, expect, it } from 'vitest';
import { mapRecord, type MappingContext } from './mapping.ts';

const records = SRP_FIXTURE_PAGES.flatMap((page) => parseSubmissionsPage(page)!.records);
const byName = (name: string): SrpSubmission => records.find((r) => r.service_name === name)!;

const PROVIDER = '11111111-1111-4111-8111-111111111111';
const OTHER_PROVIDER = '22222222-2222-4222-8222-222222222222';
const CONSORTIUM = '33333333-3333-4333-8333-333333333333';

const context: MappingContext = {
  institutes: new Map([
    ['University of Exampleton', PROVIDER],
    ['Institute of Imaginary Biology', OTHER_PROVIDER],
    // Several labels may name one provider.
    ['IIB', OTHER_PROVIDER],
  ]),
  serviceCenters: new Map([['c0000000-0000-4000-8000-000000000001', CONSORTIUM]]),
  categorySets: [
    { categoryId: 3, kpiSet: 'data' },
    { categoryId: 5, kpiSet: 'training' },
    { categoryId: 7, kpiSet: 'tools' },
  ],
  contactType: 'Helpdesk',
  licences: new Map([
    ['mit', 'MIT'],
    ['apache-2.0', 'Apache-2.0'],
    ['gpl-3.0-only', 'GPL-3.0-only'],
    ['bsd-3-clause', 'BSD-3-Clause'],
  ]),
};

describe('mapRecord', () => {
  it('maps every field of a complete record', () => {
    const mapped = mapRecord(byName('Fictional Sequence Aligner'), context);
    expect(mapped.fields).toEqual({
      name: 'Fictional Sequence Aligner',
      description:
        'Fictional Sequence Aligner\n\nAligns invented sequences against a made-up reference.\n\n- fast\n- see the manual',
      url: 'https://aligner.example.org',
      contactEmail: 'helpdesk@aligner.example.org',
      contactType: 'Helpdesk',
      sameAs: [
        'https://registry.example.org/tools/fictional-aligner',
        'https://code.example.org/fictional/aligner',
      ],
      license: 'MIT',
    });
    expect(mapped.markdown).toContain('**invented**');
    expect(mapped.provider).toBe(PROVIDER);
    expect(mapped.consortia).toEqual([CONSORTIUM]);
    // Categories 7 and 3, both mapped: the set of 3, and the indicators of 7's set as extras. No problem.
    expect(mapped.kpiSet).toBe('data');
    expect(mapped.extraSets).toEqual(['tools']);
    expect(mapped.problems).toEqual([]);
  });

  it('uses an alias label, the first of several licences and the one mapped category beside Toolbox', () => {
    const mapped = mapRecord(byName('Demo Genome Browser'), context);
    expect(mapped.provider).toBe(OTHER_PROVIDER);
    expect(mapped.fields.license).toBe('Apache-2.0');
    expect(mapped.kpiSet).toBe('training');
    expect(mapped.extraSets).toEqual([]);
    expect(mapped.fields.sameAs).toEqual(['https://catalogue.example.org/demo-genome-browser']);
    expect(mapped.problems).toEqual([
      { kind: 'several-licences', detail: 'Apache-2.0, GPL-3.0-only' },
      {
        kind: 'unknown-service-center',
        detail: 'c0000000-0000-4000-8000-000000000002 (IMC)',
      },
    ]);
  });

  it('reports a record whose only category is Toolbox', () => {
    const mapped = mapRecord(byName('Toolbox of Example Tools'), context);
    expect(mapped.kpiSet).toBeUndefined();
    expect(mapped.problems).toEqual([{ kind: 'no-mapped-category', detail: '12 Toolbox' }]);
  });

  it('never guesses an unknown host institute, and leaves out a website Scorpion refuses', () => {
    const mapped = mapRecord(byName('Unmapped Institute Tool'), context);
    expect(mapped.provider).toBeUndefined();
    expect(mapped.fields).not.toHaveProperty('url');
    expect(mapped.fields.license).toBe('BSD-3-Clause');
    expect(mapped.problems.map((p) => p.kind)).toEqual([
      'field-rejected',
      'unknown-host-institute',
      'unknown-service-center',
    ]);
    expect(mapped.problems[0]!.detail).toMatch(/^url: /);
    expect(mapped.problems[1]!.detail).toBe('"Example Unknown Institute"');
  });

  it('clears what the SRP leaves empty, and reports a missing institute and category', () => {
    const mapped = mapRecord(byName('Mock Metadata Hub'), { ...context, contactType: '' });
    expect(mapped.fields).toEqual({
      name: 'Mock Metadata Hub',
      description: null,
      url: null,
      contactEmail: null,
      contactType: null,
      sameAs: [],
      license: null,
    });
    expect(mapped.consortia).toEqual([]);
    expect(mapped.problems).toEqual([
      { kind: 'unknown-host-institute', detail: 'no host institute' },
      { kind: 'no-mapped-category', detail: 'no category' },
    ]);
  });

  it.each<[string, Partial<SrpSubmission>, string]>([
    ['a licence Scorpion does not know', { licenses: ['Not-A-Licence'] }, 'license'],
    ['a contact address that is not one', { public_contact_email: 'nobody' }, 'contactEmail'],
    ['a bad link', { github_url: 'javascript:alert(1)' }, 'sameAs (github_url)'],
    ['a description past the limit', { service_description: 'x'.repeat(5000) }, 'description'],
    ['a name with a control character', { service_name: 'Bad\u0007Name' }, 'name'],
  ])('leaves out %s and reports the field', (_label, change, field) => {
    const mapped = mapRecord({ ...byName('Fictional Sequence Aligner'), ...change }, context);
    const rejected = mapped.problems.filter((p) => p.kind === 'field-rejected');
    expect(rejected.map((p) => p.detail.split(': ')[0])).toEqual([field]);
    // The other fields are still mapped.
    expect(mapped.fields.url).toBe('https://aligner.example.org');
  });

  it('writes a link the SRP gives twice once', () => {
    const mapped = mapRecord(
      {
        ...byName('Fictional Sequence Aligner'),
        fairsharing_url: 'https://code.example.org/fictional/aligner',
      },
      context,
    );
    expect(mapped.fields.sameAs).toHaveLength(2);
  });
});
