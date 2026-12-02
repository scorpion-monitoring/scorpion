# Contributing

Read [CLAUDE.md](CLAUDE.md) first: it holds the module, API, security and testing rules.
This file summarises how work gets into `main`.

## Scope

- Every task belongs to a milestone in [docs/implementation.md](docs/implementation.md). Stay
  inside that milestone's scope.
- Anything outside it goes to [docs/backlog.md](docs/backlog.md) instead of being implemented.
- If a requirement in `docs/FEATURES.md` looks wrong or conflicts with the architecture, stop
  and ask. Record the answer in an ADR (`docs/adr/`).
- Add an ADR for every decision that changes the architecture.
- Write issues, pull requests, commit messages, code comments and documentation in English.

## Branches

| Branch            | Created from  | Merged into                  | Purpose                                                                  |
| ----------------- | ------------- | ---------------------------- | ------------------------------------------------------------------------ |
| `main`            |               |                              | Released code only. Every merge is a release and is tagged `v<version>`. |
| `dev`             | `main` (once) |                              | Integration branch. Always green; release branches are cut from it.      |
| `feature/<topic>` | `dev`         | `dev`                        | All regular work: features, fixes, refactoring, docs.                    |
| `release/<x.y.z>` | `dev`         | `main`, then back into `dev` | Prepares a release: `changeset version`, final fixes.                    |
| `hotfix/<x.y.z>`  | `main`        | `main`, then back into `dev` | Urgent fix for a released version.                                       |

- `<topic>` is lower-case kebab case and starts with the milestone where there is one:
  `feature/m1-module-loader`, `feature/m7-wizard-steps`. Only `main`, `dev` and the three
  prefixes above are allowed.
- Nobody commits to `main` or `dev` directly. Every change arrives through a pull request with
  CI green. CI checks the branch names and the direction of the merge
  (`scripts/branch-policy.ts`).
- A fix found while stabilising a release goes into the release branch from a
  `feature/*` branch; the release branch carries it back into `dev`.
- Keep feature branches short-lived: rebase on `dev` before opening the pull request. Merge with
  a merge commit, not a squash, so the small commits described below stay intact.
- Delete a branch once it is merged. Release and hotfix history lives on in the tags.
- Dependabot opens its pull requests from `dependabot/<ecosystem>/...` branches into `dev`
  (`.github/dependabot.yml`). The branch policy allows that and nothing else from those branches.
- **Branch protection** for `main` and `dev` (a repository setting that the maintainer applies; see
  [docs/m4a-sprint-plan.md](docs/m4a-sprint-plan.md) §4, item 11): changes arrive through pull requests
  only, with the required checks **Lint, type check, test**, **Dependency audit** and **CodeQL**
  passing; no force pushes, no deletion, and administrators are included, so nobody can bypass the
  rules. Required approvals stay at 0 while there is one maintainer. The release flow already goes
  through pull requests (`release/*` into `main`, then the merge-back into `dev`), so it needs no
  bypass. Do not rename a required job without changing the setting in the same step.
- Public API v1 changes must be additive. A breaking change goes to v2 and needs an ADR.

## Journey specs

The main user journeys of a profile are Playwright specs in `apps/web/e2e/journeys/`, one file per journey of the knowledge base catalogue
(J01 to J18; only the journeys that have a browser spec today exist: J01 to J10 and J12; J11 is API-only and J13 to J18 need modules that are not released).

- **Name:** `jNN-<slug>.spec.ts`, with the id and the slug of the catalogue (`j06-create-service.spec.ts`), and `test.describe('J06: Create a service with the wizard', ...)`.
- **Steps:** one `test.step` per thing a person sees or does, titled as the knowledge base shows it: a short imperative sentence that starts with a capital
  letter and has no full stop (`Open the wizard from the catalogue`). Setup, calls of the API that stand for fixtures, and assertions about what no person sees
  stay outside a step. A step title is a string literal, never built from a value.
- **A spec that covers two journeys is split,** and every assertion is kept: the journey's own tests move into its file; the edge cases stay in the feature spec
  (`services.spec.ts`, `profile.spec.ts`, ...), which are not journeys and keep their names. Shared helpers live in `apps/web/e2e/support/`.
- `apps/web/src/journeys.test.ts` fails for a spec in the folder that breaks these rules, and the docs export lists the steps.
- **Pictures:** where a screen is not obvious from the step's words, call `await docShot(page, 'j06', 'wizard-basics')` at the end of the step (sparingly; not every
  step). It takes the screen in the light and the dark theme at 1280 x 800 and writes `reports/doc-shots/j06/01-wizard-basics.light.png` and `.dark.png`
  (the number counts the calls of the test; a slug is used once per journey, which `apps/web/src/doc-shot.test.ts` checks). It does nothing unless `DOC_SHOTS=1`, and
  only in the `root` project, so the default suite is not slower. Pass `mask` for anything that is not fictional (the secret of a token is masked) and `scrollTo`
  to bring a part of the page into view. Take them yourself with
  `E2E_STACKS=root DOC_SHOTS=1 pnpm test:e2e --project=root journeys`; the CI job **Doc screenshots** does the same and keeps the folder as the artifact
  `docs-screenshots` (the docs export puts it in `screenshots/`). The pictures show only demo data (`scorpion seed --demo`) or what the spec made up.

## The docs export

`pnpm scorpion docs:export [--out <dir>] [--zip <file>] [--screenshots <dir>]` writes the reference data of a checkout as JSON for the
[knowledge base](https://github.com/scorpion-monitoring/knowledgebase): modules, permissions, settings (with JSON Schemas and defaults), events,
registries, jobs, the environment variables, the CLI with its flags, the public OpenAPI document of each profile, the profile matrix (defined and planned),
the journeys with their steps, and the pictures of `docShot()`. The layout and the schema are in [ADR-0047](docs/adr/0047-docs-export.md).

- **The manifests are the source.** A permission, setting, event, registry, job, command or `env` entry that the manifest does not declare is not in the export,
  and the README of a module must not carry a second copy of those lists: it explains what the manifest cannot say.
- **CI builds it on every run** (job **Docs export**, artifact `docs-export`), so a change that breaks it fails the pull request. On a release tag the job
  **Release assets** attaches `docs-export.zip` to the GitHub release (and makes the release when there is none).
- It is deterministic (sorted keys, sorted rows, a fixed time stamp in the zip), so a diff of two exports shows real changes. `apps/server/src/docs-export.test.ts`
  exports twice and compares, checks every file against its schema and the permissions against the manifests.
- A journey spec with no `test.step` fails the export. A change that removes or renames a file, or changes what a field means, raises `schemaVersion`.

## Security assurance

The README badges for ASVS 5.0 (chapters V6, V7, V8 and V10), OpenSSF Best Practices and OpenSSF Scorecard are claims that CI keeps true; see
[docs/security/README.md](docs/security/README.md).

- `pnpm security:asvs` runs in the **ASVS assessments** job after the unit and end-to-end tests, which hand it their JUnit reports. It checks the assessment files in `docs/security/asvs/` against the
  pinned ASVS source and the test reports, and fails if a generated report or the README badge block was edited by hand. Regenerate them with
  `pnpm security:asvs --write`; never edit them.
- The **ASVS impact** check fails a pull request that changes a security-scoped path (`modules/core-identity/**`, `modules/core-authz/**`,
  `apps/server/src/pipeline/**`, `packages/contracts/src/route.ts`, `docs/security/**`) without changing the matching chapter file. If the change
  cannot affect an assessment, add the label `asvs-no-impact` and a line `ASVS impact: none because <reason>` to the description. The check is not
  a required check yet; it becomes one after it is on `main`.
- Tag a test that proves a requirement with `[ASVS-<chapter>.<section>.<requirement>]` in its title. The fields `assessor`, `assessed_commit`, `assessed_on`,
  `second_pass`, `reviewer` and `assessment_type` belong to the maintainer.

## Drizzle Studio

`pnpm db:studio` opens [Drizzle Studio](https://orm.drizzle.team/drizzle-studio/overview) on the development database (`DATABASE_URL` from `.env`, default
the one `pnpm dev` starts) with the tables of the kernel and of every module, at `https://local.drizzle.studio`. It listens on `127.0.0.1` only (port 4983, or
`STUDIO_PORT`) and refuses `NODE_ENV=production`. **Studio can write to the database**: an edit there bypasses the service layer, the outbox, the audit
log and every validation. Use it to look, not to change data you could change through the app. It is a development tool: `drizzle.config.ts` is in no profile and
in no image, and migrations are still written per module with `pnpm db:generate`. `scripts/drizzle-config.test.ts` fails when a module with a `db/schema.ts` is
not covered by the config.

## Commits

- Small, reviewable commits.
- Message format: `<module>: <imperative summary>`, for example
  `kpi-ingestion: add XLSX adapter`. For work outside a module, use the area instead
  (`repo`, `ci`, `docker`, `docs`, `server`, `web`, `testing`).
- When a module manifest changes (permissions, settings, events, registries, jobs), update that
  module's `README.md` in the same commit.
- Every pull request adds a changeset (see below), unless it only changes documentation. CI fails
  a pull request without one.
- Say in the PR description why any new runtime dependency is needed. Never add Redis or
  another stateful service: Postgres is the only required one.

## Changesets and the changelog

`CHANGELOG.md` is generated by [Changesets](https://github.com/changesets/changesets). Never
edit it by hand.

- `pnpm changeset`: pick the package `scorpion` and a bump (`patch` for fixes, `minor` for
  features, `major` only for a breaking change), then write a one- or two-sentence summary for
  operators and API users: what changed and what they have to do.
- `pnpm changeset --empty`: for changes nobody outside the team notices (tests, CI,
  refactoring, internal docs).
- Commit the generated `.changeset/*.md` file with your change.
- **Docs-only exemption:** a pull request needs no changeset when every changed file matches
  `docs/**`, `**/*.md` (except `CHANGELOG.md`) or `.github/ISSUE_TEMPLATE/**`. One other file, for
  example a workflow or a script, brings the requirement back. Tests, CI and refactoring still
  need `pnpm changeset --empty`.
- **Dependabot exemption:** a pull request that Dependabot opened (branch `dependabot/*`, author
  `dependabot[bot]`) needs no changeset when it changes only `package.json` files, `pnpm-lock.yaml`,
  `docker/Dockerfile` or `.github/workflows/*.yml`. Anything else in a bot pull request needs one.
- `pnpm changeset:check` runs the same check as CI.
- `pnpm openapi:diff` compares the committed v1 OpenAPI document with the one of the last release tag and fails a breaking
  change (a removed path, field or enum value, a narrowed type, a new required request field, a removed security scheme).
  `--base <ref>` compares with another ref.

The internal `@scorpion/*` packages are not versioned separately. The root package
`scorpion` carries the one product version, which the image tags use.

## Continuous integration

The `CI` workflow runs its work as parallel jobs, so a run takes as long as its slowest job:

| Job                          | Does                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Static checks`              | branch policy, changeset check, `pnpm check`, `pnpm openapi:diff` (v1 compatibility)                                                                   |
| `Unit tests (n/6)`           | `pnpm test --shard=n/6`, one JUnit file per shard                                                                                                      |
| `End-to-end tests (n/4)`     | Playwright, one JUnit file per shard (the browser download is cached)                                                                                  |
| `ASVS assessments`           | `pnpm security:asvs` over the joined JUnit reports                                                                                                     |
| **`Lint, type check, test`** | the gate: succeeds only when the four jobs above did; this is the required check                                                                       |
| `Docs export`                | `scorpion docs:export` with the pictures of the job above; keeps `docs-export` (folder and zip); a release tag attaches the zip (job `Release assets`) |
| `Doc screenshots`            | the journey specs with `DOC_SHOTS=1`; keeps the pictures as the artifact `docs-screenshots` (not part of the gate)                                     |
| `Image (...)`                | builds and smoke-tests each profile image beside the tests (needs only `Static checks`)                                                                |

Branch protection requires the gate by name, so the jobs behind it can be split, renamed or
added without a change to the ruleset. When the unit tests near the 20-minute limit of a job,
raise the shard count in `.github/workflows/ci.yml` (the matrix and the `/6` or `/4` in the command);
do not raise the limit. `pnpm test` without `--shard` still runs everything, as before.

## Images in the registry

The `Publish (<profile>)` jobs of the `CI` workflow push the images of `full`, `core-only`, `denbi` and `nfdi` to the
GitHub container registry, as `ghcr.io/scorpion-monitoring/scorpion:<tag>`. They run only after the gate and the
`Image (...)` smoke tests passed, never for a pull request, and the job has `packages: write` as the only widening
of the workflow's read-only permissions.

| Event                  | Tags                                                     |
| ---------------------- | -------------------------------------------------------- |
| push to `dev`          | `dev-<profile>` (newest) and `dev-<short sha>-<profile>` |
| tag `v<x.y.z>` on main | `<x.y.z>-<profile>`                                      |

To run one, log in once with a personal access token that has `read:packages`
(`docker login ghcr.io -u <user>`), then
`docker pull ghcr.io/scorpion-monitoring/scorpion:dev-core-only`. A new package is private; in the
package settings on GitHub, link it to the repository and set its visibility. Use the fixed
`dev-<short sha>-<profile>` tag to deploy or roll back to one build.

## Dependency audit

CI runs `pnpm audit:check` (the `Dependency audit` job). It reads the lockfile, runs
`pnpm audit --audit-level high --prod` and fails on a `high` or `critical` advisory in a production
dependency. `moderate` and `low` advisories are listed and never block. An advisory can appear
overnight and fail a pull request that touched nothing: update the dependency, or, if no fixed
version exists, add an entry to `.github/audit-allowlist.json`:

```json
{
  "entries": [
    {
      "id": "GHSA-xxxx-xxxx-xxxx",
      "package": "name",
      "reason": "Why the advisory does not apply or cannot be fixed yet (at least 20 characters).",
      "expires": "2026-12-31"
    }
  ]
}
```

Every entry needs a reason and an expiry date. An expired entry fails the check, so the decision is
looked at again; an entry that matches no advisory prints a warning and should be removed.

## Pinned dependencies

Every action in `.github/workflows/` is pinned by its full commit SHA with the release in a trailing
comment, and every `FROM` in `docker/Dockerfile` by digest. `scripts/pinned-dependencies.test.ts`
fails on an unpinned `uses:` or `FROM`, on `curl | sh`, and on `npx` without an exact version. Dependabot
moves tag and SHA (or digest) together. To pin by hand, resolve the SHA from the upstream release
(`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`, and dereference an annotated tag) or the digest from
the registry (`docker buildx imagetools inspect <image>:<tag>`). Never copy one from memory.

## Releases

Each milestone ends with a release. Before `v1.0.0` (M18), a milestone is a `minor` release
(M0 is `0.1.0`) and a fix is a `patch`; do not use `major` before then.

1. Branch `release/<x.y.z>` from `dev`. `<x.y.z>` is the version that
   `pnpm changeset status` announces.
2. Run `pnpm changeset version`. It consumes the pending changesets, sets `version` in the root
   `package.json` and writes `CHANGELOG.md`. Review both and commit
   (`release: v<x.y.z>`).
3. Open a pull request into `main`. CI skips the changeset check for it because it changes
   `CHANGELOG.md`.
4. After the merge, tag the merge commit on `main` with an annotated tag `v<x.y.z>`. The tag
   push builds the profile images and publishes them as `ghcr.io/<owner>/scorpion:<x.y.z>-<profile>`
   (see "Images in the registry").
5. Merge `main` back into `dev`, so `dev` has the new version and changelog.

A hotfix follows the same steps, but starts from `main` as `hotfix/<x.y.z>`: commit the fix
with its changeset, then run `pnpm changeset version`.

A pull request runs the workflows of its base branch. Before a new job becomes a required check
for `main`, the job has to be on `main`, through a release or a hotfix; otherwise every pull
request into `main` waits for a check that never starts. A hotfix that a required check blocks
for that reason carries the job with it, as `v0.5.1` did for **Dependency audit** and **CodeQL**.

## Before you push

```bash
pnpm check                                  # lint, format, type check
pnpm test                                   # all packages (needs Docker)
pnpm test --filter @scorpion/<package>      # the packages you touched
pnpm test:e2e                               # if a user journey is affected
pnpm test:all                               # unit and e2e at once, the e2e in two runs (one per base path)
pnpm openapi:diff                           # if a v1 route changed: compares with the last release tag
pnpm changeset                              # or: pnpm changeset --empty
```

## Definition of done

From [docs/implementation.md](docs/implementation.md) §1. A milestone is **done** only when
all of the following hold:

1. Code is merged to `dev` through pull requests with CI green (lint, type check, unit,
   integration, contract, and E2E tests for any affected journey), and the milestone is
   released: a `release/*` branch merged into `main` and tagged `v<version>`.
2. Every new route declares a `permission` and has a test for a denied request.
3. Every multi-row write runs in one transaction and has a rollback test.
4. Every input is validated by Zod. Invalid input returns 422 (problem+json) and never 500.
5. New tables live in the owning module's schema file and migration folder, prefixed with the
   module name.
6. Every defect from FEATURES.md §5 that the milestone touches has a named regression test
   (`defect-NN.*.test.ts`).
7. The public OpenAPI diff shows no breaking change, or the milestone explicitly bumps the API
   version.
8. Module docs (`modules/<id>/README.md`) are updated: permissions, settings keys, events,
   registries, jobs.
9. Every merged pull request carries a changeset (`pnpm changeset`, or `pnpm changeset --empty`
   for changes that operators and API users do not notice), except docs-only pull requests. `CHANGELOG.md` is written by
   `changeset version` at a release and never edited by hand.
