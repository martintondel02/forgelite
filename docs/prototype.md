# ForgeLite prototype

**The original high-craft frontend prototype, preserved as the design reference for the production build.**

ForgeLite is a complete, stateful React + TypeScript interface for a self-hosted Git
platform. It does **not** include a backend, database, or real Git protocol server — the
focus is 100% on the developer experience: information-dense views, keyboard-first
navigation, two carefully tuned themes, and realistic mock data that makes every screen
feel like a product that has been running for years.

> **Planning the production version?** Read the
> [ForgeLite production architecture & product specification](docs/FORGELITE_PRODUCTION_SPEC.md).
> It covers the Forgejo-backed architecture, API gap analysis, auth model, hosting,
> security, and delivery plan.

![ForgeLite dashboard, dark theme](screenshots/dashboard-dark.png)

| Code explorer | Pull request review |
| --- | --- |
| ![Syntax-highlighted code viewer with blame](screenshots/code-blame.png) | ![Unified diff review with file rail](screenshots/pull-request-files.png) |

| CI pipeline run | Self-hosted instance admin |
| --- | --- |
| ![Workflow run graph and terminal logs](screenshots/actions-run.png) | ![Instance health overview](screenshots/admin-overview.png) |

The command menu, light theme and phone layout are also in
[`docs/screenshots`](docs/screenshots).

## Run it locally

```bash
npm install
npm run dev
```

Open **http://127.0.0.1:5173**.

```bash
npm run build     # typecheck + production build
npm run preview   # preview the production build on :4173
```

Requires Node 20.19+ (or 22.12+).

## What is inside

### Platform shell
- Global navigation with organization/user switcher, breadcrumbs, create menu, instance
  health, notification inbox and profile menu.
- **Command palette** (`Ctrl/Cmd + K`) that fuzzy-searches repositories, pull requests,
  issues, files, commits and quick actions. **`T`** opens the file finder directly.
  Arrow keys + `Enter` navigate; `Tab` switches between Everything and Files.
- Notification drawer with read/unread toggling, unread counts and deep links.
- Keyboard shortcut sheet (`?`). `G` then `H/C/P/I/A/S` jumps between surfaces.
  `Shift + D` toggles dark/light mode.
- Responsive layouts for desktop, tablet and phone; loading skeletons and empty states.

### Repository code explorer
- Four repositories, including three deeply detailed codebases (`nimbus`, `orbit-ui`,
  `atlas`) and a brand-new empty repo with setup instructions.
- Branch/tag switcher with search, protected markers, create-branch modal and commit
  history drawer.
- Directory tree + directory table, README preview/source, go-to-file filter.
- Syntax-highlighted file viewer with line numbers, click/shift-click range selection,
  `#L12-L24` deep links, copy permalink, raw mode, blame gutter with commit hover cards.
- Create/edit-file workflow that writes a session commit, updates the tree and history,
  and persists while navigating.
- Clone popover with HTTPS/SSH commands and one-click copy feedback.

### Pull requests, review & merge
- 14 pull requests across the three main repositories with open/closed/merged states,
  labels, reviewers, checks, timeline entries and realistic diffs.
- Working list filters (state/search/author/label/sort) and `J`/`K` keyboard navigation.
- PR detail tabs: Conversation, Commits, Checks and Files changed.
- Unified and split diff modes, whitespace toggle, collapsible files, viewed state and a
  file navigator.
- Inline line-level review comments with Markdown, replies, resolve/unresolve threads,
  and a final review flow (Approve / Request changes / Comment) that updates the PR live.
- Working merge flow with merge commit, squash and rebase strategies, delete-branch
  option, and an immediate transition to the merged state.

### Actions & CI/CD
- Workflow run list with state tabs, branch/workflow filters and run statistics.
- Visual pipeline dependency graph, collapsible jobs and steps, ANSI-coloured terminal
  logs, auto-follow logs, and a simulated "Re-run failed jobs" flow.

### Self-hosted settings & administration
- Repository settings: general form, access/integrations, webhooks with add/toggle/delete,
  delivery history and a request/response **Test delivery** inspector.
- Account settings: profile, appearance tied to the real theme engine, and personal
  access tokens with scopes, one-time token reveal, expiry and revoke.
- Instance administration: service health, degraded-SLO callouts, 7/14/30-day activity
  chart, capacity gauges, runner fleet status and audit log.

### The data
Everything is local mock data in `src/data/`:
- 9 cast members with generated local avatars (no remote images or fonts)
- 54 commits, 89 real source files (Rust, TypeScript, HCL, YAML, shell, Markdown)
- 14 detailed pull requests with multi-hunk diffs and review threads
- 10 workflow runs with realistic jobs, steps and ANSI terminal logs
- webhooks, deliveries, tokens, runners, issues, notifications and activity

State that must survive navigation (PR reviews, inline threads, edits, tokens, webhooks,
reruns, notifications) lives in `src/app-context.tsx`. Static fixtures live in the data
modules. Browser reloads reset the session, by design for a prototype.

## Stack

React 19, TypeScript, Vite, plain CSS with design tokens, self-hosted Inter and JetBrains
Mono variable fonts, and `lucide-react` icons. No component library, no CSS framework, no
runtime external requests.

## Project structure

```
src/
  App.tsx                 routing, app state, keyboard layers
  app-context.tsx         shared app state contract
  components/             shell, command palette, inbox, shared UI primitives
  components/code/        code explorer building blocks
  components/pr/          pull request & diff review building blocks
  data/                   cohesive mock ecosystem
  lib/                    router, fuzzy search, syntax highlighting, utils
  styles/                 global design system + feature styles
  views/                  dashboard, code, PRs, issues, actions, settings, admin
```

## Keyboard reference

| Keys | Action |
| --- | --- |
| `⌘/Ctrl + K` | Command menu |
| `T` | File finder |
| `/` | Search |
| `?` | Shortcut sheet |
| `G` then `H` | Home |
| `G` then `C/P/I/A/S` | Repository code / pulls / issues / actions / settings |
| `J` / `K` | Move selection in lists |
| `Shift + D` | Toggle theme |
| `Esc` | Close overlay |

## Design notes

The interface uses a single accent — forge orange — against warm graphite (dark) and
warm paper (light). Semantic colours are reserved for state, diffs and syntax, and both
themes use dedicated tokens for diff additions/deletions, focus rings, elevation and code
syntax. Motion is short and purposeful, and respects `prefers-reduced-motion`.
