# @opengit/api — OpenGit BFF

Fastify 5 + TypeScript BFF for OpenGit. It is the only server-side component
that talks to Forgejo: it owns OIDC login, server-side sessions, the Forgejo
API adapter and the aggregated read API consumed by the SPA in `apps/web`.

```
Browser ──HTTPS + session cookie──▶ BFF (/api, /auth) ──X-WEBAUTH-USER──▶ Forgejo (private API)
                                       │
                                       └── serves apps/web/dist (SPA)
```

## Responsibilities

- **Auth bridge** — OIDC authorization-code + PKCE login against Forgejo,
  `id_token`-only identity verification, opaque server-side sessions, CSRF,
  logout.
- **Forgejo gateway** — typed `fetch` adapter that always authenticates with
  the reverse-proxy identity header (`X-WEBAUTH-USER`) derived from the
  server-side session.
- **Aggregation / normalisation** — dashboard, repo overview, tree, file and
  notification inbox mapped to the stable contracts in `@opengit/shared`
  (plus a few BFF-local DTOs listed under "Integration gaps").
- **SPA hosting** — serves `apps/web/dist` with an `index.html` fallback when a
  build is present.

Explicit non-goals: Git transport, CI execution, a second forge, issue/PR
storage. Forgejo remains the source of truth for permissions.

## Security model (read this before changing auth code)

- **No OAuth tokens in the browser.** The only browser credential is an opaque,
  high-entropy session cookie (`HttpOnly`, `SameSite=Lax`, `Secure` and
  `__Host-` prefixed when `COOKIE_SECURE=true`).
- **The OAuth access token and refresh token are never read, stored, logged or
  forwarded.** `/auth/callback` reads only `id_token`, verifies it, then
  discards it. `exchangeCodeForIdToken()` returns `{ idToken }` and nothing
  else; do not add fields to that result.
- **All Forgejo calls use `X-WEBAUTH-USER` from the server-side session.** The
  Forgejo client builds outbound headers from an allowlist (`Accept`,
  `User-Agent`, identity header) and never forwards inbound headers or cookies.
  It refuses redirects and fails closed on header-injection-shaped logins.
- **The id_token is verified for signature, issuer, audience, expiry and
  nonce.** Forgejo signs tokens with its configured OAuth2
  `JWT_SIGNING_ALGORITHM` (RS256 by default), so the normal verification path
  loads JWKS from the internal API origin; an HS256 client-secret path exists
  only for providers configured with HS256 and never downgrades an asymmetric
  token. Missing `id_token` or `preferred_username` fails closed.
- **CSRF + Origin checks** on mutating requests. The token is returned by
  `GET /api/session` as `csrfToken` and must be sent as `X-CSRF-Token`.
  (Logout is deliberately CSRF-exempt because it only destroys the caller's
  own session; it is still Origin-checked.)
- **Coding agents authenticate with a Forgejo personal access token, never a
  browser session.** `/api/agent/tasks` reads `Authorization: Bearer <pat>`
  (session cookies are ignored) and verifies the token live against Forgejo
  `GET /api/v1/user` with `Authorization: token <pat>` on each cache miss. The
  token must carry `read:user` for that check (`AGENT_TOKEN_SCOPES`, requested
  by the Agents setup page, includes it). Positive results are cached for ~60 s
  keyed only by the SHA-256 hash of the token; negatives are not cached;
  malformed tokens make no upstream call; every failure fails closed as
  `401 agent_unauthorized`. The raw token is never stored, logged, cached,
  echoed in a response/error, or forwarded to any other Forgejo call.
  `/api/agent/tasks`, `/api/agent/tasks/<safe-segment>` and the exact
  `/api/agent/commands` path — and only those paths — are exempt from the
  session + CSRF preHandler because agents have no session or CSRF token; the
  routes enforce Bearer auth themselves and the Origin / Sec-Fetch-Site checks
  still run (see `src/lib/agent-paths.ts`). `/api/agent/whoami` is a safe GET
  and is not exempt. Browser routes under `/api/agents/*` remain session +
  CSRF protected. The global rate limiter keys all `/api/agent/*` bearer
  routes by transport IP (never by a cookie login); other agent mutations share
  the default 60/min mutation cap, while `POST /api/agent/commands` has its own
  IP-keyed cap (default 240/min, `RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE`).
- **Untrusted repository content is never active content on the app origin.**
  `GET …/raw` is download-only: it always sends
  `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
  `X-Download-Options: noopen`, `Cross-Origin-Resource-Policy: same-origin` and a
  `Content-Security-Policy: sandbox; default-src 'none'` sandbox. Only inert MIME
  types (`text/plain` and raster images) keep their type; everything else —
  including HTML, SVG, XML and JavaScript — is coerced to
  `application/octet-stream`, so a repository file cannot execute script with
  the session cookie. The SPA renders file text through the JSON `/file`
  endpoint, never by loading `/raw` into a document.
- **Response hardening**: CSP, HSTS (secure deployments), `X-Frame-Options:
  DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `no-store` on
  API/auth responses.
- The reverse proxy in front of the BFF **must strip browser-supplied
  `X-WEBAUTH-*` headers**, and Forgejo must trust only the BFF address (see
  `deploy/Caddyfile` and `deploy/compose.yaml`).

## HTTP API

All routes are same-origin; errors use
`{ error: { code, message, fieldErrors?, upstreamStatus? } }`
(`ApiErrorBody` in `@opengit/shared`).

| Method | Route | Auth | Response contract |
| --- | --- | --- | --- |
| GET | `/api/health` | public | `HealthResponse` — liveness; returns the **last cached** upstream snapshot and never awaits a probe (safe for a 5 s Docker healthcheck) |
| GET | `/api/ready` | public | `ReadyResponse` — BFF + `SessionStore.checkHealth()`; `503` only if the configured session store is unhealthy; independent of Forgejo |
| GET | `/api/health/upstream` | optional | `UpstreamStatusResponse` — Forgejo availability for anyone; exact `forgejoVersion` only for a signed-in session. Always `200` |
| GET | `/api/session` | optional | `SessionResponse` — always `200`; includes `user`, `csrfToken`, `instance` when signed in |
| GET | `/api/config` | public | `ConfigResponse` — clone URLs, public git/SSH settings, feature flags |
| GET | `/auth/login?returnTo=` | public | `302` to Forgejo authorize; sets signed, short-lived OIDC flow cookie |
| GET | `/auth/callback` | public | `302` to the validated `returnTo`, or `/?auth_error=<code>` |
| POST | `/auth/logout` | session + CSRF | `204`; alias `POST /api/auth/logout`. There is deliberately no state-changing GET logout. |
| GET | `/api/dashboard` | session | `DashboardResponse` — real totals + recent activity, cached 20 s per user; `activeRuns` is scoped to the 5 most recently updated repos (≤20 runs each) |
| GET | `/api/notifications` | session | `NotificationsResponse` — inbox + unread count |
| GET | `/api/repos` | session | `RepoListResponse` — repositories visible to the signed-in user, mapped to `RepoSummary` |
| GET | `/api/repos/owners` | session | `RepoOwnersResponse` — personal owner first + deduped, alphabetized organizations |
| POST | `/api/repos` | session + CSRF | `CreateRepositoryRequest` → `201 RepoSummary`; organization owners must be in the caller's orgs; duplicate → `409 repo_exists` |
| GET | `/api/repos/:owner/:repo/settings` | session | `RepoGeneralSettingsResponse` — general settings + branches; non-admins still read with `canAdmin: false` |
| PATCH | `/api/repos/:owner/:repo/settings` | session + CSRF | `UpdateRepoGeneralSettingsRequest` → `RepoGeneralSettingsResponse`; admin required; default branch validated before the PATCH |
| DELETE | `/api/repos/:owner/:repo` | session + CSRF | `DeleteRepositoryRequest` → `DeleteRepositoryResponse`; exact `owner/name` confirmation + admin required |
| GET | `/api/repos/:owner/:repo/commits?ref=&page=&limit=` | session | `RepoCommitListResponse` — default-branch ref, page 1..1000, limit 1..50; stats/verification mapped |
| GET | `/api/repos/:owner/:repo/commits/:sha` | session | `RepoCommitDetailResponse` — commit, parsed diff (2 MiB cap), normalized changed files |
| GET | `/api/repos/:owner/:repo/compare?base=&head=` | session | `RepoCompareResponse` — commits ≤100, files ≤500, existing PR and open-PR blockers |
| POST | `/api/repos/:owner/:repo/pulls` | session + CSRF | `CreatePullRequestRequest` → `201 PullRequestDetail` |
| GET | `/api/repos/:owner/:repo/pulls?state=open\|closed\|all` | session | `PullRequestListResponse` — summaries plus open/closed/merged counts |
| GET | `/api/repos/:owner/:repo/pulls/:number` | session | `PullRequestDetail` — PR, reviews, comments, commits, parsed diff, checks, timeline, inline threads, merge decision |
| POST | `/api/repos/:owner/:repo/pulls/:number/reviews` | session + CSRF | `CreatePullReviewRequest` → updated `PullRequestDetail` |
| POST | `/api/repos/:owner/:repo/pulls/:number/merge` | session + CSRF | `MergePullRequestRequest` → `MergePullRequestResponse` |
| POST | `/api/repos/:owner/:repo/pulls/:number/comments` | session + CSRF | `CreatePullCommentRequest` → `PullCommentResponse` |
| POST | `/api/repos/:owner/:repo/pulls/:number/threads/:threadId/resolve` | session + CSRF | `ResolvePullThreadRequest` → `ResolvePullThreadResponse` |
| POST | `/api/repos/:owner/:repo/pulls/:number/threads/:threadId/replies` | session + CSRF | `PullThreadReplyRequest` → updated `PullRequestDetail` |
| PATCH | `/api/repos/:owner/:repo/pulls/:number/threads/:threadId/comments/:commentId` | session + CSRF | `EditPullThreadCommentRequest` → updated `PullRequestDetail` |
| DELETE | `/api/repos/:owner/:repo/pulls/:number/threads/:threadId/comments/:commentId` | session + CSRF | `DeletePullThreadCommentResponse` |
| PATCH | `/api/repos/:owner/:repo/pulls/:number` | session + CSRF | `{ state: "open"\|"closed" }` → updated `PullRequestDetail` |
| GET | `/api/repos/:owner/:repo/issues?state=&page=&limit=&q=&labels=` | session | `IssueListResponse` — issue summaries plus open/closed counts |
| GET | `/api/repos/:owner/:repo/issues/:number` | session | `IssueDetail` — issue plus comment timeline |
| POST | `/api/repos/:owner/:repo/issues` | session + CSRF | `CreateIssueRequest` → created `IssueDetail` |
| POST | `/api/repos/:owner/:repo/issues/:number/comments` | session + CSRF | `CreateIssueCommentRequest` → `IssueComment` |
| PATCH | `/api/repos/:owner/:repo/issues/:number` | session + CSRF | `{ state: "open"\|"closed" }` → updated `IssueDetail` |
| PATCH | `/api/notifications/threads/:id` | session + CSRF | `{ unread: boolean }` → `204`; updates Forgejo read state |
| POST | `/api/notifications/read-all` | session + CSRF | `204`; marks every Forgejo notification read |
| GET | `/api/agents/tasks?limit=` | session | `AgentTaskListResponse` — tasks for the session's own login, newest `updatedAt` first; `limit` clamped 1..100 (default 50); `no-store` |
| DELETE | `/api/agents/tasks/:id` | session + CSRF | `204` — removes an own agent task; invalid id → `400 invalid_task_id`; missing/not owned → `404 task_not_found` |
| GET | `/api/agent/tasks?limit=` | agent Bearer token | `AgentTaskListResponse` — tasks for the token's verified login; same limit clamp |
| POST | `/api/agent/tasks` | agent Bearer token | `CreateAgentTaskRequest` → `201 AgentTask`; strict body; no/invalid token → `401 agent_unauthorized`; inaccessible repo → `404 repo_not_found` |
| PATCH | `/api/agent/tasks/:id` | agent Bearer token | `UpdateAgentTaskRequest` → updated `AgentTask`; own task only (otherwise `404 task_not_found`); events capped at 50 |
| GET | `/api/agent/tasks/:id` | agent Bearer token | `AgentTask` — own task only (otherwise `404 task_not_found`); invalid id → `400 invalid_task_id`; enables CLI `task show` |
| GET | `/api/agent/whoami` | agent Bearer token | `AgentWhoAmIResponse` — `{ login }` for the verified PAT; session-only → `401 agent_unauthorized`; `no-store` |
| POST | `/api/agent/commands` | agent Bearer token | `CreateCliCommandRequest` → `201 CliCommandRecord`; strict body; actor derived from `agent` presence; own `taskId` only (otherwise `404 task_not_found`); no repo check; `no-store` |
| GET | `/api/agents/commands?limit=&taskId=&actor=` | session | `CliCommandListResponse` — session login's commands newest first; `limit` clamped 1..200 (default 100); `actor` filter `agent`\|`human`; invalid query → `400 validation_failed`; `no-store` |
| GET | `/api/search?q=&limit=` | session | `SearchResponse` — repositories, pull requests, issues and people (file search deferred until an index exists) |
| GET | `/api/settings/profile` | session | `UserSettings` — merges Forgejo `/user` + `/user/settings`; Forgejo has no company/profile field in this contract |
| PATCH | `/api/settings/profile` | session + CSRF | `UpdateUserSettingsRequest` → `UserSettings`; bounded fields, http(s)-only website, omitted fields untouched |
| GET | `/api/settings/tokens` | session | `PersonalAccessToken[]` — token values are never returned; `lastUsedAt` is always `null` (not exposed upstream) |
| POST | `/api/settings/tokens` | session + CSRF | `CreatePersonalAccessTokenRequest` → `CreatePersonalAccessTokenResponse`; the raw token is returned exactly once and never logged/cached |
| DELETE | `/api/settings/tokens/:id` | session + CSRF | `204` — revokes by numeric token id |
| GET | `/api/repos/:owner/:repo/webhooks` | session | `RepositoryWebhook[]` — the secret is never returned; `secretSet` is best-effort because Forgejo hides it |
| POST | `/api/repos/:owner/:repo/webhooks` | session + CSRF | `CreateRepositoryWebhookRequest` → created `RepositoryWebhook`; URL/SSRF policy validated before Forgejo |
| PATCH | `/api/repos/:owner/:repo/webhooks/:id` | session + CSRF | `UpdateRepositoryWebhookRequest` → updated; omitted fields are preserved; in-place secret rotation is rejected (`422`) because Forgejo cannot do it |
| DELETE | `/api/repos/:owner/:repo/webhooks/:id` | session + CSRF | `204` — deletes by numeric webhook id |
| GET | `/api/admin/overview` | session + verified admin | `AdminOverview` — upstream totals plus bounded runner/job counts |
| GET | `/api/admin/users?query=&page=&limit=` | session + verified admin | `AdminUserListResponse` — emails are always empty |
| GET | `/api/admin/runners` | session + verified admin | `AdminRunnerListResponse` — first page of the admin runner fleet |

| GET | `/api/repos/:owner/:repo/actions/runs` | session | `WorkflowRunListResponse` — runs, total, status filters |
| GET | `/api/repos/:owner/:repo/actions/runs/:runId` | session | `WorkflowRunDetail` — run, jobs and steps |
| GET | `/api/repos/:owner/:repo/actions/runs/:runId/jobs/:jobId/logs` | session | `WorkflowLogResponse` — normalized/truncated job or step log text |
| GET | `/api/repos/:owner/:repo/search/files?q=&limit=&ref=` | session | `SearchResponse` — bounded repository path search (`kind: "file"`) |
| GET | `/api/repos/:owner/:repo/overview` | session | `RepoOverviewResponse` — repo, branches, tags, latest commit |
| GET | `/api/users/:login` | session | `OpenGitUserProfile` — public profile + public repositories |
| GET | `/api/repos/:owner/:repo/tree?ref=&path=` | session | `TreeResponse` |
| GET | `/api/repos/:owner/:repo/file?ref=&path=` | session | `FileResponse` (content capped at 512 KiB, binary/truncated flags) |
| GET | `/api/repos/:owner/:repo/raw?ref=&path=` | session | raw bytes **download** (4 MiB cap): always `attachment`, `nosniff`, sandbox CSP, `private` cache; non-inert MIME coerced to `application/octet-stream` |

`/api/health` is liveness: it returns `200` while the process is serving and
reports the **last cached** upstream snapshot immediately — it never awaits a
Forgejo probe, so a Docker/Caddy healthcheck with a short timeout cannot be
blocked by a hung upstream (a refresh runs in the background for the next call
and the SPA banner). `/api/ready` is for load-balancer decisions and covers only
the BFF process and the configured session store (`SessionStore.checkHealth()`;
the in-memory dev store always reports `ok`). It returns `503` only if the store
reports itself unhealthy, and is deliberately independent of Forgejo — an
upstream outage must not take the SPA's server out of rotation, because cached
and read-only data plus the upstream banner must keep working (spec 7.4).
Forgejo reachability is the only thing `GET /api/health/upstream` reports
(always `200`; `degraded` means the API answered with an error, `unavailable`
means it could not be reached within the timeout); it is the route that actually
probes and caches the version.

### Pull request review / merge API (phase 1)

Contracts live in `packages/shared/src/pulls.ts`; the BFF owns all Forgejo
mapping. Behaviour worth knowing:

- **List** (`?state=open|closed|all`, default `open`): summaries are mapped
  from Forgejo `GET /pulls`; the response also carries open/closed/merged
  counts. Counts come from `X-Total-Count` for open/closed and from a bounded
  scan of closed PRs for merged (Forgejo has no `state=merged` filter), cached
  per repo for 20 s. If a repo has more than 500 closed PRs the merged count is
  a lower bound.
- **Detail** combines `GET /pulls/{n}`, `/reviews`, `/issues/{n}/comments`,
  `/pulls/{n}/commits`, `/pulls/{n}.diff` and
  `/commits/{headSha}/status`. The unified diff is parsed server-side by
  `src/lib/diff.ts` into `PullDiffFile[]` (files, hunks, line numbers,
  add/del/context, rename/delete/binary); the raw diff is **never** returned or
  rendered as HTML — detail responses are JSON only. Diff text is capped at
  2 MiB and parsed as a prefix beyond that. Reviews/comments/commits degrade to
  empty lists if a subresource fails; checks degrade to `[]` when the status API
  is unavailable. Merge blockers are derived server-side (`already_merged`,
  `not_open`, `draft`, `not_mergeable`, `changes_requested`, `checks_failed`)
  and `canMerge` is true only when there are none.
- **Reviews** are validated (event enum, body ≤ 20 000 chars, body required for
  `COMMENT`/`REQUEST_CHANGES`) and posted to `POST /pulls/{n}/reviews`; optional
  inline `comments` (`path`, `body`, `side`, `line`, `startLine`) are mapped to
  Forgejo `new_position`/`old_position` (+`extra_lines_count` for ranges). The
  response is the refreshed detail; clients that send no comments are
  unaffected.
- **Merge** maps `strategy` → Forgejo `MergePullRequestOption.Do`
  (`merge`/`squash`/`rebase`), plus `delete_branch_after_merge`,
  `MergeTitleField`, `MergeMessageField` and `head_commit_id`. Forgejo 405/409
  merge failures are surfaced as **409 `merge_blocked`** with the upstream
  reason; 400/422 stay validation errors. On success the merged PR is read back
  to report the merge commit when available.
- **Comments** use Forgejo issue comments (`POST /issues/{n}/comments`);
  **close/reopen** uses `PATCH /pulls/{n}` with `{state}` and returns the
  refreshed detail.
- All mutations require the session and `X-CSRF-Token` (global CSRF hook), run
  as the user's reverse-proxy identity and never involve OAuth tokens or raw
  upstream error payloads.

### Inline review threads and resolve overlay (phase 3 backend A)

Contracts live in `packages/shared/src/threads.ts`; `PullRequestDetail.threads`
is always present (empty array when a PR has no inline comments).

- **Hydration**: detail fetches `GET /pulls/{n}/reviews` and then
  `GET /pulls/{n}/reviews/{reviewId}/comments` per review (bounded: 50 reviews,
  100 comments per review, 500 comments total). Each comment maps to
  `PullReviewComment` (`side` from the explicit `side` field or from new-side
  fields `line`/`new_position`/`position` vs old-side fields
  `original_line`/`old_position`/`original_position`; line numbers; `diffHunk`;
  file-level when path/line is absent).
- **Grouping and ids**: comments are grouped into `PullReviewThread`s by
  `path + side + line` (Forgejo exposes no thread parent id — spec Gap H).
  The thread id is `th_` + a base64url SHA-256 of the grouping key, so it is a
  stable, opaque, URL-safe value that survives re-fetches; it is never a
  comment id. Replies on the same anchor share the thread and are ordered
  chronologically. Known limitation: two independent conversations started on
  the exact same path/side/line collapse into one thread.
- **Resolve overlay**: Forgejo 17 has no resolve API, so the BFF owns
  `resolved`/`resolvedBy`/`resolvedAt` per repo + pull + thread id
  (`opengit_review_thread_resolution`, auto-created when `DATABASE_URL` is
  set, in-memory fallback otherwise). If a raw Forgejo comment carries
  `resolver`, it is treated as resolved when the overlay is absent; the overlay
  always wins (so a thread can be re-opened). `POST .../threads/{id}/resolve`
  validates that the thread exists in the current detail, writes the overlay
  and returns the current state; no Forgejo write happens on v17.
- **Replies**: `POST .../threads/{id}/replies` validates the thread and that the
  requested `path`/`side`/`line` match it, then creates a Forgejo review with
  `event:'COMMENT'` and exactly one comment anchored at the thread's
  path/side/line (using the reply body as the review body too). The refreshed
  detail is returned, so the reply appears in the same thread. Forgejo
  validation refusals surface as `validation_failed` with the upstream message.

### Inline review comment edit/delete (phase 3 backend B)

Forgejo 17 has a review-comment DELETE API but **no edit API**, so the BFF
implements the two operations differently:

- **DELETE** `…/threads/{threadId}/comments/{commentId}` verifies the comment is
  present in the hydrated detail for that exact thread, checks ownership
  (comment author, site admin, or repository push/admin collaborator), then
  calls Forgejo `DELETE /pulls/{n}/reviews/{reviewId}/comments/{commentId}` and
  returns `{threadId, commentId, deleted: true}`. Thread ids and hydration stay
  stable.
- **PATCH** `…/threads/{threadId}/comments/{commentId}` with
  `EditPullThreadCommentRequest` verifies ownership similarly, then deletes the
  old review comment and creates a one-comment `COMMENT` review at the same
  `path`/`side`/`line` (same technique as thread replies), returning the
  refreshed detail. **Caveat:** the edited comment is a new upstream comment
  with a new id/review id and the original text/history is lost upstream — this
  is a BFF-side approximation of editing, documented for the UI.
- Missing thread → `404 thread_not_found`; comment not in that thread →
  `404 comment_not_found`; non-author without repository write access →
  `403 forbidden`; Forgejo 404/403/422 map through the shared error contract.
  All mutations are session + CSRF protected and never forward browser
  credentials or OAuth tokens.

### Repository file search (bounded path index)

`GET /api/repos/:owner/:repo/search/files?q=&limit=&ref=` — Forgejo exposes no
file/code search API (spec Gap E), so the BFF performs a **bounded recursive
tree scan** at the resolved ref (default branch when `ref` is absent):

- `q` is 2–200 chars, matched case-insensitively against the basename and full
  path; `limit` is 1–50 (default 10). No content search and no synthetic
  results — only real tree entries of type file/blob.
- Scan bounds: 10,000 entries / 5,000 matches. Results are ranked basename
  exact/prefix/contains above mid-path matches, then shorter paths; `truncated`
  is true when the scan or result set was cut, or upstream reported a
  truncated tree.
- Each result is a shared `SearchResult` with `kind: 'file'`, basename title,
  directory subtitle and app-relative href
  `/repos/{owner}/{repo}/blob/{ref}/{path}` (path segments percent-encoded).
  Upstream failures map through the normal error contract (404 for a missing
  repo/ref, 502 for upstream errors).

### Repository management, commits, compare and open PR

Contracts live in `packages/shared/src/repos.ts`. All nine endpoints require a
session; the four mutations also use the normal CSRF + same-origin hooks.
Upstream calls authenticate only with the session's reverse-proxy identity
header (never inbound Authorization/cookies). Every response is `no-store`.

- **Owners** (`GET /api/repos/owners`): personal owner first (session login and
  avatar), then organizations from `GET /user/orgs` (`username` → login),
  deduped case-insensitively in upstream order and sorted alphabetically.
  Locally invalid logins are skipped.
- **Create** (`POST /api/repos`): strict body; name 1–100 chars matching
  `[A-Za-z0-9][A-Za-z0-9._-]*`; description trimmed, max 255 (blank omitted);
  `private` defaults true; `autoInit` defaults true; `defaultBranch` is a safe
  Git branch (max 200, default `main`) and is validated even for empty
  repositories. Personal owners use `POST /user/repos`; an organization must
  appear in the caller's `GET /user/orgs` (otherwise
  `403 owner_not_allowed`) and uses `POST /orgs/{org}/repos`.
  `auto_init: true` also sends `readme: "Default"`; `default_branch` is always
  sent, and the returned `RepoSummary` reflects the actual upstream default
  branch (Forgejo ignores `default_branch` when creating an empty repository).
  Duplicate → `409 repo_exists`; a Forgejo `422` whose message mentions `Name`
  → `422 validation_failed` with `fieldErrors.name`; other 400/422 →
  `422 validation_failed` with a bounded safe upstream message; `403` →
  `403 forbidden`.
- **Settings** (`GET/PATCH /api/repos/:owner/:repo/settings`): GET concurrently
  reads the repository and `GET /branches?limit=50`, mapping valid branches to
  `RepoBranchSummary` (malformed rows are skipped; a branch failure degrades to
  `[]`). `canAdmin` reflects `permissions.admin === true`; non-admins still
  read settings. PATCH requires admin (`403 forbidden`), is strict, accepts
  `description`/`website` (`null` or blank clears), `private`, `defaultBranch`,
  `archived`, `hasIssues`, `hasPullRequests` and at least one field. Websites
  must be absolute http(s) URLs without userinfo. Because Forgejo silently
  ignores an unknown `default_branch` and still returns 200, the BFF verifies
  the branch exists in the current branch list first (`400 validation_failed`
  with `fieldErrors.defaultBranch`). The PATCH response is the updated
  repository (re-read only if the response body is empty) and branches are
  re-read for the response.
- **Delete** (`DELETE /api/repos/:owner/:repo`): strict `{ confirm }` must equal
  `owner/name` exactly (otherwise `400 validation_failed` with
  `fieldErrors.confirm`), admin is required, then
  `DELETE /repos/{o}/{r}` (its 204 empty body is handled) and the response is
  `{ deleted: true, fullName }`.
- **Commit history** (`GET .../commits`): optional `ref` is validated and
  defaults to the repository default branch; `page` 1–1000 (default 1) and
  `limit` 1–50 (default 30) are clamped to their bounds (0/non-numeric → 400).
  Upstream `GET /commits` sends `sha`, `stat=true`, `verification=true` and
  reads `x-total-count`; `hasMore = page * limit < total` when the header is
  present, otherwise `items.length === limit`. Each `RepoCommitSummary` has the
  first message line, trimmed body, commit-author name/email, linked author
  login/avatar, commit timestamp, verified flag, parent SHAs, numeric stats and
  an app-relative commit href. A missing/invalid ref maps to
  `404 not_found` ("The selected branch or ref was not found.").
- **Commit detail** (`GET .../commits/:sha`): SHA must be 4–64 hex characters
  (`400 invalid_commit`). The commit and `GET /git/commits/{sha}.diff` are
  fetched concurrently; the diff is parsed server-side by `parseUnifiedDiff`
  and capped at 2 MiB (`truncated`). A diff failure degrades to `files: []`;
  `changedFiles` is the normalized Forgejo file list (`removed` → `deleted`,
  unrecognized → `unknown`). Missing commit → `404 commit_not_found`; an
  upstream invalid-SHA 400/422 → `400 invalid_commit`.
- **Compare** (`GET .../compare`): optional validated `base`/`head`; defaults
  are the repository default branch and the first other branch from
  `GET /branches?limit=50`, else the base. `base === head` returns an empty
  comparison with the same-branch `blockedReason` without compare/PR calls.
  Otherwise the BFF concurrently fetches
  `GET /compare/{base}...{head}` (both refs percent-encoded, so slash branches
  work), `GET /pulls?state=open&base=…&head=…&limit=5` and the repository.
  Commits are capped at 100 and files at 500 (path + normalized status only —
  Forgejo's compare API has no hunks or per-file stats); `totalCommits` keeps
  the upstream `total_commits`. `existingPull` is the first open PR whose
  `base.ref`/`head.ref` match. `canOpenPullRequest` requires commits, an
  unarchived repository, pull requests enabled and no existing PR.
  `blockedReason` is the archived / pull-requests-disabled / no-commits /
  existing-PR / same-branch message, in that precedence. Invalid refs →
  `404 not_found` ("The selected branch or ref was not found.").
- **Open PR** (`POST .../pulls`): strict body
  `{ title (1–256, trimmed), body (≤20 000, default ""), base, head }`. Both
  refs must pass `assertGitRef` and reject `:` `^` `~` `?` `*` `[` `\` and
  `@{`; `base !== head`. Calls Forgejo `POST /pulls` (no `draft` field exists
  in `CreatePullRequestOption`) and returns `201 PullRequestDetail` loaded with
  the shared `loadPullDetail` helper. `409` → `pull_request_exists`; `404` →
  `not_found` (base or head branch missing); `400/422` → `validation_failed`
  with a bounded upstream message; `403` → `forbidden`.

Verified Forgejo 17.0.3 quirks baked into this module: `PATCH /repos` silently
ignores an unknown `default_branch`; the compare API exposes no hunks or
per-file stats; `CreatePullRequestOption` has no draft field; repository
deletion is 204 with an empty body; permissions must be read from
`permissions.admin`; and the BFF never forwards browser credentials to
upstream. Limits: branch lists are capped at 50, compare commits at 100, compare
files at 500, the commit diff at 2 MiB, upstream error text at 300 characters,
and all identifiers/branches are locally validated before URL interpolation.

### Public user profile

`GET /api/users/:login` returns `OpenGitUserProfile`:

- `GET /users/{login}` for identity/bio/company/location/website/followers and
  `GET /users/{login}/repos?limit=50` for the public repository list, mapped
  through the existing `toOpenGitUser`/`toRepoSummary` (config-derived clone
  URLs, cached owner-type probe).
- Only public data: private repositories are filtered out defensively,
  `publicRepos` counts the returned public repositories (cap 50), and the email
  address is only included for the signed-in user's own profile — another
  account's email is always `null`. Session required; invalid login →
  `400 invalid_login`, unknown user → `404 not_found`.

`auth_error` codes redirected to the SPA: `state_mismatch`, `missing_code`,
`provider_error`, `missing_id_token`, `invalid_id_token`, `identity_mismatch`,
`session_failed`, `unexpected_error`.

### Settings, repository webhooks and admin (phase 4)

Contracts live in `packages/shared/src/settings.ts`, `webhooks.ts` and
`admin.ts`. Behaviour worth knowing:

- **Personal access tokens are one-time secrets.** Token create/delete use
  Forgejo's `/users/{login}/tokens` mutations, which accept only Basic or
  reverse-proxy authentication; the deployment prerequisite
  `ENABLE_REVERSE_PROXY_AUTHENTICATION_API=true` is therefore required (the BFF
  never has a password). Forgejo returns the raw token
  only in the create response (`AccessToken.sha1`); the BFF maps it into
  `token` exactly once and never logs, caches or stores it. Only the safe fields
  (id/name/scopes/created) are listed; `token_last_eight` is not exposed and
  `lastUsedAt` is `null` because Forgejo does not track it. Scopes are
  allow-listed against Forgejo's scope vocabulary; omitting `scopes` sends
  `["all"]` because Forgejo rejects an empty scope list. All settings responses
  are `Cache-Control: no-store`.
- **Webhook secrets are write-only.** Responses rebuild an allow-list and drop
  `config`, `metadata` and `authorization_header`, so a secret can never be
  returned or echoed. `secretSet` is best-effort: Forgejo 17 does not expose
  whether a secret is configured, so it is only reliably `true` in the create
  response (where the BFF knows the request included one).
- **Webhook writes require repository admin.** Forgejo guards `/hooks` writes
  with repo-admin permission; the BFF does not pre-check permissions and maps
  upstream `403` through the shared error contract.
- **Webhook URLs get a BFF-side SSRF first layer** (`src/lib/webhook-url.ts`):
  http(s) only, no userinfo/fragments/control characters, bounded length, and
  default-deny for loopback/private/link-local/CGNAT/metadata IPv4 and IPv6
  literals plus single-label/container hostnames and `*.local`/`*.internal`
  names. `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` is the explicit operator opt-in
  (keep `false` in production). **Forgejo performs the actual delivery**, so its
  network egress policy and container isolation are the final control; the BFF
  check is defence in depth. DNS is not resolved synchronously by the BFF.
- **Webhook event names are Forgejo's, not GitHub's.** The allow-list lives in
  `src/forgejo/webhooks.ts` (`WEBHOOK_EVENTS`) and mirrors Forgejo's
  `HookEventType` vocabulary: review/workflow events are granular
  (`pull_request_review_approved`, `workflow_run_success`, `workflow_job_*`,
  `issue_milestone`/`pull_request_milestone`). There is no umbrella
  `workflow_run`, no `milestone` and no commit `status` webhook event, so the
  SPA's event picker must use these ids; unknown names are rejected with `400`
  and the allowed list in the field error.
- **Webhook edits are non-destructive.** Forgejo's edit endpoint resets omitted
  events to `["push"]` and clears omitted branch filters/authorization headers,
  so the BFF reads the current hook and echoes everything the client did not
  change. Forgejo cannot update a webhook secret in place, so a `secret` field
  on PATCH is rejected with `422`/`fieldErrors.secret`; delete and recreate to
  rotate. Delivery history and test-delivery are **not exposed**: Forgejo 17 has
  no reliable API for them and the UI must not imply they exist.
- **Admin routes re-verify authorisation live.** A login-time
  `session.record.isAdmin` flag can outlive a demotion, so every
  `/api/admin/*` request also requires `GET /user` to still report
  `is_admin: true`. Positive checks are cached for 20 s per login; negative
  results are not cached and upstream errors fail closed (502/504, no data).
  Admin responses are `no-store`, and `AdminUserSummary.email` is always empty
  to avoid a bulk PII export. Counts are upstream totals (`users`,
  `repositories` = repo search total, open `issues`/`pullRequests`) plus
  `activeRunners` counted among at most 250 returned runners and `queuedJobs`
  from Forgejo's unpaginated pending/running job list — no number is invented.

### Coding agents (`/agents`)

Contracts live in `packages/shared/src/agents.ts`. Git/PR work is deliberately
outside the BFF: coding agents use plain git and Forgejo AGit
(`refs/for/<base>/<topic>`); the BFF stores and reports task progress only.

- **Auth split.** Browser routes `/api/agents/tasks` (GET list, DELETE own task)
  and `/api/agents/commands` (GET CLI usage list) use the normal session cookie
  + CSRF for mutations. Agent routes `/api/agent/tasks` (`GET`, `POST`,
  `PATCH`), `/api/agent/tasks/:id` (`GET`), `/api/agent/whoami` (`GET`) and
  `/api/agent/commands` (`POST`) require `Authorization: Bearer <Forgejo PAT>`
  and ignore session cookies. Missing/invalid/malformed tokens →
  `401 agent_unauthorized`; a session cookie alone is never accepted on agent
  routes. Agent requests are verified live against Forgejo
  `GET /api/v1/user` — the PAT needs the `read:user` scope — and only the
  returned login is used. Positive verification is cached ~60 s by SHA-256 of
  the token (bounded, never the raw value); negatives are never cached. The
  verifier sends only `Authorization: token <pat>`, `Accept` and
  `User-Agent`, refuses redirects and has no cookies; it never logs the token
  and fails closed on network/HTTP errors.
- **CSRF exemption.** Only `/api/agent/tasks`, `/api/agent/tasks/<safe-segment>`
  and the exact `/api/agent/commands` path are exempt from the session+CSRF
  preHandler (`src/plugins/security.ts`, classification in
  `src/lib/agent-paths.ts`), because coding agents have no browser session or
  CSRF token. Those routes enforce the Bearer token themselves. Origin and
  Sec-Fetch-Site checks still apply, lookalike paths (extra segments, trailing
  slashes, dot/encoded segments) do not inherit the exemption, and
  `/api/agents/*` remains session+CSRF protected.
- **Repository permission check.** `POST` and `PATCH` verify the repo with an
  identity-scoped Forgejo `GET /api/v1/repos/{owner}/{repo}` using
  `X-WEBAUTH-USER` from the verified login — the inbound `Authorization` header
  is never forwarded to identity-scoped calls. Forgejo 403/404 fail closed as
  `404 repo_not_found`; any other upstream failure is `502 upstream_unavailable`.
- **Strict validation.** Bodies are strict Zod schemas: `agent` 1..60,
  `repo` as bounded safe `owner/name`, `title` 1..160, optional safe
  `branch`/topic 1..200, status enum (default `running`), optional positive
  `prNumber` ≤ 9,999,999, optional `summary` ≤ 2000 (trimmed; empty → `null`)
  and optional `message` ≤ 500; unknown fields are rejected. Task ids are
  `agt_` + 24 random hex characters. PATCH requires at least one field, only
  updates the owning login's task, bumps `updatedAt`, appends an event when
  `message`/`status` is supplied (`Status: <status>` when only status is
  given), and keeps the newest 50 events (dropping the oldest). Create starts
  the timeline with `Task started` (or the supplied `message`) and the initial
  status.
- **Storage.** `opengit_agent_task` (`id text primary key, login text not null,
  repo text not null, updated_at timestamptz not null, task jsonb not null`)
  with an index on `(login, updated_at desc)`, auto-created when
  `DATABASE_URL` is set; in-memory fallback otherwise. All SQL is
  parameterized, every read/delete is login-scoped, malformed stored JSON is
  skipped, and the table name/index identifier are validated (the derived
  index name stays within PostgreSQL's 63-character limit). The store keeps
  at most 200 tasks per login, evicting the oldest on save after the upsert.
  The task list returns at most 50 by default and 100 maximum. No token or
  token-derived secret is ever written to this table.
- **Responses** never contain the raw PAT; agent task responses and error
  bodies are `no-store`. The global mutation limiter (default 60/min) applies
  to `POST`/`PATCH`/`DELETE`, with agent requests keyed by transport IP.

### CLI usage (`/api/agent/commands`)

Contracts live in `packages/shared/src/cli.ts`. The `opengit` CLI reports a
small, secret-free usage record per invocation so the Agents page can show
which commands were run by an agent or a human.

- **Routes and auth.** `POST /api/agent/commands` is Bearer-only (session
  cookies are ignored; the mutation passes `{ fresh: true }` so a revoked PAT
  is rejected even after a positive cache hit). `GET /api/agent/whoami` returns
  `{ login }` for the verified PAT, and `GET /api/agent/tasks/:id` returns an
  own task (`404 task_not_found` otherwise) so the CLI can implement
  `task show`. Browser reads use `GET /api/agents/commands` with the normal
  session cookie (a safe GET, so no CSRF token is needed) and see only the
  session login's records. Missing/invalid tokens → `401 agent_unauthorized`;
  a session cookie alone is never accepted on `/api/agent/*`. The PAT is never
  echoed, stored or logged.
- **Actor derivation.** A present `agent` name (1..60 characters, trimmed)
  marks the record `actor: "agent"`; an absent `agent` marks it
  `actor: "human"` and stores `agent: null`. Attribution is self-declared by
  the CLI caller (`OPENGIT_AGENT`): the PAT authenticates only the account
  (`login`), not the claimed agent. `taskId`, when supplied, must belong to
  that login (`404 task_not_found` otherwise); no repository permission call is
  made for command records. Usage is therefore **self-reported**: any token
  holder can POST a well-formed record, so the log is an audit aid, not
  tamper-proof evidence.
- **Validation.** Strict body: `command` 1..80 matching
  `[A-Za-z][A-Za-z0-9 _-]*` (leading/trailing spaces are not accepted);
  optional `args` array of at most 20 strings of 1..200 printable characters
  each (trimmed, `…` allowed, control characters/empty rejected); optional safe
  `repo` (`owner/name`) and `branch`/topic (1..200); optional `exitCode`
  integer -128..255 and `durationMs` integer 0..86,400,000; unknown fields are
  rejected. Ids are `cmd_` + 24 random hex characters.
- **Redaction belongs to the CLI.** The BFF stores and returns the
  already-redacted `args` it receives (each is trimmed for validation; values
  are otherwise not rewritten). The CLI is responsible for replacing
  secret/free-text values with `…` before sending; the BFF never receives the
  raw PAT in a usage record and does not attempt to re-redact argument values.
- **Storage and retention.** `opengit_cli_command` (`id text primary key,
  login text not null, actor text not null, agent text, command text not null,
  task_id text, repo text, branch text, created_at timestamptz not null,
  record jsonb not null`) with an index on `(login, created_at desc)`,
  auto-created when `DATABASE_URL` is set; in-memory fallback otherwise. All
  SQL is parameterized, every read/save is login-scoped, malformed stored JSON
  is skipped, and the table/index identifiers are validated (the derived index
  name stays within PostgreSQL's 63-character limit). On save the store keeps
  at most 1000 commands per login (oldest evicted) and deletes commands older
  than 30 days. List order is `created_at desc, id desc`; `limit` defaults to
  100 and clamps to 1..200; optional `taskId`/`actor` filters are login-scoped.
- **Rate limit.** `POST /api/agent/commands` has its own per-IP fixed window
  (`RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE`, default 240/min) with
  `x-ratelimit-*` headers and `429 rate_limited`, separate from the 60/min
  general mutation limiter. All `/api/agent/*` bearer routes are keyed by
  transport IP even when a session cookie is present.
- **Packaging.** The compiled BFF must not contain runtime imports from
  `@opengit/shared` (a TypeScript-only source package): BFF code imports only
  types from it and keeps local runtime constants. After a build,
  `grep -R "@opengit/shared" apps/api/dist` must be empty.

## Configuration

Validated once at startup with Zod (`src/config.ts`). A misconfigured process
exits before binding a port, naming the variable but never echoing its value.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `FORGEJO_PUBLIC_URL` | yes | — | Public Git/OAuth origin, e.g. `https://git.example.com` |
| `FORGEJO_INTERNAL_URL` | yes | — | Private API origin reachable only by the BFF, e.g. `http://forgejo-api:3000` |
| `OIDC_CLIENT_ID` | yes | — | Forgejo OAuth application client id |
| `OIDC_CLIENT_SECRET` | yes | — | Forgejo OAuth application client secret |
| `OIDC_REDIRECT_URI` | yes | — | Must exactly match the registered redirect URI: `https://APP_HOST/auth/callback` in production, `http://127.0.0.1:5173/auth/callback` in local Vite dev |
| `SESSION_SECRET` | yes | — | ≥ 32 chars, signs the OIDC flow cookie and derives CSRF tokens (`openssl rand -base64 48`) |
| `PUBLIC_GIT_URL` | yes | — | Clone URL base for the UI, e.g. `https://git.example.com` |
| `PUBLIC_SSH_PORT` | no | `22` | SSH clone port advertised to the UI |
| `PORT` | no | `8787` | Bind port |
| `HOST` | no | `0.0.0.0` | Bind address (set `127.0.0.1` for local-only) |
| `LOG_LEVEL` | no | `info` | pino level (`silent` in tests) |
| `COOKIE_SECURE` | no | `true` in production | `Secure` + `__Host-` cookies; set `false` only for local HTTP dev |
| `APP_ORIGIN` | no | origin of `OIDC_REDIRECT_URI` | Allowed browser Origin for mutating requests |
| `TRUST_PROXY` | no | `false` | Fastify `trustProxy`: `true`, `false`, or a pinned reverse-proxy IP/CIDR such as `172.31.0.2/32`. Only that hop's `X-Forwarded-*` is trusted (required for correct per-IP rate limiting behind Caddy) |
| `RATE_LIMIT_API_MAX_PER_MINUTE` | no | `300` | Conservative global read limiter for `/api/*`, keyed by session login with `request.ip` fallback; `/api/health*` and `/api/ready` are exempt |
| `RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE` | no | `240` | Separate per-IP limiter for `POST /api/agent/commands`; other agent mutations use the general mutation cap (`RATE_LIMIT_MUTATION_MAX_PER_MINUTE`, default 60) with agent routes keyed by IP |
| `FORGEJO_TIMEOUT_MS` | no | `8000` | Upstream request timeout |
| `SESSION_IDLE_TTL_MINUTES` | no | `720` | Idle session timeout (12 h) |
| `SESSION_ABSOLUTE_TTL_HOURS` | no | `168` | Absolute session lifetime (7 d) |
| `OIDC_ISSUER` | no | `FORGEJO_PUBLIC_URL` | Pin the exact `id_token.iss` value |
| `OIDC_DISCOVERY_URL` | no | `${FORGEJO_INTERNAL_URL}/.well-known/openid-configuration` | OIDC discovery document (fetched server-side) |
| `OIDC_TOKEN_ENDPOINT` | no | discovered/fallback value rewritten to the internal origin | Pin the server-to-server token endpoint, e.g. `http://forgejo-api:3000/login/oauth/access_token` |
| `OIDC_JWKS_URI` | no | discovery value rewritten to the internal origin, else `${FORGEJO_INTERNAL_URL}/login/oauth/keys` | JWKS for asymmetric id_token signatures |
| `WEB_DIST` | no | `../web/dist` relative to `apps/api` | Built SPA directory |
| `WEBHOOK_ALLOW_INSECURE_HTTP` | no | `false` | Allow `http://` webhook targets. Keep `false`; use HTTPS. |
| `WEBHOOK_DNS_CHECK` | no | `true` | Resolve webhook hostnames at write time and reject private addresses. Keep `true` in production. |
| `WEBHOOK_ALLOW_PRIVATE_TARGETS` | no | `false` | Allow repository webhook URLs that target loopback/private/link-local hosts or single-label container names. Keep `false` in production; Forgejo's egress policy remains the final SSRF control |

Never commit real secrets; `apps/api/.env.example` contains safe placeholders.

### Forgejo prerequisites

1. `ENABLE_REVERSE_PROXY_AUTHENTICATION_API = true`.
2. `REVERSE_PROXY_TRUSTED_PROXIES` limited to the BFF address(es), e.g.
   `172.30.0.10/32` (compose profile) or `127.0.0.1/32` (local dev). Never a
   broad container/bridge range.
3. An OAuth application with redirect URI `OIDC_REDIRECT_URI` and the
   `openid profile email` scopes (Forgejo issues an `id_token` when `openid` is
   requested). Its client id/secret become `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET`.
4. `ROOT_URL` set to the public Git URL; the API must not be publicly reachable.
5. OAuth provider signing: Forgejo's OAuth2 `JWT_SIGNING_ALGORITHM` defaults to
   RS256, so id_tokens are asymmetric. The BFF loads the JWKS from the internal
   API origin, so `${FORGEJO_INTERNAL_URL}/login/oauth/keys` must be reachable
   from the BFF (the compose profile satisfies this). If a deployment pins
   HS256 instead, the client-secret verification path is used.

### OIDC endpoint routing: public browser vs private API

Forgejo builds its OAuth/OIDC metadata from `ROOT_URL` (the public Git host), so
even a discovery document fetched from `FORGEJO_INTERNAL_URL` advertises
`https://git.example.com/...` endpoints. The BFF normalizes them deterministically:

- the **authorization endpoint stays on the public origin** — it is where the
  browser is redirected for login/consent;
- the **token endpoint and JWKS URI are rewritten to `FORGEJO_INTERNAL_URL`**
  with their original paths (e.g. `http://forgejo-api:3000/login/oauth/access_token`
  and `.../login/oauth/keys`), so the BFF never relies on hairpinning through
  the public edge;
- `OIDC_TOKEN_ENDPOINT` and `OIDC_JWKS_URI` pin the server-to-server values
  explicitly when discovery cannot be used;
- when discovery is unavailable the fallback uses
  `${FORGEJO_INTERNAL_URL}/login/oauth/access_token` and
  `${FORGEJO_INTERNAL_URL}/login/oauth/keys` (overridable as above), so RS256
  verification still works without a discovery document. HS256 with the client
  secret is only attempted when the provider actually signs with HS256.

## Local development

Prerequisites: Node 24+, npm 11+, and a local Forgejo 17.x with reverse-proxy
API auth enabled (see `docs/runbooks/local-dev.md`).

```bash
# from the repository root
npm install

cp apps/api/.env.example apps/api/.env     # then edit values
npm run dev -w @opengit/api              # BFF on http://127.0.0.1:8787
npm run dev:web                            # SPA on http://127.0.0.1:5173, proxies /api + /auth
```

The SPA runs on the Vite origin and Vite proxies `/api` and `/auth` to the BFF,
so the **browser-facing origin — and therefore the OAuth redirect URI — is
`http://127.0.0.1:5173`, not the BFF port**. Register exactly
`http://127.0.0.1:5173/auth/callback` in the local Forgejo OAuth application and
use the same value in `apps/api/.env`:

```bash
# apps/api/.env — local development (keep one host consistently: 127.0.0.1 or localhost)
NODE_ENV=development
PORT=8787
HOST=127.0.0.1
FORGEJO_PUBLIC_URL=http://127.0.0.1:3000
FORGEJO_INTERNAL_URL=http://127.0.0.1:3000
OIDC_CLIENT_ID=<local-oauth-app-client-id>
OIDC_CLIENT_SECRET=<local-oauth-app-client-secret>
OIDC_REDIRECT_URI=http://127.0.0.1:5173/auth/callback
SESSION_SECRET=<openssl rand -base64 48>
COOKIE_SECURE=false
APP_ORIGIN=http://127.0.0.1:5173
PUBLIC_GIT_URL=http://127.0.0.1:3000
PUBLIC_SSH_PORT=2222
```

`APP_ORIGIN` defaults to the origin of `OIDC_REDIRECT_URI`, so it can be omitted
when the two agree (as above). Use `http://127.0.0.1:8787` only for direct API
probes such as `curl http://127.0.0.1:8787/api/health`; do not register the BFF
port as the OAuth callback. The production callback remains
`https://<APP_HOST>/auth/callback`.

With `COOKIE_SECURE=false` the session cookie is named `opengit_session` and
`http://127.0.0.1:5173`/`:4173` are accepted origins so the Vite dev proxy works.
In production the cookie becomes `__Host-opengit_session`.

Build/run a production bundle:

```bash
npm run build -w @opengit/api            # tsc -> apps/api/dist
WEB_DIST=apps/web/dist npm run start -w @opengit/api
```

## Tests

```bash
npm run typecheck -w @opengit/api
npm run build -w @opengit/api
npm test -w @opengit/api
```

Vitest covers id_token rejection/happy paths (HS256, RSA+JWKS, nonce, issuer,
audience and expiry), fail-closed code exchange (access/refresh tokens never
surface), session id hashing/expiry/CSRF, Forgejo header allowlisting (no
cookies, authorization or inbound headers), URL/injection validation and
full-route integration via `app.inject` with a fake Forgejo upstream.

## Integration gaps / TODOs

- **PostgreSQL state**: when `DATABASE_URL` is set, Compose supplies it as a secret and the BFF opens separate pools for `PostgresSessionStore` (spec 5.7: session-id hashes only, `opengit_session`, expiry/cleanup, backs `/api/ready`), `PostgresThreadResolutionStore` (the inline-thread resolve overlay, `opengit_review_thread_resolution`, PK `repo_full_name/pull_number/thread_id`), `PostgresAgentTaskStore` (agent task reports, `opengit_agent_task`, index `(login, updated_at desc)`) and `PostgresCliCommandStore` (CLI usage, `opengit_cli_command`, index `(login, created_at desc)`, retention 1000/login + 30 days). All create their schema on boot and are disposed on shutdown; no secrets or agent tokens are logged/stored. Without `DATABASE_URL` they fall back to in-memory stores (local/dev only; multi-replica deployments must use PostgreSQL).
- **BFF-local DTOs**: `ConfigResponse`, `RepoOverviewResponse`, `BranchInfo`,
  `TagInfo`, `CommitInfo`, `NotificationsResponse`/`NotificationItem` and
  `ReadyResponse` live in `src/types.ts` because they are not yet in
  `packages/shared` (not edited by this task). They should move there before
  the web client grows against them.
- **OIDC discovery/signing was verified against a real Forgejo 17.0.3
  instance** (`docs/verification.md`): user-owned confidential OAuth app, state/
  nonce/PKCE login, OIDC discovery, RS256 `id_token` verified through the
  internal JWKS, access/refresh tokens discarded, `/api/v1/user` resolved via
  `X-WEBAUTH-USER`, and real session/dashboard/repo reads. Discovery remains
  optional at runtime: public endpoints are rewritten to the internal origin and
  the fallback derives internal token + JWKS URLs. The Phase 0 caveat applies
  only to the **CI/scripted contract-test gate**, which has no live Forgejo
  service container; pin the tested Forgejo release and re-run that gate before
  upgrades.
- **Readiness vs upstream**: `/api/ready` checks the BFF process and the
  configured session store via `SessionStore.checkHealth()`. The PostgreSQL
  store runs a short-timeout `select 1` and can make the route return `503`; the
  in-memory fallback always reports `ok` so readiness cannot flap. `/api/health/upstream` is the explicit
  upstream signal; `/api/health` is liveness with a cached snapshot. Load-balancer
  and orchestrator probes should use `/api/ready` (or `/api/health`), never an
  upstream-dependent check.
- **Dashboard `activeRuns` scope**: it is a bounded scan of the user's 5 most
  recently updated repositories (≤20 runs each) because Forgejo has no
  repo-less Actions endpoint. It is a lower-bound "active in recent
  repositories" figure, not an instance-wide count — UI copy should label it
  accordingly (e.g. "active in recent repositories"). `repositories`,
  `openIssues` and `openPulls` are exact totals. Aggregate cached 20 s per user.
- **Owner type** (`user` vs `organization`) is inferred via `GET /orgs/{owner}`
  with a 404→user fallback and a 2 min cache; Forgejo's repo DTO has no type
  flag.
- **Rate limiting**: per-process fixed-window placeholders — `/auth/login`
  (30/min/IP) and `/auth/callback` (60/min/IP), plus a global authenticated
  `/api/*` read limiter (`RATE_LIMIT_API_MAX_PER_MINUTE`, default 300/min, keyed
  by session login with an IP fallback; health probes exempt), the agent
  command limiter (`RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE`, default 240/min,
  per IP) and the general mutation limiter (default 60/min, per IP for
  `/api/agent/*`). Production multi-replica deployments need Redis/Valkey
  counters so quotas are shared.
- **PR / thread limits**: thread hydration is bounded (50 reviews × 100
  comments, 500 total) and grouping is by `path + side + line` (independent
  conversations on the same anchor merge; no thread-parent id exists upstream);
  file-level threads use `line: 0` because the shared contract requires a number;
  resolve state is BFF-owned (v17 has no resolve API) and is the authority over
  any upstream `resolver`; replies are single-comment `COMMENT` reviews because
  Forgejo exposes no reply endpoint; checks cover Forgejo commit statuses, not
  Actions check runs; the diff endpoint is capped at 2 MiB; `GET /pulls` returns
  the first 50 items (`page` query accepted); list summaries only include
  requested reviewers as `pending` (full review states on detail); merged counts
  are a lower bound beyond 500 closed PRs; detail subresources use a 100-item
  limit; `GET /api/repos` resolves user-vs-organization owners with a cached
  `GET /orgs/{owner}` probe.
- **Comment editing is approximated**: Forgejo 17 has no edit API, so PATCH
  delete+recreates the comment as a new one-comment COMMENT review — new
  comment/review ids and the pre-edit text is not retained upstream. The UI
  should treat the returned refreshed detail as authoritative.
- **File search is a bounded tree scan**, not an index: no content search, a
  capped repository size (10k entries) and `truncated` is set when the cap is
  hit; large repositories will not return complete results until the BFF owns a
  file index (spec Gap E migration path).
- **Public profile caps**: only the first 50 public repositories are returned
  and `publicRepos` reflects that returned set; email is hidden for other
  accounts.
- **Not implemented** (outside this phase): blame, webhook relay and delivery
  history, webhook test-delivery, Actions SSE log streaming, and persisted user
  preferences beyond the Forgejo profile fields.
- Activity/notification `href`s are app-relative paths (`/repos/{owner}/{repo}/...`)
  matching the SPA router; they are not Forgejo UI links.
- **Raw file previews**: `/raw` is download-only by design. Inert raster images
  (PNG/JPEG/GIF/WebP/AVIF/BMP/ICO) keep their MIME type and can still be used as
  `<img>` sources — browsers ignore `Content-Disposition` for image subresources
  — but they are still sent as attachments. SVG/HTML/XML/PDF/JS are always
  coerced to `application/octet-stream` and must be previewed through a
  sandboxed viewer, never loaded into the app document. Range requests are not
  proxied yet; large files rely on the 4 MiB cap.
