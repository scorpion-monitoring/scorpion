// The server half of the pages of osiris: who may open them. Plain data, so the manifest can use it without loading Svelte. The
// browser half (`./index.ts`) lists the same paths with their components, and `ui.test.ts` checks that the two agree. Every page
// needs `osiris.admin`, the permission of the routes it calls.
import type { NavEntry, RouteEntry } from '@scorpion/core-ui-shell/public';
import { PERMISSION_ADMIN } from '../service/permissions.ts';

export const OSIRIS_PATHS = {
  runs: '/admin/osiris/runs',
  run: '/admin/osiris/runs/:id',
} as const;

export const OSIRIS_ROUTES: RouteEntry[] = [
  { path: OSIRIS_PATHS.runs, permission: PERMISSION_ADMIN },
  { path: OSIRIS_PATHS.run, permission: PERMISSION_ADMIN },
];

export const OSIRIS_NAV: NavEntry[] = [
  {
    id: 'admin.osiris',
    label: 'nav.admin.osiris',
    path: OSIRIS_PATHS.runs,
    icon: 'refresh',
    section: 'admin',
    order: 46,
    permission: PERMISSION_ADMIN,
  },
];
