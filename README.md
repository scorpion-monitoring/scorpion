# Scorpion

<!-- security-badges:start -->

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/15237/badge)](https://www.bestpractices.dev/projects/15237)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/scorpion-monitoring/scorpion/badge)](https://api.scorecard.dev/projects/github.com/scorpion-monitoring/scorpion)
[![ASVS 5.0 L2 V6 Authentication](https://img.shields.io/badge/ASVS_5.0_L2_V6_Authentication-in_progress-yellow)](docs/security/asvs/v6-authentication.md)
[![ASVS 5.0 L2 V7 Session Management](https://img.shields.io/badge/ASVS_5.0_L2_V7_Session_Management-in_progress-yellow)](docs/security/asvs/v7-session-management.md)
[![ASVS 5.0 L2 V8 Authorization](https://img.shields.io/badge/ASVS_5.0_L2_V8_Authorization-in_progress-yellow)](docs/security/asvs/v8-authorization.md)
[![ASVS 5.0 L2 V10 OIDC client](https://img.shields.io/badge/ASVS_5.0_L2_V10_OIDC_client-in_progress-yellow)](docs/security/asvs/v10-oauth-oidc.md)
<!-- security-badges:end -->

Scorpion is a service registry and KPI tracker for research infrastructures (de.NBI, NFDI).
This repository is the rebuild as a **modular monolith**: one server, one PostgreSQL database,
many modules. A deployment **profile** selects the modules at build time.

Status: milestone **M5** (the web app) is under way: the `core.*` modules exist, and the web app has its
shell (layout, navigation, themes, legal pages, API documentation); sign-in and the admin screens follow. See
[docs/implementation.md](docs/implementation.md) for the milestone plan and
[packages/kernel/README.md](packages/kernel/README.md) for the module-author guide.

## Prerequisites

- Node.js 24 LTS (`.nvmrc`)
- pnpm 10 through Corepack: `corepack enable`
- Docker Engine with the Compose plugin (dev services, Testcontainers, image builds)

## Quick start

```bash
pnpm i
pnpm dev          # Postgres + Mailpit (Docker), web app on :3000, API behind it on :3001
curl localhost:3000/readyz   # the web app passes /readyz on to the API
```

`pnpm dev` creates `.env` from `.env.example` when it is missing, starts Postgres and Mailpit,
and runs the server (which applies pending migrations on start) and the web app. As in an image, the web
app is the public origin on `PORT`; the API listens on `API_PORT` (default `PORT` + 1) behind it.

Mailpit's web UI runs on <http://localhost:8025> (SMTP on port 1025). `pnpm dev` also runs `scorpion seed-dev-mail`, which
points the instance's mail settings at that Mailpit when none are stored yet (development only: the command refuses with
`NODE_ENV=production`, and never overwrites settings that are saved). Register an account and the welcome and administrator mails
show up there.

```bash
pnpm check        # ESLint (incl. module boundaries), Prettier, tsc -b, svelte-check
pnpm test         # Vitest over all packages (Testcontainers tests need Docker)
pnpm test --filter @scorpion/server   # one package
pnpm test:e2e     # Playwright smoke test (first: pnpm --filter @scorpion/web exec playwright install chromium)
pnpm build --profile core-only      # image scorpion:dev-core-only (also: full, denbi, nfdi, registry)
```

## Profiles

A profile (`profiles/<name>.ts`) lists the modules one deployment contains. Each profile
gets its own image. To add or remove a plugin, rebuild the image and restart; modules are
never loaded at runtime ([ADR-0001](docs/adr/0001-modular-monolith-build-time-composition.md)).

| Profile     | Purpose                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `full`      | Every module                                                                                        |
| `core-only` | The core modules only (identity, authz, settings, shell, ...)                                       |
| `registry`  | The core modules and the registry modules, without KPIs (organisations now; services and API later) |

The module lists for each profile are in the comments of the profile files, and the full
matrix is in [docs/architecture.md](docs/architecture.md). Until M2 every profile's module list is
still empty.

CI publishes the images of `full`, `core-only`, `denbi` and `nfdi` to `ghcr.io/scorpion-monitoring/scorpion`: `dev-<profile>` follows
`dev`, and `<x.y.z>-<profile>` is built for every release tag (see [CONTRIBUTING.md](CONTRIBUTING.md#images-in-the-registry)).

```bash
PROFILE=core-only pnpm dev
docker build -f docker/Dockerfile --build-arg PROFILE=core-only -t scorpion:dev-core-only .
```

## Running it

The image (`scorpion:<version>-<profile>`) starts with `node apps/server/src/cli.ts start`. It is
configured through the environment; unknown or invalid values stop the start with the full list of
what is wrong, and secrets never appear in logs.

| Variable           | Default                             | Meaning                                                                                                                                                                                                  |
| ------------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`     | none, required                      | PostgreSQL 16 connection URL                                                                                                                                                                             |
| `PROFILE`          | the profile of the build            | Must match the build; an image refuses another profile                                                                                                                                                   |
| `PORT`             | `3000`                              | The port you publish: the web server's in a profile with `core.ui-shell` (it serves the pages and passes `/api`, `/healthz` and `/readyz` on), else the API's                                            |
| `API_PORT`         | `3001`                              | Only with `core.ui-shell`: the API's port behind the web server, which also serves `/metrics`. Never publish it                                                                                          |
| `BASE_PATH`        | `/`                                 | Path prefix, `/` or `/a/b` (any depth, no trailing slash)                                                                                                                                                |
| `LOG_LEVEL`        | `info`                              | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                                                                                                                                           |
| `WORKER_MODE`      | `inline`                            | `inline`: this process also runs jobs and events; `separate`: use a worker                                                                                                                               |
| `ORIGIN`           | `http://localhost:$PORT`            | Public origin (scheme, host, port), without a path                                                                                                                                                       |
| `SECRETS_KEY`      | none, required with `core.settings` | 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the stored secrets. Profiles with `core.settings` (and `core.identity`) stop with a message if it is missing; back it up with the database |
| `SECRETS_KEY_NEXT` | none                                | Only while rotating the key with `scorpion rotate-secrets` ([core.settings](modules/core-settings/README.md#rotating-the-key))                                                                           |
| `TRUSTED_PROXIES`  | none                                | Comma-separated IPs or CIDR ranges of the reverse proxies in front of the server. Only their `X-Forwarded-For` is believed, for the rate limit; with none set the socket address is used                 |

| Command                     | What it does                                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scorpion start`            | Migrates, then serves (and runs workers when `WORKER_MODE=inline`)                                                                                               |
| `scorpion worker`           | Migrates, then runs jobs and the event dispatcher only, without HTTP                                                                                             |
| `scorpion migrate`          | Applies pending migrations of every module and exits                                                                                                             |
| `scorpion profile:generate` | Build time: composes the server for a profile                                                                                                                    |
| `scorpion docs:export`      | Build time, in a checkout: the reference data of the modules, env, CLI, public API, profiles and journeys as JSON (see [ADR-0047](docs/adr/0047-docs-export.md)) |
| `scorpion seed --demo`      | Fictional demo data for the modules of the build (idempotent; refuses an instance with real accounts; see [ADR-0046](docs/adr/0046-demo-seed.md))                |
| `scorpion <command>`        | A command a module of the build contributes: `create-admin`, `set-secret`, `rotate-secrets`                                                                      |

`GET /healthz` says the process is alive and never touches the database. `GET /readyz` answers 503
until the database answers and every migration is applied, and again while shutting down.
`GET /metrics` serves Prometheus metrics (process, HTTP duration by route, outbox lag, job
durations) on the API's port: `PORT` for a profile without `core.ui-shell`, `API_PORT` for one with it (the web server does not
proxy it); restrict it at the proxy if the network is not trusted. On SIGTERM the server stops
accepting requests, lets running requests, jobs and event handlers finish (up to 30 s), and closes
its connections.

To try an image locally: `docker compose -f docker-compose.dev.yml --profile app up --build`.

## Repository layout

```text
apps/server      Hono server (kernel bootstrap, pipeline, CLI and worker from M1)
apps/web         SvelteKit shell
packages/*       kernel, contracts, ui-kit, integrations, testing
modules/*        one package per module (from M2)
profiles/*.ts    deployment profiles
tools/           eslint-plugin (module boundary rule), lint-fixtures, migrate-legacy (M13)
docs/            FEATURES.md, architecture.md, implementation.md, adr/, backlog.md
docker/          Dockerfile
```

## Feedback and contributing

- **Get it:** clone the repository (released versions are tagged `v<x.y.z>`) and build a profile image with `pnpm build --profile <name>`; see "Quick start" and "Running it" above. There is no public image registry yet.
- **Report a bug or ask for a feature:** open an issue at <https://github.com/scorpion-monitoring/scorpion/issues>, in English. Please say the version or commit and the profile. Do not report security problems there: see [SECURITY.md](SECURITY.md).
- **Contribute:** read [CONTRIBUTING.md](CONTRIBUTING.md) for the branch policy, commit format and definition of done, then open a pull request into `dev`.

## Changelog

[CHANGELOG.md](CHANGELOG.md) is generated from changesets at each release. Every pull request
adds one with `pnpm changeset`. `main` holds released code only; work happens on `feature/*`
branches from `dev`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch and release policy.

## Further reading

- [CONTRIBUTING.md](CONTRIBUTING.md): conventions and the definition of done
- [CLAUDE.md](CLAUDE.md): rules for working in this repository (humans and coding agents)
- [docs/architecture.md](docs/architecture.md), [docs/FEATURES.md](docs/FEATURES.md)

## Licence

This project is licensed under the ISC License. See [LICENSE](LICENSE). Third-party work that is part of the source (the Tabler icons) is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
