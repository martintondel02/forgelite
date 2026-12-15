# Implementation status

**Last updated:** 2026-12-15  
**Phase:** production foundation (Phase 3 — inline review threads, issues, notifications, search)
**Target:** Forgejo 17.0.x during development, v18 stable / v19 LTS for GA  
**Full plan:** [Production specification](FORGELITE_PRODUCTION_SPEC.md)

## Current milestone

The repository is no longer a standalone frontend prototype. It now has a production workspace:

- `apps/web` — production React app plus the preserved demo prototype.
- `apps/api` — Fastify BFF foundation: OIDC, sessions, Forgejo adapter and core read APIs.
- `packages/shared` — transport contracts shared by both apps.
- `deploy/` — Compose stack, Caddy and environment template.
- `docs/` — specification, prototype archive and runbooks.

## What is verified locally

- Full monorepo typecheck and build; 347 tests (195 API + 152 web, plus 3 opt-in live-Postgres tests that are skipped without a database); the static deployment validator (197 checks).
- Production image build with Podman and a container runtime smoke test.
- Full OIDC `id_token` login against a real Forgejo 17.0.3 instance, followed by authenticated `/api/session`, dashboard and repository tree/file/raw reads.
- A real PostgreSQL 17 BFF session store: table bootstrap, readiness 200, durable session records, and opt-in integration tests.
- Browser QA of the live Issues, notification inbox and command palette against a mocked BFF (no real Forgejo runner) with zero console errors and mobile-width checks. Inline thread and issue/notification/search API contracts are covered by unit/integration tests.
- Details: [verification.md](verification.md).

## Next vertical slices

1. **Repository explorer** — repository overview, refs, tree, file, README and real permissions.
2. **PR inline review follow-up** — edit/delete comments and native resolve once Forgejo exposes an API; thread resolve currently uses the BFF PostgreSQL overlay.
3. **Issue follow-up** — label/assignee/milestone editing, issue search refinements and notification filtering.
4. **Actions follow-up** — dependency graph, live/SSE log streaming, dispatch, rerun/cancel.
5. **Settings and admin** — tokens, keys, webhooks, runner fleet and health.
6. **Hardening** — Playwright/browser QA, load and security tests, cache authorization, multi-replica session/rate-limit work.

## Known deliberate gaps

- The web SPA is still on the prototype's custom router in demo mode; production data uses the live path.
- The BFF uses PostgreSQL when `DATABASE_URL` is configured (Compose does); the in-memory store remains the local fallback.
- Blame, whitespace filtering, webhook delivery history, cross-repo file search, Actions mutation commands and native review-thread resolve still need the BFF shims described in the spec.
- Forgejo's review-resolve endpoint is version-gated (v17 shim / v18+ native).
- The demo prototype remains the design reference and is not yet deleted.

## How to work on it

See the root [README](../README.md), [local development runbook](runbooks/local-dev.md), and the specification's delivery plan.
