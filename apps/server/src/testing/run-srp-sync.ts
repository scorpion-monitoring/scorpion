// For the browser tests only (`apps/web/e2e/srp-sync.spec.ts`): runs the SRP sync once, as a second node of the running stack, with
// the SRP adapter replaced by the stub over the invented fixture snapshot (`packages/integrations/src/fixtures/srp/`). Everything
// else is the product's own code over the stack's database: the account `srp-sync` (found or created, as `srp-account` does), the
// settings, the matching, the services, the KPI sets and the notice. It never reaches the network: the stub answers the list, and
// the logo fetch refuses every address. Not part of the image's commands; nothing imports it.
//
// `SRP_E2E_TAG` makes the snapshot the run's own: every SRP id, service name and host institute label gets the tag (an SRP id
// keeps the form of a UUID, which the scheme `denbi` asks for: its first group becomes a hash of the tag), and
// `SRP_E2E_CATEGORY_BASE` is added to every category id, so two runs of the journey on one stack (a retry, or the other spec that
// shares the database) never see each other's records, labels or categories. It prints the sync's report (counts and problem
// kinds, no names) as one JSON line.
import { createHash } from 'node:crypto';
import { createSrpModule, type SrpModuleService } from '@scorpion/denbi-srp/module';
import srpPackage from '@scorpion/denbi-srp/package.json' with { type: 'json' };
import { createStubSrpClient } from '@scorpion/integrations';
import { SRP_FIXTURE_PAGES } from '@scorpion/integrations/fixtures/srp';
import { createKernel, createLogger, loadConfig } from '@scorpion/kernel';
import { moduleIds, profileName, sources } from '../generated/profile.ts';

const tag = process.env.SRP_E2E_TAG ?? '';
const categoryBase = Number(process.env.SRP_E2E_CATEGORY_BASE ?? '0');
if (!/^[a-z0-9-]{1,32}$/.test(tag)) throw new Error('SRP_E2E_TAG must be a short lower-case tag');
if (!Number.isInteger(categoryBase) || categoryBase < 0)
  throw new Error('SRP_E2E_CATEGORY_BASE must be a whole number');

/** The tag in the first group of a UUID (so the SRP id stays one), or in front of any other id. */
const tagHex = createHash('sha256').update(tag).digest('hex').slice(0, 8);
const taggedId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id) ? `${tagHex}${id.slice(8)}` : `${tag}-${id}`.slice(0, 64);

/** The snapshot with the tag in every id, name and label, and the category ids moved by the base. */
function tagged(pages: readonly unknown[]): unknown[] {
  return pages.map((page) => {
    const body = structuredClone(page) as { results: Record<string, unknown>[] };
    for (const item of body.results) {
      if (typeof item.id === 'string') item.id = taggedId(item.id);
      if (typeof item.service_name === 'string') item.service_name = `${tag} ${item.service_name}`;
      if (typeof item.host_institute === 'string')
        item.host_institute = `${tag} ${item.host_institute}`;
      const center = item.service_center as { id?: unknown } | null | undefined;
      if (center && typeof center.id === 'string') center.id = `${tag}-${center.id}`.slice(0, 64);
      if (Array.isArray(item.service_categories))
        for (const category of item.service_categories as { id?: unknown }[])
          if (typeof category.id === 'number') category.id += categoryBase;
    }
    return body;
  });
}

const pages = tagged(SRP_FIXTURE_PAGES);
const config = loadConfig({ PROFILE: profileName, ...process.env });
const kernel = createKernel({
  profile: { name: profileName, modules: moduleIds },
  sources: sources.map((source) =>
    source.manifest.id === 'denbi.srp'
      ? {
          manifest: createSrpModule({
            client: () => createStubSrpClient(pages),
            fetchLogo: () => Promise.resolve({ status: 'failed', reason: 'network' }),
          }),
          packageJson: srpPackage,
        }
      : source,
  ),
  config,
  log: createLogger({ level: 'warn' }),
});
try {
  await kernel.start();
  const srp = kernel.services.get('denbi.srp') as SrpModuleService;
  await srp.account.ensureAccountAsSystem();
  const report = await srp.sync.syncAsSystem();
  console.log(
    JSON.stringify(
      report.status === 'ok'
        ? {
            status: report.status,
            seen: report.seen,
            created: report.created,
            updated: report.updated,
            terminated: report.terminated,
            kept: report.kept,
            identifiers: report.identifiers,
            kpis: report.kpis,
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
