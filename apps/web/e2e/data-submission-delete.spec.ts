import { newPerson } from './support/admin.ts';
import { expect, test } from './support/fixtures.ts';
import { memberOf, pageAs } from './support/members.ts';
import { field, stored, world, type World } from './support/submission.ts';

// ADR-0041 "Amended: deleting a month": a manager of the service's provider opens a month on the Data Submission page, deletes it after
// confirming, and the grid is empty while the other month keeps its values. A plain member of the same provider, who may report, sees no
// button. Every test makes its own data under names of its own, under both base paths.

/** Records a month through the API as the administrator: three of the four indicators. */
async function report(w: World, month: string) {
  const made = await w.api.send('POST', '/kpi/ingestion/runs', {
    serviceId: w.service.id,
    form: {
      period: month,
      values: {
        [w.indicators.downloads]: '12',
        [w.indicators.uptime]: '99.5',
        [w.indicators.notes]: 'entered for the wrong month',
      },
    },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
}

test.describe('journey: deleting a month of a service', () => {
  test('a manager deletes a month after confirming and the grid is empty; a plain member sees no button [ASVS-8.2.1]', async ({
    browser,
    playwright,
    baseURL,
    at,
  }) => {
    test.slow();
    const w = await world(playwright, baseURL, at);
    const manager = newPerson('dsmgr');
    await memberOf(w.api, playwright, baseURL, at, manager, w.provider, 'manager');
    await report(w, w.previous);
    await report(w, w.current);
    const address = at(`/submit?service=${w.service.id}&period=${w.previous}`);

    // The member reports for the service, and is offered no delete.
    const asMember = await pageAs(browser, baseURL, at, w.member);
    await asMember.page.goto(address);
    await expect(field(asMember.page, w.names.downloads)).toHaveValue('12');
    await expect(asMember.page.getByRole('button', { name: 'Delete this month' })).toHaveCount(0);
    await asMember.close();

    // The manager opens the month, is asked first, can say no, then deletes it.
    const asManager = await pageAs(browser, baseURL, at, manager);
    const page = asManager.page;
    await page.goto(address);
    await expect(field(page, w.names.downloads)).toHaveValue('12');
    await page.getByRole('button', { name: 'Delete this month' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(w.service.name);
    await expect(dialog).toContainText('Values to delete: 3');
    await expect(dialog).toContainText('This cannot be undone.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(Object.keys(await stored(w.api, w.service.id, w.previous))).toHaveLength(3);

    await page.getByRole('button', { name: 'Delete this month' }).click();
    await dialog.getByRole('button', { name: 'Delete the month' }).click();
    await expect(page.getByText(/^Values deleted for .*: 3\.$/)).toBeVisible();
    await expect(dialog).toBeHidden();
    // The grid is read again: every field is empty, and nothing is left to delete.
    for (const name of [w.names.downloads, w.names.uptime, w.names.notes])
      await expect(field(page, name)).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Delete this month' })).toHaveCount(0);
    expect(await stored(w.api, w.service.id, w.previous)).toEqual({});
    // The other month is untouched.
    expect(Object.keys(await stored(w.api, w.service.id, w.current))).toHaveLength(3);

    await asManager.close();
    await w.api.dispose();
  });
});
