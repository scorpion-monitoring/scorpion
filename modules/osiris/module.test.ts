// The manifest of osiris: valid for the loader, its tables prefixed and without a pg enum, and its settings' defaults and checks.
import { readdirSync, readFileSync } from 'node:fs';
import { validateManifest } from '@scorpion/kernel';
import { getTableName, isTable } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from './db/schema.ts';
import manifest, { settingsSchema } from './module.ts';

describe('the manifest', () => {
  it('is valid, has the default table prefix, its two commands, no job and no permission yet', () => {
    const valid = validateManifest(manifest, 'osiris');
    expect(valid.id).toBe('osiris');
    expect(valid.tablePrefix).toBeUndefined();
    expect(valid.commands?.map((command) => command.name)).toEqual([
      'osiris-dry-run',
      'osiris-account',
    ]);
    expect(valid.jobs ?? []).toEqual([]);
    expect(valid.routes).toBeUndefined();
    expect(Object.keys(valid.permissions ?? {})).toEqual([]);
    expect(Object.keys(valid.events?.emits ?? {})).toEqual([]);
  });

  it('names its tables osiris_* and uses no pg enum', () => {
    const tables = Object.values(schema)
      .filter(isTable)
      .map((table) => getTableName(table))
      .sort();
    expect(tables).toEqual(['osiris_activity', 'osiris_problem', 'osiris_run']);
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
  it('start without an address, with the scheme denbi, a refetch after 30 days and 90 days of reports', () => {
    expect(settingsSchema.parse({})).toEqual({
      baseUrl: '',
      identifierScheme: 'denbi',
      refetchAfterDays: 30,
      runRetentionDays: 90,
    });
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
    ['an unknown key', { apiKey: 'x' }, ''],
  ])('refuses %s', (_label, value, path) => {
    const parsed = settingsSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((issue) => issue.path.join('.'))).toContain(path);
  });
});
