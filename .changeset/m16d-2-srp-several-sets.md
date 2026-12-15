---
'scorpion': patch
---

**The SRP sync gives a service the KPI sets of all its categories.** Until now the category with the lowest SRP id gave the KPI set, and the indicators of the other categories were added as optional ones.

- **After the upgrade a KPI can become recommended or mandatory that was optional before.** That is the fix: an indicator of a second category lost the necessity its KPI set gives it. It now has the strongest necessity of all the sets of the service. No KPI is removed, and past months keep the KPIs they had. Expect providers to ask about it: the approved members of the provider get one notice for each service whose KPI sets changed.
- **Nothing to run.** The first sync after the upgrade converts the services, each in one step. A service whose SRP record is terminated or has no mapped category stays as it is until its record has one. The sync's report says how many services it converted.
- **The main KPI set of a synced service is a proposal** until a manager of the provider or an administrator confirms it. The sync proposes the first category the SRP lists and then keeps the main set as long as one of the service's categories gives it. Main sets that the sync chose before are proposed again; one that a person chose stays confirmed.
- **Indicators that a provider added by hand stay**, and the sync no longer adds any.
- The notice to the provider names the additional sets, says when the main set is only proposed, and says when a confirmed one was replaced.
- A record mapped to more than 21 KPI sets is reported as `too-many-sets` (new) and keeps its KPIs. `too-many-extras` only appears in runs stored earlier. The output of `srp-sync` and the result of the job `denbi.srp.sync` count `mainProposed` and `converted`.
