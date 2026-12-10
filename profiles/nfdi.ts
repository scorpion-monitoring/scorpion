import { defineProfile } from '@scorpion/kernel';

// Profile `nfdi`: an NFDI service registry and KPI tracker (ADR-0058). Every module of `full` except `bibliometrics`, `denbi.srp`
// (the de.NBI sync, ADR-0058 amended 2026-12-09) and `osiris` (the OSIRIS import, which reads services by their SRP id by
// default; ADR-0058 amended 2026-12-10). Published as the image `dev-nfdi` and `<x.y.z>-nfdi`.
//
// Modules (architecture.md, "Deployment profiles and operations"):
//   Core: core.identity, core.authz, core.settings, core.blob, core.notifications, core.audit, core.ui-shell
//   Registry: registry.organisations, registry.services
//   KPIs: kpi.framework, kpi.ingestion, kpi.analytics, kpi.impact
//   Operations: public-api, matomo (off until an administrator turns it on)
export default defineProfile({
  name: 'nfdi',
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
    'public-api',
    'matomo',
  ],
});
