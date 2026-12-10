import { defineProfile } from '@scorpion/kernel';

// Profile `denbi`: the de.NBI service registry and KPI tracker (ADR-0058). Every module of `full` except `bibliometrics`; that
// includes `denbi.srp` (the sync from the de.NBI Service Registration Platform, docs/srp-sync-plan.md), which `nfdi` leaves out.
// Published as the image `dev-denbi` and `<x.y.z>-denbi`.
//
// Modules (architecture.md, "Deployment profiles and operations"):
//   Core: core.identity, core.authz, core.settings, core.blob, core.notifications, core.audit, core.ui-shell
//   Registry: registry.organisations, registry.services
//   KPIs: kpi.framework, kpi.ingestion, kpi.analytics, kpi.impact
//   Operations: public-api, matomo (off until an administrator turns it on)
//   de.NBI (and full): denbi.srp (reads the SRP; writes nothing until sprint 3 of its plan)
export default defineProfile({
  name: 'denbi',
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
    'denbi.srp',
  ],
});
