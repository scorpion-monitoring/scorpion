# ADR-0058: the `denbi` and `nfdi` profiles

- Status: Accepted
- Date: 2026-12-01
- Relates to: [ADR-0030](0030-core-only-profile.md), [ADR-0032](0032-registry-profile.md),
  [ADR-0056](0056-bibliometrics-publications-citations-and-the-trusted-kpi-write.md)

## Context

ADR-0030 removed the profiles `denbi-registry` and `nfdi-onboarding` because their module lists were empty: their images contained
nothing. ADR-0032 then chose the name `registry` for the Gate 2 image so that the name of a profile under test carries no operator.
The two operators the rebuild serves, de.NBI and NFDI, now need images of their own with real module lists, and de.NBI does not want
the publications and citations of `bibliometrics` in its deployment yet.

## Decision (the maintainer, 2026-12-01)

1. **Two profiles, `denbi` and `nfdi`**: every module of `full` except `bibliometrics`, in the order of `full`. The two lists are the
   same for now; they are separate profiles so that they can diverge without renaming an image an operator already pulls. A test in
   `profiles/profiles.test.ts` holds them to "`full` without `bibliometrics`" until one of them diverges on purpose.
2. **CI builds and publishes four images**: `full`, `core-only`, `denbi` and `nfdi` (`dev-<profile>`, `dev-<short sha>-<profile>`,
   `<x.y.z>-<profile>`). The `registry` image is no longer built or published; its profile file stays, as the tests and the docs
   export use it, and `pnpm build --profile registry` still builds it. The fixture profile leg that proves the module-set check
   stays. The workflow keeps its permissions and pins nothing new.
3. **Operator names in profile ids are allowed** for profiles with real modules. This is not instance branding (CLAUDE.md rule 9): no
   text a person reads comes from the profile name, and the instance name, logos and legal texts still come from settings.

## Consequences

- An operator who pulled `dev-registry` gets no newer image under that tag; `registry` was a staging image (Gate 2), not a deployed one.
- A module added to `full` is not in `denbi` or `nfdi` until it is added there too; the profile test fails until the lists are
  decided, so the choice is made in the pull request that adds the module.
- The citations KPI, the provider opt-in and the lock of ADR-0056 are not in the `denbi` and `nfdi` images; kpi.ingestion's
  `kpi.indicatorLock` has no contributor there, so nothing is locked.
- Four image builds per push instead of three plus the fixture.

## Amended (the maintainer, 2026-12-09): `denbi.srp` in `full`

`denbi.srp`, the sync from the de.NBI Service Registration Platform ([plan](../srp-sync-plan.md)), was first in `denbi` only. The
end-to-end stack runs the profile `full` and nothing else, so its pages had no Playwright journey. Rather than build and run a
second stack in CI for one module, `denbi.srp` is now in `full` too:

- `full` holds every module, `denbi.srp` included (last, after the modules it reads). `denbi` is again "`full` without
  `bibliometrics`"; `nfdi` is "`full` without `bibliometrics` and `denbi.srp`". `profiles/profiles.test.ts` holds both.
- In `full` the module does nothing on its own while the secret `denbi.srp.api-key` is not set. Since sprint 3 it has a daily job,
  `denbi.srp.sync` (pg-boss schedules it in `full` too, and runs it once when the schedule is created), and the command
  `srp-sync`; without the key the job and the commands stop before any request, store no run and write nothing (the job logs
  one line at info). The e2e stack never sets the key; the journey writes the records it needs into the stack's database.
- Its pages are behind `denbi.srp.admin`, which only Admin holds, so the `full` image shows them to nobody else.

## Amended (the maintainer, 2026-12-10): `bibliometrics` and `osiris` in `denbi`

M16c imports the publications of de.NBI services from OSIRIS ([plan](../osiris-publications-plan.md), decision D2, decided
2026-12-10). Publications live in `bibliometrics`, so de.NBI now wants it; the reason of decision 1 for leaving it out ("de.NBI does
not want the publications and citations of `bibliometrics` yet") no longer holds for the publications:

- `denbi` gains `bibliometrics` and the new module `osiris`, in the order of `full`. **`denbi` is now every module of `full`**;
  `profiles/profiles.test.ts` holds it to that, so a module added to `full` later is a decision for `denbi` in the same pull
  request, as before. The two profiles stay separate, so that they can diverge again without renaming an image.
- No DOI of a de.NBI service goes to a citation source by default: every provider starts opted out of citation retrieval
  (ADR-0056, "Amended: the provider opts in"), so the monthly refresh sends none of its DOIs to OpenAlex and writes no
  Bibliographic KPI for it until its provider opts in. de.NBI gets the publications. Note that the setting `enabled` of
  `bibliometrics` is **on** by default (the plan's D2 assumed it off): a DOI added to a service, by a person or by the import, is
  looked up at doi.org for its title, authors and date. That is no citation source; an administrator who wants no request at
  all turns `enabled` off.
- `nfdi` leaves out `bibliometrics` (unchanged), `denbi.srp` and `osiris`: "`full` without `bibliometrics`, `denbi.srp` and
  `osiris`". `osiris` reads services by the identifier scheme its setting names (`denbi`, the SRP id, by default); an NFDI instance
  that runs OSIRIS can add it to its profile later (the plan's decision D3).
- In `full` and `denbi`, `osiris` does nothing on its own while its address (setting `baseUrl`, empty by default) or its secret
  `osiris.api-key` is not set: no request, no run, nothing written. It has no job, route or page in this state; the e2e stack sets
  neither.
