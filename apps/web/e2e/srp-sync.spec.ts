import { randomInt } from 'node:crypto';
import { adminApi, unique } from './support/admin.ts';
import { runSrpSync, storeSrpKey, withDb } from './support/db.ts';
import { admin, expect, signInThroughPage, test } from './support/fixtures.ts';
import { rowOfTable, toast, uniqueAbbreviation } from './support/members.ts';

// docs/srp-sync-plan.md sprint 4: an administrator maps an SRP host institute to a provider and an SRP category to a KPI set on the
// mappings page, decides "new service" for a record, the sync runs, and the service is there with the KPI set of its category and,
// since M16c sprint 1 (ADR-0061), its SRP id.
// In `full` (ADR-0058, amended 2026-12-09), under `/` and under `/a/b` (defect 11).
//
// The stack never reaches the real SRP. Its SRP address is `https://srp.invalid` (stack.ts) and the journey stores a dummy key
// only on its own stack. "The sync runs" is the product's sync as a second node of the stack (apps/server/src/testing/
// run-srp-sync.ts) with the adapter replaced by the stub over the invented fixture snapshot of packages/integrations, as the
// reporting reminder's journey runs its job (the admin jobs page has no "run now"). The snapshot is made this test's own: a tag in
// every SRP id, name and label, and the category ids moved by a random base, so a retry or the other SRP spec never meets it.

test.describe('journey: SRP mappings and the sync', () => {
  test('an administrator maps an institute and a category, runs the sync, and the service appears with its KPI set', async ({
    page,
    playwright,
    baseURL,
    at,
    basePath,
  }) => {
    test.slow();
    const api = await adminApi(playwright, baseURL, at);
    const tag = unique('srp');
    const base = randomInt(1, 9_000) * 100;
    const institute = `${tag} University of Exampleton`;
    const aligner = `${tag} Fictional Sequence Aligner`;

    // The provider the institute stands for, and the KPI set for the category "Data resources" (SRP id 3 in the snapshot).
    const abbreviation = uniqueAbbreviation('SRP');
    const provider = await api.send('POST', '/organisations', {
      type: 'provider',
      abbreviation,
      name: `${abbreviation} Exampleton`,
    });
    expect(provider.status, JSON.stringify(provider.body)).toBe(201);
    const providerId = (provider.body as { id: string }).id;
    const indicator = await api.send('POST', '/kpi/indicators', {
      name: `Downloads ${tag}`,
      thematic: 'Usage',
      valueType: 'integer',
      unit: 'count',
    });
    expect(indicator.status, JSON.stringify(indicator.body)).toBe(201);
    const setName = `Data services ${tag}`;
    const set = await api.send('POST', '/kpi/sets', { name: setName });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    const setId = (set.body as { id: string }).id;
    const setSlug = (set.body as { slug: string }).slug;
    const rows = await api.send('PUT', `/kpi/sets/${setId}/indicators`, {
      indicators: [{ indicatorId: (indicator.body as { id: string }).id, necessity: 'mandatory' }],
    });
    expect(rows.status, JSON.stringify(rows.body)).toBe(200);

    // What a created service gets: a stage and a contact type (empty, every create would fail).
    const { version, values } = await api.get<{ version: number; values: Record<string, unknown> }>(
      '/settings/denbi.srp',
    );
    expect(values.baseUrl, 'the stack never asks the real SRP').toBe('https://srp.invalid');
    const saved = await api.send('PUT', '/settings/denbi.srp', {
      version,
      values: { ...values, newServiceStage: 'PROD', contactType: 'helpdesk' },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    storeSrpKey(basePath);

    await test.step('Run the sync once to read the SRP', () => {
      const first = runSrpSync(basePath, tag, base);
      expect(first).toMatchObject({ status: 'ok', created: 0 });
      expect(first.problems).toContain('waiting-for-matching');
    });

    await signInThroughPage(page, at, admin);

    await test.step('Open the mappings from the SRP matching page', async () => {
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('link', { name: 'SRP matching' })
        .click();
      await page.getByRole('link', { name: 'Mappings' }).click();
      await expect(page.getByRole('heading', { name: 'SRP mappings', level: 1 })).toBeVisible();
    });

    const institutes = page.getByRole('table', { name: 'Host institutes without a provider' });
    const categories = page.getByRole('table', { name: 'Categories without a KPI set' });

    await test.step('Choose the provider of the host institute', async () => {
      await expect(rowOfTable(institutes, institute)).toContainText('Not mapped');
      await page.getByRole('button', { name: `Choose the provider of "${institute}"` }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name or abbreviation').fill(abbreviation);
      await dialog.getByRole('button', { name: 'Find' }).click();
      await dialog.getByRole('button', { name: `Choose ${abbreviation} Exampleton` }).click();
      await expect(toast(page)).toContainText(`"${institute}" is mapped.`);
      await expect(rowOfTable(institutes, institute)).toHaveCount(0);
    });

    await test.step('Choose the KPI set of the category', async () => {
      const row = rowOfTable(categories, `SRP id ${base + 3}`);
      await row.getByLabel('KPI set of "Data resources"').selectOption(setSlug);
      await row.getByRole('button', { name: 'Save' }).click();
      await expect(toast(page)).toContainText('"Data resources" is mapped.');
      await expect(rowOfTable(categories, `SRP id ${base + 3}`)).toHaveCount(0);
    });

    const stored = await withDb(basePath, async (client) => {
      const { rows: found } = await client.query<{ value: Record<string, unknown> }>(
        `select value from settings_setting where module_id = 'denbi.srp'`,
      );
      return found[0]!.value;
    });
    expect(stored.institutes).toContainEqual({ label: institute, organisationId: providerId });
    expect(stored.categorySets).toContainEqual({ categoryId: base + 3, kpiSet: setSlug });

    await test.step('Decide that the sync creates the service', async () => {
      await page.goto(at('/admin/srp?status=approved'));
      await page.getByRole('button', { name: `Create a new service for "${aligner}"` }).click();
      await expect(toast(page)).toContainText(`The sync will create a service for "${aligner}".`);
    });

    await test.step('Run the sync again', () => {
      expect(runSrpSync(basePath, tag, base)).toMatchObject({
        status: 'ok',
        created: 1,
        identifiers: { set: 1, removed: 0 },
      });
    });

    await test.step('Open the new service and see its KPI set and its SRP id', async () => {
      const { serviceId, srpId } = await withDb(basePath, async (client) => {
        const { rows: found } = await client.query<{ service_id: string; srp_id: string }>(
          `select l.service_id, l.srp_id from denbi_srp_link l join denbi_srp_record r using (srp_id)
            where r.service_name = $1`,
          [aligner],
        );
        return { serviceId: found[0]?.service_id, srpId: found[0]?.srp_id };
      });
      expect(serviceId, 'the link of the created service').toBeTruthy();
      await page.goto(at(`/services/${serviceId}`));
      await expect(page.getByRole('heading', { name: aligner, level: 1 })).toBeVisible();
      const section = page.getByTestId('service-kpis');
      await expect(section.getByText(setName)).toBeVisible();
      await expect(section.getByRole('row').filter({ hasText: `Downloads ${tag}` })).toContainText(
        'Mandatory',
      );
      // The SRP id under its label, as text (the scheme has no link).
      const identifier = page.getByTestId('service-identifier-denbi');
      await expect(identifier).toHaveText(srpId!);
      await expect(page.getByRole('term').filter({ hasText: 'SRP id' })).toBeVisible();
      await expect(identifier.getByRole('link')).toHaveCount(0);
    });
  });
});
