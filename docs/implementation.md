# Scorpion Rebuild: Implementation Plan

Status: approved architecture, 2026-09-30
Inputs: `FEATURES.md` (requirements baseline) and *Scorpion Rebuild: Overall Architecture* (approved design)

This plan turns the approved architecture into 19 milestones (M0–M18). They are grouped into the four roadmap phases, and each phase ends at a gate. Every milestone ends with a release: work is integrated on `dev`, and a `release/*` branch merges it into `main` with a version tag (M0 is `v0.1.0`). The plan gives no calendar dates because team size and start date are not fixed yet. Each milestone has a relative size instead: S ≈ 1 week, M ≈ 2–3 weeks, L ≈ 4+ weeks for one developer.

---

## 1. Ground rules for every milestone

A milestone is **done** only when all of the following hold:

1. Code is merged to `dev` through pull requests with CI green (lint, type check, unit, integration, contract, and E2E tests for any affected journey), and the milestone is released: a `release/*` branch merged into `main` and tagged `v<version>`.
2. Every new route declares a `permission` and has a test for a denied request.
3. Every multi-row write runs in one transaction and has a rollback test.
4. Every input is validated by Zod. Invalid input returns 422 (problem+json) and never 500.
5. New tables live in the owning module's schema file and migration folder, prefixed with the module name.
6. Every defect from FEATURES.md §5 that the milestone touches has a named regression test (`defect-NN.*.test.ts`).
7. The public OpenAPI diff shows no breaking change, or the milestone explicitly bumps the API version.
8. Module docs (`modules/<id>/README.md`) are updated: permissions, settings keys, events, registries, jobs. The **manifest is the source** of these facts: `scorpion docs:export` ([ADR-0047](adr/0047-docs-export.md)) publishes them from the manifests for the knowledge base, so a permission, setting, event, registry, job, environment variable (`env`) or command that is missing from the manifest is missing from the docs, and the README explains what the manifest cannot say (why, how the parts fit, what to do). Do not repeat the lists in prose that can drift.
9. Every merged pull request carries a changeset (`pnpm changeset`, or `pnpm changeset --empty` for changes that operators and API users do not notice), except docs-only pull requests (`docs/**`, `**/*.md` other than `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/**`). `CHANGELOG.md` is written by `changeset version` at a release and never edited by hand.
10. From M4a on, a pull request that touches a security-scoped path (see §8.4) either updates the matching ASVS assessment file in `docs/security/asvs/`, or carries the label `asvs-no-impact` with a one-line reason in the description. CI enforces this.

Terms used below come from the architecture: **kernel**, **manifest** (`defineModule`), **registry**, **profile**, **service layer**, **outbox**.

---

## 2. Milestone overview

| # | Milestone | Phase | Size | Depends on | Closes defects (FEATURES §5) |
|---|---|---|---|---|---|
| M0 | Repository and toolchain bootstrap | 1 Foundation | S | none | none |
| M1 | Kernel: module loader, context, events, jobs | 1 Foundation | M | M0 | none |
| M2 | `core.identity`: accounts, sessions, OIDC, PATs | 1 Foundation | L | M1 | 3, 4, 5, 13 |
| M3 | `core.authz` + `core.settings` (incl. secrets, vocabularies) | 1 Foundation | M | M2 | 1 |
| M4 | `core.notifications` + `core.audit` | 1 Foundation | M | M3 | none |
| M4a | Security assurance tooling | 1 Foundation | S | M4 | none |
| M4b | Closing the ASVS gaps in `core.identity`, `core.authz` and the pipeline | 1 Foundation | M | M4a | none |
| M5 | `core.ui-shell` + web app skeleton | 1 Foundation | M | M3 | 11, 12 |
| **G1** | **Gate 1: security foundation** | | | M0–M5 incl. M4a and M4b | |
| M6 | `registry.organisations` | 2 Registry | M | G1 | none |
| M7 | `registry.services`: model, wizard, catalogue, detail/edit | 2 Registry | L | M6 | 2, 14 (partly) |
| M8 | `public-api` v1 (read) + OpenAPI + Swagger | 2 Registry | M | M7 | 15 |
| **G2** | **Gate 2: registry profile deployable (without KPIs)** | | | M6–M8 | |
| M9 | `kpi.framework` | 3 KPIs | M | G2 | 14 |
| M10 | `kpi.ingestion`: form, CSV/TSV/XLSX, API write | 3 KPIs | L | M9 | 6 |
| M11 | `kpi.analytics`: dashboard, scores, exports | 3 KPIs | L | M10 | 10 |
| M12 | `kpi.impact` | 3 KPIs | M | M11 | 9 |
| M12a | Polish: eight maintainer fixes, a slice of the backlog, the faceted search redesign and admin-editable theme colours ([m12a-plan.md](m12a-plan.md)) | 3 KPIs | S | M12 | none |
| M13 | Legacy data migration tool | 3 KPIs | M | M12 | none |
| M13b | `matomo`: usage statistics of the instance with Matomo ([matomo-plan.md](matomo-plan.md), ADR-0054) | 3 KPIs | S | M13 | none |
| M13c | Dashboard: export and import as a file, widget settings without edit mode, KPI trends, cards and volatility in the default ([m13c-plan.md](m13c-plan.md), ADR-0055) | 3 KPIs | S | M13b | none |
| **G3** | **Gate 3: migration dry run clean, KPI profile live** | | | M9–M13 | |
| M14 | `maturity` | 4 Parity | M | G3 | 7 |
| M15 | `onboarding` | 4 Parity | M | M14 | 8 |
| M16 | `bibliometrics` ([m16-sprint-plan.md](m16-sprint-plan.md)), **done** (`0.19.0`) | 4 Parity | M | G3 | none |
| M16b | `denbi.srp`: sync of de.NBI services from the SRP ([srp-sync-plan.md](srp-sync-plan.md), ADR-0060), **done** (`0.21.0`) | 4 Parity | M | M16 | none |
| M16c | `osiris`: publications of services from OSIRIS ([osiris-publications-plan.md](osiris-publications-plan.md), ADR-0061, ADR-0062), **done** (`0.22.0`) | 4 Parity | M | M16b | none |
| M17 | `network-graph` + `announcements` | 4 Parity | M | G3 | none |
| M18 | `backup` + hardening + release | 4 Parity | M | M14–M17 | none |
| **G4** | **Gate 4: `full` profile live, old app retired** | | | all | |

M14/M15, M16 and M17 do not depend on each other, so they can run in parallel if more than one developer is available.

**Order after Gate 3 (decided 2026-11-25):** M16 → M14 → M15 → M17 → M18. M16 goes first because it builds only on modules that are already released (`registry.services`, `kpi.framework`, `kpi.ingestion`); M14 and M15 stay a pair, since onboarding needs a published maturity version. The milestone numbers stay as they are; the versions follow the order (M16 is `0.19.0`).

---

## 3. Phase 1: Foundation

### M0: Repository and toolchain bootstrap (S)

**Goal:** an empty but fully wired monorepo in which every later milestone only adds code.

- pnpm workspace with `apps/server`, `apps/web`, `packages/{kernel,contracts,ui-kit,integrations,testing}`, `modules/`, `profiles/`, `tools/`.
- TypeScript strict, project references, shared `tsconfig.base.json`.
- ESLint (flat config) including the boundaries rule: a module may import only another module's `public.ts`, and only if it declares that module as a dependency. Prettier.
- Vitest workspace config and a Testcontainers Postgres helper in `packages/testing`.
- Playwright config for `apps/web`.
- Docker: multi-stage build that takes a `PROFILE` build argument; `docker-compose.dev.yml` with Postgres 16 and Mailpit.
- GitHub Actions: install, lint, type check, test, build one image per profile (matrix).
- Branch policy: `main` (releases only), `dev` (integration), `feature/*` from `dev`, `release/<x.y.z>` from `dev` into `main`, `hotfix/<x.y.z>` from `main`. CI rejects pull requests that break it.
- Changesets for the changelog: a root `CHANGELOG.md`, the `scorpion` root package carries the product version, and CI fails a pull request that adds no changeset.
- `CLAUDE.md`, `README.md`, `CONTRIBUTING.md`, ADR folder (`docs/adr/`) with ADR-001 "Modular monolith, build-time composition".

**Acceptance:** `pnpm i && pnpm check && pnpm test` passes on a clean clone. CI builds a `full` image that starts and answers `/healthz`.

### M1: Kernel (M)

**Goal:** modules can be declared, resolved, migrated and wired.

- `defineModule()` and manifest types: id, version, permissions, settings, schema, migrations, services, routes, jobs, events, registries, contributes, ui. Dependencies are not in the manifest: the loader derives them from each module's `package.json` (ADR-0002).
- `defineProfile()` and the profile loader (`profiles/*.ts`) with dependency graph resolution. Startup fails with a clear message on a missing dependency or a cycle. `scorpion profile:generate` composes the server for one profile at build time.
- Migration runner: per-module Drizzle migrations in dependency order, under a Postgres advisory lock.
- DI context: `ctx.db` (with `tx()`), `ctx.log`, `ctx.config`, `ctx.events`, `ctx.jobs`, plus the public services of declared dependencies only.
- Registry mechanism: a module declares a registry, dependents contribute entries, and entries are validated against the registry's Zod schema.
- Event bus with a transactional outbox table and dispatcher; events versioned `name@n`.
- Job facade over pg-boss: declared jobs, cron schedules, retries, timeouts, and a run-history table.
- `packages/contracts`: `createRoute()` wrapper around `@hono/zod-openapi` that **requires** `permission` (or `public: true`); the envelope and problem-details schemas.
- Request pipeline skeleton in `apps/server`: security headers, request id, pino logging, error mapper.
- CLI entry `scorpion` with `start`, `worker`, `migrate` and `profile:generate` (`seed` and `create-admin` come with the modules that need them).
- `/healthz` (alive, no database), `/readyz` (database reachable and all migrations applied; 503 until then and while shutting down) and `/metrics` (Prometheus). Graceful shutdown on SIGTERM.
- Each profile image holds only its profile's modules; CI checks it (ADR-0002).

**Acceptance:** two dummy test modules (A depends on B) load, migrate, exchange an event through the outbox and run a scheduled job. A route without a permission fails at registration. A profile with a missing dependency refuses to start.

### M2: `core.identity` (L)

**Goal:** secure accounts and authentication, fixing defects 3, 4, 5 and 13 by design.

- Tables: `identity_user`, `identity_auth_method`, `identity_session`, `identity_login_state`, `identity_token`.
- Local accounts: register, login, logout. Validation: username 3–31 `[a-z0-9_-]`, password 8–255, email format. The duplicate check covers all auth methods.
- The `Local Accounts` setting is enforced **server-side** on register and login (defect 13).
- Password reset, email verification and password change (their emails are queued once M4 lands; until then they are logged).
- Sessions: opaque 256-bit ids, stored hashed, checked on every request with a short in-memory cache, sliding 7-day expiry, "log out everywhere". Cookie `__Host-session`, Secure, HttpOnly, SameSite=Lax. CSRF token for cookie-authenticated writes.
- OIDC via `arctic`: discovery, PKCE S256, nonce, id_token validation (JWKS signature, iss, aud, exp). Login state lives 10 minutes, is deleted on use, and stores only the provider id; an unknown state returns 400 (defect 5).
- Auto-provisioning on first OIDC login (pending approval). Linking an OIDC identity to an existing account by verified email or from the profile page.
- Approval flow as the `auth.approvalPolicy` registry, with `manual` as the default. Reject soft-deletes the user; the data is purged by a retention job.
- Bootstrap: `scorpion create-admin` CLI and a one-time first-run token printed to the log. The "first registrant becomes admin" rule is dropped.
- PATs: format `scp_<8-char prefix>_<secret>`, lookup by prefix, argon2id hash per token, name unique per user, optional expiry, scopes, `lastUsed`, revoke, rotate. An invalid token returns 401 (defect 3).
- Profile service: name, email, bio, avatar (stored in the blob store, see M3).

**Acceptance:** regression tests for defects 3, 4, 5 and 13 pass. A copied session cookie stops working after logout. An OIDC flow against a Keycloak Testcontainer passes, including a tampered-nonce test.

### M3: `core.authz` + `core.settings` (M)

**Goal:** deny-by-default authorisation and data-driven configuration.

- `core.authz`: permission registry filled from manifests; roles stored as data (Admin, Reviewer, User seeded); role → permission mapping editable by admins; `ctx.authz.require(actor, permission, resource?)`; resource policies registered by modules (for example `service.member`). Modules contribute default role permissions through the registry `authz.defaultRole` and resource policies through `authz.resourcePolicy`. A walker test fails if a non-public route has no entry in the "denied for a plain User" matrix.
- Dependency order: `core.authz` → `core.settings` → `core.blob` → `core.identity` (ADR-0014). `core.authz` is user-agnostic; `core.identity` depends on it. The blob store is its own module, `core.blob`.
- Token scopes are intersected with the owner's permissions (effective permission = scope ∩ owner). Approving an account takes the role to assign (default `User`), in one transaction with the status change.
- Built-in protections: nobody can change their own role or approve their own requests, and role assignment needs `identity.role.assign` (defect 1).
- Pipeline step: the route's `permission` is checked before the handler runs; the service layer checks again for resource-scoped permissions.
- `core.settings`: `settings` (per-module JSON validated by that module's Zod schema, defaults from the schema), `user_preferences`, `secrets` (AES-256-GCM, key from `SECRETS_KEY`; values write-only through the API; `scorpion set-secret` and `scorpion rotate-secrets`).
- M2 hand-offs: identity reads its settings through the settings port (`ctx.settings`); the OIDC client secrets come only from the secrets store (no environment fallback); the retention, rate-limit and mail-budget numbers become settings; user purge calls the authz service inside its transaction; avatar upload goes through the blob service.
- `vocabulary` + `vocabulary_term` tables and a `vocabulary` registry. Seeds: stages (DEV, DEMO, PROD, TERM), thematic categories, necessity levels, sender types, aggregates.
- Blob store: `blob` table (bytea, sha256, MIME, size), `/files/:hash` with a strict CSP, `sharp` re-encoding of rasters, DOMPurify for SVG, size limit from settings.
- Branding settings: instance name, logos, product name, sender address, contact email, imprint URL, legal texts (Markdown). These replace the hard-coded values listed in FEATURES §3.3.
- The seed migration maps the temporary `identity_user.isBootstrapAdmin` column (added in M2) to the Admin role assignment and then drops the column completely; no code reads it afterwards.

**Acceptance:** the defect-1 regression suite passes: a plain User calling each admin endpoint gets 403, including role changes, self-approval, KPI-set edits, announcement deletion, log reads and revoking another user's token. Secrets never appear in API responses or logs. A test proves that `identity_user.isBootstrapAdmin` no longer exists and that former bootstrap admins hold the Admin role. A fresh `full` instance works end to end without a test authorizer: `create-admin`, a second person registers and is approved with a role, and a scoped personal access token is limited to its scopes.

### M4: `core.notifications` + `core.audit` (M)

- Notifications: the `notify.transport` registry (smtp with auth/TLS/port, webhook, none); the `notify.template` registry (per event, per locale); a pg-boss delivery queue with retries and visible status; the transport is rebuilt when its settings change.
- Templates for all events in FEATURES §3.15, plus membership decided, password reset and email verification.
- In-app inbox (table + API) and per-user notification preferences.
- Audit: an append-only `audit_event` table; middleware logs every public API call; `ctx.audit()` for admin and permission-relevant actions; viewer API with filters (method, user, endpoint, date range), CSV export; retention job.
- Dependency order (ADR-0019): `core.authz` → `core.settings` → `core.blob` → `core.notifications` → `core.identity` → `core.audit`. `core.notifications` is user-agnostic (opaque user ids, recipients passed by the caller); `core.identity` depends on it and enqueues inside its own transactions. Delivery rows are the queue (a job and `pg_notify` only wake it); the rendered body of a `sensitive` mail (reset, verification) is deleted once the delivery is `sent` or `dead`.
- The webhook transport is an admin-notification mirror (one signed URL), not a user channel. It refuses loopback, private, link-local and metadata addresses unless `allowPrivateTargets` is set, resolves once, and follows no redirects.
- `SMTP_URL` is removed without a fallback: SMTP host, port and TLS mode are `core.notifications` settings and the password is a secret. The `Mailer` port in `core.identity` is deleted. Templates are typed TypeScript functions in English and German (user preference `locale`, else the instance default), with no new dependency.
- `POST /auth/register` answers 202 for every well-formed request; the owner of a taken address gets a notice mail (register without revealing).
- Audit (ADR-0021): `core.audit` subscribes to the events of authz, settings and identity, and the kernel gets an audit sink port that the pipeline and `ctx.audit()` use (a no-op without `core.audit`). Request bodies are stored only when a route opts in, redacted and capped at 8 KB, and never for auth routes. The table refuses `UPDATE` and ordinary `DELETE`. `core.authz` gains `authz.role.permissions.changed@1`.
- Hosted in `core.audit`: the kernel's outbox and job-run retention jobs and the outbox requeue route, under `core.audit.system.*` permissions. (Job names carry the module id: `core.audit.retention`, `core.audit.system.outbox-retention`, `core.audit.system.job-run-retention`; ADR-0024.)

**Acceptance:** registering produces the welcome and admin emails in Mailpit. If the SMTP relay is down, emails are retried and the failure shows in the admin status list. A role change creates an audit entry. No secret (reset token, SMTP password, webhook secret) appears in logs, the audit table or API responses, and a plain User gets 403 on every notification-admin, audit and system route.

### M4a: Security assurance tooling (S)

**Goal:** the security signals of §8 are wired up before the last Phase 1 milestone, so M5 is built with them in place and G1 is a check, not a one-off audit.

- Repo hardening: `SECURITY.md`, private vulnerability reporting, secret scanning with push protection, Dependabot alerts, branch protection on `main` and `dev`, CODEOWNERS for the security-scoped paths.
- Workflow hygiene: actions pinned by SHA, Docker base images pinned by digest, top-level `permissions: contents: read`, Renovate or Dependabot, CodeQL.
- Scorecard workflow and badge. Fix the findings that are cheap to fix. Register on bestpractices.dev and answer the passing criteria as far as possible.
- `tools/asvs-report` (validator and generator), pinned ASVS 5.0.0 source, `pnpm security:asvs` in CI, the `asvs-impact` job (rule 10) and the generated README badge block.
- Skeletons for V6, V7, V8 and V10 with every L1/L2 id. Fill in what M2–M4 already delivered: tag the existing tests (including the `defect-NN.*` tests) and move the matching requirements to `pass` or `n/a`. Everything else stays `fail`, with an issue for each gap.

**Release:** M4a changes no runtime behaviour and carries empty changesets, so it has no release of its own. It ships inside `0.6.0` with M4b (an exception to rule 1 above; decision 1 of [m4a-sprint-plan.md](m4a-sprint-plan.md), and Decision 1 of [m4b-sprint-plan.md](m4b-sprint-plan.md), which gave M5 the number `0.7.0`).

**Acceptance:** CI runs `pnpm security:asvs` on every pull request, and a hand-edited badge fails it. The README shows Scorecard, Best Practices (in progress) and four ASVS badges at `in progress`. Every open `fail` links to an issue or to the plan section that schedules the fix; the M4b plan covers the gaps in `core.identity`, `core.authz` and the pipeline, and the M5 plan covers the three that need a browser.

### M4b: Closing the ASVS gaps in `core.identity`, `core.authz` and the pipeline (M)

**Goal:** every `fail` entry of the V6, V7 and V8 files that is about code and documentation of `core.identity`, `core.authz` and the request pipeline is closed, so that the Gate 1 first pass is worth making and M5's screens are built on routes that already exist. The three entries that need a browser (6.2.6, 6.2.7, 7.4.4) stay with M5. Closes no defect of FEATURES §5. Plan: [m4b-sprint-plan.md](m4b-sprint-plan.md), three sprints.

- Sessions (sprint 1): an absolute lifetime next to the inactivity timeout, the caller's own session list and end-one, administrators ending the sessions of one user or all users, recent authentication before changing the address or linking a provider (ADR-0025), the session policy document.
- Credentials (sprint 2): the breached and context-specific password checks, a per-account login throttle without hard lockout, a 10-minute reset link, mail-confirmed OIDC linking, the authentication document (ADR-0026).
- Authorization (sprint 3): `docs/security/authorization.md` with one generated route matrix and the field rules per object, the response-schema audit and its walker test, and the final re-read of the four chapter files.

**Release:** `0.6.0`, with M4a inside it (Decision 1 of the plan). M4b changes runtime behaviour (session lifetime, password rules, reset link lifetime, account linking), so unlike M4a it has user-visible changes.

**Acceptance:** the generated reports show no `fail` entry except 6.2.6, 6.2.7 and 7.4.4, each of which links to the M5 plan; every entry M4b moved to `pass` has a tagged test that runs, or a document and code pointers where a test cannot show it. A response schema that names a secret fails the walker. The README badges still say `in progress`, because the human fields are filled at Gate 1.

### M5: `core.ui-shell` + web app skeleton (M)

- SvelteKit app with the layout, header, drawer, collapsible section sidebars and footer from FEATURES §3.19.
- The shell's catch-all route `/[...path]` resolves module-registered `ui.routes`, checks their permissions, runs `load` and renders the component. There are no module filesystem routes.
- Navigation filtered by permission. Public routes (legal pages, `/docs`, onboarding) declared explicitly.
- Generated typed API client in `packages/contracts` (`openapi-fetch` over the generated OpenAPI document, not `hono/client`; ADR-0027); one `url()` helper for all links and fetches that respects `BASE_PATH` (defect 11).
- Loaders throw errors instead of returning `Response(400)` (defect 12).
- Themes: light/dark from `prefers-color-scheme` plus a manual toggle; branding and logos from settings.
- `ui-kit`: `SchemaForm` (JSON Schema → form, including arrays of objects), `DataTable` (pagination, sorting), `Wizard`, `Facets`, a chart adapter (ECharts).
- Screens: login (local + OIDC buttons), register, pending approval, profile (avatar, details, identities, tokens), admin → users, roles, settings (generated forms), logs, job runs, notification status.
- Legal pages rendered from sanitised Markdown and public.
- `core.ui-shell` is a module with the `ui.routes`, `ui.nav`, `ui.widget` and `ui.theme` registries and `GET /ui/navigation`; navigation is filtered on the server. The SvelteKit server is the public origin and proxies `/api` to the API process; the image runs both when the profile has the shell (ADR-0027).
- New routes the screens need: `GET /auth/oidc/providers`, user management (`GET /users`, `/users/{id}`, `/users/{id}/roles`, `/users/{id}/tokens`, deactivate; revoking sessions exists since M4b), `PUT /roles/{key}/permissions`, `GET /system/job-runs`, `GET /ui/navigation`.
- `GET /inbox/stream` (server-sent events, unread count only) in `core.notifications`, with ADR-0028.
- More screens: inbox bell, notification preferences, audit viewer, system page and job runs.
- Acceptance additions: no secret in a browser trace or log; CSP and security headers; axe checks on every screen; lint rules that make the typed client, `url()`, `SafeHtml` and thrown loader errors mandatory.
- The web app is in the profile images from sprint 1 and the CI image jobs smoke test it; the release builds no image (nothing is deployed yet).
- M5 closes ASVS 6.2.6, 6.2.7 and 7.4.4 with tagged Playwright tests; after it no `fail` entry remains in V6, V7, V8 and V10.

**Acceptance:** Playwright journeys work under `BASE_PATH=/` and `BASE_PATH=/a/b`: register → pending → admin approves → user signs in → creates a PAT. A User never sees the Administration navigation.

### Gate 1: security foundation

**Status (2026-10-09): conditionally passed** ([ADR-0031](adr/0031-gate-1-conditional-pass.md)). Everything below holds except the second-pass self-review, which the plan itself puts at least 7 days after the first pass (2026-10-09). M6 may start; Gate 1 is cleared on **2026-10-16** or later, when `second_pass` is recorded in the four chapter files, `pnpm security:asvs --write` has regenerated the badges, and the gate commit is checked.

- The regression tests for defects 1, 3, 4, 5, 11, 12 and 13 pass.
- The four ASVS 5.0 Level 2 chapter assessments in `docs/security/asvs/` (V6, V7, V8, V10; see §8.1) have no `fail` entries, every `n/a` has a reason, and the second-pass self-review (§8.2) is recorded. `pnpm security:asvs` is green on the gate commit.
- The README badge row (§8.5) shows all four ASVS badges as `self-assessed`, plus the OpenSSF Best Practices badge at **passing** and the OpenSSF Scorecard badge at **≥ 6.5**.
- `SECURITY.md` is published, and GitHub private vulnerability reporting is switched on.
- The `core-only` profile (the core modules, ADR-0030) image deploys to staging.

---

## 4. Phase 2: Registry

### M6: `registry.organisations` (M, about five weeks in five sprints, [m6-sprint-plan.md](m6-sprint-plan.md))

- One `organisation` table typed by the `org.type` registry (entries `{ id, labels, membership, schemaType, order }`; seed types: provider, consortium) and the registry `org.usage` (a reference count per contributing module that blocks a delete or a type change).
- **The `registry` profile** (the seven core modules and `registry.organisations`; M7 and M8 add their modules) with its image in the CI matrix and the ghcr publish matrix ([ADR-0032](adr/0032-registry-profile.md)). Gate 2's first line then reads "the `registry` profile runs on staging with real organisation and service data from a partial migration dry run".
- The organisation as a Schema.org `Organization` profile ([ADR-0033](adr/0033-organisation-model.md)): stored `sameAs` list, ROR id, contact point (email and contact type) and logo (through `core.blob`, re-encoded or sanitised, released on replace and delete); one `application/ld+json` route and a server-rendered JSON-LD block on the detail page, with the output escaped; visibility of the contact point (administrators and the organisation's managers always, other signed-in persons by setting); no anonymous access in M6 (M7 adds a public profile without the contact point for organisations that have services, M8 mirrors it in v1).
- CRUD for admins, including delete (blocked while services reference it) and detail pages. Editing by two groups: an Admin edits every field and alone creates and deletes; the managers of an organisation edit only its description, website, `sameAs`, ROR id, logo and contact point, through one `update` method with a field-rules table.
- Membership as a state machine (`requested → approved | rejected`; `approved → left`; `requested → left` for a withdrawal) over one row per person and organisation, with a role per membership (`member`, `manager`); decisions by administrators and by the managers of that organisation; removal of an approved member by an Admin, and of a plain member by a manager of that organisation; nobody decides on their own request or changes their own role; the last manager may leave and the organisation falls back to administrators. Consortium membership too. Notifications to the deciders and to the requester; the two membership templates move from `core.notifications` to this module.
- Events `registry.organisation.created|updated|deleted@1`, `registry.membership.requested|decided|left|roleChanged@1`.
- Resource policy `organisation.member` registered with authz, with per-permission answers and the scoped permissions `…membership.view-members`, `…membership.decide`, `…membership.manage-roles`, `…membership.remove`, `…organisation.read-contact` and `…organisation.edit`; ADR-0034 settles scoped permissions at the route and the delegation; the V8 evidence for resource-scoped authorization is updated.
- UI: admin organisations editor (with logo), organisation detail with JSON-LD, profile → organisations (search, 5 per page, member counts, pending/member badges, the manager section), admin membership requests, a dashboard card.
- Release `0.8.0`.

**Acceptance:** a user cannot approve their own membership. Approving sends the requester an email. No pg enum and no hard-coded type, state or role label; the module starts without the shell; the image of the `registry` profile is built and published.

### M7: `registry.services` (L)

- Tables: `service`, `service_organisation` (roles: provider, consortium), `service_field_value` for deployment-specific metadata (named with the prefix `svc_`, see below).
- Service metadata schema and wizard steps loaded from config (successor of `steps.json` / `service_schema.json`), validated at startup.
- `service.fieldType` registry with text, select, license (SPDX adapter), organisation (own providers), multi-select, image. `service.wizardStep` registry.
- Create wizard with client-side and server-side validation from the same schema, created in one transaction. Dev-only JSON console kept.
- Detail and edit page. Edits are limited to members of the provider (policy `service.member`). Slug rename redirects. Unknown references return 422 (defect 14, service part).
- Catalogue: paginated, sortable table; facets (category, consortium, stage, license) computed in SQL **over the filtered set**; the page resets when a filter changes; removable filter badges.
- Correct service ↔ consortium read model (a tested query function, no hand-written view) (defect 2).
- `packages/integrations`: SPDX adapter with a 24 h cache and a bundled fallback.

Additions agreed in [m7-sprint-plan.md](m7-sprint-plan.md) §13 (six sprints, [ADR-0035](adr/0035-service-model.md), [ADR-0036](adr/0036-service-access.md) from sprint 2):

- Tables `svc_service`, `svc_service_organisation`, `svc_field_value`, `svc_slug_history`, `svc_license_cache`; table prefix `svc_`.
- The service carries `description`, `url`, `sameAs`, a contact point (role address), an icon through `core.blob` and a `public` flag, in addition to slug, name, licence and stage.
- A service serves a **Schema.org `Service` profile** (one builder, a signed-in route, a public route, a server-rendered JSON-LD block, escaped); the provider is `provider`, the consortia are `brand`, the category arrives from `kpi.framework` through `service.profileContributor`; the contact point and the stage are not in the JSON-LD.
- **Public reads that Reviewers and Admin control:** the flag `public`, the permission `registry.services.service.publish`, public routes and pages that answer 404 for everything not published, the public profile of an organisation that has at least one public service (M6 Decision 15 refined), and the setting `service.allowPublic`.
- The registries `service.orgRole`, `service.fieldType`, `service.wizardStep`, `service.facet` and `service.profileContributor`; the config files `config/steps.ts` and `config/fields.ts`, validated at startup.
- The policy `service.member` and the scoped permissions `…service.edit`, `…service.edit-identity` and `…service.read-contact`; three groups: members edit the descriptive fields and the consortia, managers of the provider and Admin change the slug and the provider, Reviewers and Admin publish.
- Events `registry.service.created|updated|slugChanged|published|unpublished@1`; the contributions to `org.usage` and to the `stage` vocabulary's `usage`.
- The SPDX adapter in `packages/integrations` with a cache table owned by the module and a bundled fallback.
- Screens: the catalogue with facets, the wizard, the service page with edit mode and publication, the public service and organisation pages.
- Acceptance additions: the journeys of the plan under both base paths, the identical-404 rule, no pg enum and no hard-coded label, the module starts without the shell. Release `0.9.0`.

**Acceptance:** the defect-2 test passes: a service with zero or several consortia appears correctly in the catalogue, in the facet counts and in the consortium filter. A non-member gets 403 on edit.

### M8: `public-api` v1 read + docs (M)

- The `public-api` module mounts the `v1` routes contributed by active modules and aggregates `/api/v1/openapi.json` at runtime.
- Swagger UI at `/docs`, public, themed, with the server URL set to the current origin.
- Auth: `Authorization: Bearer` and `X-API-Key` (alias). Per-token and per-IP rate limits, CORS allow-list from settings, audit on every call.
- v1 read endpoints: categories (added in M9), indicators (added in M9), providers (`is_member=true|false` both correct), services (with `consortia` filled), keeping the v1 envelope (`metadata` / `result`, 0-based pages) on every endpoint and a stable order (defect 15).
- Contract-test harness: every v1 route is tested against its schema. CI diffs the spec against the last release tag.

### Gate 2: registry profile deployable

- A registry profile (without KPI modules; added by M6, ADR-0030) runs on staging with real organisation and service data from a partial migration dry run.
- Catalogue, wizard and edit flows pass E2E. The v1 contract tests pass.

**Status (2026-11-18): passed.** Conditionally passed on 2026-10-14 ([ADR-0039](adr/0039-gate-2-conditional-pass.md)), with the evidence in [m8-sprint-plan.md](m8-sprint-plan.md) §12; the open line, the dry run with real data, was cleared on 2026-11-18 by the M13 rehearsal on the dev server, the maintainer's decision in place of staging ([m13-sprint-plan.md](m13-sprint-plan.md) §14).

---

## 5. Phase 3: KPIs

### M9: `kpi.framework` (M)

- Tables: `indicator`, `kpi_set`, `kpi_set_indicator` (necessity from the vocabulary), `service_extra_indicator`, `evaluation` (headline indicator + aggregate per KPI set).
- `kpi.valueType` registry: integer, float, text, duration (`HH-MM-SS` → seconds), percentage. Units and optional min/max per indicator.
- Full CRUD for indicators and KPI sets (rename, delete when unused), all transactional; URL-safe identifiers.
- Contributes the `kpi-set` wizard step and service-detail section to `registry.services`.
- Effective KPI set = one tested query function. Changing a service's category replaces the set in one transaction; removing extra KPIs works (defect 14, KPI part).
- Adds the v1 `categories` and `indicators` endpoints (`totalCount` respects filters).

Additions agreed in [m9-sprint-plan.md](m9-sprint-plan.md) §12 (four sprints, [ADR-0039](adr/0039-gate-2-conditional-pass.md) and [ADR-0040](adr/0040-indicators-follow-rimo.md) from sprint 1):

- **Indicators follow the Research Infrastructure Metrics Ontology (RIMO 0.2.0):** the fields `example`, `qualitative` (needs the value type `text`), `unit`, `measuredBy` and `canBeAutomatedBy`; a KPI set optionally maps to one of the 16 seeded `rimo:ServiceCategory` terms; necessity maps to `mandatoryFor`, `recommendedFor` and `appliedTo`. `rimo:requestedBy` is not in M9.
- **Vocabularies** `kpi.unit` (seeded with Units Ontology IRIs), `kpi.measured-by`, `kpi.automation-tool` and `kpi.service-category`; `usage` checks and `validateTerm` for `thematic-category`, `necessity` and `aggregate`.
- **Stable IRIs** minted from the setting `kpi.iriBase`; **RIMO-shaped Turtle and JSON-LD reads** (a token route in v1 and a public pair with definitions only), written without a new dependency.
- The service's link to its KPI set lives in `kpi.framework`'s own tables (`kpif_` prefix); the v1 `categories` and `indicators` keep the legacy shape and add fields.
- A fourth `ui` export for wizard extensions and a serialisable `showIf` (closes two M7 backlog items).

### M10: `kpi.ingestion` (L)

- `kpi_measurement` with typed value columns and a unique `(service_id, indicator_id, period)`; `period` normalised to the month end.
- One domain path, `upsertBatch()`, used by all adapters and by `POST /api/v1/measurements`. It checks the KPIs allowed for the service and each value's type, and requires `measurement.submit` on that service (defect 6 and the v1 POST permission gap).
- `ingestion.adapter` registry: manual form, CSV/TSV, XLSX. Each adapter parses to `{indicator, period, value}[]`, then the user sees a preview, a dry run and a commit. Invalid cells block the commit.
- Downloadable import template per service (CSV and XLSX).
- `ingestion_run` table for history, with a per-run summary (inserted, updated, rejected).
- v1 `GET /measurements` with stable ordering across pages (defect 6).
- Monthly reporting-reminder job (notification to provider members when mandatory KPIs are missing).
- Data submission UI: service picker limited to the user's services, month picker, mandatory/recommended/optional groups, column mapping.

**Acceptance:** submitting the same month twice updates the values instead of duplicating them. A form submission and an API call with the same data produce identical rows.

Additions agreed in [m10-sprint-plan.md](m10-sprint-plan.md) §13 (five sprints, [ADR-0041](adr/0041-measurement-model.md) from sprint 1):

- **A history of a service's KPIs** in `kpi.framework` (`kpif_service_kpi_history`, written in the transaction of every change, and `kpisInPeriod`), because M11 and M12 need to know which KPIs a month had and it cannot be rebuilt later.
- **The registry `kpi.indicatorUsage`**, so that an indicator with measurements cannot be deleted (409 naming the module and the count; the `restrict` key is the last guard).
- **Additive reads on other modules' `public.ts`**, each the sibling of a read that exists: `isProviderMemberAsSystem` and `listForPickerAsSystem` (`registry.services`), `effectiveIndicatorsAsSystem` and `indicatorsByIdAsSystem` (`kpi.framework`), and, in sprint 5, `listApprovedMemberIdsAsSystem` (`registry.organisations`) and `listProviderIdsAsSystem` (`registry.services`).
- **Runtime dependencies for XLSX** (`read-excel-file`, `write-excel-file` and `fflate`, exact versions; the image of `full` grows by about 9.7 MB) and **`fast-check`** as a development dependency; the CSV parser is our own.
- **v1 scopes** `kpi.ingestion.v1.read` and `kpi.ingestion.v1.write`, the internal `kpi.ingestion.measurement.read` and `kpi.ingestion.measurement.ingest`, and the scoped `kpi.ingestion.measurement.submit` (Admin and the approved members of the service's provider).
- **The reporting reminder** is a daily job with two settings (`reminders.enabled`, `reminders.dayOfMonth`) and the table `kpii_reminder_sent`; its mail template moved from `core.notifications` to this module with the same key.

### M11: `kpi.analytics` (L)

- A pure calculation library (`packages` or inside the module) with table-driven tests: change %, MAPE, averages, aggregates (sum/avg/min/max), cumulative series, month-end handling.
- Dashboard: time range (3m, 6m, 1y, 2y, all, always applied), service selector (defaults to the user's preference, else their first own service), thematic filter from the vocabulary (defect 10).
- Widgets through `ui.widget`: KPI cards with sparklines, trends chart (cumulative, hide, secondary axis), averages, volatility (MAPE) bars, announcements slot, quick actions.
- User preferences modal that uses the same vocabularies as the dashboard filters.
- `analytics.exporter` registry: CSV (properly escaped, one date column set per KPI), XLSX. ~~PDF (generated by a job; long tables paginate; real axis titles)~~ moved to `docs/backlog.md` (decision 4 of the plan).
- Theme-aware chart colours.

**Status (2026-10-22): built in six sprints** ([m11-sprint-plan.md](m11-sprint-plan.md); PRs #119 to #123 and the sprint 6 pull request, with the measurements in `docs/backlog.md`). The release `0.13.0` follows that pull request (plan §10).

Additions agreed in [m11-sprint-plan.md](m11-sprint-plan.md) §13 (six sprints; [ADR-0042](adr/0042-dashboard-document-and-grid.md), [ADR-0043](adr/0043-analytics-calculations-ranges-and-exports.md) and [ADR-0044](adr/0044-widgets-settings-and-the-read-store.md)):

- **A widget-based grid dashboard** on Snapgrid in `core.ui-shell` (the architecture's `core.ui-shell` row already says "dashboard grid"), with a daisyUI FAB menu, per-widget configuration, move and resize by buttons as well as by pointer, and a **stored per-user document** in the user-preference store (no table; the architecture's `dashboard_preference` table is replaced by two preference keys). It extends the `ui.widget` registry additively and gives the three existing cards a placeable form. The announcements widget stays with its module (M17): the slot and the registry are ready.
- **Two runtime dependencies** (`@snapgridjs/svelte` 0.12.0 and `@dnd-kit/svelte` 0.5.1 with `@dnd-kit/dom` 0.5.1, and their own packages, exact versions) behind one directory of `packages/ui-kit`, loaded on the start page only; they add 146 kB to the web build and nothing to the image. **`fast-check`** (already a development dependency since M10) covers the calculation library and the dashboard document.
- **`GET /ui/dashboard` and `PUT /ui/dashboard`** with the permissions `core.ui-shell.dashboard.read` and `.write`, and on `kpi.analytics` the routes `GET /kpi/analytics/series`, `/summary`, `/defaults` and `/export` with `kpi.analytics.read` and `kpi.analytics.export`; all internal, plain and held by the role `user`. **Public v1 is unchanged** (`pnpm openapi:diff`).
- **Additive methods on other modules' `public.ts`**: the trusted reads `seriesAsSystem` and `measuredIndicatorsAsSystem` (`kpi.ingestion`), the field `thematic` on the trusted reads of `kpi.framework`, and `setUserPreference(actor, key, value)` on `core.settings` (which acts as the caller).
- **The run-time image no longer carries packages that only the browser needs** (`--filter-prod` in step 5 of the `Dockerfile`): the `full` image is 126 MB smaller than `0.12.0-full`.
- **PDF export leaves M11** (decision 4 of the plan); CSV and XLSX stay. Version `0.13.0`.

### M12: `kpi.impact` (M)

- Consortium summary tiles: total, open source (OSI-approved via the cached SPDX adapter), counts per stage from the vocabulary, including TERM (defect 9).
- A per-service monthly table for the selected year using the evaluation configuration, with the states no-data, no-evaluation and error.
- Monthly and yearly aggregates, **computed live** per request (one series read per service). The stored read model refreshed on `measurement.recorded` and nightly was planned as sprint 3 and **dropped on 2026-11-05** after the sprint-2 measurement (ADR-0048, decision 22 of the M12 plan); the module has no tables and no job.
- Stage labels come only from the vocabulary, so they match on every screen (defect 9).
- **The page** `/services/evaluate` (sprint 4, built): a consortium picker, a year select, the switch for unpublished services, the tiles (total, four licence lines, one line per stage term) and the paged yearly table, in English and German, accessible by keyboard and screen reader, axe-clean in both themes; the nav entry "Impact" for holders of `kpi.impact.read`. **Status:** sprints 1, 2 and 4 are built (sprint 3 dropped); released as `0.15.0` on 2026-11-17. Additions: the field `shown` on the table row, an optional `display` on the `kpi.valueType` entries (the duration shows `HH:MM:SS`), German labels for the `aggregate` terms of a new instance.

### M13: Legacy data migration (M)

The legacy application in use is `ipk-bit/scorpion` (FastAPI, Neo4j 3.5, InfluxDB 2.7, Keycloak), not the PostgreSQL application of `FEATURES.md` §1; the scope below is the one of the approved [M13 sprint plan](m13-sprint-plan.md) (§0, §12; ADR-0052).

- `tools/migrate-legacy`: reads a **snapshot fetched from the legacy REST API** (`fetch`, GET only, an administrator's key from the environment; a manifest with a SHA-256 per file) and writes **through the new domain services** as one migration account. No legacy database connection, no Neo4j or InfluxDB client.
- Transformations: measurements one per service, KPI and month (the latest point in the month; a month under two provider names; a month missing between two points written as 0, since the legacy API leaves out zeros); consortium links checked against the snapshot and reported; users as accounts their owners claim at the first sign-in at the same OIDC provider (the verified address and the legacy username; ADR-0053), all with the role `user` and Admin granted by hand; provider memberships mapped to states (`approved` or `requested`). Not applicable to the application in use: data-URL images, plain-text secrets, maturity rows.
- API keys are not converted (the legacy API cannot list their holders): every migrated user is listed and emailed to create a new token.
- `--dry-run` produces a report of every row that is dropped or changed, with reasons. The run is idempotent and can be repeated.
- `compare` reads every migrated value back through `kpi.ingestion` and checks it against the snapshot (and the other records at the level the target answers); the runbook of the cutover is in the tool's README.
- Rehearsal on a copy of production data on staging.

### Gate 3

- The migration dry run on a production copy reports no unexplained drops.
- `migrate-legacy compare` checks every migrated value against the snapshot, service by service and month by month, before the check by hand below.
- The `full` profile runs with migrated data (the maintainer's decision of 2026-11-18: no KPI-only profile was ever added, and the rehearsal ran on the dev server; M13 plan §14). The dashboard numbers match the old app for three sample services, checked by hand.

**Status (2026-11-18): passed.** The rehearsal ran on the dev server with the `full` profile: the dry run had no unexplained drop, `compare` was clean, a second run kept everything, and the maintainer found the dashboards of three services equal to the old app ([m13-sprint-plan.md](m13-sprint-plan.md) §14).

**Done.** The migration tool has since been used for the production cut-over to the de.NBI instance (on 2026-11-23), so Gate 3's evidence is no longer only a rehearsal: it ran on real data in production.

---

## 6. Phase 4: Full parity

### M14: `maturity` (M)

- First-class tables `maturity_model`, `maturity_version`, `maturity_domain`, `maturity_topic`, `maturity_level` (with description), all with stable ids. Every edit is scoped to its model (defect 7).
- Draft → publish versioning. Assessments reference a published version.
- Editor: rename or delete models and domains, reorder levels, save feedback.
- `maturity.visualisation` registry with the radar (ECharts) plus the level-description table.

### M15: `onboarding` (M)

- `application` with status `submitted → under_review → approved | declined`, plus `application_answer`, applicant name and email.
- Public form: model version picker, one step per domain, configurable additional fields (`SchemaForm`), a success page, an email confirmation link, a rate limit and a CAPTCHA (a registry slot: ALTCHA by default).
- Review screen (Reviewer/Admin, linked in the sidebar): radar per domain, fields for slug, provider and category. **Approve** creates the service through the registry's service API in one transaction and notifies the applicant. **Decline** needs a reason and notifies the applicant (defect 8).
- `onboarding.postProcessor` registry with webhook and email built in (Jira and GitHub issue can be added later as plugins).

### M16: `bibliometrics` (M, three sprints, [m16-sprint-plan.md](m16-sprint-plan.md); taken before M14)

- `publication` (unique DOI per service, remove supported) and `citation_snapshot`.
- DOI resolver adapter (CSL-JSON, cached permanently), `doi.org/` prefix stripping.
- `biblio.citationSource` registry with OpenAlex (batches of 100, backoff on 429, optional API key).
- Weekly refresh job that stores the history. Optional setting: write the total citations as a Bibliographic KPI through `upsertBatch()`.

**Done (2026-11-26, `0.19.0`).** Built in three sprints ([plan](m16-sprint-plan.md) §6 to §8, ADR-0056, ADR-0057): the module, the DOI and OpenAlex adapters, the weekly refresh with "check now", the section "Publications" of the service page, and two optional Bibliographic KPIs: new citations per month and publications per month, written so that the Trend widget's sum is the total. They are written through `kpi.ingestion`'s trusted `upsertBatchAsSystem()` (a job has no actor to pass to `upsertBatch()`); the citations only when every publication of the service was found, the publications only when every one has a known month (a provider member gives a missing one on the page). Publications are for signed-in people only; the public catalogue, a public v1 route and the Schema.org `citation` are in the backlog.

### M16b: `denbi.srp`, the SRP sync (M, four sprints, [srp-sync-plan.md](srp-sync-plan.md), [spec](srp-sync-spec.md), ADR-0060)

- A module of the `denbi` and `full` profiles that keeps the services in step with the de.NBI Service Registration Platform: the SRP owns the metadata, this instance the KPIs.
- SRP adapter in `packages/integrations`; a dry run; the matching page that links SRP records to services; the daily sync job (create, update, terminate, KPI set and extras, logo, description and EDAM terms) as the `srp-sync` account; the run report.
- The mappings page (organisation and KPI-set pickers over core.settings with a `settings.check`), EDAM topics in the Schema.org profile, and a notice to the provider when a run changed the KPI set or extras.

**Done (2026-12-10, `0.21.0`, decision D1).** Sprint by sprint in the plan's §6 to §9 with their "As built" notes.

### M16c: `osiris`, publications of services from OSIRIS (M, four sprints, [osiris-publications-plan.md](osiris-publications-plan.md), ADR-0061, ADR-0062)

- External identifiers of a service in `registry.services` (registry `service.identifierScheme`); `denbi.srp` writes the scheme `denbi` (ADR-0061).
- A module of the `denbi` and `full` profiles that imports the publications OSIRIS lists for each service: OSIRIS adapter in `packages/integrations` (with the id fallback), a dry run, the weekly import as the `osiris-sync` account with its guards (complete read, `bad-id`, the hold limit) and held removals; `bibliometrics` joins the `denbi` profile (ADR-0058 amended).
- The run report with the decisions on held removals (Admin only), and "From OSIRIS" on a service's publications list through `bibliometrics`' registry `biblio.publicationOrigin`.

**Done (2026-12-10, `0.22.0`, decision D1).** Sprint by sprint in the plan's §7 to §10 with their "As built" notes. The first run on the de.NBI instance is still owed (plan §3).

### M16d: several KPI sets per service, with a main set (M, three sprints, [m16d-plan.md](m16d-plan.md), [spec](kpi-multi-set-spec.md), ADR-0063, in progress)

- `kpi.framework`: a main set and additional sets per service; the effective list is their union, the strongest necessity (RIMO's order) winning, plus the extras; the main set is proposed or confirmed (Admin, the provider's managers); the history records the additional sets.
- `denbi.srp`: categories map to the main and additional sets (the first category seen is proposed as the main one and kept while it stays valid); no more extras from categories; the upgrade run turns the old SRP extras into additional sets.
- UI: main and additional set pickers, the "proposed" badge with confirm, and an admin filter for proposed main sets.

### M17: `network-graph` + `announcements` (M)

- Network graph: `graph.nodeProvider` contributions from the organisations, services and KPI modules; Cytoscape renderer behind `graph.renderer`; filters by node type, search, legend, click-through to detail pages, light/dark palettes.
- Announcements: create, edit, delete; sanitised Markdown; sender type from the vocabulary; audience by role or organisation; expiry; read state; dashboard widget.

### M18: `backup`, hardening and release (M)

- Backup: `backup.target` registry (S3 path-style, filesystem); pg_dump or JSON export, envelope-encrypted (RSA-3072 keyring or KMS); a schedule job, retention, a `backup_run` status page, and a "run now" button.
- `scorpion restore` CLI with decryption, tested in CI against a Testcontainer.
- Runtime upgrade: move from Node 24 to Node 26 LTS (Dockerfile base images, `.nvmrc`, `engines`, CI). Corepack is no longer bundled from Node 25 on, so install pnpm with `npm i -g pnpm` or a pinned standalone binary. Check that the native add-ons (`@node-rs/argon2`, `sharp`) support Node 26 before switching.
- Hardening: a load test on the dashboard and ingestion endpoints, a CSP audit, a dependency audit, an accessibility pass (axe in Playwright), and a review of rate limits.
- Operations docs: deployment per profile, configuration reference (generated from the settings schemas), a backup/restore runbook, and an upgrade guide.
- Release `v1.0.0` images for all four profiles, with `CHANGELOG.md` generated by `changeset version`.

### Gate 4: full profile live

- Production cut-over (**done for de.NBI**, see Gate 3; M13 plan, decision 11: here, not after Gate 3): old app set to read-only, final fetch and migration run, `compare` clean, DNS/proxy switch; the old app stays read-only for 30 days, then is retired (runbook: `tools/migrate-legacy/README.md`).
- All tests from FEATURES §4.11 and all defect regression tests pass on the release tag.
- One real backup restore rehearsed successfully.
- The ASVS chapter assessments are re-confirmed against the `v1.0.0` release commit (`assessed_commit` updated, second pass recorded).
- OpenSSF Scorecard ≥ 7.0. Release images are signed and published with SLSA provenance.
- OpenSSF Best Practices is still **passing**.

---

## 7. Cross-cutting workstreams

These run alongside the milestones and are not tied to a single one.

| Workstream | Starts | Content |
|---|---|---|
| Test data | M1 | Factories in `packages/testing` for every entity; one seed script per profile for local dev |
| Documentation | M0 | ADRs for every significant decision; per-module README; generated config reference |
| Observability | M1 | Logs, traces and metrics added with each module; a Grafana dashboard JSON by M18 |
| i18n | M5 | All UI strings go through the message catalogue from the start (English first, German second); vocabularies have labels per locale |
| Accessibility | M5 | Every `ui-kit` component keyboard- and screen-reader-tested |
| Security assurance | M4a | ASVS chapter assessments and tool, Scorecard, Best Practices, SECURITY.md (§8) |
| Knowledge-base support | after M11 | The five requests of the Scorpion knowledge base (R1 to R5), so that it documents Scorpion from generated data: the About page (#136, [ADR-0045](adr/0045-about-page-and-instance-info.md)), `scorpion seed --demo` (#135), journey specs (#133), `docShot()` (#134) and `scorpion docs:export` (#132). Each is one pull request and none belongs to a milestone gate |

---

## 8. Security assurance signals

The repository publishes four kinds of security signal. They are only worth showing if they are specific, backed by evidence anyone can check, and kept current by CI. A badge that a person flips by hand is not allowed.

| Signal | What it means | Target |
|---|---|---|
| ASVS 5.0 L2 chapter badges (V6, V7, V8, V10) | A structured self-assessment of every Level 1 and Level 2 requirement in the chapter, with linked evidence | All four `self-assessed` at G1, re-confirmed at G4 |
| OpenSSF Best Practices badge | Self-certification on bestpractices.dev | Passing at G1 |
| OpenSSF Scorecard badge | Automated checks of the repository and its supply chain | ≥ 6.5 at G1, ≥ 7.0 at G4 (see the single-maintainer note in §8.3) |
| `SECURITY.md` | How to report a vulnerability, and what reporters can expect | Published by G1 |

OWASP does not certify projects. The project has one maintainer, so the badges say **self-assessed**, not "compliant" or "verified". The word changes only when the assessment changes (§8.4).

### 8.1 ASVS scope

There is one badge and one assessment per ASVS chapter. This keeps the claim aligned with the ASVS structure, so readers don't have to learn a project-specific grouping.

| Badge | ASVS 5.0.0 chapter | Scope inside the chapter | Main modules |
|---|---|---|---|
| `V6` | V6 Authentication | Full chapter | `core.identity` |
| `V7` | V7 Session Management | Full chapter | `core.identity`, request pipeline |
| `V8` | V8 Authorization | Full chapter | `core.authz`, request pipeline, resource policies |
| `V10` | V10 OAuth and OIDC | Requirements for an OAuth client and an OIDC relying party. Requirements for authorization servers, OIDC providers and resource servers are `n/a`, because Scorpion is none of these (PATs are not OAuth tokens). | `core.identity` |

Level 2 includes every Level 1 requirement. V9 (self-contained tokens) does not apply, because sessions and PATs are opaque reference tokens. This is recorded once in `docs/security/README.md`. The chapter numbers must match the pinned source file (§8.2). The tool reads requirements from that file.

Other ASVS chapters are not claimed. Extending the scope is in the backlog (§10).

### 8.2 Layout, file format and method

```text
docs/security/
  README.md                         scope, method, assessment history, links to all signals
  asvs/
    source/OWASP_ASVS_5.0.0_en.json # pinned official requirement export (CC BY-SA 4.0, with attribution)
    v6-authentication.yaml          assessment data (source of truth, edited by people)
    v6-authentication.md            generated report (never edited by hand)
    v7-session-management.yaml / .md
    v8-authorization.yaml      / .md
    v10-oauth-oidc.yaml        / .md
tools/asvs-report/                  validator and generator (`pnpm security:asvs [--write]`)
SECURITY.md                         repository root
```

Assessment file (`v6-authentication.yaml`):

```yaml
asvs_version: 5.0.0
level: 2
chapter: V6
assessment_type: self          # self | peer | external
assessed_commit: 3f2c1e9…      # full SHA the assessment was made against
assessed_on: 2026-11-20
assessor: <github-handle>
second_pass:                   # self-review on a later day (see "Method")
  by: <github-handle>
  on: 2026-11-27
reviewer: null                 # required for type "peer"; must differ from the assessor
requirements:
  - id: v5.0.0-6.2.1
    status: pass               # pass | fail | n/a (there is no "accepted risk" status)
    evidence:
      - test: "ASVS-6.2.1"     # tag carried by at least one test title
      - code: modules/core-identity/src/service/password.ts
    note: Password length 8–255 enforced in the Zod schema and the service.
  - id: v5.0.0-6.x.y
    status: n/a
    reason: Scorpion has no … (explain why the requirement cannot apply)
```

**Method (single maintainer).** Without a second person, the main weakness of a self-assessment is that the author checks their own assumptions. Three things reduce this:

1. Evidence is mechanical where possible: a tagged test that runs in CI beats a code pointer, and a code pointer beats prose.
2. A **second pass** on a different day, at least 7 days after the first pass, re-checks every `pass` and `n/a` against the evidence alone, and is recorded in `second_pass`. Tool-assisted review (for example an AI code review against the chapter) can feed the second pass. It is noted in the report, and it does not count as a peer review.
3. Everything is public, so anyone can challenge an entry through `SECURITY.md` or an issue.

Rules the tool enforces (`pnpm security:asvs`, which runs in CI on every pull request after the test jobs):

1. Every L1 and L2 requirement of the chapter in the pinned source file appears exactly once. There are no unknown ids.
2. `pass` needs at least one piece of evidence. A `test:` tag must match at least one test that **passed** in this CI run (the tool reads the Vitest and Playwright JUnit reports). `code:` and `doc:` paths must exist. A requirement that cannot be tested may pass on `code:` or `doc:` evidence only. The `test:` value is the tag of the requirement itself (`ASVS-6.2.1` for requirement 6.2.1), and a tag does not count while any test carrying it failed. In CI a missing or empty JUnit report is an error; locally the tool lists the tags it could not check and passes.
3. `n/a` needs a `reason`. `fail` needs a `note` that links to an issue, or to the section of a sprint plan that schedules the fix (`docs/<plan>.md#<heading>`; the tool checks that the file and the heading exist). Two `n/a` entries of a chapter may not share the same reason text.
4. `second_pass.on` is at least 7 days after `assessed_on`. For `assessment_type: peer` or `external`, a `reviewer` is set and differs from the assessor.
5. The chapter status is **derived**, never stored:

   | Derived status | Condition | Badge |
   |---|---|---|
   | `in progress` | Any `fail` entry, or rules 1–4 not met yet | yellow |
   | `self-assessed` | Zero `fail`, rules 1–4 hold, type `self` | green |
   | `peer-reviewed` | Same, with type `peer` | green |
   | `externally verified` | Same, with type `external` | green |
   | `stale` | A scoped path changed after `assessed_commit` on a release branch (§8.4) | grey |

6. `--write` regenerates each chapter's `.md` report and the README badge block (§8.5). CI fails if either differs from what the tool would generate, so a hand-edited badge or report cannot be merged.

Every generated report starts with this header:

> Self-assessment against OWASP ASVS 5.0.0, Level 2, chapter V6 Authentication, at commit `…` on … , second pass on … . Assessor: … . This is not a certification, and no independent party has reviewed it. OWASP does not certify projects.

Then come the summary counts (pass / n/a / fail), and then one table row per requirement with its status, evidence links and note.

**Test tagging.** Tests that prove a requirement carry the tag in their title, for example `it('rejects a reused OIDC state [ASVS-10.x.y]', …)`. One test may carry several tags. The defect regression tests (`defect-NN.*`) should carry the ASVS tags they cover.

### 8.3 OpenSSF Best Practices and Scorecard

**Best Practices (bestpractices.dev).** Register the project and answer the passing criteria. For each answer, link to a file in the repo (CONTRIBUTING.md, SECURITY.md, CI config, test docs) rather than writing free text. `docs/security/README.md` keeps a short mapping from criterion to evidence, so the answers can be re-checked at G4. Silver and gold need a second maintainer (and two-person review for gold), so they go to the backlog.

**Scorecard.** Add `.github/workflows/scorecard.yml` using `ossf/scorecard-action` (pinned by SHA). It runs on pushes to the default branch (`dev`; the action refuses any other branch), weekly, and on branch-protection changes, with `publish_results: true`, and it uploads SARIF to code scanning. Repository settings and files needed for the target score:

| Scorecard check | What to do |
|---|---|
| Security-Policy | `SECURITY.md` |
| Branch-Protection | Protect `main` and `dev`: pull requests only, required status checks, no force-push, admins included. Required approvals stay at 0 until a second maintainer exists |
| Token-Permissions | Top-level `permissions: contents: read` in every workflow. Widen per job only where needed |
| Pinned-Dependencies | Actions pinned by full SHA, Docker base images pinned by digest, `pnpm i --frozen-lockfile` in CI |
| Dependency-Update-Tool | Renovate or Dependabot (npm, GitHub Actions, Docker), grouped weekly |
| SAST | CodeQL workflow (JavaScript/TypeScript) on pull requests and `main` |
| Dangerous-Workflow | No `pull_request_target` that checks out pull-request code. No untrusted input inside `run:` expressions |
| Vulnerabilities | No open OSV advisories against the lockfile. `pnpm audit` in CI. Dependabot alerts on |
| Signed-Releases (G4) | Sign images with cosign, and attach SLSA provenance and signatures to GitHub releases |
| Fuzzing (optional) | `fast-check` property tests for the pure calculation library (M11) and the parsers (M10). Check Scorecard's current detection rules first |
| License, CI-Tests, Maintained, Binary-Artifacts | Covered by the existing repo setup: LICENSE file, CI on every pull request, regular commits, no committed binaries |
| CII-Best-Practices | Picked up automatically from the bestpractices.dev badge |

Also turn on GitHub secret scanning with push protection, Dependabot alerts and private vulnerability reporting.

**Single-maintainer note.** Scorecard's Code-Review and Contributors checks will stay low while one person writes and merges everything. That is why the targets above are lower than usual. They go up to ≥ 7.5 when a second maintainer joins.

### 8.4 Keeping the claim current

- **Security-scoped paths:** `modules/core-identity/**`, `modules/core-authz/**`, `apps/server/src/pipeline/**`, `packages/contracts/src/route.ts` and `docs/security/**`. Each path is mapped to its ASVS chapters in `tools/asvs-report/scope.ts`. List them in `.github/CODEOWNERS` too, so a future second maintainer is requested automatically.
- **Pull requests:** if a scoped path changes and the matching chapter YAML does not, the `asvs-impact` CI job fails unless the PR has the `asvs-no-impact` label and a reason (rule 10). `asvs-impact` is a workflow of its own (`.github/workflows/asvs-impact.yml`), so that adding a label or editing the description re-runs only it and not the test job. The chapter files themselves (`docs/security/asvs/v*.yaml` and the generated `.md`) are the update, not a scoped change; any other file under `docs/security/**` maps to all four chapters.
- **Releases:** on `release/*` branches, any chapter whose scoped paths changed after its `assessed_commit` is derived as `stale`, and CI fails. Re-assess (or confirm and bump `assessed_commit` with a new second pass) before the release. `pnpm security:asvs --release` derives it; CI passes the flag on `release/*` and `hotfix/*` branches. A chapter without an `assessed_commit` is never `stale`.
- **History:** each re-assessment adds a line to the history table in `docs/security/README.md`: date, commit, chapters, type, assessor, reviewer.
- **Upgrade path:** when a second maintainer or an external reviewer checks a chapter, set `assessment_type` to `peer` or `external` and fill in `reviewer`. The badge then derives `peer-reviewed` or `externally verified`, with no other change.

### 8.5 README badge row

The README carries a generated block between markers. Only the tool writes the ASVS badges:

```markdown
<!-- security-badges:start -->
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/<BP_ID>/badge)](https://www.bestpractices.dev/projects/<BP_ID>)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/<ORG>/<REPO>/badge)](https://scorecard.dev/viewer/?uri=github.com/<ORG>/<REPO>)
[![ASVS 5.0 L2 V6 Authentication](https://img.shields.io/badge/ASVS_5.0_L2_V6_Authentication-self--assessed-brightgreen)](docs/security/asvs/v6-authentication.md)
[![ASVS 5.0 L2 V7 Session Management](https://img.shields.io/badge/ASVS_5.0_L2_V7_Session_Management-self--assessed-brightgreen)](docs/security/asvs/v7-session-management.md)
[![ASVS 5.0 L2 V8 Authorization](https://img.shields.io/badge/ASVS_5.0_L2_V8_Authorization-self--assessed-brightgreen)](docs/security/asvs/v8-authorization.md)
[![ASVS 5.0 L2 V10 OIDC client](https://img.shields.io/badge/ASVS_5.0_L2_V10_OIDC_client-self--assessed-brightgreen)](docs/security/asvs/v10-oauth-oidc.md)
<!-- security-badges:end -->
```

In shields.io badge paths, `_` is a space and `--` is a literal dash. Before G1 the badges show `in progress` (yellow).

### 8.6 When each piece lands

| When | Deliverable |
|---|---|
| During M4 (docs-only PR into `dev`) | This section, rule 10 and the CLAUDE.md section. CI enforcement of rule 10 starts with M4a |
| M4a | See the M4a milestone: repo hardening, Scorecard, Best Practices registration, ASVS tool and all four chapter skeletons, retro-tagging of the M2/M3 tests |
| M5 | New work in scoped paths (login screens, CSRF in forms, cookie handling under `BASE_PATH`) updates the chapter files as it lands |
| G1 | First pass of all four chapters, second pass ≥ 7 days later. Badges derive `self-assessed`. Best Practices passing |
| M18 | Signed images and SLSA provenance |
| G4 | Re-confirmation against `v1.0.0` |

---

## 9. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Legacy data quality is worse than expected (duplicates, orphan links) | Gate 3 slips | Run the migration dry run early (a partial run at G2), keep the report rules adjustable |
| OIDC provider quirks (LS-AAI, institutional IdPs) | Login broken for some users | Test against Keycloak in CI and against each real IdP on staging before G1 |
| The catch-all UI route limits SvelteKit features (per-route SSR hooks) | Extra effort in M5 | Prototype the shell route in the first week of M5; the fallback is generated filesystem routes produced by a build step |
| Scope creep from the §3 "missing" lists | Parity milestones grow | Each milestone's scope is limited to this plan; extra items go to the backlog after G4 |
| Single developer | Parallel milestones in Phase 4 run in sequence | The plan's dependencies allow M14–M17 in any order |

---

## 10. After G4 (backlog, not planned)

SAML/LDAP auth providers, Matomo/Plausible/GitHub pull adapters, Crossref and Europe PMC citation sources, Jira and GitHub onboarding post-processors, forecasts and targets in analytics, scheduled report emails, a Sigma graph renderer, v2 of the public API.

Peer or external review of the ASVS chapters; extend the ASVS L2 scope to further chapters (V1 encoding, V2 validation, V5 files, V13 configuration, V16 logging); OpenSSF Best Practices silver/gold once a second maintainer exists.
