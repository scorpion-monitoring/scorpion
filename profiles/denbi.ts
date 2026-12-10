import { defineProfile } from '@scorpion/kernel';

// Profile `denbi`: the de.NBI service registry and KPI tracker (ADR-0058). Every module of `full`, in the same order: since M16c
// (ADR-0058 amended 2026-12-10, decision D2 of docs/osiris-publications-plan.md) that includes `bibliometrics`, whose citation
// opt-in stays off until a provider opts in, and `osiris` (publications from OSIRIS). It includes `denbi.srp` (the sync from the
// de.NBI Service Registration Platform, docs/srp-sync-plan.md), which `nfdi` leaves out. Published as the image `dev-denbi` and
// `<x.y.z>-denbi`.
//
// Modules (architecture.md, "Deployment profiles and operations"):
//   Core: core.identity, core.authz, core.settings, core.blob, core.notifications, core.audit, core.ui-shell
//   Registry: registry.organisations, registry.services
//   KPIs: kpi.framework, kpi.ingestion, kpi.analytics, kpi.impact
//   Publications: bibliometrics (publications and the publications KPI; no DOI goes to a citation source until a provider opts in)
//   Operations: public-api, matomo (off until an administrator turns it on)
//   de.NBI (and full): denbi.srp (the SRP sync); osiris (publications from OSIRIS; reads nothing without its address and key)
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
    'bibliometrics',
    'public-api',
    'matomo',
    'denbi.srp',
    'osiris',
  ],
});
