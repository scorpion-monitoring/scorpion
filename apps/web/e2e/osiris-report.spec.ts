import type { Page } from '@playwright/test';
import { violations } from './support/a11y.ts';
import { activeUser, adminApi, apiAs, newPerson, unique } from './support/admin.ts';
import { runOsirisImport, storeOsirisKey } from './support/db.ts';
import { admin, expect, signInThroughPage, test } from './support/fixtures.ts';
import { makeOrg, memberOf, pageAs, toast, uniqueAbbreviation } from './support/members.ts';

// docs/osiris-publications-plan.md sprint 4: the OSIRIS import adds a service's publications, which a member of its provider sees
// "From OSIRIS" with the hint that they come back unless changed in OSIRIS (D4); OSIRIS then lists none of them, the import holds
// the removals, and an administrator reads the run's report and removes them after a confirmation. A person without
// `osiris.admin` has no navigation entry, gets the 403 page and is refused by the routes. In `full`, under `/` and under `/a/b`
// (defect 11).
//
// The stack never reaches a real OSIRIS. Its OSIRIS address is `https://osiris.invalid` (stack.ts) and the journey stores a
// dummy key only on its own stack. "The import runs" is the product's import as a second node of the stack
// (apps/server/src/testing/run-osiris-import.ts) with the adapter replaced by the stub over the invented fixture snapshot of
// packages/integrations, as the SRP journey runs its sync (the admin jobs page has no "run now"). The snapshot is made this
// test's own: the infrastructure id carries a hash of the tag, so a retry or the other base path never meets it.

const FROM = 'From OSIRIS';
const HINT = 'Change this publication in OSIRIS; it comes back at the next import otherwise.';
const section = (page: Page) => page.getByTestId('service-publications');

test.describe('journey: the OSIRIS import and its report', () => {
  test('a member sees "From OSIRIS", an administrator releases a held removal, a plain user is refused', async ({
    page,
    browser,
    playwright,
    baseURL,
    at,
    basePath,
  }) => {
    test.slow();
    const api = await adminApi(playwright, baseURL, at);
    const tag = unique('osr');
    const provider = await makeOrg(api, uniqueAbbreviation('OSR'));
    const name = `${tag} Imported aligner`;
    const made = await api.send('POST', '/services', {
      slug: `${tag}-svc`,
      name,
      provider: provider.id,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const serviceId = (made.body as { id: string }).id;
    const member = newPerson('osrmem');
    await memberOf(api, playwright, baseURL, at, member, provider);

    // Two removals of two imported publications are held (the default holds only more than two).
    const { version, values } = await api.get<{
      version: number;
      values: Record<string, unknown>;
    }>('/settings/osiris');
    expect(values.baseUrl, 'the stack never asks a real OSIRIS').toBe('https://osiris.invalid');
    const saved = await api.send('PUT', '/settings/osiris', {
      version,
      values: { ...values, holdMinimum: 1 },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    storeOsirisKey(basePath);

    await test.step('Import: two publications with a DOI are added', () => {
      const first = runOsirisImport(basePath, tag, serviceId, 'full');
      expect(first).toMatchObject({ status: 'ok', added: 2, removed: 0, held: 0 });
      expect(first.problems).toEqual(expect.arrayContaining(['bad-id', 'no-doi']));
    });

    await test.step('A member of the provider sees them "From OSIRIS", with the hint', async () => {
      const { page: memberPage, close } = await pageAs(browser, baseURL, at, member);
      await memberPage.goto(at(`/services/${tag}-svc`));
      const rows = section(memberPage).getByTestId('publication');
      await expect(rows).toHaveCount(2);
      for (const row of await rows.all()) {
        await expect(row.getByTestId('publication-origin')).toContainText(FROM);
        await expect(row.getByTestId('publication-origin')).toContainText(HINT);
      }
      expect(
        await violations(memberPage, '[data-testid="service-publications"]'),
        'the section with the origins',
      ).toEqual([]);
      await close();
    });

    let runId = '';
    await test.step('Import again: OSIRIS lists none of them, the removals are held', () => {
      const second = runOsirisImport(basePath, tag, serviceId, 'empty');
      expect(second).toMatchObject({ status: 'ok', removed: 0, held: 2 });
      expect(second.problems).toContain('removals-held');
      runId = second.runId as string;
    });

    await signInThroughPage(page, at, admin);

    await test.step('An administrator opens the report of the run from the navigation', async () => {
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('link', { name: 'OSIRIS imports' })
        .click();
      await expect(page.getByRole('heading', { name: 'OSIRIS imports', level: 1 })).toBeVisible();
      expect(await violations(page), 'the runs').toEqual([]);
      await page.goto(at(`/admin/osiris/runs/${runId}`));
      await expect(
        page.getByRole('heading', { name: 'OSIRIS run report', level: 1 }),
      ).toBeVisible();
      const held = page.getByTestId('held-set').filter({ hasText: name });
      await expect(held.getByRole('heading', { name })).toBeVisible();
      await expect(held.getByRole('row')).toHaveCount(3);
      expect(await violations(page), 'the report').toEqual([]);
    });

    await test.step('…and removes the held publications after a confirmation', async () => {
      await page.getByRole('button', { name: `Remove the held publications of ${name}` }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText(`Remove the held publications of ${name}?`);
      // The modal fades in: axe measures contrast against what is drawn, so wait for the dialog's own
      // transitions to end (CI measured the half-transparent text). The page has endless animations
      // elsewhere, which never finish and are left out.
      await dialog.evaluate((element) =>
        Promise.all(
          element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
            .map((animation) => animation.finished),
        ),
      );
      expect(await violations(page, 'dialog[open]'), 'the remove dialog').toEqual([]);
      await dialog.getByRole('button', { name: 'Remove' }).click();
      await expect(toast(page)).toContainText(`${name}: 2 removed, 0 gone already, 0 left alone.`);
      const held = page.getByTestId('held-set').filter({ hasText: name });
      await expect(held).toContainText('Removed on');
      await expect(held.getByRole('button', { name: /Remove|Keep/ })).toHaveCount(0);
      await expect(held).toContainText('removed already');
    });

    await test.step('The member sees no publication any more', async () => {
      const { page: memberPage, close } = await pageAs(browser, baseURL, at, member);
      await memberPage.goto(at(`/services/${tag}-svc`));
      await expect(section(memberPage).getByTestId('publication')).toHaveCount(0);
      await close();
    });

    await test.step('A plain user has no entry, gets the 403 page and is refused by the routes', async () => {
      const who = newPerson('osrplain');
      await activeUser(api, at, who);
      const { page: plainPage, close } = await pageAs(browser, baseURL, at, who);
      await plainPage.goto(at('/'));
      await expect(
        plainPage
          .getByRole('navigation', { name: 'Main navigation' })
          .getByRole('link', { name: 'OSIRIS imports' }),
      ).toHaveCount(0);
      for (const path of ['/admin/osiris/runs', `/admin/osiris/runs/${runId}`]) {
        const response = await plainPage.goto(at(path));
        expect(response?.status(), path).toBe(403);
        await expect(
          plainPage.getByText('You are not allowed to open this page.'),
          path,
        ).toBeVisible();
        await expect(plainPage.getByRole('heading', { name: /OSIRIS/ }), path).toHaveCount(0);
      }
      await close();
      const plain = await apiAs(playwright, baseURL, at, who);
      for (const path of [
        '/osiris/runs',
        `/osiris/runs/${runId}/problems`,
        `/osiris/runs/${runId}/held`,
      ]) {
        const reply = await plain.request.get(at(`/api/internal${path}`));
        expect(reply.status(), path).toBe(403);
      }
      const release = await plain.send('POST', `/osiris/runs/${runId}/held/${serviceId}/release`);
      expect(release.status).toBe(403);
      await plain.dispose();
    });
  });
});
