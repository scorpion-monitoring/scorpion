import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const files = readdirSync(import.meta.dirname).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
);

describe('profiles', () => {
  it('has the profiles from the architecture (ADR-0030, ADR-0032, ADR-0058)', () => {
    expect(files.sort()).toEqual(['core-only.ts', 'denbi.ts', 'full.ts', 'nfdi.ts', 'registry.ts']);
  });

  it.each(files)('%s exports a profile named after its file', async (file) => {
    const { default: profile } = (await import(`./${file}`)) as {
      default: { name: string; modules: unknown[] };
    };
    expect(profile.name).toBe(file.replace(/\.ts$/, ''));
    expect(Array.isArray(profile.modules)).toBe(true);
  });
});

describe('the registry modules', () => {
  const modulesOf = async (name: string) =>
    ((await import(`./${name}.ts`)) as { default: { modules: string[] } }).default.modules;

  it('are in the registry and the full profile, in dependency order, and not in core-only', async () => {
    for (const name of ['registry', 'full']) {
      const modules = await modulesOf(name);
      expect(modules, name).toContain('registry.organisations');
      expect(modules, name).toContain('registry.services');
      expect(modules.indexOf('registry.organisations'), name).toBeLessThan(
        modules.indexOf('registry.services'),
      );
    }
    const core = await modulesOf('core-only');
    expect(core.filter((id) => id.startsWith('registry.'))).toEqual([]);
  });
});

describe('kpi.analytics', () => {
  const modulesOf = async (name: string) =>
    ((await import(`./${name}.ts`)) as { default: { modules: string[] } }).default.modules;

  it('is in the full profile only, after the modules it reads', async () => {
    const full = await modulesOf('full');
    for (const dependency of ['kpi.framework', 'kpi.ingestion', 'registry.services'])
      expect(full.indexOf(dependency), dependency).toBeLessThan(full.indexOf('kpi.analytics'));
    expect(await modulesOf('registry')).not.toContain('kpi.analytics');
    expect(await modulesOf('core-only')).not.toContain('kpi.analytics');
  });
});

describe('the denbi and nfdi profiles (ADR-0058)', () => {
  const modulesOf = async (name: string) =>
    ((await import(`./${name}.ts`)) as { default: { modules: string[] } }).default.modules;

  it('denbi is every module of full but bibliometrics, in the same order', async () => {
    const full = await modulesOf('full');
    expect(full).toContain('bibliometrics');
    expect(await modulesOf('denbi')).toEqual(full.filter((id) => id !== 'bibliometrics'));
  });

  // denbi.srp is in full so that the e2e stack covers its pages (ADR-0058, amended 2026-12-09); nfdi has no use for it.
  it('nfdi is every module of full but bibliometrics and denbi.srp, in the same order', async () => {
    const full = await modulesOf('full');
    expect(full).toContain('denbi.srp');
    expect(await modulesOf('nfdi')).toEqual(
      full.filter((id) => id !== 'bibliometrics' && id !== 'denbi.srp'),
    );
    for (const name of ['registry', 'core-only'])
      expect(await modulesOf(name), name).not.toContain('denbi.srp');
  });
});
