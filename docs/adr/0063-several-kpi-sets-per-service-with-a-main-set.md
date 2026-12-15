# ADR-0063: several KPI sets per service, with a main set

- Status: Accepted (2026-12-15, with the decisions D1 to D6 of the [plan](../m16d-plan.md) §10)
- Date: 2026-12-14
- Relates to: [ADR-0040](0040-indicators-follow-rimo.md), [ADR-0041](0041-measurement-model.md),
  [ADR-0036](0036-service-access.md). Supersedes decisions 4 and 5 of [ADR-0060](0060-denbi-srp-sync.md).
- Spec: [kpi-multi-set-spec.md](../kpi-multi-set-spec.md). Milestone: M16d.

## Context

A service has exactly one KPI set plus extras, and an extra is always `optional` (FEATURES: "each service has exactly one
category"). The SRP sync showed that de.NBI services belong to several categories. `denbi.srp` worked around the model: the
category with the lowest SRP id gives the set, the indicators of the others become extras. That loses necessities without
anyone seeing it (a `mandatory` KPI of a second category becomes `optional`), makes the main category depend on the SRP's
numbering, and forces `denbi.srp` to track the extras it added.

A service still has one main category, used for its headline KPI (the set's evaluation in `kpi.impact`). The SRP does not say
which category is the main one. de.NBI is asking the SRP to provide it.

## Decision

1. **One main set and any number of additional sets.** `kpif_service_set` stays the main set, so every reader of "the set of a
   service" keeps its meaning. A new table `kpif_service_additional_set` holds the others (at most 20, `on delete restrict`).
   Considered and rejected: an unordered group of sets (the main category exists and the headline needs it) and sets composed
   of other sets (the combinations of 7 categories explode; kept in the backlog for a common baseline).
2. **The effective list is the union of the sets, the strongest necessity winning, plus the extras.** Each row names the sets
   that contain it. Extras stay `optional` and cannot be raised.
3. **The order of necessities is RIMO's**, not instance data: `mandatory` (`mandatoryFor`) > `recommended` (`recommendedFor`)
   > every other term (`appliedTo`). `rdf.ts` already uses it, and one shared function serves the RDF export and the merge.
   > The vocabulary's `sortOrder` is not used: reordering the display must not change what a service has to report. Considered and
   > rejected: a rank column on vocabulary terms in `core.settings`. That is a change to a core module for one vocabulary whose
   > order a standard already fixes. Ties between terms an Admin added go to the main set's term, then to the first set by name.
4. **The main set is proposed or confirmed.** Whoever holds `kpi.framework.service.kpis.edit` for the service (Admin, the
   approved managers of its provider) confirms it, or picks another of the service's current sets as the main one. No new
   permission. Only callers inside the process can propose (`denbi.srp`); no route can. A person who chooses a different main set
   confirms it.
5. **`denbi.srp` proposes the first mapped category it sees, in the SRP's order, and then keeps it.** A run never moves a main
   set that is still among the service's mapped sets, confirmed or not, so a change of the SRP's array order changes nothing. If
   a confirmed main set's category disappears, the run proposes the first remaining one and tells the provider. The other mapped
   sets are the additional sets. The sync no longer touches extras; they are only what people chose. A fixed order of categories
   in the settings was rejected: it is the lowest-id rule with a different list, and it would be wrong for every service whose main
   category is low in it.
6. **When the SRP provides the main category, the SRP wins.** The run then sets it as confirmed, and confirming in Scorpion is
   refused for linked services. The SRP is the source of truth for metadata (ADR-0060 decision 2).
7. **History records the additional sets.** A change of the main set, the additional sets or the extras appends a history row,
   as today. Confirming without a change of set does not, because the KPIs do not change; the audit log records it. The rows of a
   set are still read as they are now, also for past months (unchanged, documented, versioning remains in the backlog).
8. **Upgrade:** every existing main set becomes confirmed. The first `denbi.srp` run after the upgrade marks proposed again the
   main sets that the sync wrote, and turns its extras into additional sets.

## Consequences

- No necessity of a service's categories is lost. After the upgrade, some KPIs of SRP services become `recommended` or
  `mandatory` where they were `optional`. That is the fix, and the changeset tells operators.
- Readers of the main set (`kpi.impact`'s headline, the wizard) are unchanged. `servicesOfSetAsSystem` and the service list's
  "KPI set" filter match main and additional sets. Readers of the effective
  list (ingestion's reminder, analytics, v1's `indicators?service=`) get the union without a change of their schema.
- The headline of a service with a proposed main set may be the wrong set's until someone confirms it. The UI marks proposed
  main sets, and Admins can filter for them. Whether managers confirm is the riskiest assumption; the fallback is a bulk
  confirmation by Admins or the SRP field (decision 6).
- `denbi_srp_sync_extra` becomes unused after the upgrade run and is dropped one release later (backlog).
- Instances without `denbi.srp` see one new, optional field and no change in their KPIs.
- This departs from the requirements baseline (FEATURES.md: "each service has exactly one category", the old app's model). The
  baseline describes the old app and is not edited; this ADR records the change.
