---
'scorpion': minor
---

The **SRP sync** gets a mappings page, EDAM topics in the Schema.org profile and a notice to the provider (`denbi` and `full` images).

- **Mappings page** (Administration → SRP matching → Mappings, `denbi.srp.admin`): lists the host-institute labels, service centers and SRP categories of the last finished run that have no mapping, or a mapping that no longer names a provider, a consortium or a KPI set, each with its number of records. Choose a provider, a consortium or a KPI set in the row to save the mapping; you no longer type the mappings into the settings form one row at a time. The page does not create organisations: it links to the organisation form.
- **Warnings before a run:** the page warns when **Stage of a new service** is empty while the last run had records that a sync would create (every such create fails), and when **Contact type** is empty while it had records that a sync would write (their contact addresses are left out).
- **Mappings are checked when they are saved,** also in the settings form: a host institute mapped to an organisation that is not a provider, a service center mapped to one that is not a consortium, or a mapping to an organisation that does not exist is refused, naming the row. Only changed rows are checked. A KPI set slug that names no set is still reported by each run.
- **EDAM topics in the Schema.org profile:** a synced service's profile now has `category` with the EDAM topic URIs the SRP gives (at most 50). A service without topics has no `category`. EDAM operations are stored but not shown.
- **Notice to the provider:** when a sync changes the KPI set or the extra indicators of a linked service, the provider's approved members get a notification ("The KPIs of … changed"), in the app and by mail as each person's notification preferences say (category "SRP sync"). Nothing is sent for a service the sync creates, for a change of metadata only, or by a run that writes nothing.
- No change to the limits: SRP records with a logo over the upload limit, an over-long description or a web address as contact email are still reported. Ask the service provider to correct them in the SRP.
