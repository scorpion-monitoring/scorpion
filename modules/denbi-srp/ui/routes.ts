// The server half of the pages of denbi.srp: who may open them. Plain data, so the manifest can use it without loading
// Svelte. The browser half (`./index.ts`) lists the same paths with their components, and `ui.test.ts` checks that the two
// agree. Every page needs `denbi.srp.admin`, the permission of the routes it calls.
import type { NavEntry, RouteEntry } from '@scorpion/core-ui-shell/public';
import { PERMISSION_ADMIN } from '../service/permissions.ts';

export const SRP_PATHS = {
  matching: '/admin/srp',
  runs: '/admin/srp/runs',
  run: '/admin/srp/runs/:id',
  mappings: '/admin/srp/mappings',
} as const;

export const SRP_ROUTES: RouteEntry[] = [
  { path: SRP_PATHS.matching, permission: PERMISSION_ADMIN },
  { path: SRP_PATHS.runs, permission: PERMISSION_ADMIN },
  { path: SRP_PATHS.run, permission: PERMISSION_ADMIN },
  { path: SRP_PATHS.mappings, permission: PERMISSION_ADMIN },
];

export const SRP_NAV: NavEntry[] = [
  {
    id: 'admin.srp',
    label: 'nav.admin.srp',
    path: SRP_PATHS.matching,
    icon: 'link',
    section: 'admin',
    order: 45,
    permission: PERMISSION_ADMIN,
  },
];
