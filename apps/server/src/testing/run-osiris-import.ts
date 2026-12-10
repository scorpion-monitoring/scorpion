// For the browser tests only (`apps/web/e2e/osiris-report.spec.ts`): runs the OSIRIS import once, as a second node of the running
// stack, with the OSIRIS adapter replaced by the stub over the invented fixture snapshot (`packages/integrations/src/fixtures/
// osiris/`) and bibliometrics' DOI resolver and OpenAlex adapter by their stubs. Everything else is the product's own code over
// the stack's database: the account `osiris-sync` (found or created, as `osiris-account` does), the settings, the guards, the
// held removals and bibliometrics' writes. It never reaches the network. Not part of the image's commands; nothing imports it.
//
// `OSIRIS_E2E_TAG` makes the snapshot the run's own: the aligner's infrastructure id gets a hash of the tag in its first group
// (it stays a UUID, which the scheme `denbi` asks for), so two runs of the journey on one stack never meet. `OSIRIS_E2E_SERVICE`
// is the service that carries that id: the script sets the identifier through registry.services as the account (Admin), as the
// SRP sync would. `OSIRIS_E2E_LIST` is `full` (the aligner's activities as the fixture has them) or `empty` (OSIRIS lists
// nothing for it: its removals are due). It prints the import's report (counts and problem kinds, no names) as one JSON line.
import { createHash } from 'node:crypto';
import { createBibliometricsModule } from '@scorpion/bibliometrics/module';
import bibliometricsPackage from '@scorpion/bibliometrics/package.json' with { type: 'json' };
import {
  createStubDoiResolver,
  createStubOpenAlex,
  createStubOsirisClient,
  type OsirisFixture,
} from '@scorpion/integrations';
import { OSIRIS_FIXTURE, OSIRIS_FIXTURE_IDS } from '@scorpion/integrations/fixtures/osiris';
import { createKernel, createLogger, loadConfig } from '@scorpion/kernel';
import { createOsirisModule, type OsirisModuleService } from '@scorpion/osiris/module';
import osirisPackage from '@scorpion/osiris/package.json' with { type: 'json' };
import type { ServicesPublic } from '@scorpion/registry-services/public';
import { moduleIds, profileName, sources } from '../generated/profile.ts';

const tag = process.env.OSIRIS_E2E_TAG ?? '';
const serviceId = process.env.OSIRIS_E2E_SERVICE ?? '';
const list = process.env.OSIRIS_E2E_LIST ?? 'full';
if (!/^[a-z0-9-]{1,32}$/.test(tag))
  throw new Error('OSIRIS_E2E_TAG must be a short lower-case tag');
if (!/^[0-9a-f-]{36}$/.test(serviceId)) throw new Error('OSIRIS_E2E_SERVICE must be a service id');
if (list !== 'full' && list !== 'empty') throw new Error('OSIRIS_E2E_LIST must be full or empty');

/** The aligner's infrastructure id with a hash of the tag in its first group. */
const infrastructureId = `${createHash('sha256').update(tag).digest('hex').slice(0, 8)}${OSIRIS_FIXTURE_IDS.aligner.slice(8)}`;

/** The fixture with the aligner under the tagged id only, its activities as they are or none. */
function tagged(): OsirisFixture {
  const infrastructures = structuredClone(OSIRIS_FIXTURE.infrastructures) as {
    count: number;
    data: { id: string }[];
  };
  infrastructures.data = infrastructures.data
    .filter((row) => row.id === OSIRIS_FIXTURE_IDS.aligner)
    .map((row) => ({ ...row, id: infrastructureId }));
  infrastructures.count = infrastructures.data.length;
  return {
    ...OSIRIS_FIXTURE,
    infrastructures,
    activities: {
      [infrastructureId]:
        list === 'full'
          ? OSIRIS_FIXTURE.activities![OSIRIS_FIXTURE_IDS.aligner]
          : { status: 200, count: 0, data: [] },
    },
  };
}

const fixture = tagged();
const config = loadConfig({ PROFILE: profileName, ...process.env });
const kernel = createKernel({
  profile: { name: profileName, modules: moduleIds },
  sources: sources.map((source) => {
    if (source.manifest.id === 'osiris')
      return {
        manifest: createOsirisModule({ client: () => createStubOsirisClient(fixture) }),
        packageJson: osirisPackage,
      };
    if (source.manifest.id === 'bibliometrics')
      return {
        manifest: createBibliometricsModule({
          resolver: createStubDoiResolver(),
          openAlex: () => createStubOpenAlex(),
        }),
        packageJson: bibliometricsPackage,
      };
    return source;
  }),
  config,
  log: createLogger({ level: 'warn' }),
});
try {
  await kernel.start();
  const osiris = kernel.services.get('osiris') as OsirisModuleService;
  const services = kernel.services.get('registry.services') as ServicesPublic;
  await osiris.account.ensureAccountAsSystem();
  const actor = await osiris.account.actorAsSystem();
  if (!actor) throw new Error('the account osiris-sync cannot write');
  await services.setIdentifier(actor, serviceId, 'denbi', infrastructureId);
  const report = await osiris.imports.importAsSystem();
  console.log(
    JSON.stringify(
      report.status === 'ok'
        ? {
            status: report.status,
            runId: report.runId,
            added: report.summary.added,
            removed: report.summary.removed,
            held: report.summary.held,
            problems: [...new Set(report.problems.map((line) => line.kind))].sort(),
          }
        : report,
    ),
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  // A second node must never outlive its one run: stop with a bound, then leave whatever the kernel still holds open.
  await Promise.race([
    kernel.stop(10_000),
    new Promise((resolve) => setTimeout(resolve, 15_000)),
  ]).catch(() => undefined);
  process.exit(process.exitCode ?? 0);
}
