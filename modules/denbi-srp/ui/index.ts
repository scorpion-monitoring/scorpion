// The browser half of the pages of denbi.srp. Only the web app imports this file (ADR-0027); the server half (who may open
// them) is `./routes.ts`, and `ui.test.ts` checks that the two agree.
import type { UiRoute } from '@scorpion/contracts';
import { loadMappings, loadMatching, loadRun, loadRuns } from './loaders.ts';
import { SRP_PATHS } from './routes.ts';

export { messages } from './messages.ts';
export { widgets } from './widgets.ts';

const routes: UiRoute[] = [
  { path: SRP_PATHS.matching, load: loadMatching, component: () => import('./Matching.svelte') },
  { path: SRP_PATHS.runs, load: loadRuns, component: () => import('./Runs.svelte') },
  { path: SRP_PATHS.run, load: loadRun, component: () => import('./Run.svelte') },
  { path: SRP_PATHS.mappings, load: loadMappings, component: () => import('./Mappings.svelte') },
];

export default routes;
