---
'scorpion': minor
---

The `denbi` and `full` images gain the module `denbi.srp`, which keeps the services of this instance in step with the de.NBI Service Registration Platform (SRP). Set it up in this order: the dry run (this entry), the matching, the sync and its mappings (the entries below). The dry run only **reads** the SRP and reports what a sync would do; it changes no service, organisation or KPI set.

- **The SRP key.** Store the SRP's admin key once: `scorpion set-secret denbi.srp.api-key` (the value is asked for, never taken from the command line). It is kept encrypted and sent only to the SRP address in the settings.
- **`scorpion srp-dry-run`** reads every SRP submission and prints: how many there are per status, how many approved records match an existing service by name (exactly, closely or not at all) with the best candidates, which categories, host institute labels and service centers occur and whether they are mapped, and one line per problem (an unknown status, an unmapped institute, several licences, a value this instance refuses, a record of a wrong shape). Exit code 0 when done, 1 when the SRP cannot be read, 2 without a key.
- **`scorpion srp-account`** creates the account `srp-sync`, with the Admin role, that the sync writes as. Nobody can sign in as it. It never changes an account of that name that already exists.
- **New settings** (Administration → Settings, "Service Registration Platform sync"): the SRP address (default `https://service-registry.bi.denbi.de`) and how the key is sent (`AdminKey` or `ApiKey`); the status actions; the mappings from SRP categories to KPI sets, host institute labels to providers and service centers to consortia; and, for the sync, whether new services are created (off), their stage and visibility, the contact type, and how long run reports are kept (90 days).
- One migration adds the module's tables (`denbi_srp_record`, `denbi_srp_run`, `denbi_srp_problem`). Nothing needs to be configured until you run the dry run.
