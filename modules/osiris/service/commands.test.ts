// The command `osiris-dry-run` through the kernel's command runner, with the stubbed OSIRIS: what it prints and its exit codes.
import { createStubOsirisClient } from '@scorpion/integrations';
import { OSIRIS_FIXTURE, OSIRIS_FIXTURE_IDS } from '@scorpion/integrations/fixtures/osiris';
import { makeOrganisation, makeService } from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, TEST_SCHEME, useOsiris } from '../test/harness.ts';

const osiris = useOsiris();

describe('scorpion osiris-dry-run', () => {
  it('prints the counts and the problems', async () => {
    const s = await osiris.start({
      client: () => createStubOsirisClient(OSIRIS_FIXTURE),
      prepare: async (pool) => {
        const provider = await makeOrganisation(pool, { type: 'provider' });
        await makeService(pool, {
          provider: provider.id,
          identifiers: { [TEST_SCHEME]: OSIRIS_FIXTURE_IDS.aligner },
        });
        return undefined;
      },
    });
    const { code, out, err } = await s.command('osiris-dry-run');
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(
      /^Dry run [0-9a-f-]{36}: nothing was written to publications or services\./,
    );
    expect(text).toContain(
      'Services with an identifier of the scheme "denbi": 1; OSIRIS lists 3 infrastructure(s), 2 of them carried by no service (ignored).',
    );
    expect(text).toContain(
      'Found in OSIRIS 1, not in OSIRIS 0, skipped (activity list not read) 0.',
    );
    expect(text).toContain(
      'Activities 4 (rows of a bad id 1, of a wrong shape 0); id read from _id.$oid (idFallbacks) 3.',
    );
    expect(text).toContain(
      'Publications 3: with a DOI 2, without a DOI 1, not shown by OSIRIS 0, failed 0; affiliated 2.',
    );
    expect(text).toContain('Problems (2)');
    expect(text).toMatch(
      /no-doi\s+[0-9a-f-]{36}\s+a0000000-0000-4000-8000-000000000001\s+6650000000000000000000a2\s+not imported/,
    );
    expect(text).not.toContain(TEST_KEY);
  });

  it('takes no arguments', async () => {
    const s = await osiris.start();
    expect(await s.command('osiris-dry-run', ['--now'])).toMatchObject({ code: 2, out: [] });
  });

  it('says in one line how to store the key when there is none', async () => {
    const s = await osiris.start({ key: null });
    const { code, out, err } = await s.command('osiris-dry-run');
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err).toEqual([
      'No OSIRIS key is stored, so nothing was read. Store it first: scorpion set-secret osiris.api-key (the value is asked for).',
    ]);
  });

  it('says in one line that the address is missing', async () => {
    const s = await osiris.start({ baseUrl: '' });
    const { code, err } = await s.command('osiris-dry-run');
    expect(code).toBe(2);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('No OSIRIS address is set');
  });

  it('fails with the reason code when OSIRIS cannot be read', async () => {
    const s = await osiris.start({
      client: () => createStubOsirisClient({ infrastructures: { failed: 'not-json' } }),
    });
    const { code, out, err } = await s.command('osiris-dry-run');
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).toMatch(
      /OSIRIS could not be read: not-json\. Run [0-9a-f-]{36} is stored/,
    );
  });
});
