// bibliometrics as the kernel sees it: the manifest, the dependencies, the settings and the write policy.
import { describe, expect, it, vi } from 'vitest';
import manifest from './module.ts';
import packageJson from './package.json' with { type: 'json' };
import { CITATIONS_UPDATED_EVENT, REFRESH_JOB } from './service/citations.ts';
import { citationsUpdatedSchema } from './service/events.ts';
import { refreshJobDataSchema } from './service/job.ts';
import { PERMISSION_READ, PERMISSION_RETRIEVAL, PERMISSION_WRITE } from './service/permissions.ts';
import { writePolicy } from './service/policy.ts';
import {
  CITATION_SOURCE_REGISTRY,
  citationSourceEntrySchema,
  indexSources,
} from './service/sources.ts';
import { PUBLICATION_ORIGIN_REGISTRY } from './service/origins.ts';
import { settingsSchema } from './settings-schema.ts';

describe('the manifest', () => {
  it('has the id, the table prefix, the three permissions and the settings', () => {
    expect(manifest.id).toBe('bibliometrics');
    expect(manifest.tablePrefix).toBe('biblio_');
    const permissions = manifest.permissions ?? {};
    expect(Object.keys(permissions)).toEqual([
      PERMISSION_READ,
      PERMISSION_WRITE,
      PERMISSION_RETRIEVAL,
    ]);
    expect(permissions[PERMISSION_READ]?.scope).toBeUndefined();
    expect(permissions[PERMISSION_WRITE]?.scope).toBe('service');
    expect(permissions[PERMISSION_RETRIEVAL]?.scope).toBe('service');
    expect(manifest.settings).toBe(settingsSchema);
    expect(manifest.contributes?.['authz.defaultRole']).toEqual([
      { role: 'user', permissions: [PERMISSION_READ] },
    ]);
  });

  it('emits the citation event, listens to nothing, and has the monthly refresh job', () => {
    expect(Object.keys(manifest.events?.emits ?? {})).toEqual([CITATIONS_UPDATED_EVENT]);
    expect(manifest.events?.emits?.[CITATIONS_UPDATED_EVENT]).toBe(citationsUpdatedSchema);
    expect(manifest.events?.on).toBeUndefined();
    expect(manifest.jobs?.map((job) => job.name)).toEqual([REFRESH_JOB]);
    const job = manifest.jobs![0]!;
    // The 1st of each month, 04:00 UTC, and the catch-up runs of days 2 to 7; the retry and the timeout are those of the weekly job.
    expect(job.schedule).toBe('0 4 1-7 * *');
    expect(job.data).toBe(refreshJobDataSchema);
    expect(job.retry).toEqual({ limit: 2, delaySeconds: 900 });
    expect(job.timeoutSeconds).toBe(1800);
  });

  it('declares the registries biblio.citationSource and biblio.publicationOrigin and contributes OpenAlex as its one built-in source', () => {
    expect(Object.keys(manifest.registries ?? {})).toEqual([
      CITATION_SOURCE_REGISTRY,
      PUBLICATION_ORIGIN_REGISTRY,
    ]);
    expect(manifest.contributes?.[PUBLICATION_ORIGIN_REGISTRY]).toBeUndefined();
    const entries = manifest.contributes?.[CITATION_SOURCE_REGISTRY] as { id: string }[];
    expect(entries.map((entry) => entry.id)).toEqual(['openalex']);
    expect(citationSourceEntrySchema.safeParse(entries[0]).success).toBe(true);
  });

  it('refuses a citation source entry with a bad id or no fetchCounts, and two entries with one id', () => {
    const entry = {
      id: 'x',
      label: 'X',
      enabled: () => true,
      fetchCounts: () => Promise.resolve(),
    };
    expect(citationSourceEntrySchema.safeParse(entry).success).toBe(true);
    expect(citationSourceEntrySchema.safeParse({ ...entry, id: 'Open Alex' }).success).toBe(false);
    expect(citationSourceEntrySchema.safeParse({ ...entry, fetchCounts: 1 }).success).toBe(false);
    expect(() => indexSources([entry, entry] as never)).toThrow(/id "x"/);
  });

  it('depends on core.authz, core.settings, registry.services, kpi.framework, kpi.ingestion and the integrations only', () => {
    expect(
      Object.keys(packageJson.dependencies).filter((name) => name.startsWith('@scorpion/')),
    ).toEqual([
      '@scorpion/contracts',
      '@scorpion/core-authz',
      '@scorpion/core-settings',
      '@scorpion/integrations',
      '@scorpion/kernel',
      '@scorpion/kpi-framework',
      '@scorpion/kpi-ingestion',
      '@scorpion/registry-services',
    ]);
  });

  it('has core.ui-shell as an optional peer only (its ui entry runs in the shell; a profile without the shell still starts)', () => {
    expect(packageJson.peerDependencies).toEqual({ '@scorpion/core-ui-shell': 'workspace:*' });
    expect(packageJson.peerDependenciesMeta).toEqual({
      '@scorpion/core-ui-shell': { optional: true },
    });
  });
});

describe('settingsSchema', () => {
  it('looks up by default and writes no KPI', () => {
    expect(settingsSchema.parse({})).toEqual({ enabled: true, kpi: {} });
  });

  it.each([
    // `openalex.mailto` is gone (OpenAlex ignores it); a stored one is refused, not silently kept.
    [{ openalex: { mailto: 'ops@example.org' } }],
    [{ kpi: { indicatorId: 'citations' } }],
    [{ unknown: true }],
  ])('refuses %j', (value) => {
    expect(settingsSchema.safeParse(value).success).toBe(false);
  });
});

describe('the write policy', () => {
  const serviceId = '0193b6a0-0000-7000-8000-000000000001';
  const request = (permission: string, id: string | null = serviceId) => ({
    actor: { userId: 'u1' },
    permission,
    resource: { type: 'service', id: id ?? undefined },
  });

  it('asks registry.services whether the person is a member for the write, and only with a service id', async () => {
    const isMember = vi.fn(() => Promise.resolve(true));
    const isManager = vi.fn(() => Promise.resolve(false));
    const policy = writePolicy({
      isProviderMember: () => isMember,
      isProviderManager: () => isManager,
    });
    expect(await policy.allows(request(PERMISSION_WRITE))).toBe(true);
    expect(isMember).toHaveBeenCalledWith('u1', serviceId);
    expect(await policy.allows(request(PERMISSION_READ))).toBe(false);
    expect(await policy.allows(request(PERMISSION_WRITE, null))).toBe(false);
    expect(await policy.allows(request(PERMISSION_WRITE, 'not-a-uuid'))).toBe(false);
    expect(isMember).toHaveBeenCalledTimes(1);
    expect(isManager).not.toHaveBeenCalled();
  });

  it('asks whether the person is a manager for the opt-in to retrieval, never whether a member', async () => {
    const isMember = vi.fn(() => Promise.resolve(true));
    const isManager = vi.fn(() => Promise.resolve(false));
    const policy = writePolicy({
      isProviderMember: () => isMember,
      isProviderManager: () => isManager,
    });
    // A member who is not a manager is refused.
    expect(await policy.allows(request(PERMISSION_RETRIEVAL))).toBe(false);
    expect(isManager).toHaveBeenCalledWith('u1', serviceId);
    isManager.mockResolvedValue(true);
    expect(await policy.allows(request(PERMISSION_RETRIEVAL))).toBe(true);
    expect(await policy.allows(request(PERMISSION_RETRIEVAL, 'not-a-uuid'))).toBe(false);
    expect(isManager).toHaveBeenCalledTimes(2);
    expect(isMember).not.toHaveBeenCalled();
  });

  it('declares the opt-in permission scoped to the service, held by no role', () => {
    expect(manifest.permissions?.[PERMISSION_RETRIEVAL]).toMatchObject({ scope: 'service' });
    expect(manifest.contributes?.['authz.defaultRole']).toEqual([
      { role: 'user', permissions: [PERMISSION_READ] },
    ]);
  });
});
