# OpenGit

**A self-hosted Git platform with a high-craft, keyboard-first interface.**

OpenGit pairs a purpose-built React experience with **Forgejo as the unmodified forge engine**. Forgejo owns Git, permissions, pull requests, issues, Actions and webhooks. OpenGit owns the product surface: the shell, command palette, code explorer, review experience, dashboards, settings and the typed integration layer that makes them real.

> **Status: production foundation under active construction.**
> **[Start here](docs/QUICKSTART.md)** — preview the UI in one minute, run the real stack locally, or deploy with Docker Compose.
> The original frontend prototype is preserved at [docs/prototype.md](docs/prototype.md).
> The production architecture and decision record is [docs/OPENGIT_PRODUCTION_SPEC.md](docs/OPENGIT_PRODUCTION_SPEC.md).

**Repository:** [github.com/martintondel02/opengit](https://github.com/martintondel02/opengit)

[![CI](https://github.com/martintondel02/opengit/actions/workflows/ci.yml/badge.svg)](https://github.com/martintondel02/opengit/actions/workflows/ci.yml)

![OpenGit prototype dashboard](docs/screenshots/dashboard-dark.png)

## Architecture

```text
Browser
  │  HTTPS, server-side session cookie
  ▼
Caddy ── app.example.com ──► OpenGit web + BFF (Node)
  │                              │  private API network
  │                              ▼
  │                           Forgejo (unmodified)
  │                              │
  │                              ├── PostgreSQL
  │                              ├── bare repositories
  │                              └── Forgejo Runner / object storage
  │
  └── git.example.com ──────► Forgejo Git HTTP + LFS + SSH
```

- **Forgejo is not forked.** It is pinned, upgraded independently, and never serves the primary UI.
- The BFF authenticates users with Forgejo OIDC, uses only the verified `id_token` for identity, and calls Forgejo through a private trusted-proxy identity header.
- No OAuth access token is used for API calls, stored in the browser, or written to logs.
- Browser sessions are opaque, server-side, `HttpOnly` cookies. OAuth access and refresh tokens are never used or stored. Personal access tokens are managed by the BFF with explicit least-privilege scopes; raw token values are shown once and never stored.
- Deployment is a small, auditable Compose stack with a separate repository volume, private API network and rootless Forgejo image.

Read the full rationale, API gap analysis, threat model and phased plan in the **[production specification](docs/OPENGIT_PRODUCTION_SPEC.md)**. The ForgeLite → OpenGit rename and migration notes are in **[docs/REBRAND.md](docs/REBRAND.md)**.

## Repository layout

```text
apps/web/          React 19 + TypeScript SPA; production shell plus preserved demo prototype
apps/api/          Fastify BFF: OIDC id_token auth, sessions, Forgejo adapter, aggregation
packages/shared/   Shared transport contracts between web and API
deploy/            Compose stack, Caddy config and environment template
docs/              Production spec, prototype archive, runbooks and screenshots
```

## Local development

Requires Node.js 24+.

```bash
npm install
npm run typecheck
npm run build
```

The demo prototype runs without a backend:

```bash
npm run dev:web
# http://127.0.0.1:5173
```

Live mode requires Forgejo and the BFF:

```bash
cp .env.example .env
# edit .env, then start Forgejo + API + web per docs/runbooks/local-dev.md
npm run dev:api
VITE_LIVE_API=true npm run dev:web
```

`VITE_LIVE_API` is opt-in; without it the preserved demo data is used, so design work never depends on a running forge.

## What is implemented

- [x] Production monorepo, shared contracts, CI
- [x] Existing high-craft prototype preserved and buildable
- [x] BFF foundation: id_token-only OIDC, sessions, Forgejo client, core API
- [x] Live web path: sign-in, session shell, dashboard, PRs, Actions, issues, notifications and command-palette search
- [x] PostgreSQL-backed sessions and deployment stack/runbooks
- [x] Repository code explorer: refs, lazy tree, file viewer, README, clone/SSH
- [x] Repository creation (personal or organization owner, README bootstrap) and General settings: description, website, visibility, default branch, Issues/Pull-request toggles, archive/unarchive and typed-confirmation delete
- [x] Commit history: branch/tag filter, "Load older commits" pagination, commit detail with parsed diffs, stats and parent links
- [x] Compare branches and open pull requests from the UI, with existing-PR detection, blocked states and a "New pull request" entry from the PR list
- [x] Pull request list/detail/diff, review submission, merge, close/reopen and conversation comments
- [x] Inline review comments, threads, replies, resolve and edit/delete
- [x] Issues list/detail/create/comments/metadata, notification inbox and command-palette search (files + people)
- [x] Actions run list/detail and job/step log viewer (polling)
- [ ] Actions live streaming, dispatch, rerun and cancel
- [x] Account settings/PATs, repository webhooks, admin telemetry
- [x] Agents page + `opengit` CLI: agent token, CLI-first playbook for DeepSeek Harness / OpenCode / Claude Code / Codex, task reporting, activity feed and CLI usage tracking (agent/human)

The checkbox list is intentionally honest: the foundation is being built before the full parity surface.

## Documentation

- [Production architecture & product specification](docs/OPENGIT_PRODUCTION_SPEC.md)
- [Coding agents setup and task API](docs/agent-setup.md)
- [The `opengit` CLI](docs/cli.md)
- [Prototype archive and interaction reference](docs/prototype.md)
- [Local development runbook](docs/runbooks/local-dev.md)
- [Backup and restore runbook](docs/runbooks/backup-restore.md)
- [Deployment guide](deploy/README.md)
- [Verification log](docs/verification.md)

## Design

OpenGit uses a single forge-orange accent against warm graphite in dark mode and warm paper in light mode. Semantic colour is reserved for state, diffs and syntax. Motion is short, purposeful and respects `prefers-reduced-motion`.

The prototype screenshots remain the visual contract for the production build:

| Dashboard | Code & blame |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard-dark.png) | ![Code viewer](docs/screenshots/code-blame.png) |
| **PR review** | **Actions** |
| ![Pull request review](docs/screenshots/pull-request-files.png) | ![Workflow run](docs/screenshots/actions-run.png) |

### Live product (v0.9.0)

These are captured from the live OpenGit build against a real Forgejo 17.0.3 instance (not the demo):

| Create a repository | Repository General settings |
| --- | --- |
| ![Create repository](docs/screenshots/repo-create.png) | ![Repository settings](docs/screenshots/repo-settings.png) |
| **Commit history** | **Compare branches and open a PR** |
| ![Commit history](docs/screenshots/commits.png) | ![Compare branches](docs/screenshots/compare.png) |
| **Commit detail with parsed diff** | **Pull request opened from compare** |
| ![Commit detail](docs/screenshots/commit-detail.png) | ![Pull request](docs/screenshots/pull-created.png) |

## Security and licensing

- Forgejo v9.0+ is GPLv3+. OpenGit keeps Forgejo as an unmodified upstream dependency; distribution and branding need legal review before shipping.
- The production stack is designed around a private Forgejo API, no browser-held OAuth tokens, header-spoofing prevention and rootless runners. This is not a substitute for an independent security review.
- See the [security and operations section](docs/OPENGIT_PRODUCTION_SPEC.md#6-hosting-operations-and-security) of the spec.
