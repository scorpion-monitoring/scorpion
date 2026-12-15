// The template of denbi.srp: both languages with the same keys, the escaping rules, a snapshot per language and case (a first
// main set, a new one, a confirmed one replaced, the same one with other additional sets), and nothing in the text that names a person or the product.
import type { TemplateBranding } from '@scorpion/core-notifications/public';
import { templateProblems } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { KPIS_CHANGED_TEMPLATE, TEMPLATES, kpisChanged } from './srp.ts';

const BRANDING: TemplateBranding = {
  productName: 'Test Product',
  instanceName: 'Test Instance',
  contactEmail: 'help@example.org',
  imprintUrl: 'https://example.org/imprint',
  logoUrl: 'https://example.org/api/internal/files/abc',
  baseUrl: 'https://example.org',
};
const URL = 'https://example.org/services/018f3b7e-1111-7000-8000-000000000001';
const CASES = {
  first: {
    previousSet: null,
    setChanged: true,
    additionalSets: [],
    mainProposed: true,
    confirmedReplaced: false,
  },
  set: {
    previousSet: 'Tools',
    setChanged: true,
    additionalSets: ['Training'],
    mainProposed: true,
    confirmedReplaced: false,
  },
  replaced: {
    previousSet: 'Tools',
    setChanged: true,
    additionalSets: ['Training'],
    mainProposed: true,
    confirmedReplaced: true,
  },
  additional: {
    previousSet: 'Data',
    setChanged: false,
    additionalSets: ['Tools', 'Training'],
    mainProposed: false,
    confirmedReplaced: false,
  },
};
const sample = (text: string, kind: keyof typeof CASES = 'set') => ({
  service: text,
  kpiSet: 'Data',
  ...CASES[kind],
  extras: 3,
  serviceUrl: URL,
});

describe(KPIS_CHANGED_TEMPLATE, () => {
  it('is the one template of the module', () => {
    expect(TEMPLATES.map((entry) => entry.key)).toEqual([KPIS_CHANGED_TEMPLATE]);
  });

  it('keeps to the rules of every template (both languages, escaping)', () => {
    expect(templateProblems(kpisChanged as never, (text) => sample(text), BRANDING)).toEqual([]);
  });

  it.each(
    (['en', 'de'] as const).flatMap((locale) =>
      (Object.keys(CASES) as (keyof typeof CASES)[]).map((kind) => [locale, kind] as const),
    ),
  )('renders in %s for %s (snapshot)', (locale, kind) => {
    expect(kpisChanged.render(sample('Galaxy', kind) as never, locale, BRANDING)).toMatchSnapshot();
  });

  it('names the service and the sets, and no person, address or product', () => {
    for (const locale of ['en', 'de'] as const) {
      for (const kind of Object.keys(CASES) as (keyof typeof CASES)[]) {
        const mail = kpisChanged.render(sample('Galaxy', kind), locale, BRANDING);
        const text = `${mail.subject}\n${mail.text}`.replaceAll('help@example.org', '');
        expect(text).toContain('Galaxy');
        expect(text).toContain('Data');
        expect(text).not.toMatch(/@/);
        expect(text).not.toMatch(/scorpion/i);
      }
    }
  });

  it('refuses data with a field it does not know, a negative count and a URL that is none', () => {
    const schema = (
      kpisChanged as unknown as { schema: { safeParse(v: unknown): { success: boolean } } }
    ).schema;
    expect(schema.safeParse(sample('X')).success).toBe(true);
    expect(schema.safeParse({ ...sample('X'), who: 'admin' }).success).toBe(false);
    expect(schema.safeParse({ ...sample('X'), extras: -1 }).success).toBe(false);
    expect(schema.safeParse({ ...sample('X'), serviceUrl: 'not a url' }).success).toBe(false);
  });
});
