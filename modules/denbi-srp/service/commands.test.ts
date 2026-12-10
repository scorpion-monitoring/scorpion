// The command `srp-dry-run` through the kernel's command runner, with the stubbed SRP: what it prints and its exit codes.
import { createStubSrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, useSrp } from '../test/harness.ts';

const srp = useSrp();

describe('scorpion srp-dry-run', () => {
  it('prints the counts, the tables for the mappings, the name matches and the problems', async () => {
    const s = await srp.start({ client: () => createStubSrpClient(SRP_FIXTURE_PAGES) });
    const { code, out, err } = await s.command('srp-dry-run');
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/^Dry run [0-9a-f-]{36}: nothing was written/);
    expect(text).toContain('Read 11 records on 2 page(s); the SRP counts 11. 1 of a wrong shape.');
    expect(text).toContain('archived      1        (unknown: reported)');
    expect(text).toContain('Matching: linked 0, new 0, ignored 0, no decision yet 10.');
    expect(text).toContain('wait for the matching 4');
    expect(text).toContain(
      'Name matches of the 4 records without a decision: exact 0, close 0, none 4.',
    );
    expect(text).toContain('12  2        (not mapped)  Toolbox');
    expect(text).toContain('Example Unknown Institute');
    expect(text).toContain('c0000000-0000-4000-8000-000000000009');
    expect(text).toMatch(/Problems \(\d+\)/);
    expect(text).not.toContain(TEST_KEY);
  });

  it('takes no arguments', async () => {
    const s = await srp.start();
    expect(await s.command('srp-dry-run', ['--now'])).toMatchObject({ code: 2, out: [] });
  });

  it('says how to store the key when there is none', async () => {
    const s = await srp.start({ key: null });
    const { code, err } = await s.command('srp-dry-run');
    expect(code).toBe(2);
    expect(err.join('\n')).toContain('scorpion set-secret denbi.srp.api-key');
  });

  it('fails with the reason code when the SRP cannot be read', async () => {
    const s = await srp.start({ client: () => createStubSrpClient({ failed: 'unauthorized' }) });
    const { code, out, err } = await s.command('srp-dry-run');
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).toMatch(
      /The SRP could not be read: unauthorized\. Run [0-9a-f-]{36} is stored/,
    );
  });
});
