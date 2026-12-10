// What a journey needs of the stack's database: the mail the application queued (the links in it carry
// the tokens of a reset, a verification or a link), and an old session. No relay answers, so a
// mail stays queued and its body is in the table, which is how a person would have read it.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import { mailbox, type QueuedMail } from '@scorpion/testing';
import pg from 'pg';

interface StackInfo {
  name: string;
  basePath: string;
  origin: string;
  databaseUrl: string;
  secretsKey: string;
}

export function stackFor(basePath: string, fresh = false): StackInfo {
  const stacks = JSON.parse(process.env.SCORPION_E2E_STACKS ?? '[]') as StackInfo[];
  const found = stacks.find(
    (stack) => stack.basePath === basePath && stack.name.startsWith('fresh') === fresh,
  );
  if (!found) throw new Error(`no stack for ${basePath}`);
  return found;
}

export async function withDb<T>(
  basePath: string,
  use: (client: pg.Client) => Promise<T>,
  fresh = false,
): Promise<T> {
  const client = new pg.Client({ connectionString: stackFor(basePath, fresh).databaseUrl });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

/** The newest mail of a template to an address; waits up to a minute for it, as a loaded CI runner delivers late. */
export async function mailTo(
  basePath: string,
  address: string,
  template: string,
): Promise<QueuedMail> {
  let found: QueuedMail | undefined;
  await expect
    .poll(
      async () => {
        const all = await withDb(basePath, (client) => mailbox(client).all());
        found = all.filter((mail) => mail.to === address && mail.template === template).at(-1);
        // A mail that is not there yet, or whose body is not yet readable, is waited for.
        return found !== undefined && found.text.length > 0;
      },
      { message: `a ${template} mail to ${address}`, timeout: 60_000 },
    )
    .toBe(true);
  return found!;
}

/** The link of a mail as `{ path, token }`: the page it opens (with the base path) and the token in its fragment. */
export function linkIn(mail: Pick<QueuedMail, 'text'>): { path: string; token: string } {
  const match = /https?:\/\/[^/\s]+([^\s#]*)#token=([A-Za-z0-9_%-]+)/.exec(mail.text);
  if (!match) throw new Error('no link with a token in the mail');
  return { path: match[1]!, token: decodeURIComponent(match[2]!) };
}

/** Makes every session of the user older than the recent-authentication window, so a sensitive change asks again. */
export async function makeSessionsStale(basePath: string, username: string): Promise<void> {
  await withDb(basePath, async (client) => {
    const { rowCount } = await client.query(
      `update identity_session set authenticated_at = now() - interval '2 hours'
       where user_id = (select id from identity_user where username = $1)`,
      [username],
    );
    expect(rowCount, 'a session to age').toBeGreaterThan(0);
  });
}

/**
 * Runs the reporting reminder once as a second node of the stack, with the module's clock at `now` (the job itself fires at 06:00 UTC
 * on the setting's day, which a journey cannot wait for). Returns the counts it reports.
 */
export function runReminder(basePath: string, now: Date): Record<string, unknown> {
  const stack = stackFor(basePath);
  const result = spawnSync('node', ['apps/server/src/testing/run-reminder.ts'], {
    cwd: resolve(import.meta.dirname, '../../../..'),
    env: {
      ...process.env,
      DATABASE_URL: stack.databaseUrl,
      PROFILE: 'full',
      BASE_PATH: stack.basePath,
      ORIGIN: stack.origin,
      SECRETS_KEY: stack.secretsKey,
      LOG_LEVEL: 'warn',
      REMINDER_NOW: now.toISOString(),
    },
    encoding: 'utf8',
    // A hung second node fails the journey, not the whole run.
    timeout: 120_000,
  });
  if (result.status !== 0)
    throw new Error(`run-reminder failed:\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
}

const cliEnv = (stack: StackInfo) => ({
  ...process.env,
  DATABASE_URL: stack.databaseUrl,
  PROFILE: 'full',
  BASE_PATH: stack.basePath,
  ORIGIN: stack.origin,
  SECRETS_KEY: stack.secretsKey,
  LOG_LEVEL: 'warn',
});

/**
 * Stores a dummy SRP key on the stack, as an operator does with `scorpion set-secret denbi.srp.api-key` (the value from standard
 * input). The stack's SRP address never resolves (`https://srp.invalid`, see stack.ts), so the key opens nothing real.
 */
export function storeSrpKey(basePath: string): void {
  const stack = stackFor(basePath);
  const result = spawnSync('node', ['apps/server/src/cli.ts', 'set-secret', 'denbi.srp.api-key'], {
    cwd: resolve(import.meta.dirname, '../../../..'),
    env: cliEnv(stack),
    input: 'e2e-dummy-srp-key-not-real\n',
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0)
    throw new Error(`set-secret failed:\n${result.stdout}\n${result.stderr}`);
}

/**
 * Runs the SRP sync once as a second node of the stack, over the fixture snapshot made the journey's own by `tag` (ids, names and
 * labels) and `categoryBase` (added to every category id). Returns its report: counts and the problem kinds.
 */
export function runSrpSync(
  basePath: string,
  tag: string,
  categoryBase: number,
): Record<string, unknown> {
  const stack = stackFor(basePath);
  const result = spawnSync('node', ['apps/server/src/testing/run-srp-sync.ts'], {
    cwd: resolve(import.meta.dirname, '../../../..'),
    env: { ...cliEnv(stack), SRP_E2E_TAG: tag, SRP_E2E_CATEGORY_BASE: String(categoryBase) },
    encoding: 'utf8',
    // A hung second node fails the journey, not the whole run.
    timeout: 120_000,
  });
  if (result.status !== 0)
    throw new Error(`run-srp-sync failed:\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
}

/**
 * Stores a dummy OSIRIS Portfolio key on the stack, as an operator does with `scorpion set-secret osiris.api-key`. The stack's
 * OSIRIS address never resolves (`https://osiris.invalid`, see stack.ts), so the key opens nothing real.
 */
export function storeOsirisKey(basePath: string): void {
  const stack = stackFor(basePath);
  const result = spawnSync('node', ['apps/server/src/cli.ts', 'set-secret', 'osiris.api-key'], {
    cwd: resolve(import.meta.dirname, '../../../..'),
    env: cliEnv(stack),
    input: 'e2e-dummy-osiris-key-not-real\n',
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0)
    throw new Error(`set-secret failed:\n${result.stdout}\n${result.stderr}`);
}

/**
 * Runs the OSIRIS import once as a second node of the stack, over the fixture snapshot made the journey's own by `tag`, for the
 * service `serviceId` (which gets the tagged infrastructure id). `list` is `full` (the fixture's activities) or `empty` (OSIRIS
 * lists nothing for it). Returns its report: the run id, counts and the problem kinds.
 */
export function runOsirisImport(
  basePath: string,
  tag: string,
  serviceId: string,
  list: 'full' | 'empty',
): Record<string, unknown> {
  const stack = stackFor(basePath);
  const result = spawnSync('node', ['apps/server/src/testing/run-osiris-import.ts'], {
    cwd: resolve(import.meta.dirname, '../../../..'),
    env: {
      ...cliEnv(stack),
      OSIRIS_E2E_TAG: tag,
      OSIRIS_E2E_SERVICE: serviceId,
      OSIRIS_E2E_LIST: list,
    },
    encoding: 'utf8',
    // A hung second node fails the journey, not the whole run.
    timeout: 120_000,
  });
  if (result.status !== 0)
    throw new Error(`run-osiris-import failed:\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
}
