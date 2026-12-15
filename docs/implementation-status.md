# Implementation status

**Last updated:** 2026-12-15  
**Phase:** production foundation (v0.6.0 — OpenGit rebrand, settings, PATs, webhooks, admin)
**Target:** Forgejo 17.0.x during development, v18 stable / v19 LTS for GA  
**Full plan:** [Production specification](OPENGIT_PRODUCTION_SPEC.md)

## Current milestone

The repository is no longer a standalone frontend prototype. It now has a production workspace:

- `apps/web` — production React app plus the preserved demo prototype.
- `apps/api` — Fastify BFF foundation: OIDC, sessions, Forgejo adapter and core read APIs.
- `packages/shared` — transport contracts shared by both apps.
- `deploy/` — Compose stack, Caddy and environment template.
- `docs/` — specification, prototype archive and runbooks.

## What is verified locally

- Full monorepo typecheck and build; 566 tests (272 API + 294 web, plus 3 opt-in live-Postgres tests that are skipped without a database); the static deployment validator (197 checks).
- Production image build with Podman and a container runtime smoke test.
- Full OIDC `id_token` login against a real Forgejo 17.0.3 instance, followed by authenticated `/api/session`, dashboard and repository tree/file/raw reads.
- A real PostgreSQL 17 BFF session store: table bootstrap, readiness 200, durable session records, and opt-in integration tests.
- Browser QA of the live Issues, notification inbox and command palette against a mocked BFF (no real Forgejo runner) with zero console errors and mobile-width checks. Inline thread and issue/notification/search API contracts are covered by unit/integration tests.
- Details: [verification.md](verification.md).

## Next vertical slices

1. **Repository explorer** — repository overview, refs, tree, file, README and real permissions.
2. **PR inline review follow-up** — native resolve once Forgejo exposes an API; edit is currently a BFF delete+recreate approximation; no comment history.
3. **Issue follow-up** — finer notification filtering and saved issue searches.
4. **Actions follow-up** — dependency graph, live/SSE log streaming, dispatch, rerun/cancel.
5. **Settings and admin follow-up** — remaining settings sections, webhook delivery history, runner fleet controls.
6. **Hardening** — Playwright/browser QA, load and security tests, cache authorization, multi-replica session/rate-limit work.

## Known deliberate gaps

- The web SPA is still on the prototype's custom router in demo mode; production data uses the live path.
- The BFF uses PostgreSQL when `DATABASE_URL` is configured (Compose does); the in-memory store remains the local fallback.
- Blame, whitespace filtering, webhook delivery history, cross-repo file search, Actions mutation commands, native review-thread resolve, commit history and a runner-backed Actions browser pass still need work. A real-Forgejo (17.0.3) 11/11 browser smoke is recorded in `docs/verification.md`.
- Forgejo's review-resolve endpoint is version-gated (v17 shim / v18+ native).
- The demo prototype remains the design reference and is not yet deleted.

## How to work on it

See the root [README](../README.md), [local development runbook](runbooks/local-dev.md), and the specification's delivery plan.
