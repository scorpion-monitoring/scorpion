import { defineProfile } from '@scorpion/kernel';

// Profile `full`: every module. Target of Gate 4.
//
// Modules (architecture.md, "Deployment profiles and operations"), added from M2 on:
//   Core (all profiles): core.identity, core.authz, core.settings, core.notifications,
//     core.audit, core.ui-shell
//   Registry: registry.organisations, registry.services
//   KPIs: kpi.framework, kpi.ingestion, kpi.analytics, kpi.impact
//   Parity: maturity, onboarding, bibliometrics, network-graph, announcements
//   Operations: backup, public-api, matomo (M13b, ADR-0054; off until an administrator turns it on)
//   denbi.srp: the sync from the de.NBI Service Registration Platform (docs/srp-sync-plan.md). In `full` so that the e2e
//     stack covers its pages (ADR-0058, amended 2026-12-09); it reads nothing until an administrator sets its key.
//   osiris: publications of services from OSIRIS (docs/osiris-publications-plan.md, M16c). It reads nothing until an
//     administrator sets its address and key.
export default defineProfile({
  name: 'full',
  modules: [
    'core.authz',
    'core.settings',
    'core.blob',
    'core.notifications',
    'core.identity',
    'core.audit',
    'core.ui-shell',
    'registry.organisations',
    'registry.services',
    'kpi.framework',
    'kpi.ingestion',
    'kpi.analytics',
    'kpi.impact',
    'bibliometrics',
    'public-api',
    'matomo',
    'denbi.srp',
    'osiris',
  ],
});
