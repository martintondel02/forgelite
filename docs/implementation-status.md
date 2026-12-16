# Implementation status

**Last updated:** 2026-12-15  
**Phase:** production foundation (v0.8.0 — `opengit` CLI, CLI usage tracking, agent vs human usage)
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

- Full monorepo typecheck and build; 755 tests (357 API + 65 CLI + 333 web, plus 3 opt-in live-Postgres tests that are skipped without a database); the static deployment validator (197 checks).
- Production image build with Podman and a container runtime smoke test.
- Full OIDC `id_token` login against a real Forgejo 17.0.3 instance, followed by authenticated `/api/session`, dashboard and repository tree/file/raw reads.
- The `/agents` flow end to end against real Forgejo 17.0.3 (v0.7.0): agent token creation, generated playbook, a simulated shell agent that cloned with the token, pushed via AGit, opened a PR, reported the task and appeared in Activity with a working PR link. The same pass exposed and fixed stale zero PR stats on AGit PRs.
- The `opengit` CLI + usage flow end to end (v0.8.0): the packed CLI was installed and run on a real Forgejo 17.0.3/BFF/OIDC stack — clone, status, task start/commit/pr create/task done, human mode, redacted usage rows for agent and human, Activity per-task commands, Usage filters and a real AGit PR with one changed file (13/13 checks).
- A real PostgreSQL 17 BFF session store: table bootstrap, readiness 200, durable session records, and opt-in integration tests.
- Browser QA of the live Issues, notification inbox and command palette against a mocked BFF (no real Forgejo runner) with zero console errors and mobile-width checks. Inline thread and issue/notification/search API contracts are covered by unit/integration tests.
- Details: [verification.md](verification.md).

## Next vertical slices

1. **Core daily flows** — create a repository from the live UI, repository general settings (description/visibility/default branch/archive/delete), compare-and-open pull requests, and commit history.
2. **CLI Phase 2** — issue/review/merge commands via dedicated Bearer BFF endpoints, secure credential storage / `opengit auth`, npm publish + standalone binary for agents without Node, hard (server-verified) agent identity, live "currently running" command state, and usage analytics.
3. **Actions runtime** — runner registration, dispatch/rerun/cancel and live log streaming; the current Actions UI is read-only without a runner.
4. **PR inline review follow-up** — native resolve once Forgejo exposes an API; edit remains a BFF delete+recreate approximation.
5. **Issue follow-up** — finer notification filtering and saved issue searches.
6. **Settings and admin follow-up** — remaining settings sections, webhook delivery history, runner fleet controls.
7. **Hardening** — real-host Compose/Caddy/TLS boot, external security review, load tests, cache authorization and multi-replica session/rate-limit work.

## Known deliberate gaps

- The web SPA is still on the prototype's custom router in demo mode; production data uses the live path.
- The BFF uses PostgreSQL when `DATABASE_URL` is configured (Compose does); the in-memory store remains the local fallback.
- Blame, whitespace filtering, webhook delivery history, cross-repo file search, Actions mutation commands, native review-thread resolve, commit history and a runner-backed Actions browser pass still need work. Real-Forgejo browser smokes are recorded in `docs/verification.md` (11/11 general, 7/7 agents).
- Agent Activity/Usage only show tasks and CLI commands that are reported; un-reported agent branches/PRs and raw shell/git commands are not auto-discovered. Agent setup is a playbook for a user-run agent, not a hosted/scheduled agent runner. Attribution (`OPENGIT_AGENT`) is self-declared; the token still authenticates the account. Tasks and CLI usage are in PostgreSQL (`opengit_agent_task`, `opengit_cli_command`) when `DATABASE_URL` is set; in-memory otherwise.
- The CLI requires Node 24+ on the agent machine; the playbook includes the raw git + curl fallback for environments without it. The install command points at the `martintondel02/opengit` GitHub release asset (`opengit-cli.tgz`); forks should adjust it.
- Forgejo's review-resolve endpoint is version-gated (v17 shim / v18+ native).
- The demo prototype remains the design reference and is not yet deleted.

## How to work on it

See the root [README](../README.md), [local development runbook](runbooks/local-dev.md), and the specification's delivery plan.
