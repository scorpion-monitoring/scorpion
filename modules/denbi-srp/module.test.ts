// The manifest of denbi.srp: valid for the loader, and its settings' defaults and checks.
import { validateManifest } from '@scorpion/kernel';
import { describe, expect, it } from 'vitest';
import manifest, { settingsSchema } from './module.ts';
import { DEFAULT_STATUS_ACTIONS } from './settings-schema.ts';

describe('the manifest', () => {
  it('is valid, has the default table prefix, its three commands and the daily sync job', () => {
    const valid = validateManifest(manifest, 'denbi-srp');
    expect(valid.id).toBe('denbi.srp');
    expect(valid.tablePrefix).toBeUndefined();
    expect(valid.commands?.map((command) => command.name)).toEqual([
      'srp-dry-run',
      'srp-account',
      'srp-sync',
    ]);
    expect(
      valid.jobs?.map(({ name, schedule, retry, timeoutSeconds }) => ({
        name,
        schedule,
        retry,
        timeoutSeconds,
      })),
    ).toEqual([
      {
        name: 'denbi.srp.sync',
        schedule: '0 3 * * *',
        retry: { limit: 3, delaySeconds: 300, backoff: true },
        timeoutSeconds: 1800,
      },
    ]);
    expect(Object.keys(valid.permissions ?? {})).toEqual(['denbi.srp.admin']);
    expect(Object.keys(valid.events?.emits ?? {})).toEqual(['denbi.srp.run.finished@1']);
  });
});

describe('the settings', () => {
  it('start with new services off, the spec’s status actions and empty mappings', () => {
    expect(settingsSchema.parse({})).toEqual({
      baseUrl: 'https://service-registry.bi.denbi.de',
      authScheme: 'AdminKey',
      autoCreate: false,
      statusActions: DEFAULT_STATUS_ACTIONS,
      categorySets: [],
      institutes: [],
      serviceCenters: [],
      contactType: '',
      newServiceStage: '',
      newServicePublic: false,
      terminatedStage: 'TERM',
      runRetentionDays: 90,
    });
  });

  it.each([
    ['an http address', { baseUrl: 'http://srp.example.org' }, 'baseUrl'],
    ['an address with a query', { baseUrl: 'https://srp.example.org/?k=1' }, 'baseUrl'],
    ['an unknown key scheme', { authScheme: 'Bearer' }, 'authScheme'],
    [
      'a label named twice (without case)',
      {
        institutes: [
          { label: 'FZJ', organisationId: '11111111-1111-4111-8111-111111111111' },
          { label: 'fzj', organisationId: '22222222-2222-4222-8222-222222222222' },
        ],
      },
      'institutes.1.label',
    ],
    [
      'a category named twice',
      {
        categorySets: [
          { categoryId: 3, kpiSet: 'a' },
          { categoryId: 3, kpiSet: 'b' },
        ],
      },
      'categorySets.1.categoryId',
    ],
    [
      'an unknown action',
      { statusActions: [{ status: 'approved', action: 'delete' }] },
      'statusActions.0.action',
    ],
    [
      'an organisation id that is not a UUID',
      { institutes: [{ label: 'X', organisationId: 'x' }] },
      'institutes.0.organisationId',
    ],
    ['a retention of 0 days', { runRetentionDays: 0 }, 'runRetentionDays'],
  ])('refuses %s', (_label, value, path) => {
    const parsed = settingsSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((issue) => issue.path.join('.'))).toContain(path);
  });

  it('lets several labels name one provider', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(
      settingsSchema.safeParse({
        institutes: [
          { label: 'Forschungszentrum Example', organisationId: id },
          { label: 'FZE', organisationId: id },
        ],
      }).success,
    ).toBe(true);
  });
});
