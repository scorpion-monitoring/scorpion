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

  // Since M16c (ADR-0058 amended 2026-12-10, decision D2 of docs/osiris-publications-plan.md) denbi holds bibliometrics and
  // osiris too, so it is all of full: the test holds that, so a module added to full later is a decision for denbi as well.
  it('denbi is every module of full, in the same order', async () => {
    const full = await modulesOf('full');
    expect(full).toContain('bibliometrics');
    expect(full).toContain('osiris');
    expect(await modulesOf('denbi')).toEqual(full);
  });

  // denbi.srp is in full so that the e2e stack covers its pages (ADR-0058, amended 2026-12-09); nfdi has no use for it, nor for
  // osiris, which reads services by their SRP id by default (amended 2026-12-10). bibliometrics stays out of nfdi.
  it('nfdi is every module of full but bibliometrics, denbi.srp and osiris, in the same order', async () => {
    const full = await modulesOf('full');
    expect(full).toContain('denbi.srp');
    const left = ['bibliometrics', 'denbi.srp', 'osiris'];
    expect(await modulesOf('nfdi')).toEqual(full.filter((id) => !left.includes(id)));
    for (const name of ['registry', 'core-only'])
      for (const id of ['denbi.srp', 'osiris'])
        expect(await modulesOf(name), `${name} ${id}`).not.toContain(id);
  });

  it('osiris comes after the modules it reads', async () => {
    for (const name of ['full', 'denbi']) {
      const modules = await modulesOf(name);
      for (const dependency of [
        'core.identity',
        'core.settings',
        'registry.services',
        'bibliometrics',
      ])
        expect(modules.indexOf(dependency), `${name} ${dependency}`).toBeLessThan(
          modules.indexOf('osiris'),
        );
    }
  });
});
