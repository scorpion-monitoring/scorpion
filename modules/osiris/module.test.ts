// The manifest of osiris: valid for the loader, its tables prefixed and without a pg enum, and its settings' defaults and checks.
import { readdirSync, readFileSync } from 'node:fs';
import { validateManifest } from '@scorpion/kernel';
import { getTableName, isTable } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from './db/schema.ts';
import manifest, { settingsSchema } from './module.ts';

describe('the manifest', () => {
  it('is valid, has the default table prefix, its three commands, the permission osiris.admin, the event, its routes and its origin entry', () => {
    const valid = validateManifest(manifest, 'osiris');
    expect(valid.id).toBe('osiris');
    expect(valid.tablePrefix).toBeUndefined();
    expect(valid.commands?.map((command) => command.name)).toEqual([
      'osiris-dry-run',
      'osiris-import',
      'osiris-account',
    ]);
    expect(typeof valid.routes).toBe('function');
    expect(
      (valid.contributes?.['biblio.publicationOrigin'] as { id: string }[]).map(
        (entry) => entry.id,
      ),
    ).toEqual(['osiris']);
    expect(Object.keys(valid.permissions ?? {})).toEqual(['osiris.admin']);
    expect(Object.keys(valid.events?.emits ?? {})).toEqual(['osiris.run.finished@1']);
    // Admin only: no role is given the permission.
    expect(valid.contributes?.['authz.defaultRole']).toBeUndefined();
  });

  it('schedules the import weekly, Mondays 02:00 UTC, with three retries with backoff and a 60-minute timeout', () => {
    const valid = validateManifest(manifest, 'osiris');
    expect(
      valid.jobs?.map(({ name, schedule, retry, timeoutSeconds }) => ({
        name,
        schedule,
        retry,
        timeoutSeconds,
      })),
    ).toEqual([
      {
        name: 'osiris.import',
        schedule: '0 2 * * 1',
        retry: { limit: 3, delaySeconds: 300, backoff: true },
        timeoutSeconds: 3600,
      },
    ]);
  });

  it('names its tables osiris_* and uses no pg enum', () => {
    const tables = Object.values(schema)
      .filter(isTable)
      .map((table) => getTableName(table))
      .sort();
    expect(tables).toEqual([
      'osiris_activity',
      'osiris_held_removal',
      'osiris_import',
      'osiris_problem',
      'osiris_run',
    ]);
    const dir = new URL('./migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.sql'))) {
      const sql = readFileSync(new URL(file, dir), 'utf8');
      expect(sql, file).not.toMatch(/create type/i);
      for (const name of sql.matchAll(/(?:create table|references) "(?:public"\.")?([a-z_]+)"/gi))
        expect(name[1], file).toMatch(/^osiris_/);
    }
  });
});

describe('the settings', () => {
  it('start without an address, with the scheme denbi, a refetch after 30 days, the hold limit 0.5 and 2, and 90 days of reports', () => {
    expect(settingsSchema.parse({})).toEqual({
      baseUrl: '',
      identifierScheme: 'denbi',
      refetchAfterDays: 30,
      holdShare: 0.5,
      holdMinimum: 2,
      runRetentionDays: 90,
    });
  });

  it('takes the bounds of the hold limit', () => {
    expect(settingsSchema.parse({ holdShare: 0, holdMinimum: 0 })).toMatchObject({
      holdShare: 0,
      holdMinimum: 0,
    });
    expect(settingsSchema.parse({ holdShare: 1, holdMinimum: 10000 })).toMatchObject({
      holdShare: 1,
      holdMinimum: 10000,
    });
  });

  it('puts the hold limit in the form group OSIRIS, after the refetch', () => {
    const json = settingsSchema.toJSONSchema() as {
      properties: Record<string, { group?: string; order?: number }>;
    };
    expect(json.properties.holdShare).toMatchObject({ group: 'OSIRIS', order: 4 });
    expect(json.properties.holdMinimum).toMatchObject({ group: 'OSIRIS', order: 5 });
  });

  it('takes an https address with a path prefix', () => {
    expect(settingsSchema.parse({ baseUrl: ' https://osiris.example.org/api ' }).baseUrl).toBe(
      'https://osiris.example.org/api',
    );
  });

  it.each([
    ['an http address', { baseUrl: 'http://osiris.example.org' }, 'baseUrl'],
    [
      'an address with the key in its query',
      { baseUrl: 'https://osiris.example.org/?apikey=1' },
      'baseUrl',
    ],
    ['a scheme id in upper case', { identifierScheme: 'Denbi' }, 'identifierScheme'],
    ['an empty scheme id', { identifierScheme: '' }, 'identifierScheme'],
    ['a refetch after 0 days', { refetchAfterDays: 0 }, 'refetchAfterDays'],
    ['a retention of 0 days', { runRetentionDays: 0 }, 'runRetentionDays'],
    ['a negative hold share', { holdShare: -0.1 }, 'holdShare'],
    ['a hold share above 1', { holdShare: 1.01 }, 'holdShare'],
    ['a negative hold minimum', { holdMinimum: -1 }, 'holdMinimum'],
    ['a hold minimum that is not whole', { holdMinimum: 2.5 }, 'holdMinimum'],
    ['a hold minimum above 10000', { holdMinimum: 10001 }, 'holdMinimum'],
    ['an unknown key', { apiKey: 'x' }, ''],
  ])('refuses %s', (_label, value, path) => {
    const parsed = settingsSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((issue) => issue.path.join('.'))).toContain(path);
  });
});
