// The browser half of the pages of osiris. Only the web app imports this file (ADR-0027); the server half (who may open them)
// is `./routes.ts`, and `ui.test.ts` checks that the two agree.
import type { UiRoute } from '@scorpion/contracts';
import { loadRun, loadRuns } from './loaders.ts';
import { OSIRIS_PATHS } from './routes.ts';

export { messages } from './messages.ts';
export { widgets } from './widgets.ts';

const routes: UiRoute[] = [
  { path: OSIRIS_PATHS.runs, load: loadRuns, component: () => import('./Runs.svelte') },
  { path: OSIRIS_PATHS.run, load: loadRun, component: () => import('./Run.svelte') },
];

export default routes;
