# @opengit/web

OpenGit's React + TypeScript SPA. The original high-craft prototype is the
**default build**; the live production path is opt-in at build time and is
code-split into its own chunk.

```bash
npm run dev       -w @opengit/web   # Vite on http://127.0.0.1:5173
npm run typecheck -w @opengit/web
npm run test      -w @opengit/web   # Node 24 `node --test` (no extra deps)
npm run build     -w @opengit/web   # → apps/web/dist
npm run preview   -w @opengit/web
```

## Demo mode (default)

`VITE_LIVE_API` is unset → `src/App.tsx` renders `DemoApp` exactly as before:
mock data, command palette, all views, both themes. No live code is loaded
(the live slice lives in a lazy chunk). The prototype views gained only
**optional** live hooks: when `AppContext.capabilities`/`pullActions`/`getRepo`
are absent, every control resolves to its original demo behaviour.

## Live mode

Build or serve the app with `VITE_LIVE_API=true`:

```bash
# Local development, with the BFF on :8787 (Vite proxies /api and /auth there)
VITE_LIVE_API=true npm run dev -w @opengit/web

# Production bundle embedded in the BFF image
VITE_LIVE_API=true npm run build -w @opengit/web
```

To avoid typing the variable, create `apps/web/.env.local` (git-ignored):

```dotenv
VITE_LIVE_API=true
```

Vite reads env files from the package root (`apps/web/`), so a root-level
`.env` is **not** picked up. Because the flag is inlined at build time, a demo
bundle cannot be switched to live at runtime — rebuild with the flag.

### What the live build talks to

Same-origin BFF only, cookie session only, no OAuth tokens or bearer tokens in
browser storage. The Vite dev server proxies `/api` and `/auth` to
`http://127.0.0.1:8787`; in production the BFF serves the SPA and API from one
origin.

| Call | Purpose |
| --- | --- |
| `GET /api/session` | Boot: user, admin flag, CSRF token, Forgejo instance info. Unauthenticated = `200 { authenticated: false }`. |
| `GET /auth/login?returnTo=…` | Full-page redirect to Forgejo OAuth (identity handoff). |
| `POST /auth/logout` | Destroy the server-side session, then reload. |
| `GET /api/dashboard` | Live `DashboardResponse` (stats + activity). |
| `GET /api/repos` | Live repository index (`RepoListResponse` → `RepoSummary[]`). |
| `GET /api/repos/:owner/:repo/pulls?state=all` | PR list (`PullRequestListResponse`); fetched once per visit so all state-tab counts are real. |
| `GET /api/repos/:owner/:repo/pulls/:number` | PR detail (`PullRequestDetail`). |
| `POST …/pulls/:number/reviews` | Submit review (`CreatePullReviewRequestWithComments`); inline draft comments travel in `comments`. |
| `POST …/pulls/:number/merge` | Merge (`MergePullRequestRequest`). |
| `POST …/pulls/:number/comments` | Conversation comment (`CreatePullCommentRequest`). |
| `PATCH …/pulls/:number` | Close/reopen (`{ state: 'open' | 'closed' }`). |
| `POST …/pulls/:number/threads/:threadId/replies` | Reply to an inline review thread. |
| `POST …/pulls/:number/threads/:threadId/resolve` | Resolve/unresolve an inline review thread. |
| `PATCH …/pulls/:number/threads/:threadId/comments/:commentId` | Edit an inline thread comment (BFF recreates it upstream). |
| `DELETE …/pulls/:number/threads/:threadId/comments/:commentId` | Delete an inline thread comment. |
| `GET /api/repos/:owner/:repo/search/files?q=&limit=` | Repo-scoped file search for the command palette. |
| `GET /api/users/:login` | Live user profile (`OpenGitUserProfile`). |
| `GET /api/search?q=&limit=` | Global palette search (repositories, PRs, issues, people). |
| `GET /api/repos/:owner/:repo/actions/runs` | Actions run list (`limit`/`page`/`status`). |
| `GET /api/repos/:owner/:repo/actions/runs/:runId` | Run detail: jobs, steps, status. |
| `GET …/actions/runs/:runId/jobs/:jobId/logs` | Job/step log text (read-only). |
| `GET /api/agents/tasks?limit=50` | The signed-in user’s own agent tasks (`AgentTaskListResponse`), normalised and newest first. |
| `DELETE /api/agents/tasks/:id` | Dismiss a task from the Agents activity list (CSRF-protected, `204`). |
| `POST/PATCH /api/agent/tasks` | Called by coding agents with `Authorization: Bearer <Forgejo PAT>`; never called by the browser. The generated prompt contains the curl commands. |
| `GET /api/agents/commands?limit=&taskId=&actor=` | The signed-in user’s own CLI usage (`CliCommandListResponse`), normalised and newest first. `limit` is 1..200 (the UI requests 200), optional `taskId` (`agt_…`) and `actor` (`agent`/`human`); the BFF only returns the caller’s login. |
| `POST /api/agent/commands` | Called by the `opengit` CLI with `Authorization: Bearer <Forgejo PAT>`; never called by the browser. Stores redacted command usage only — never the token. |

`X-CSRF-Token` (cached in memory from the session response) is attached to
mutations. A `403 csrf_invalid` triggers one session refresh and a single
retry. Every failure is normalised to `ApiError` (`status`, `code`, `message`,
`fieldErrors`, `upstreamStatus`).

### Expired sessions

A `401` from any API call other than the `GET /api/session` probe dispatches a
`opengit:session-expired` event on `window`. `LiveSessionProvider` listens,
re-reads the session once and renders the sign-in screen; dashboards/lists drop
their stale snapshot and show their error state instead of a refresh banner. A
ref guard allows only one automatic re-check per expiry, so a server that
keeps returning 401 cannot cause a reload loop. Re-arming happens only after
the session re-check confirms the user is signed out (a new sign-in is a full
page load). The sign-out flow also walks `POST /auth/logout` →
`POST /api/auth/logout` → `GET /auth/logout` on 404/405 only.

### Live screens and states

- **Boot** — branded "connecting" splash while `GET /api/session` runs.
- **Sign-in** — polished handoff screen ("Continue with OpenGit") using the
  existing design tokens, with the Forgejo/self-hosted explanation, instance
  version and OAuth `auth_error` codes surfaced.
- **Header** — real avatar (Forgejo URL with generated-initials fallback),
  display name, site-admin badge, Forgejo version, breadcrumb on repo routes,
  theme toggle, sign-out.
- **Dashboard** — four real stats, live activity feed with kind filters,
  session/instance side cards, `Updated …` freshness, manual refresh plus a
  gentle 60 s visible-tab refresh. Skeleton, retryable error and empty states.
- **Routes** — `/` (dashboard), `/repos/:owner/:repo/pulls` (live list),
  `/repos/:owner/:repo/pull/:number[/conversation|commits|checks|files]` (live
  detail), `/repos/:owner/:repo/issues[/:number]`,
  `/repos/:owner/:repo/actions` (live run list),
  `/repos/:owner/:repo/actions/runs/:runId` (live run detail with job logs),
  `/users/:login` (live profile) and `/agents` (agent setup + activity). In-app
  links (`<a href="/...">`) navigate client-side; browser back/forward work.
- **Command palette** — global `/api/search` groups (repositories, PRs,
  issues, people) plus a repo-scoped **Files** group when the current route has
  a repository context; file results navigate to
  `/repos/:owner/:repo/blob/:ref/:path` and people to `/users/:login`. Honest
  empty/error states; no fake results.
- **User profiles** — `/users/:login` renders `OpenGitUserProfile` with the
  prototype profile language: avatar/name/login/admin, bio, company, location,
  website, followers/following/public-repo stats and the public repository
  list (linking to the live repository code route).
  Loading skeleton, 404 and retryable error states.
- **Actions** — run list with paging/refresh/status filters and honest
  empty/error states; run detail with dependency/job/step metadata, lazy job
  logs with ANSI rendering and polling while a run is active. Read-only in
  live mode (rerun/cancel/dispatch remain demo-only).
- **Agents** — `/agents` is a dedicated setup + activity + usage page with
  three tabs. **Set up agent** offers DeepSeek Harness, OpenCode, Claude Code,
  Codex and a Generic shell agent; loads the user’s real repositories from
  `/api/repos` (loading/error/retry, honest empty state, first repository
  selected by default); creates a narrowly scoped Forgejo token through
  `POST /api/settings/tokens` with `AGENT_TOKEN_SCOPES` and shows the one-time
  value only in component memory (copy box, warning, link to
  `/settings/tokens`, “create another token”; wiped when leaving the setup tab
  and on unmount); has an **Install the CLI** step with the
  `opengit-cli.tgz` GitHub release install command and a copy action (the CLI
  is optional; the playbook includes the raw fallback); and generates a
  reusable `AGENTS.md`/`CLAUDE.md` playbook from the real login, repository,
  default branch, app origin and `instance.publicGitUrl` with copy and
  Blob-download actions. The playbook is CLI-first: it documents
  `OPENGIT_URL`, `OPENGIT_GIT_URL`, `OPENGIT_USER`, `OPENGIT_TOKEN`,
  `OPENGIT_REPO` and `OPENGIT_AGENT` plus the `opengit clone` / `task start` /
  `status` / `commit` / `pr create` / `task done` flow (agent mode adds the
  `OpenGit-Agent` trailer; `OPENGIT_AGENT` marks usage as agent mode and
  `OPENGIT_NO_USAGE=1` opts humans out), then keeps the complete raw git +
  curl + Forgejo AGit fallback. It never contains the token — only the
  `<your agent token>` placeholder. **Activity** lists only the user’s own
  tasks, polls every 10 s while the tab is open and the document is visible,
  and shows status/agent/repo/updated time, title, summary, branch, a safe
  app-relative PR link, a chronological event timeline (recent three with an
  expand control), and — when usage records reference the task — a compact
  “CLI commands” trace (recent three with expand; command, time, actor and
  exit status). Dismiss uses an optimistic `DELETE` with confirmation and
  restores the card plus a danger toast on failure. **Usage** lists only the
  user’s own CLI usage from `GET /api/agents/commands?limit=200`, filters
  All / Agents / Humans client-side, and shows command, redacted args, actor
  badge, agent name or login, repo, short task id, exit status and duration
  with relative time, count summary, Refresh, loading skeleton, error/retry and
  empty states; it polls every 10 s while the tab is open and the document is
  visible. Loading skeletons, retryable errors, refresh and empty states; no
  fake tasks, usage or fixture fallbacks.
- **Live indicator** — "Live" chips in the header, dashboard eyebrow and
  footer. There are no fixture fallbacks in live mode: if the API is down the
  surface says so instead of showing demo numbers.
- **Live routes** — dashboard, pulls, Actions, issues, notifications, code explorer,
  settings, repository webhooks, admin, user profiles, command-palette search
  and the Agents workspace are wired against the BFF. Remaining sections (e.g.
  other settings groups) show honest unavailable states rather than demo data.

## Live pull requests (phase 1)

The existing prototype PR screens are reused unchanged in layout/interaction,
with a live adapter and persistence bridge:

- `src/live/pr-adapter.ts` maps `@opengit/shared` transport DTOs
  (`PullRequestSummary/Detail`, `RepoSummary`, `PullActor`, commits, diff hunks,
  checks, timeline, reviews) onto the prototype view models (`Repo`,
  `PullRequest`, `TimelineItem`, `DiffFile`, `CheckRun`, …). It is pure and
  unit-tested.
- `src/live/pulls-api.ts` is the typed endpoint client built on the shared
  same-origin `apiRequest`.
- `src/live/LivePullWorkspace.tsx` provides an `AppContext` backed by BFF data
  (repositories, PR list/detail store, route/navigate, toasts) and the
  `pullActions` bridge:
  - **persisted**: submit review (approve / request changes / comment),
    merge (merge / squash / rebase, optional branch delete), close (with
    optional comment) and reopen, conversation comments;
  - after every mutation the detail is re-fetched from the BFF and the cached
    PR replaced with server truth; failures surface as danger toasts.
- **Inline review threads are live.** Detail `threads` map to the prototype
  thread cards (stable server ids, comments, side/line/startLine/hunk/file-level,
  resolved state/resolver/time). The inline composer creates draft threads;
  submitting a review sends them as `comments` on the create-review request and
  the refreshed detail shows the persisted threads. Replies go through the
  replies endpoint and resolve/unresolve through the resolve endpoint; both are
  optimistic with error toasts and a server refresh. Drafts survive unrelated
  refreshes and are labelled "Draft" (they publish with the review). Thread
  comment edit/delete are live for the current user's persisted comments; the
  UI notes that Forgejo models edits as delete + create upstream (the thread
  anchor and replies are preserved).
- **Capabilities keep unbacked controls honest.** Live mode hides prototype
  controls without an endpoint instead of pretending to persist: PR creation,
  reviewer/assignee/label/milestone/linked-issue editing, "ready for review",
  check re-runs, reactions and the `forge pr merge` CLI hint. Real conversation
  comments, inline threads, replies, resolves, edits and deletes are saved.
- Real Forgejo actors (author, reviewers, timeline authors, session user) are
  registered in the existing user directory, so prototype `Avatar`/`UserLink`
  render real names and avatar URLs (with generated fallbacks).
- Loading: list/detail skeletons while the BFF responds; errors are retryable
  route states; empty PR list / no-checks / no-files states come from the
  existing prototype components. PR list state tabs, search, author/label
  filters, sorting and the j/k + Enter + `/` keyboard model are unchanged.

## Source map

```
src/live/
  config.ts        VITE_LIVE_API flag + live-served route matchers
  api.ts           typed same-origin client, ApiError, CSRF, apiRequest
  pulls-api.ts     GET repos/pulls/detail + review/merge/comment/state and
                  thread reply/resolve/comment-edit/delete mutations
  pr-adapter.ts    @opengit/shared DTOs → prototype view models (pure)
  thread-adapter.ts inline review threads → prototype threads; drafts → review comments
  users-api.ts     GET /api/users/:login client + defensive profile normalisation
  LiveUserProfile.tsx live `/users/:login` profile screen
  agents/          live `/agents` workspace: agent catalog, CLI-first prompt
                   builder + task/CLI-usage normalisation (`agents-format.ts`),
                   typed `GET/DELETE /api/agents/tasks` and
                   `GET /api/agents/commands` client (`agents-api.ts`),
                   workspace component and scoped `.lag-*` styles
  command/         live command palette, global search + repo file search,
                  notifications inbox, keyboard/format helpers
  names.ts         initials/hue helpers
  useLiveQuery.ts  minimal fetch/abort/retry state primitive
  theme.ts         shared theme storage + Shift+D (matches demo)
  session.tsx      LiveSessionProvider / useLiveSession (boot + sign-out + 401)
  identity.tsx     Forgejo avatar/initials, brand mark, version label
  LoginView.tsx    sign-in handoff screen
  LiveHeader.tsx   real user/admin/sign-out header (+ repo breadcrumb)
  LiveShell.tsx    shell, routing, internal-link handling, footer
  LiveDashboard.tsx live dashboard, skeleton/error/empty states
  LivePullWorkspace.tsx live AppContext + pull-request data/actions
  actions/        live Actions read surface (run list, run detail, job logs,
                  ANSI/format helpers) with injectable in-app navigation
  LiveRoot.tsx     live root: boot states → login → shell
src/styles/live.css  live-only styles; reuses global tokens
```

`src/App.tsx` only gains the flag branch (`LiveRoot` is `React.lazy`); the demo
`App` body was renamed to `DemoApp`. Prototype additions are additive and
demo-defaulted: optional `getRepo`/`capabilities`/`pullActions` on
`AppContext`, optional `commentCount`/`mergeBlockers`/`User.avatarUrl` fields,
and capability checks that default to enabled.

## Tests

`apps/web/test/*.test.ts` run with Node 24's native test runner (no added
dependencies):

```bash
npm test -w @opengit/web
```

Coverage: logout fallback chain, session-expiry event discipline (401 probe
silent, API 401 emits once), `fetchRepos` envelope unwrapping, PR list/detail
URLs and encoded owner/repo, review/merge/comment/PATCH method + body + CSRF
header, review comments and thread reply/resolve/edit/delete wire shapes,
repo file-search URL/encoding/normalisation, user-profile URL/normalisation,
live-served route matching (dashboard, PRs, issues, Actions, users, Agents),
palette result grouping (people/files), the Agents catalog and prompt content
(per-agent `AGENTS.md`/`CLAUDE.md` file and run hints, env block including
`OPENGIT_REPO`/`OPENGIT_AGENT`/`OPENGIT_NO_USAGE`, CLI install command and
CLI workflow commands, credential-helper clone, task POST/PATCH curl, AGit
refspec, token placeholder and URL/value rejection/escaping), token-name
uniqueness, task normalisation (ids/repos/statuses/events/hrefs, ordering and
limits), CLI usage normalisation (ids/actors/commands/args/repos/tasks/exit
codes/durations, sorting/dedupe/cap), actor/exit/duration presentation
helpers, `GET /api/agents/tasks` and `DELETE /api/agents/tasks/:id`
URL/method/CSRF/normalisation/error paths, `GET /api/agents/commands`
URL/query/normalisation/error paths, and the DTO→prototype adapters (timeline
order, comment counts, merge blockers,
diff/commit/check and inline-thread mapping, user-directory registration).

## Remaining parity work

Live: session, dashboard, command palette (global + repo files + people),
user profiles, PR list/detail, review, merge, close/reopen, conversation
comments, inline review threads (draft+review submission, replies, resolve,
edit/delete), issues and the Actions run list/run detail/job logs (read-only:
no dispatch, re-run or cancel yet). Still demo-only: repository code explorer,
settings and instance admin. Next steps: wire the code explorer route so file
results open the real viewer, PR creation, reviewer/metadata editing, Actions
mutations, Forgejo web-URL routing for commit links, SSE for logs/notifications,
and eventually replacing `useLiveQuery` with TanStack Query plus an
OpenAPI-generated client (see `docs/OPENGIT_PRODUCTION_SPEC.md` §5.9).
