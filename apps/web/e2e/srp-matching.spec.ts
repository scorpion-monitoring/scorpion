import { randomUUID } from 'node:crypto';
import { activeUser, adminApi, apiAs, newPerson, unique, type AdminApi } from './support/admin.ts';
import { withDb } from './support/db.ts';
import { admin, expect, signInThroughPage, test } from './support/fixtures.ts';
import { makeOrg, rowOfTable, toast, uniqueAbbreviation } from './support/members.ts';

// docs/srp-sync-plan.md sprint 2: the SRP matching page and the run report of denbi.srp, in `full` for these tests (ADR-0058,
// amended 2026-12-09). The stack has no SRP key, so nothing reads the SRP: the records and the run are rows the test writes into
// the stack's database, as a dry run would have stored them. An administrator reaches the page from the navigation, links one
// record to its service through the suggestion, decides "new service" for another, sees the reverse list shrink, undoes the
// link and sees it grow again; every decision is in the audit log. The run report shows its problem lines, one of a kind the
// module no longer reports by its raw name. A person without `denbi.srp.admin` has no entry in the navigation, gets the 403
// page (the mappings page of sprint 4 too) and is refused (403) by every route the pages call, with nothing written. Under `/` and under `/a/b` (defect 11).
//
// Every test makes its own names: the records carry a status no other test uses (the page filters on it), and the services
// a tag, so specs that share the stack's database do not see each other's rows.

interface World {
  api: AdminApi;
  tag: string;
  services: { id: string; slug: string; name: string }[];
  records: { srpId: string; name: string }[];
  runId: string;
}

/** Two services of a new provider, two SRP records (one named as the first service), and a dry run with two problem lines. */
async function world(
  playwright: Parameters<typeof adminApi>[0],
  baseURL: string | undefined,
  at: (path: string) => string,
  basePath: string,
): Promise<World> {
  const api = await adminApi(playwright, baseURL, at);
  const tag = unique('srp');
  const provider = await makeOrg(api, uniqueAbbreviation('SRP'));
  const services = [];
  for (const [slug, name] of [
    [`${tag}-aligner`, `${tag} Genome aligner`],
    [`${tag}-viewer`, `${tag} Protein viewer`],
  ] as const) {
    const made = await api.send('POST', '/services', { slug, name, provider: provider.id });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    services.push({ id: (made.body as { id: string }).id, slug, name });
  }
  const records = [
    { srpId: `${tag}-1`, name: `${tag} Genome aligner` },
    { srpId: `${tag}-2`, name: `${tag} Brand new portal` },
  ];
  const runId = randomUUID();
  await withDb(basePath, async (client) => {
    await client.query(
      `insert into denbi_srp_run (id, mode, started_at, finished_at, seen, problems)
       values ($1, 'dry', now(), now(), 2, 2)`,
      [runId],
    );
    for (const record of records)
      await client.query(
        `insert into denbi_srp_record (srp_id, service_name, status, srp_updated_at, last_seen_run)
         values ($1, $2, $3, now(), $4)`,
        [record.srpId, record.name, tag, runId],
      );
    // One line of a kind the page knows, and one of a kind an older run stored and the module no longer reports.
    await client.query(
      `insert into denbi_srp_problem (id, run_id, srp_id, service_name, kind, detail, action)
       values ($1, $3, $4, $5, 'no-mapped-category', 'Categories: 6', 'kept'),
              ($2, $3, $4, $5, 'several-categories', 'Categories: 1, 2', 'kept')`,
      [randomUUID(), randomUUID(), runId, records[1]!.srpId, records[1]!.name],
    );
  });
  return { api, tag, services, records, runId };
}

/** The audit actions of one SRP record, oldest first. */
const auditOf = (basePath: string, srpId: string) =>
  withDb(basePath, async (client) => {
    const { rows } = await client.query<{ action: string }>(
      `select action from audit_event where subject_type = 'denbi.srp.record' and subject_id = $1
       order by occurred_at, id`,
      [srpId],
    );
    return rows.map((row) => row.action);
  });

/** The links stored for these records. */
const linksOf = (basePath: string, srpIds: string[]) =>
  withDb(basePath, async (client) => {
    const { rows } = await client.query<{ srp_id: string; decision: string }>(
      `select srp_id, decision from denbi_srp_link where srp_id = any($1) order by srp_id`,
      [srpIds],
    );
    return rows;
  });

test.describe('SRP matching', () => {
  test('an administrator links a record, decides "new" for another, and the reverse list follows', async ({
    page,
    playwright,
    baseURL,
    at,
    basePath,
  }) => {
    const w = await world(playwright, baseURL, at, basePath);
    const [aligner, viewer] = w.services as [World['services'][0], World['services'][0]];
    const [same, fresh] = w.records as [World['records'][0], World['records'][0]];
    await signInThroughPage(page, at, admin);

    // From the navigation, then filtered to this test's records and services.
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'SRP matching' })
      .click();
    await expect(page.getByRole('heading', { name: 'SRP matching', level: 1 })).toBeVisible();
    await page.goto(at(`/admin/srp?status=${w.tag}&q=${w.tag}`));
    const records = page.getByRole('table', { name: 'SRP records' });
    const unlinked = page.getByRole('table', { name: 'Services no SRP record links to' });
    await expect(records.getByRole('row')).toHaveCount(3); // the header and two records
    await expect(unlinked.getByRole('row')).toHaveCount(3);

    // The record named as the aligner suggests it as an exact match; linking takes the aligner out of the reverse list.
    await expect(rowOfTable(records, same.srpId)).toContainText('Same name');
    await page
      .getByRole('button', { name: `"${same.name}" is the same as ${aligner.name}` })
      .click();
    await expect(toast(page)).toContainText(`"${same.name}" is linked to ${aligner.name}.`);
    await expect(records.getByRole('row')).toHaveCount(2); // only the open one is left
    await expect(unlinked.getByRole('row')).toHaveCount(2);
    await expect(rowOfTable(unlinked, viewer.name)).toBeVisible();
    await expect(rowOfTable(unlinked, aligner.name)).toHaveCount(0);

    // "New service" for the other one: no record is open, and the reverse list keeps the viewer.
    await page.getByRole('button', { name: `Create a new service for "${fresh.name}"` }).click();
    await expect(toast(page)).toContainText(`The sync will create a service for "${fresh.name}".`);
    await expect(page.getByText('No record is open.')).toBeVisible();
    await expect(unlinked.getByRole('row')).toHaveCount(2);
    expect(await linksOf(basePath, [same.srpId, fresh.srpId])).toEqual([
      { srp_id: same.srpId, decision: 'linked' },
      { srp_id: fresh.srpId, decision: 'new' },
    ]);

    // The decided ones, with their decisions; undoing the link gives the aligner back to the reverse list.
    await page.getByLabel('Show').selectOption('decided');
    await expect(page).toHaveURL(/state=decided/);
    await expect(rowOfTable(records, same.srpId)).toContainText('Linked');
    await expect(
      rowOfTable(records, same.srpId).getByRole('link', { name: aligner.name }),
    ).toBeVisible();
    await expect(rowOfTable(records, fresh.srpId)).toContainText('New service');
    await page.getByRole('button', { name: `Undo the decision for "${same.name}"` }).click();
    await expect(toast(page)).toContainText(`"${same.name}" is open again.`);
    await expect(records.getByRole('row')).toHaveCount(2);
    await expect(unlinked.getByRole('row')).toHaveCount(3);
    await expect(rowOfTable(unlinked, aligner.name)).toBeVisible();

    expect(await auditOf(basePath, same.srpId)).toEqual([
      'denbi.srp.link.decided',
      'denbi.srp.link.undone',
    ]);
    expect(await auditOf(basePath, fresh.srpId)).toEqual(['denbi.srp.link.decided']);
    await w.api.dispose();
  });

  test('the run report lists its problem lines, also one of a kind no longer reported', async ({
    page,
    playwright,
    baseURL,
    at,
    basePath,
  }) => {
    const w = await world(playwright, baseURL, at, basePath);
    await signInThroughPage(page, at, admin);
    await page.goto(at('/admin/srp'));
    await page.getByRole('link', { name: 'Runs and reports' }).click();
    await expect(page.getByRole('heading', { name: 'SRP runs', level: 1 })).toBeVisible();

    await page.goto(at(`/admin/srp/runs/${w.runId}`));
    await expect(page.getByRole('heading', { name: 'SRP run report', level: 1 })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /^No mapped category/, level: 3 }),
    ).toBeVisible();
    // The older kind has no label any more; it is shown by its name, not dropped.
    await expect(
      page.getByRole('heading', { name: /^several-categories/, level: 3 }),
    ).toBeVisible();
    await expect(page.getByText(w.records[1]!.srpId)).toHaveCount(2);
    await w.api.dispose();
  });

  test('a person without the permission has no entry, gets the 403 page and is refused by every route', async ({
    page,
    playwright,
    baseURL,
    at,
    basePath,
  }) => {
    const w = await world(playwright, baseURL, at, basePath);
    const who = newPerson('srpplain');
    await activeUser(w.api, at, who);
    await signInThroughPage(page, at, who);
    await expect(
      page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('link', { name: 'SRP matching' }),
    ).toHaveCount(0);
    for (const path of [
      '/admin/srp',
      '/admin/srp/runs',
      `/admin/srp/runs/${w.runId}`,
      '/admin/srp/mappings',
    ]) {
      const response = await page.goto(at(path));
      expect(response?.status(), path).toBe(403);
      await expect(page.getByText('You are not allowed to open this page.'), path).toBeVisible();
      await expect(page.getByRole('heading', { name: /SRP/ }), path).toHaveCount(0);
    }

    const plain = await apiAs(playwright, baseURL, at, who);
    const srpId = w.records[0]!.srpId;
    for (const path of [
      '/denbi-srp/records',
      '/denbi-srp/services/unlinked',
      '/denbi-srp/runs',
      `/denbi-srp/runs/${w.runId}/problems`,
      '/denbi-srp/mappings/unmapped',
    ]) {
      const reply = await plain.request.get(at(`/api/internal${path}`));
      expect(reply.status(), path).toBe(403);
    }
    const decided = await plain.send('PUT', `/denbi-srp/records/${srpId}/decision`, {
      decision: 'linked',
      serviceId: w.services[0]!.id,
    });
    expect(decided.status).toBe(403);
    const undone = await plain.send('DELETE', `/denbi-srp/records/${srpId}/decision`);
    expect(undone.status).toBe(403);
    // A mapping is saved through core.settings, which refuses the person too (core.settings.write is Admin only).
    const mapped = await plain.send('PUT', '/settings/denbi.srp', {
      version: 0,
      values: { institutes: [{ label: `${w.tag} label`, organisationId: w.services[0]!.id }] },
    });
    expect(mapped.status).toBe(403);
    expect(await linksOf(basePath, [srpId])).toEqual([]);
    expect(await auditOf(basePath, srpId)).toEqual([]);
    await plain.dispose();
    await w.api.dispose();
  });
});
