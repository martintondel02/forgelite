# ForgeLite — Production Architecture & Product Specification

**Status:** Decision draft for review  
**Date:** 15 December 2026  
**Scope:** Turning the ForgeLite frontend prototype into a production self-hosted Git platform  
**Research basis:** Forgejo v17.0.3 documentation and public API, the Forgejo OpenAPI document served on 15 Dec 2026, Forgejo source (development branch and `v17.0.3` tag), a disposable local v17.0.3 smoke test, Forgejo release schedule, GitLab installation requirements, and Gitea project metadata.

---

## Contents

- [1. Executive decision](#1-executive-decision)
- [2. Product definition](#2-product-definition)
- [3. Research: why this architecture](#3-research-why-this-architecture)
- [4. Product scope and parity contract](#4-product-scope-and-parity-contract)
- [5. Architecture](#5-architecture)
- [6. Hosting, operations and security](#6-hosting-operations-and-security)
- [7. Implementation specification](#7-implementation-specification)
- [8. Delivery plan](#8-delivery-plan)
- [9. Risk register](#9-risk-register)
- [10. Open questions for the decision owner](#10-open-questions-for-the-decision-owner)
- [Appendix A — Verified API capability notes](#appendix-a--verified-api-capability-notes)
- [Appendix B — Reference edge routing](#appendix-b--reference-edge-routing)
- [Appendix C — Reference Compose shape](#appendix-c--reference-compose-shape)
- [Appendix D — Upstream proposals](#appendix-d--upstream-proposals)
- [Appendix E — Research sources](#appendix-e--research-sources)
- [Appendix F — Glossary](#appendix-f--glossary)

---

## 1. Executive decision

### 1.1 Recommendation: use Forgejo as the engine, build ForgeLite as the experience layer

Do **not** rebuild Git hosting, pull requests, Git protocol, CI orchestration, permissions and webhooks from scratch. Also do **not** fork Forgejo to replace its server-rendered UI with the ForgeLite design.

Build ForgeLite as:

1. **Forgejo, unmodified**, as the source of truth for repositories, Git data, issues, pull requests, reviews, permissions, Actions, webhooks, notifications, users and organisations.
2. **ForgeLite Web**, the React SPA in this repository, refactored from mock state to real server data.
3. **ForgeLite API (BFF)**, a thin, stateful service that owns first-party sessions, server-side Forgejo API access, aggregation, caching, real-time streams, custom metadata and missing API shims.
4. **Forgejo Runner**, for real CI/CD, with hardened rootless runners.
5. **PostgreSQL, object storage and optional Valkey**, depending on deployment size.
6. **Caddy** (or an existing reverse proxy) for TLS and a deliberately narrow public edge.

In short: **Forgejo is the forge. ForgeLite is the product surface around it.**

The product remains a high-craft SPA with the ForgeLite visual identity. Forgejo never serves the primary UI. It supplies the hard, security-sensitive backend capabilities that no small team should re-implement.

### 1.2 What this buys us

- The Git engine, smart HTTP, SSH, LFS, repository permissions, branch protection, PR merge logic, Actions runner protocol, webhooks, notifications and issue storage are already battle-tested.
- Forgejo has a documented, versioned REST API with 331 paths in the v17.0.3 OpenAPI snapshot.
- Our design and interaction model stay entirely under our control.
- Forgejo can be upgraded independently, with API compatibility guaranteed within a major version.
- The product can ship a credible V1 in months rather than years.
- We avoid a permanent fork of a fast-moving Go template codebase.

### 1.3 What we deliberately do not do

- No from-scratch Git smart HTTP / SSH / LFS / pack negotiation implementation.
- No from-scratch CI runner or workflow executor.
- No fork of Forgejo templates or its web UI.
- No second source of truth for repositories or permissions.
- No storing of Git repository data in the ForgeLite database.
- No custom identity provider for V1; authentication is delegated to Forgejo (which can itself delegate to OIDC/SSO).

### 1.4 Delivery estimate

Assuming two full-stack engineers, one product/design engineer familiar with the current prototype, and part-time QA:

- **Phase 0 spike:** 1.5–2 weeks
- **Foundation:** 4–5 weeks
- **Repository + pull request experience:** 5–6 weeks
- **Actions, settings, admin and search hardening:** 4–5 weeks
- **GA hardening, packaging, docs and security review:** 4–6 weeks
- **Engineering total:** ~19–24 weeks
- **Calendar estimate with 30–40% contingency:** ~24–30 weeks

A single engineer should expect 10–14 months. These estimates assume the current prototype is reused as the design system and interaction reference, not rewritten from zero. If the schedule is compressed, cut admin telemetry, search indexing and in-browser blame from V1 rather than compressing security, testing or the Phase 0 spike.

### 1.5 The one decision gate

Before committing to the full build, run the two-week spike in §8.2. It must prove four things:

1. Forgejo OIDC can establish end-user identity from an **id_token alone**; the BFF never uses, stores, logs or forwards the OAuth access/refresh tokens, and a code-level test proves no OAuth credential is used for any Forgejo request. *The local smoke test has already validated the reverse-proxy identity and PAT path, not the OIDC login flow.*
2. Forgejo's private reverse-proxy API authentication can be made safe enough for the bundled deployment and unlocks first-party operations that the public API restricts (notably personal access token management).
3. Git metadata access for blame and search can be provided without coupling to unstable internals.
4. The missing webhook-delivery inspector and review-thread APIs can be delivered by the BFF or by a small, upstreamable Forgejo change.

If two or more of those fail, fall back to **a minimal Forgejo backend fork that adds only API routes**, not to a UI fork and not to a from-scratch forge. This fallback is discussed in §3.4.

---

## 2. Product definition

### 2.1 Product statement

ForgeLite is a self-hosted Git platform for teams that want GitHub-grade collaboration with a calmer, more information-dense interface and an installation that fits on one machine.

It provides:

- repositories and code browsing with blame, history and deep links;
- pull requests, line-level review, threaded discussions and merge workflows;
- issues, labels, milestones and notifications;
- CI/CD through Forgejo Actions with a first-class run viewer;
- repository and personal access settings, webhooks and an instance administration surface;
- light and dark themes, keyboard-first navigation and a responsive layout.

### 2.2 Primary users

| Persona | Primary jobs |
| --- | --- |
| Application developer | Browse code, clone, edit files, create PRs, follow CI, manage account keys |
| Reviewer / maintainer | Review diffs, leave inline comments, resolve threads, approve and merge |
| Platform administrator | Manage users, runners, webhooks, storage, updates and auditability |
| Engineering lead | See project activity, release status, review queues and CI health |

### 2.3 Goals

| Goal | Target |
| --- | --- |
| Design fidelity | The production UI preserves the prototype's visual system and interaction model, not merely its colour palette |
| Collaboration completeness | Clone/push, create/merge PRs, review, comment, run CI and manage tokens all work against real Forgejo data |
| Installation simplicity | A new instance is running on one host with `docker compose up -d` and two DNS records |
| Performance | Cached repository browsing feels instant; large diffs and logs remain responsive |
| Upstream friendliness | Forgejo remains upgradeable without maintaining a UI fork |
| Security | No credentials in the browser; least privilege at every boundary; hardened Actions execution |

### 2.4 Non-goals for V1

- Building a new Git server, pack protocol implementation, or SSH server.
- Replacing Forgejo Runner or writing a workflow execution engine.
- Federation, ActivityPub and cross-instance social features.
- A full package-registry UI, wiki UI, projects/boards UI or release asset UI (Forgejo features can be linked to initially).
- Mobile native applications.
- Enterprise features such as SCIM, audit-log export APIs, or multi-region active-active Forgejo.
- Server-side rendering for authenticated views. V1 is an SPA; public-page SSR can be added later if SEO becomes a product requirement.

### 2.5 Success metrics

- 100% of the V1 acceptance criteria in §4.1 have automated tests or a documented manual test; every deferred item is listed in the release notes.
- Median cached repository page navigation < 200 ms in the browser.
- File viewer first contentful paint < 500 ms for a 500-line file after tree metadata is cached.
- P95 BFF API latency < 300 ms, excluding Actions log streaming and upstream Git operations.
- No page-level horizontal scroll at 360 px, 430 px, 768 px, 1100 px and 1440 px.
- Onboarding from empty host to first successful `git push` in < 15 minutes.
- No dead controls: every interactive element performs a real action, is disabled with a clear reason, or is not shipped.
- No open critical security findings at GA; every high finding has an owner, a fix date and an explicit accepted-risk decision if it ships.

---

## 3. Research: why this architecture

### 3.1 Forgejo in December 2026

| Finding | Implication |
| --- | --- |
| Forgejo is a Go-based, self-hosted forge with Docker, binary and package install paths. | Excellent fit for an easy-to-host product. |
| Current stable documentation is **v17.0**, patch release **v17.0.3**; LTS is **v15.0.13**. Releases are quarterly. v18 is scheduled for 14 Jan 2027; LTS v19 for 15 Apr 2027. | Pin a tested major; budget for a quarterly upgrade train and a short compatibility matrix. |
| The public OpenAPI snapshot used for this research is titled **Forgejo API 17.0.3-5** and contains **331 paths**. | A large portion of ForgeLite can be built without touching Forgejo source. |
| Forgejo guarantees API compatibility within a major version; breaking API changes come with major releases. | Build a typed adapter layer and contract-test against the next major before upgrade. |
| Forgejo's supported interface customization is limited. Its documentation explicitly warns that Forgejo changes `.tmpl` templates regularly and that modified templates are unsupported and likely to break. | A design-led SPA cannot be achieved by theming Forgejo templates. |
| Forgejo has no general plugin system for replacing its frontend. | The clean boundary is API-driven, not template-driven. |
| Forgejo is **GPL v3+** from v9.0 onward (MIT for v8 and earlier). | Running it unmodified as a separate service is straightforward. Forking and distributing a modified Forgejo creates GPL obligations and needs legal review. |
| Forgejo supports OAuth2/OIDC provider flows, personal access tokens, SSH keys, webhooks, Actions, LFS, package registries, notifications and organisation/team permissions. | These are exactly the primitives ForgeLite needs. |
| Forgejo's API exposes detailed Actions data in recent versions: workflow runs, jobs, dependency `needs`, per-job steps, per-job logs with Range/step/NDJSON support, rerun and cancel. | The flagship CI experience can be real, not simulated. |
| Forgejo supports reverse-proxy authentication for API requests via a trusted header, with a dedicated `ENABLE_REVERSE_PROXY_AUTHENTICATION_API` switch. | This is the key to a clean BFF session model and first-party PAT management. It is security-sensitive and must be confined to a private network. |

**Version strategy for this build.** Start the Phase 0 spike on the current stable v17.0.3, because it is available now and exercises the real API. Plan to ship GA on an LTS release: **v19 LTS is scheduled for 15 April 2027**, which fits the later end of the delivery estimate. Use v18 (scheduled 14 January 2027) during development, and migrate to v19 LTS before GA if the calendar permits. If GA must ship earlier, ship v18 with a planned v19 migration in the first maintenance window; do not treat a short-lived non-LTS major as the long-term baseline. Pin an exact image digest, never `latest`. The API contract is guaranteed within a major version, not across majors; the BFF must treat a major upgrade as a coordinated release.

**Local validation performed for this spec.** A disposable Forgejo **v17.0.3** instance (SQLite, loopback binding, API reverse-proxy authentication enabled, `REVERSE_PROXY_TRUSTED_PROXIES` limited to loopback) was run during this research. Results:

- `X-WEBAUTH-USER` returned the correct user for both an administrator and a non-admin user.
- A non-admin user received `403` from `/admin/users` and `403` when attempting to create a token for another user.
- A non-admin user could create a PAT (`201`), use it as `Authorization: token …` on `/api/v1/user`, delete it (`204`), and then see an empty token list.
- The review-resolve route was absent on v17.0.3, confirming that the v17 thread-resolution shim is necessary unless the target release is v18+.

This validates the reverse-proxy auth and PAT path only. It does **not** validate the OIDC `id_token` login flow; that flow is based on source inspection and remains a Phase 0 gate. It also does not validate public-edge security. The Phase 0 spike must repeat it in the deployed topology and test header spoofing, trusted-proxy configuration and CSRF boundaries.

### 3.2 API coverage for the prototype

This is the important research result: the prototype is unusually well matched to Forgejo's API.

Legend: **Native** = directly supported by public API; **BFF** = implemented by our integration service; **Upstream** = needs a Forgejo change or a temporary shim.

| Prototype surface | Backend implementation | Status |
| --- | --- | --- |
| Repository list, owners, visibility, topics, languages | `/repos/search`, `/user/repos`, `/orgs/{org}/repos`, repo metadata | Native |
| Organization/user switcher | `/user/orgs`, `/orgs/{org}`, `/user` | Native |
| Branch/tag switcher | `/repos/{owner}/{repo}/branches`, `/tags`, `POST /branches` | Native |
| Commit banner and history | `/commits`, `/git/commits/{sha}`, `/compare/{basehead}` | Native |
| File tree and directory table | `/git/trees/{sha}` (recursive option), `/contents/{path}`, `/commits?path=` | Native, with caching and batching |
| Directory-table last-touched commit column | `/commits?path=` per row, or batched `git log` via the git worker | Native + BFF batching (avoid N+1) |
| File contents, raw mode, permalink line ranges | `/contents/{path}`, `/raw/{path}`, `/media/{path}`; line ranges are client state | Native + client |
| Syntax highlighting | Client-side highlighter over raw text | Client |
| Blame gutter with commit metadata | No public blame API in v17.0.3 | BFF via read-only git worker |
| Create/edit file + commit | `POST/PUT/DELETE /contents/{path}` | Native |
| Empty repository setup | repo `empty` state, repository metadata | Native |
| Clone/checkout popover | Constructed from configured Git URL and SSH domain | Client/BFF config |
| Issue list/search/create/close/comments | `/issues`, `/repos/issues/search`, `/issues/{index}`, comments, timeline | Native |
| Issue labels, assignees, milestones, subscriptions, reactions | Issue subresources | Native |
| PR list with state/search/filters | `/pulls` plus `/repos/issues/search` for cross-repo review queues | Native |
| PR detail and timeline | `/pulls/{index}`, issue timeline, reviews, comments | Native |
| Commits tab | `/pulls/{index}/commits` | Native |
| Checks tab | commit statuses + Actions jobs | Native/BFF aggregation |
| Files changed, unified/split diff | `/pulls/{index}/files` metadata, `/pulls/{index}.diff` raw diff | Native + BFF parser |
| Whitespace-ignoring diff toggle | Raw diff has no whitespace option; `/files?whitespace=` filters metadata/counts but returns no hunks | BFF git worker or deferred; **not native** |
| Inline review comments and replies | Create reviews with inline comments; review comments endpoints; reply endpoint exists in development branch | Native / version gate |
| Review thread grouping | Review comments expose review ID, path, position and resolver, but no explicit thread-parent ID | BFF grouping heuristic, matching Forgejo UI |
| Resolve/unresolve review threads | Endpoint exists in Forgejo development branch; absent from v17.0.3 public OpenAPI snapshot | BFF shim for v17; native at v18+ |
| Approve / request changes / comment review | `POST /pulls/{index}/reviews` with review event | Native |
| Merge with merge/squash/rebase and delete branch | `POST /pulls/{index}/merge` with strategy, title, message, delete-branch flag | Native |
| Actions run list, filters and detail | `/repos/{owner}/{repo}/actions/runs`, `/repos/{owner}/{repo}/actions/runs/{run_id}`, `/repos/{owner}/{repo}/actions/runs/{run_id}/jobs` | Native |
| Pipeline graph | `needs` on `ActionRunJob` | Native + client layout |
| Live/collapsed terminal logs | `/repos/{owner}/{repo}/actions/jobs/{job_id}/logs`, Range support, `step`, `format=ndjson` | Native + BFF SSE proxy |
| Rerun all jobs, rerun a job and its dependents, cancel run | `/repos/{owner}/{repo}/actions/runs/{run_id}/rerun`, `/repos/{owner}/{repo}/actions/jobs/{job_id}/rerun`, `/repos/{owner}/{repo}/actions/runs/{run_id}/cancel` | Native (no failed-only run rerun) |
| Workflow dispatch | `POST /repos/{owner}/{repo}/actions/workflows/{workflowfilename}/dispatches` | Native |
| Runner fleet | `/admin/actions/runners`, repo/org/user runner endpoints | Native |
| Runner CPU/memory bars | Not present in runner schema | BFF telemetry or omit |
| Repo settings, branch protection, collaborators, webhooks | Repo, branch-protection, collaborator and hook APIs | Native |
| Webhook test request/response inspector | `POST /hooks/{id}/tests` returns 204; no delivery history API | BFF relay + inspector |
| Personal access tokens | Token list/create/delete API exists but requires Basic auth or reverse-proxy auth | BFF with private reverse-proxy auth |
| PAT scope labels and semantics | Forgejo defines access-token scope categories; these must be mapped explicitly, not invented | BFF mapping + UI |
| Profile, avatar, SSH/GPG keys, emails, OAuth applications | `/user/settings`, `/user/avatar`, `/user/keys`, `/user/gpg_keys`, `/user/applications/oauth2` | Native |
| Notification inbox | `/notifications`, `/notifications/threads/{id}`, `/notifications/new` | Native |
| Dashboard review queue / assigned issues | Cross-repo issue search filters (`review_requested`, `assigned`, `created`, `mentioned`) | Native |
| Global command palette search | Repo/issue/PR search native; files/commits need BFF index; actions from BFF | BFF aggregation |
| Instance health, service status, storage/capacity, audit | Forgejo admin APIs cover users/orgs/runners/quota/cron; no health/audit API | BFF telemetry + logs |

The result: **the majority of ForgeLite is direct API composition, not backend reconstruction.**

### 3.3 Gaps, with proposed solutions

These are the places where “same features as the UI” needs engineering beyond wiring.

#### Gap A — Blame

**Problem:** Forgejo v17.0.3 has a blame web view, but no documented repository blame API. The source view cannot be reproduced from public endpoints alone without replaying history line by line.

**Solution:** Run a hardened git worker inside the ForgeLite API container (or a sidecar) with read-only access to Forgejo's repository volume.

- Forgejo stores bare repositories under `[repository] ROOT`, default `%(APP_DATA_PATH)s/forgejo-repositories`.
- The path convention is `{owner}/{lowercase(repo)}.git`.
- Before executing, resolve the repository through the Forgejo API and check the caller's repository permission.
- Execute `git blame --porcelain -- <path>` with argument-array invocation (no shell), a timeout, output-size cap and concurrency limit.
- Canonicalise the requested path and reject traversal, absolute paths, `.git` internals and symlink escapes before invoking git.
- Key the cache by `(repo_id, commit_sha, path, ignore_revs_digest)`. Blob SHA is not sufficient: the same content on two branches can have different attribution. A cache hit must imply the same commit history and ignore-revs configuration.
- Mirror Forgejo's `.git-blame-ignore-revs` handling where enabled, use the lowercased repository directory convention, and retry safely across concurrent GC/repack.
- Run the worker as a non-root user that matches the read-only repository volume's UID/GID; never mount Forgejo configuration or secrets into it.
- Validate the volume path mapping in the Phase 0 spike. If Forgejo's storage layout cannot be treated as a stable integration surface, fall back to a read-only mirror cache for blame-only repositories.

**Future:** Contribute a blame endpoint upstream. The BFF shim disappears at that point.

#### Gap B — Webhook delivery inspector

**Problem:** Forgejo lets operators test a hook, but the API returns only 204. There is no delivery-history API with request/response bodies and timings, so the rich inspector in ForgeLite cannot read it.

**Solution (recommended): ForgeLite webhook relay.**

- The UI stores the user's intended target URL, events and secret in the ForgeLite database.
- ForgeLite creates a Forgejo hook whose target is an internal BFF ingest endpoint.
- The BFF verifies Forgejo's signature, persists the delivery, forwards it to the real destination with a new signature and stores response metadata.
- “Test delivery” is sent by the BFF and returns the full request/response to the inspector.
- Deliveries are queued/retried by the BFF with exponential backoff; the UI shows attempts and statuses. A transactional outbox in the BFF database is sufficient for V1 and avoids adding a message broker.
- Redact sensitive request headers before storing or displaying them, and apply a retention window to delivery history.

**Alternative:** Add delivery endpoints directly to Forgejo upstream. This is a good upstream contribution but should not block V1.

#### Gap C — Review conversation resolve on the current stable release

**Problem:** The Forgejo development branch contains `POST /repos/{owner}/{repo}/pulls/comments/{id}/resolve` and `/unresolve`, but those routes are absent from the v17.0.3 OpenAPI snapshot. They are expected to land in a future major release; v18 is due 14 Jan 2027.

**Solution:**

- Target v18 or v19 LTS as the production baseline (both are released during the build window), and feature-detect the endpoint in the BFF.
- If building against v17.0.x, store thread resolution in a small ForgeLite table keyed by the root review-comment ID and merge it into the API response.
- Do not model an entire second comment system. Only the resolution state is local; comments themselves stay in Forgejo.
- Once the native route is available, migrate the local state and remove the shim.

#### Gap D — PAT management under OAuth

**Problem:** Forgejo's personal access token endpoints require Basic auth or reverse-proxy auth. A pure OAuth-bearer BFF cannot create or revoke tokens for users without asking for their password, which is unacceptable.

**Solution (recommended): use Forgejo's reverse-proxy API authentication for server-side BFF calls.**

- The user signs in through Forgejo OIDC; the BFF uses only the verified `id_token` for identity (see Gap G).
- The BFF calls the Forgejo API with the authenticated username in a private header (`X-WEBAUTH-USER` by default), after enabling `ENABLE_REVERSE_PROXY_AUTHENTICATION_API`.
- Forgejo sees the real user for permission checks and audit. The BFF can then call token endpoints because Forgejo treats the request as reverse-proxy-authenticated.
- **Caveat:** the token endpoint's reverse-proxy auth path is present in Forgejo v17 source (`reqBasicOrRevProxyAuth`) but is not documented in the v17 API usage page, which still describes BasicAuth/password. Treat it as a source-level contract that must stay covered by integration tests. If upstream removes it, contribute a small token-management API rather than reverting to password handling.
- The Forgejo API must be reachable only from the BFF, never from the public edge. Both public proxies must strip the authentication header, and the BFF must construct outbound headers from the session rather than forwarding inbound ones.
- BFF cookies are the browser's only session credential. No Forgejo OAuth access/refresh token is ever sent to the browser. The only deliberate exception is a user-created PAT revealed once on the token-creation screen; it is never persisted or logged, and PAT creation requires a fresh session/step-up check.

This also simplifies sessions: the BFF does not have to persist OAuth access and refresh tokens. It persists only a server-side session containing the verified login and role. A local Forgejo v17.0.3 smoke test confirmed the user header, admin denial and PAT create/use/delete path; see §3.1.

**Fallback if reverse-proxy API auth is not acceptable:** use a non-admin, user-owned OAuth application for bearer access and defer token creation to the Forgejo settings UI; expose SSH keys and OAuth grant management instead. Do not use an instance-wide admin application's access token. This is a visible feature gap and should be treated as a product decision, not a hidden compromise.

#### Gap E — Cross-repository file and commit search

**Problem:** Forgejo exposes repository/issue/PR search, but no global code-file or commit search API.

**Solution:** Build an incremental BFF index.

- File index: repo, ref, path, language and size, built lazily from the git tree API and refreshed on push webhooks.
- Commit index: SHA, author, message, timestamp and refs; populated from the commits API or the git worker, with retention limits.
- Store in PostgreSQL with trigram/FTS indexes for small and medium installations; add Meilisearch or Zoekt when the index grows beyond what PostgreSQL handles comfortably.
- Full-text code search (search inside file contents) is out of scope for V1; the prototype only requires file-path search. Add it later as an optional indexer.

#### Gap F — Instance health and runner resource telemetry

**Problem:** Forgejo's public API exposes runner status, labels and version, but not CPU/memory usage or a general instance-health dashboard. Audit-log endpoints are not part of the exposed API.

**Solution:** The admin surface is explicitly ForgeLite's own operational console.

- Poll Forgejo `/version`, `/settings/api` and admin runner/user/org endpoints.
- Scrape health and metrics from Caddy, PostgreSQL, the BFF, the runner host and Forgejo's process/container; expose them through a small internal metrics adapter.
- Show only data the deployment can actually collect. Do not invent CPU or queue numbers.
- Audit events: use Forgejo logs for V1 and add a dedicated audit stream later; do not claim a native audit API that does not exist.

#### Gap G — OAuth scopes and admin-capable access tokens

**Problem:** Forgejo documentation warns that OAuth2 scopes are not implemented for the provider flow, and that third-party applications obtaining a token for a user through an **instance-wide application** carry administrative rights. A BFF that receives, stores or uses that access token would hold an admin-capable credential on every login. Discarding it “quickly” is not a sufficient security argument.

**Solution — id_token-only identity:**

- Request the OIDC scopes `openid profile email`; Forgejo issues a signed `id_token` containing `preferred_username`, display name and email when those scopes are granted.
- Verify the `id_token` issuer, audience, expiry and nonce, and verify its signature. Forgejo signs the ID token with the client secret when symmetric signing is in use; use the provider metadata/JWKS when it is asymmetric.
- Extract the login from `preferred_username`; ignore and never persist, log or forward `access_token` or `refresh_token`. The token response may contain them; the BFF code must ignore them.
- Resolve the full user and `is_admin` flag through `GET /api/v1/user` using the private reverse-proxy header, not an OAuth bearer token.
- If an `id_token` cannot be obtained or verified, fail closed. Do not fall back to using the access token. Use a user-owned OAuth application owned by a dedicated non-admin service account, or contribute a first-party application mechanism upstream.
- Prefer a user-owned OAuth app owned by a dedicated non-admin service user where Forgejo permits cross-user authorization. If an instance-wide app is unavoidable, use it **only** for id_token issuance; the privileged access token is never exercised.

**Verification requirements:**

- Instrument outbound requests during login and assert that no `Authorization: Bearer` or `token` header containing the OAuth access token is ever sent.
- Assert that the login flow makes no request to `/admin/*`.
- Assert that access and refresh tokens are not written to the session store, database, logs or traces.
- Reject a tampered `id_token` (wrong signature, issuer, audience, nonce and expired token).
- The local smoke test validated reverse-proxy identity and PATs; the OIDC `id_token` flow remains a Phase 0 item.

#### Gap H — Explicit review-thread identity

**Problem:** Forgejo's review-comment API exposes the review ID, path, line positions and resolver, but not an explicit thread-parent ID. Forgejo's own web UI groups code comments by review conversation (review ID, path and line range). Two independent threads on the same line could therefore be merged by a naive grouping heuristic.

**Solution:**

- Group comments using the same fields Forgejo's own UI uses: `pull_request_review_id`, `path`, position/original position and creation order. Treat the earliest unresolved comment as the thread root.
- Persist resolve/unresolve state against the root comment ID while the native resolve endpoint is unavailable.
- Do not promise a thread identity stronger than the upstream API provides. Flag the limitation to design, and track the upstream thread/parent work.
- Add an automated test with two threads on the same line to ensure the grouping fallback is predictable and does not lose comments.

This is a UI-fidelity limitation, not a data-loss risk: comments themselves always live in Forgejo.

#### Gap I — Whitespace-ignoring diff

**Problem:** The raw PR diff endpoint (`/pulls/{index}.diff` / `.patch`) accepts only a `binary` option. The `/pulls/{index}/files?whitespace=…` endpoint accepts `ignore-all`, `ignore-change`, `ignore-eol` and `show-all`, but returns changed-file metadata and counts, not hunks. There is therefore no public endpoint that returns a whitespace-ignoring diff with hunks. The prototype's whitespace toggle cannot be wired natively.

**Solution (in preference order):**

1. **Git worker computes the diff.** Between the PR merge base and head, run `git diff` with `--ignore-all-space`, `--ignore-space-change` or `--ignore-space-at-eol`, parse the hunks, and cache by `(repo_id, base_sha, head_sha, whitespace_mode)`. For fork PRs, verify that the required objects are available in Forgejo's base repository; if not, fall back.
2. **Display-only filtering.** Fetch the default raw diff and filter obvious whitespace-only lines in the renderer while preserving canonical line numbers and review-comment anchors. The file counts in the UI must come from `/files?whitespace=…` so they do not disagree with the hunks.
3. **Defer the toggle.** If neither approach survives the spike, remove the toggle from V1 and state it as a known gap. Do not ship a toggle that changes counts but not the diff.

**Tests:** whitespace-only changes at line starts and ends, CRLF/LF changes, renamed files, comments anchored to filtered lines, and the three whitespace modes. The spike must decide whether option 1 or 2 is viable before the PR diff UI is considered complete.

---

### 3.4 Alternatives evaluated

#### Option A — Fork Forgejo's UI/templates and restyle it

This is the approach most people mean by “fork Forgejo and use our frontend”. In practice it means maintaining a fork of a large Go application and either:

- modifying `.tmpl` templates and static assets to reproduce our design, or
- replacing server routes with a hybrid template/React architecture.

Why it loses:

- Forgejo explicitly warns that templates change in backward-incompatible ways very regularly; customized templates are unsupported.
- A full design language with command palettes, inline review composers, split diffs and zero-jank navigation is not a template restyle; it is an application.
- Every upstream security and feature release becomes a merge exercise.
- The fork would be GPLv3+ and distributed as a derivative work, requiring compliance and legal review.
- It still does not give us a clean API boundary for our own product features.

Verdict: **No for the recommended path.** Use only as a last-resort fallback for a missing API if upstream cannot accept a patch.

#### Option B — Fork Forgejo's backend, keep the API, and replace only the frontend

This is better than Option A: the Go backend remains largely intact, and the frontend is separate. But there is little reason to fork if the public API already covers the majority of the feature set. Forking only becomes rational if a small number of missing APIs cannot be delivered by the BFF and cannot be contributed upstream.

Verdict: **Fallback, not default.** If needed, keep the fork API-only and upstream every change; do not fork templates.

A fork does not remove the need for aggregation, caching, search, blame and deployment work; it merely changes where the missing APIs live. The estimated incremental cost of a minimal API-only fork is roughly 4–8 engineer-weeks, plus a permanent upstream-rebase tax on every Forgejo major release. That is only worth paying for gaps that cannot be shimmed or contributed upstream.

#### Option C — Unmodified Forgejo + ForgeLite SPA + BFF

This is the recommendation. It gives the best ratio of design control, feature completeness, security and maintenance cost.

Costs and risks:

- A new service (BFF) to operate.
- A split-domain or path-routing deployment.
- OAuth/session integration.
- Five to seven API gaps to bridge.
- A reverse-proxy API auth security boundary to get exactly right.

Verdict: **Recommended.**

#### Option D — Build from scratch

A serious GitHub alternative needs, at minimum:

- Git smart HTTP and SSH with correct pack negotiation, auth and LFS.
- Repository storage, permissions, branch protection and merge semantics.
- Pull request diff engine, line mapping, reviews and threaded comments.
- CI workflow execution and runner isolation.
- Webhooks, notifications, search, OAuth/SSO, admin, migration tools and backups.

Building this is a multi-year effort for a small team, with very high security downside if any piece is wrong. We already have a mature implementation available.

Verdict: **Not viable for this product stage.**

#### Option E — Use Gitea or GitLab as the engine

- **Gitea** is a close alternative to Forgejo: MIT-licensed, Go, mostly compatible API, single binary. If the GPLv3+ licence or Forgejo governance becomes a blocker, Gitea is the natural fallback. Building against a Gitea-compatible adapter keeps that door open.
- **GitLab CE** has a broader enterprise API and CI, but the official installation baseline is 8 vCPU / 16 GB RAM for a single node, with several stateful services. That is the opposite of the “easy to self-host on one small machine” requirement. It is viable for a larger enterprise deployment, not for ForgeLite V1.

Verdict: **Gitea = compatibility fallback; GitLab = not the right engine for this product.**

#### Approach scoring

Scores are directional, not a substitute for the Phase 0 spike.

| Approach | Design fidelity | Time to V1 | Ops simplicity | API coverage | Upgrade/maintenance | Licence fit | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fork UI/templates | Medium | Medium | Medium | High | Very low | Low | Reject |
| Fork backend, own UI | High | Low | Low | High | Low | Low | Last resort |
| Forgejo + SPA/BFF | High | High | Medium | High | High | High | **Choose** |
| Build from scratch | High | Very low | Low | Low | Very low | High | Reject |
| GitLab backend + SPA | High | Low | Very low | Very high | Medium | Medium | Reject for V1 |
| Gitea + SPA/BFF | High | High | Medium | High | High | Very high | Fallback |

---

## 4. Product scope and parity contract

### 4.1 V1 scope

V1 must cover the prototype's product surfaces with real Forgejo data.

#### Identity and shell
- OIDC sign-in through Forgejo, including existing SSO/OIDC configuration in Forgejo.
- Server-side session cookie; no OAuth or session bearer token accessible to JavaScript. PATs are a deliberate one-time-reveal exception.
- Organisation/user switcher, repo breadcrumbs, global search, notifications, profile and theme.
- User profile page with owned repositories and recent public activity from Forgejo APIs.
- Command palette over repositories, issues, pull requests, cached files, recent commits and actions.
- Keyboard shortcuts (`Mod+K`, `T`, `/`, `?`, `G` sequences, `J/K`, `Shift+D`).
- Global unread notification count and read/unread state.
- Responsive shell and both themes.

#### Repository and code
- Repository creation with owner, visibility, default branch, README/licence/.gitignore options and a first-push guide.
- Repository overview, branch/tag switcher, commit banner, commit history.
- Directory tree and directory table with real last-touched commit metadata.
- File viewer with syntax highlighting, line selection, deep links, copy permalink, raw mode and blame.
- README rendering with safe Markdown and relative-link rewriting.
- Create/edit/delete file with commit message; branch creation; empty-repo onboarding.
- Clone/checkout popover with HTTPS and SSH URLs; LFS-aware raw links where applicable.
- Real repository permissions and private-repo 404/403 behavior.

#### Issues
- List and search, open/close, create, edit title/body, comments, labels, assignees, milestones.
- Reactions and subscriptions where the API supports them.
- Empty states, permission states and keyboard navigation.

#### Pull requests and review
- Repository PR list with state tabs, search, author, labels, sort, pagination and empty states.
- PR detail with conversation, commits, checks and files changed.
- Unified and split diff, per-file collapse, whitespace handling (backed by a BFF-generated whitespace-aware diff where the spike proves it, otherwise explicitly deferred), viewed state (persisted per user in ForgeLite).
- Inline line and file comments, Markdown preview, replies, edit/delete, resolve/unresolve.
- Submit review as Comment, Approve or Request changes; dismiss a review where permitted.
- Merge with merge commit, squash, rebase, optional delete branch, blocking reasons and error handling.
- Close/reopen PR, mark ready for review, request reviewers, edit assignees/labels/milestone.
- Reaction support where API allows.

#### Actions
- Real workflow run list with filters, status, branch, SHA, event, actor and duration.
- Run detail with dependency graph, job and step metadata, ANSI logs, log search, jump-to-error, copy/download log.
- Rerun all jobs, rerun an individual job and its dependent jobs, cancel run and workflow dispatch; all with real backend state and permission errors. Do not label a run-wide rerun as “failed only”: Forgejo has no failed-only run rerun. Job rerun also runs dependent jobs, so the confirmation copy must say so.
- Real-time-ish log updates via BFF streaming from Forgejo's job log endpoints.

#### Settings
- Repository general settings (name/description/topics/default branch/features/merge settings).
- Organisation overview and member/team/repository-access management (minimum viable; deeper org profile can follow).
- Repository import can link to Forgejo's migration flow in V1; a first-party import wizard is a later addition.
- Branch protection, collaborators/teams, deploy keys, secrets and variables.
- Webhooks: add/edit/delete, enable/disable, delivery history inspector and test delivery (via BFF relay).
- Personal access tokens: create with scopes and expiry, one-time reveal, list, revoke, delete (via private reverse-proxy API auth). Scope labels and values map 1:1 to Forgejo's actual token scope categories; do not invent a parallel scope system.
- SSH and GPG keys management; OAuth applications where appropriate.
- Appearance and notification preferences stored by ForgeLite for a consistent UX.

#### Instance admin
- Version/update status from Forgejo.
- Users, organisations, runners, quota and cron views from admin APIs.
- Service health derived from real probes (BFF, Forgejo, database, cache, object storage, runners).
- Storage and queue metrics where the deployment can collect them; no invented numbers.
- Admin-only guards; 403 for non-admins.

### 4.2 Deliberate product changes from the prototype

These are not cosmetic; they align the product with the real backend:

| Prototype | Production |
| --- | --- |
| Mock `.forgelite.yml` pipeline file | Forgejo Actions workflows in `.forgejo/workflows/*.yml` (or fallback `.github/workflows`). UI copy is updated to match. |
| ForgeLite version 1.8.3 | Show **ForgeLite** version separately from the **Forgejo** version; never fake Forgejo. |
| Generated initial avatars | Forgejo avatar URLs via `/avatars/{username}` or repository avatars. Local fallback avatars remain for missing images. |
| Fully client-side Markdown | Server-rendered/sanitised Markdown from Forgejo where available, with a safe client fallback. Mentions, links, attachments and custom renderers must match Forgejo semantics. |
| Session-only PR viewed state | Stored per-user in the BFF so it survives navigation and reloads. |
| Session-only reactions/prefs | Persisted per-user in the BFF. |
| Mock webhook inspector | Real BFF relay deliveries or the upstream delivery API if it lands. |
| “Re-run failed jobs” | Forgejo has no failed-only run rerun. Offer “Re-run all jobs” and “Re-run this job and dependents”; the UI must say what will run. |
| Whitespace toggle always available | Only if the BFF git worker can produce a correct whitespace-aware diff; otherwise defer and say so. Not a server-side raw-diff option. |
| Mock admin health metrics | Real probes and real runner/queue data. |
| Demo data always present | Real data by default; a clearly labelled `DEMO_MODE` can remain for screenshots and marketing. |
| Single app domain in clone URLs | Configurable public Git domain (recommended `git.example.com`), consistent with Forgejo. |

### 4.3 Out of scope for V1 but designed for later

- Full-text code search.
- In-browser IDE/editing experience beyond edit/create file.
- Package registry UI and release asset management.
- Projects/boards, wiki, discussions UI.
- Pull request merge queues and stacked PRs.
- Federation, mirroring UI, and Forgejo’s social features.
- Native mobile apps.
- Multi-region HA.

---

## 5. Architecture

### 5.1 System diagram

```mermaid
flowchart LR
    Browser["Browser<br/>ForgeLite SPA"] -->|HTTPS + session cookie| Edge["Caddy / TLS<br/>app.example.com"]
    Edge --> Web["ForgeLite Web<br/>static + BFF Node"]
    Web -->|private API + X-WEBAUTH-USER| Forgejo["Forgejo<br/>unmodified"]
    Web -->|read-only volume| GitWorker["git worker<br/>(blame / index)"]
    Web --> DB[("PostgreSQL<br/>BFF state")]
    Web -. optional .-> Cache[("Valkey")]
    Forgejo --> RepoDB[("PostgreSQL<br/>Forgejo")]
    Forgejo --> Volume["Bare repositories<br/>forgejo-repositories"]
    Forgejo --> Object[("S3 / MinIO<br/>LFS, artifacts")]
    Forgejo --> Runner["Forgejo Runner<br/>rootless + isolated"]
    GitUser["git CLI / SSH / IDE"] -->|HTTPS: git.example.com<br/>SSH: git.example.com:2222| EdgeGit["Caddy / TLS<br/>git.example.com"]
    EdgeGit --> Forgejo
    Forgejo -->|signature| WebhookRelay["BFF webhook ingest"]
    WebhookRelay --> Web
```

### 5.2 Components

| Component | Responsibility | State |
| --- | --- | --- |
| Forgejo | Git data, permissions, repositories, PRs, issues, reviews, Actions, webhooks, notifications, users/orgs/teams, LFS, packages | Source of truth |
| ForgeLite Web | React SPA: all product screens, design system, client cache, keyboard layer | Ephemeral |
| ForgeLite API (BFF) | Auth session, Forgejo API gateway, data aggregation, caching, SSE, webhook relay, custom metadata, telemetry proxies | Small PostgreSQL database + optional Redis |
| Git worker | Blame and repository metadata for indexes, run on read-only repository volume | Ephemeral / cached |
| Caddy | TLS, HSTS, compression, route separation, header stripping | Config only |
| Forgejo Runner | Executes workflows; rootless, isolated, separate host or namespace in production | Ephemeral job state |
| PostgreSQL | Forgejo data in team profile; BFF state in separate database | Persistent |
| S3/MinIO | Forgejo LFS, packages, archives and Actions artifacts in team profile | Persistent |
| Valkey/Redis | Optional BFF cache, SSE fan-out, rate limiting, queues | Ephemeral |

### 5.3 Deployment topology and URLs

#### Recommended default: two hostnames

| Public endpoint | Route |
| --- | --- |
| `https://app.example.com` | ForgeLite SPA; `/api/*` to BFF; auth routes |
| `https://git.example.com` | Forgejo Git smart HTTP and LFS; OAuth login/authorize endpoints; optional admin fallback |
| `git@git.example.com` SSH | Forgejo SSH (port 22 or 2222) |
| Internal `http://forgejo-api:3000` | Forgejo API, reachable only from the BFF on the dedicated API network; Caddy sees only Git/OAuth paths on the edge network |

Why two hostnames:

- Git smart HTTP and SSH are easier to separate from the SPA.
- OAuth login can live on the Forgejo host without contaminating the app origin.
- We avoid brittle path rewriting of Git endpoints and `ROOT_URL` subpath assumptions.
- TLS via Caddy is automatic for both names.
- The public edge can deny direct `/api/` access to Forgejo while still allowing `/login/oauth/*`, `/user/login`, assets and Git paths.

A single-origin deployment may be offered later for customers who cannot use two hostnames. It should be validated in the spike before being promised; path routing Git smart HTTP and OAuth redirects is more fragile than the two-host split.

#### Clone URLs generated by ForgeLite

```
https://git.example.com/{owner}/{repo}.git
ssh://git@git.example.com:2222/{owner}/{repo}.git
```

The app configuration supplies `PUBLIC_GIT_URL` and `PUBLIC_SSH_PORT`. The UI never derives the clone host from `window.location`.

Forgejo's own web UI is not the product UI. Prefer keeping it reachable only from an internal network or VPN as an operator escape hatch. If it must be public, brand it consistently and document that it is a fallback; do not build ForgeLite features that depend on its templates.

### 5.4 Request flows

#### Sign-in

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as ForgeLite BFF
    participant F as Forgejo
    B->>A: GET /api/session
    A-->>B: unauthenticated
    B->>A: GET /auth/login
    A->>B: redirect to Forgejo OAuth authorize (state + nonce + PKCE)
    B->>F: /login/oauth/authorize
    F->>B: user logs in / consents
    F->>A: redirect /auth/callback?code
    A->>F: exchange code (client secret + PKCE)
    F-->>A: id_token + access/refresh tokens
    A->>A: verify id_token; read preferred_username; discard access/refresh
    A->>F: GET /api/v1/user via X-WEBAUTH-USER
    A->>A: create server-side session
    A-->>B: set HttpOnly __Host cookie; redirect to app
```

Key point: the Forgejo OAuth token is used only to prove identity and may be immediately discarded. The BFF then uses its trusted reverse-proxy API identity header for all server-side calls.

#### Read a pull request diff

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as BFF
    participant F as Forgejo
    B->>A: GET /api/pulls/142?include=diff
    A->>F: GET /pulls/142 + raw diff + files
    F-->>A: PR metadata + raw unified diff
    A->>A: parse/normalise hunks, cache by head SHA
    A-->>B: DTO with metadata, file list, hunks
```

The BFF caches parsed diff results keyed by repository, PR number, base/merge-base SHA, head SHA and whitespace mode. A base-branch advance can change the diff even when the head is unchanged. Mutations (new commits, review state) invalidate the relevant cache entries.

#### Stream CI logs

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as BFF
    participant F as Forgejo
    B->>A: GET /api/actions/jobs/123/logs (SSE)
    A->>F: GET job log with Range or plain text
    F-->>A: log chunk
    A-->>B: event: log, data: {offset, lines}
    A->>F: poll for appended bytes / job state
    A-->>B: event: complete, data: {conclusion}
```

Forgejo's job log endpoint supports Range requests, step filtering and NDJSON output in recent versions. The BFF can therefore stream appended log content rather than inventing a separate log protocol.

### 5.5 Authentication and authorisation

#### Recommended: Forgejo OIDC identity (id_token only) + private reverse-proxy API auth

**Browser-side**

- Server-side session identified by an opaque, high-entropy cookie.
- Cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-` prefixed, scoped to the app origin.
- CSRF token required for all state-changing requests; additionally verify `Origin`/`Sec-Fetch-Site`.
- No Forgejo OAuth access/refresh token, OAuth code or session bearer token is ever stored in the browser. The only exception is a user-created PAT, which is deliberately revealed once by explicit user action, never persisted, never logged, and protected by step-up authentication.
- Session records contain login, display name, avatar identity, admin flag and expiry.
- Idle and absolute session timeouts; logout destroys the session.
- The `id_token` is used once during callback; the access token returned in the same response is ignored and discarded without being used or stored.

**BFF-to-Forgejo**

- Enable `ENABLE_REVERSE_PROXY_AUTHENTICATION_API = true` in Forgejo.
- Forgejo only honours the reverse-proxy header when the request comes from an address listed in `REVERSE_PROXY_TRUSTED_PROXIES`. Give the BFF a fixed address on the private network and trust only that address (for example `172.30.0.10/32`). Do not trust a broad public or container range. For multiple BFF replicas, use a dedicated BFF-only subnet or per-replica addresses, not the whole Docker bridge range.
- BFF adds the configured reverse-proxy header (default `X-WEBAUTH-USER`) with the authenticated user's Forgejo login.
- BFF constructs outbound headers from an allowlist derived from the server-side session. It never forwards arbitrary inbound browser headers, cookies or identity headers.
- The OAuth access token is never used as a bearer credential; all Forgejo API calls use the reverse-proxy identity.
- Forgejo remains the authority for every permission decision.
- The Forgejo API is reachable only from the BFF on a dedicated private network and is never exposed directly to the public. The public edge strips any client-supplied `X-WEBAUTH-*` headers and blocks `/api/` on the Git host.
- The reverse proxy authentication mode is explicitly documented by Forgejo as requiring the proxy to prevent CSRF; the BFF is the only caller, and it validates CSRF on browser requests before making any call.

**Fallback: non-admin OAuth bearer mode (overlay only)**

For “overlay” deployments against an existing Forgejo:

- **Preferred:** the administrator enables reverse-proxy API auth restricted to BFF addresses; behaviour is then identical to the managed deployment.
- **Fallback:** use an OAuth application that is **not** an instance-wide admin application (for example a user-owned app owned by a dedicated non-admin service account), store encrypted refresh tokens server-side and use bearer tokens for API access. Feature-gate PAT management (Forgejo requires Basic or reverse-proxy auth for token endpoints).
- If neither path is available, do not offer the overlay mode. Do not run a production BFF with an admin-capable OAuth access token.

The managed deployment should use the reverse-proxy mode. The overlay mode exists for adoption but must surface its limitations clearly.

**Service identity**

- Normal user requests always use the user's own reverse-proxy identity. Do not route user actions through an all-powerful service account.
- A dedicated Forgejo service account is allowed only for system tasks that have no user context: global webhook registration, index reconciliation and health probes. Give it the least privilege that permits those tasks, store its credential encrypted, rotate it, and never expose it to the browser.
- Global webhook registration may require site-admin rights. Prefer a short-lived bootstrap credential for that one-time task over a permanent admin token; per-repository hooks and polling cover the runtime path.
- If the deployment does not need global webhooks or background indexing, omit the service account entirely.

**Roles**

- Forgejo is the source of truth for site admin and repository permissions.
- The BFF does not maintain a parallel role table. It caches the `is_admin` flag per session for UI affordances, but re-checks sensitive admin endpoints server-side.
- ForgeLite-specific admin endpoints (system health, webhook relay configuration, instance settings) require a fresh Forgejo admin check.

**Login presentation**

The first login will show Forgejo's login/consent page on the Git host. To reduce brand discontinuity:

- Set Forgejo `APP_NAME` to a product name such as “ForgeLite Identity”.
- Use a matching logo/appearance where Forgejo's supported settings allow it, without relying on unsupported template modifications.
- Add a ForgeLite “Continue with ForgeLite” screen before the redirect, explaining that authentication is handled by the Forgejo account system.
- If SSO is configured in Forgejo, the Forgejo login page delegates to the configured OIDC provider, so enterprise SSO still works.

This is an intentional compromise: identity is Forgejo's domain, product UI is ours.

### 5.6 BFF responsibilities

The BFF is not a second forge. Its responsibilities:

1. **Session/auth bridge:** OAuth callback, server-side sessions, CSRF, logout.
2. **API gateway:** typed Forgejo API calls with the authenticated user's reverse-proxy identity, request coalescing, retries and mapping errors.
3. **Aggregation:** dashboard, search, command palette, PR checks, combined issue/PR timelines, repo overview.
4. **Normalisation:** convert Forgejo DTOs into stable ForgeLite contracts; isolate API-version differences.
5. **Caching:** HTTP ETag pass-through and Redis/Postgres caches for trees, diffs, search results and expensive aggregates.
6. **Streaming:** SSE for CI logs and notification counts; server-side polling and backpressure control.
7. **Custom metadata:** persisted viewed files, review-thread fallback resolution, recent items, preferences.
8. **Webhook relay:** internal hook ingest, signature verification, forwarding, durable delivery log and tests.
9. **Indexes:** file paths and recent commit metadata for the command palette.
10. **Admin telemetry:** probes and metrics aggregation for the instance dashboard.

Explicit non-responsibilities:

- Storing Git objects or repo data.
- Implementing Git transport.
- Replacing Forgejo's ACL engine.
- Executing CI jobs.
- Reimplementing issue/PR storage.

### 5.7 Proposed BFF data model

All tables live in a separate database from Forgejo. The schema below is PostgreSQL; the smallest profile may use SQLite with equivalent types and a simpler file-search index, accepting reduced search capability.

```sql
-- Opaque server-side sessions. Only a hash of the session id is stored.
create table web_session (
  id_hash           text primary key,
  forgejo_login     text not null,
  forgejo_user_id   bigint not null,
  is_admin          boolean not null default false,
  csrf_secret_hash  text not null,
  created_at         timestamptz not null,
  last_seen_at       timestamptz not null,
  expires_at         timestamptz not null
);

-- User-visible preferences and UI state that Forgejo does not store.
create table user_preference (
  forgejo_user_id bigint primary key,
  theme           text not null default 'dark',
  density         text not null default 'comfortable',
  reduced_motion  boolean not null default false,
  recent_items    jsonb not null default '[]'::jsonb
);

create table viewed_file (
  forgejo_user_id bigint not null,
  repo_id         bigint not null,
  pr_index        integer not null,
  head_sha        text not null,
  path            text not null,
  viewed_at       timestamptz not null,
  primary key (forgejo_user_id, repo_id, pr_index, head_sha, path)
);

-- Temporary shim while Forgejo versions lack the native resolve API.
create table review_thread_resolution (
  repo_id         bigint not null,
  pr_index        integer not null,
  root_comment_id bigint not null,
  resolved        boolean not null,
  resolved_by     bigint not null,
  resolved_at     timestamptz not null,
  primary key (repo_id, pr_index, root_comment_id)
);

-- File-path index for the command palette and file finder.
create table file_index (
  repo_id         bigint not null,
  ref_name        text not null,
  path            text not null,
  language        text,
  size_bytes      bigint,
  updated_at      timestamptz not null,
  primary key (repo_id, ref_name, path)
);
create index file_index_path_trgm on file_index using gin (path gin_trgm_ops);

-- Recent commit index for cross-repo command palette results.
create table commit_index (
  repo_id         bigint not null,
  sha             text not null,
  short_sha       text not null,
  author_login    text not null,
  message         text not null,
  committed_at    timestamptz not null,
  primary key (repo_id, sha)
);

-- ForgeLite-managed webhooks; the Forgejo hook points at the relay ingest URL.
create table relay_webhook (
  id                    bigint generated always as identity primary key,
  repo_id               bigint not null,
  owner_login           text not null,
  forgejo_hook_id       bigint not null,
  target_url            text not null,
  ingest_secret_enc     bytea not null,
  target_secret_enc     bytea not null,
  events                text[] not null,
  active                boolean not null default true,
  created_at            timestamptz not null,
  created_by            bigint not null,
  unique (repo_id, forgejo_hook_id)
);

create table webhook_delivery (
  id              bigint generated always as identity primary key,
  webhook_id      bigint not null references relay_webhook(id) on delete cascade,
  delivery_uuid   text not null,
  event           text not null,
  request_headers jsonb not null, -- redacted before storage
  request_body    text not null,
  response_status integer,
  response_headers jsonb,
  response_body   text,
  duration_ms     integer,
  attempt_count   integer not null default 0,
  status          text not null, -- pending | delivering | success | failed
  next_attempt_at timestamptz not null default now(),
  locked_at       timestamptz,
  locked_by       text,
  last_error      text,
  created_at      timestamptz not null,
  completed_at    timestamptz,
  unique (webhook_id, delivery_uuid)
);
create index webhook_delivery_due_idx on webhook_delivery (status, next_attempt_at);
create index webhook_delivery_retention_idx on webhook_delivery (created_at);
```

Notes:

- `web_session` should be cleaned up by a scheduled job.
- `forgejo_hook_id` maps the upstream hook to the relay configuration; `ingest_secret_enc` verifies Forgejo-to-BFF payloads and `target_secret_enc` signs BFF-to-target deliveries. Keep them separate and rotate independently.
- Use `delivery_uuid` for idempotency. The relay worker claims due rows with `SELECT … FOR UPDATE SKIP LOCKED`-style locking, records every attempt, applies exponential backoff and gives up to the failed state. The delivery history is the source for the inspector.
- Encrypt webhook secrets and, only in the overlay fallback, OAuth refresh tokens with AES-256-GCM; keep the key in a secret manager or environment file with restrictive permissions. The recommended managed deployment stores no OAuth tokens.
- Use `pg_trgm` only when the file index is PostgreSQL-backed. At larger scale, move to a dedicated search engine rather than overloading the primary database.
- The BFF should not index private repository data globally unless permissions are checked on every query or the index is tenant-separated. For self-hosted single-tenant deployments, a single index is fine; permissions still need enforcement on results.

### 5.8 BFF HTTP contract

Use OpenAPI for the BFF and generate the frontend client from it. Keep DTOs UI-shaped rather than leaking raw Forgejo payloads.

Representative routes:

| Route | Purpose |
| --- | --- |
| `GET /api/session` | Current user, CSRF token, instance capabilities |
| `POST /api/auth/logout` | Destroy session |
| `GET /api/dashboard` | Aggregated stats, review queue, assigned issues, recent activity |
| `GET /api/search?q=&types=` | Unified command-palette search |
| `GET /api/repos/:owner/:repo/overview` | Repo metadata, branches, tags, latest commit |
| `GET /api/repos/:owner/:repo/tree?ref=&path=` | Directory tree and directory table data |
| `GET /api/repos/:owner/:repo/file?ref=&path=` | File content metadata and safe raw content reference |
| `GET /api/repos/:owner/:repo/blame?ref=&path=` | Blame lines with commit metadata |
| `POST /api/repos/:owner/:repo/contents` | Create/update/delete file and commit |
| `GET /api/pulls/:owner/:repo?state=&q=` | PR list |
| `GET /api/pulls/:owner/:repo/:number?tab=` | Aggregated PR detail |
| `GET /api/pulls/:owner/:repo/:number/diff?whitespace=` | Normalised diff |
| `POST /api/pulls/:owner/:repo/:number/threads` | Create inline thread |
| `POST /api/pulls/:owner/:repo/:number/reviews` | Submit review |
| `POST /api/pulls/:owner/:repo/:number/merge` | Merge |
| `GET /api/actions/runs?repo=` | Run index |
| `GET /api/actions/runs/:id` | Run detail |
| `GET /api/actions/runs/:id/events` | SSE log/status stream |
| `POST /api/actions/runs/:id/rerun` | Rerun all jobs |
| `GET /api/notifications` | Inbox |
| `PATCH /api/notifications/:id` | Read/unread |
| `GET /api/settings/...` | Repo, account and admin settings |
| `POST /api/admin/...` | Admin-only operations |

These are ForgeLite routes; the BFF translates them to the repo-scoped Forgejo endpoints in Appendix A. In particular, `/api/actions/*` is a ForgeLite convenience namespace, not a claim that Forgejo exposes repo-less Actions endpoints.

Conventions:

- Same-origin only; no wildcard CORS.
- Cookies are the only browser credential.
- Errors use `{ error: { code, message, fieldErrors?, upstreamStatus? } }`.
- Pagination is normalised with `page`, `perPage`, `total` and `hasMore`; upstream page/limit is hidden from the SPA.
- All mutating endpoints require `X-CSRF-Token`.
- Rate-limit sensitive routes at Caddy and in the BFF.
- Use ETags / `If-None-Match` for file, tree and diff reads.
- Upstream timeouts are short and mapped to actionable UI states; never leave a request hanging indefinitely.

### 5.9 Frontend architecture

The current prototype is a strong visual and interaction reference. Productionise it rather than replacing it.

**Keep**

- Design tokens, typography, colour system and component vocabulary.
- The app shell, repo masthead, repository tabs and page-level navigation.
- Command palette, keyboard model, notification drawer and modal patterns.
- Code viewer visual language, diff viewer, PR review composition and settings layout.
- Both themes and responsive breakpoints.
- The prototype's accessibility improvements (focus trapping, labels, reduced motion).

**Replace**

- `src/data/*` mock modules with typed BFF queries and mutations.
- `AppContext` as a mock-store replacement with server-state hooks and a much smaller UI-state context.
- Client Markdown parser with server-rendered, sanitised Markdown for fidelity and security.
- Textarea file editor with a production editor (CodeMirror 6 or Monaco) if in-browser editing remains.
- Custom line highlighter with Shiki (web worker) or a similarly robust tokeniser; keep the same token colours.
- Static avatars with Forgejo avatar URLs and local fallbacks.
- Session-only PR viewed state with BFF-persisted state.

**Add**

- Login/SSO entry screen and callback states.
- Permission-aware UI: 403/404 states, disabled actions with reasons, admin-only routes.
- Error boundaries, retryable query states, offline/connection banners.
- Pagination and virtualisation for large lists/diffs/logs.
- Feature flags for capabilities that vary by Forgejo version or deployment mode.
- A real command-palette index and server-side fuzzy search.
- Telemetry for frontend errors and performance (opt-in, self-hosted).

**Recommended frontend stack**

- React 19 + TypeScript strict + Vite.
- TanStack Router for URL state and code-split routes.
- TanStack Query for server state, request deduplication, cache invalidation and optimistic updates.
- `openapi-fetch` or generated typed client from the BFF OpenAPI contract.
- Shiki in a web worker for syntax highlighting, with lazy grammars.
- Virtualised diff/log lists (`@tanstack/react-virtual` or equivalent).
- DOMPurify for any client-rendered Markdown; prefer server-rendered Markdown.
- Playwright for E2E, Vitest for units and contract adapters.
- No additional UI framework; the current design system remains the source of visual truth.

**Rendering strategy**

V1 remains an SPA. Authenticated developer tools do not need SSR. Public repository pages may eventually benefit from SSR/SEO, but that is a separate product initiative. This avoids a Node/React server rendering layer in the already non-trivial deployment.

### 5.10 Caching and real-time strategy

#### Caching

**Authorization precedes cache use.** A cache must never become an ACL bypass.

- Repository-scoped data is served only after an authorization check against Forgejo, or against a short-lived (≤ 30 s) positive ACL lease keyed by the acting user and repo. An expired lease means re-check.
- Shared caches key immutable repository objects by `repo_id` and SHA, but the request still passes authorization before the cache lookup; the shared bytes are not proof of access.
- User-specific data (notifications, tokens, preferences, viewed files, admin views) is keyed by user and never shared.
- Search-index queries filter results to repositories the caller can currently access; the index is not a permission oracle.
- ACL changes and repository visibility changes invalidate relevant leases and search visibility; do not depend only on TTLs.
- Public, explicitly anonymous repository pages may use a separate public cache path, but private repositories must never enter it.

| Data | Cache | Invalidation |
| --- | --- | --- |
| Session/user | Server session + small in-memory cache | Logout, role changes |
| Repo metadata | BFF memory/Redis, 30–120 s | Push events, repo update webhooks |
| Branch/tag lists | 30–60 s | Push/ref webhook |
| File trees | Keyed by repo + ref + tree SHA; long TTL | Ref update event |
| File content | Keyed by blob SHA; immutable | No invalidation needed |
| Blame | Keyed by repo + commit SHA + path (not blob SHA); long TTL | Force-push/rewrite, ignore-revs config change |
| PR metadata | 15–60 s | Review/comment/merge webhooks; user mutation |
| PR diff | Keyed by PR + base/merge-base SHA + head SHA + whitespace mode | Head or base SHA change |
| Commit/status | 30–120 s during active runs | Workflow run events |
| Search index | Durable Postgres + in-memory hot set | Push webhooks and periodic reconciliation |
| Dashboard aggregate | Per user, 15–30 s; only counts repositories the user can access | Relevant events; membership/ACL changes |

Use If-None-Match/ETag from Forgejo where available. Prefer cache keys based on immutable SHAs (tree SHA, blob SHA, head SHA) so correctness is easy to reason about, while keeping the authorization dimension outside the immutable-content key. Add `blame` to the cache table keyed by commit SHA, not blob SHA (see Gap A).

#### Real-time

- Use SSE from BFF to browser for CI logs/status and unread notification counts.
- Use a global Forgejo webhook to BFF for event invalidation and live UI updates; fall back to polling when webhooks are unavailable, misconfigured or delayed.
- For multi-instance BFF deployments, fan out events over Postgres LISTEN/NOTIFY, Redis Pub/Sub or a queue; do not rely on in-process memory.
- SSE connections are authenticated, per-user and permission-checked; never broadcast a log or notification to the wrong user.
- Limit concurrent SSE connections per user and close slow clients rather than buffering unbounded logs.

### 5.11 Performance design

#### Frontend budgets

| Metric | Budget |
| --- | --- |
| Initial shell JS (gzip) | ≤ 200 KB |
| Route JS, first repository view | ≤ 350 KB, excluding lazy highlighting grammars |
| Cached code-file route TTI | ≤ 500 ms on a mid-range laptop |
| LCP on dashboard | ≤ 2.0 s on 10 Mbps / 4× CPU |
| INP | ≤ 200 ms |
| CLS | ≤ 0.1 |
| Diff scroll | 60 fps for 2k visible lines via virtualisation; no full render of >10k lines at once |
| Log streaming render | Batch DOM updates; max 200 DOM rows visible; virtualise the rest |

Techniques:

- Route-level code splitting; no mock data in production bundles.
- Prefetch repo metadata and tree on hover/focus in lists.
- Defer Shiki language grammars; highlight visible lines only.
- Cache immutable data aggressively; use service-worker precache only for the shell if desired.
- Use optimistic updates for comments/reviews, reconciled by revalidation on success.
- Abort stale requests when navigating quickly.
- Avoid rendering entire large diffs at once; virtualise by hunk or file.
- Avoid N+1 upstream calls from the browser; aggregate in the BFF.

#### Backend budgets

- BFF p95 < 300 ms for cached aggregates; < 900 ms for uncached PR diff assembly on a 1,000-line PR.
- Forgejo API calls use connection pooling and bounded concurrency.
- Use gzip/Brotli/Zstd at the edge.
- Limit blob responses above a threshold; serve raw files via a signed/proxied route with range support.
- For large diffs, return file metadata first and lazy-load hunks per file.
- Enforce hard limits on blame and log payloads, with “download full log” fallback.
- The directory table's last-touched-commit column is a hidden N+1: do not issue one upstream `/commits?path=` call per file from the browser. Batch it in the BFF/git worker and cache the result by tree SHA and path, or hydrate the column lazily as rows become visible.
- Cache parsed diff structures and review-thread groups by the base/merge-base and head SHAs; invalidate when either side moves, not on every page view.

#### Capacity planning targets (validate with load tests)

| Profile | Users | Suggested host | Data services |
| --- | --- | --- | --- |
| Hobby / small team | ≤ 20 | 2 vCPU, 2–4 GB RAM, 40 GB SSD | Forgejo SQLite or Postgres; BFF SQLite/Postgres; local storage; one runner |
| Team | ≤ 200 | 4 vCPU, 8 GB RAM, 120+ GB SSD | PostgreSQL, optional Valkey, S3/MinIO, two runner instances |
| Larger org | 200+ | Separate DB/storage/runner hosts | Managed Postgres, object storage, multiple BFF replicas, runner pools; validate Forgejo HA separately |

These are starting points to benchmark, not vendor-backed guarantees.

---

## 6. Hosting, operations and security

### 6.1 Deployment profiles

#### Profile 1 — “ForgeLite Box” (default, easy host)

One host, Docker Compose, two DNS names, Caddy:

- Forgejo (rootless container)
- ForgeLite Web + BFF (one image)
- PostgreSQL (Forgejo database)
- BFF database (could use the same PostgreSQL server, separate database)
- Forgejo Runner
- Caddy
- Optional MinIO/S3 for LFS and artifacts
- Optional Valkey

Target: a small engineering team that wants a reliable, low-maintenance instance.

#### Profile 2 — “Connect existing Forgejo” (overlay)

Users already run Forgejo; deploy only ForgeLite Web/BFF and Caddy (or integrate into their proxy). Requirements:

- Forgejo v17+ with API access.
- An OAuth application for ForgeLite.
- Forgejo API reverse-proxy auth enabled and restricted to the BFF, for full functionality.
- Dedicated Git repository volume mounted read-only for blame/indexing (never the Forgejo data/config volume), or accept no blame.
- This mode is powerful for adoption but more configuration-sensitive. Show capability checks in the setup wizard; degrade explicitly where requirements are missing.

#### Profile 3 — Kubernetes / Helm

Not part of V1 GA, but the BFF is stateless and the architecture is compatible with a Helm chart, external PostgreSQL, S3 and runner autoscaling. Do not claim Forgejo HA until it has been validated with the specific deployment topology.

### 6.2 Installation experience

Desired first-run flow:

1. User runs `docker compose up -d` with a generated `.env` or an install script.
2. Caddy obtains certificates for `app.example.com` and `git.example.com`.
3. The installer bootstraps the Forgejo site administrator through the Forgejo CLI with a random password printed once (or asks the operator to create the admin manually), then creates a short-lived bootstrap credential for the wizard.
4. A setup wizard verifies Forgejo is reachable and healthy, creates the OAuth application (prefer a non-admin-owned app where Forgejo permits cross-user authorization; otherwise an instance-wide app used strictly for id_token issuance) plus a separate least-privilege service account for background tasks, stores secrets in the BFF secret store, and revokes the bootstrap credential.
5. Wizard displays the Git clone URLs and a first repository onboarding screen.
6. The first user signs in through Forgejo OIDC and lands on the ForgeLite dashboard.

The wizard must never invent an admin password or silently reuse a default. A manual path must exist for operators who do not want an installer-managed credential: create the admin, register the OAuth app, paste the client ID/secret, and provide a one-shot service token.

The installer should generate and protect:

- OAuth client secret
- BFF session signing/encryption keys
- webhook relay signing secret
- database passwords
- Caddy admin/config secrets if used

Never ship default passwords. Support environment-variable-driven setup for automation and print secrets exactly once.

### 6.3 Upgrades

Forgejo:

- Pin an exact `vX.Y.Z` image digest in production; do not use `latest`.
- Read Forgejo release notes and upgrade notes before each major.
- Run database migrations and backups before upgrading.
- Stage the upgrade with a production-like snapshot.
- Run the BFF contract test suite against the new Forgejo version.
- API compatibility is guaranteed within a major; breaking changes require an intentional BFF update and a migration plan.
- Forgejo releases quarterly. Target a patch cadence within days for security fixes and a planned minor/major upgrade each quarter or two, depending on the support window.
- The current LTS v15 is a conservative option if its API surface is sufficient; otherwise use current stable majors and plan for v19 LTS.

ForgeLite:

- BFF migrations are forward-only and tested against a copy of production.
- Deploy BFF and static assets independently of Forgejo.
- Keep feature flags for capability gates tied to the detected Forgejo version.

### 6.4 Backup and restore

Back up all of:

- Forgejo database (or full Forgejo dump).
- Forgejo repository data directory.
- Forgejo configuration and secret files.
- LFS, packages, attachments and artifacts in object storage.
- BFF database (sessions can be lost; user preferences, webhook relay history, thread-state shims and local metadata matter).
- Deployment configuration and TLS certificates/secrets.

Requirements:

- Nightly automated backups to a separate location.
- Encrypted at rest and in transit.
- Test a full restore before GA and quarterly thereafter.
- Document RPO/RTO per deployment profile.
- Do not back up only the database and forget Git repositories or object storage.

Forgejo's own docs cover database, repositories, storage, queues, configuration, indexers and logs; the ForgeLite backup runbook must add BFF state and deployment secrets.

### 6.5 Security baseline

#### Threat model summary

| Asset | Threat | Primary mitigation |
| --- | --- | --- |
| Git repositories and private code | Cross-tenant access, token theft | Forgejo ACLs on every call; no public API; no browser tokens |
| User sessions | Session hijack, CSRF, fixation | `__Host-` HttpOnly cookies, CSRF tokens, rotation, idle/absolute expiry |
| Forgejo API trust boundary | Header spoofing, SSRF | Private network, edge header stripping, no public API route, egress controls |
| Admin capability | Privilege escalation through BFF | Re-check `is_admin` server-side; no role cache trusted for mutations |
| Webhook secrets and payloads | Leakage, SSRF, replay | Encrypted secrets, URL validation, signature verification, retention limits |
| CI runners | Remote code execution by design | Rootless/ephemeral isolation, no host mounts, quotas, approval for forks |
| Supply chain | Compromised images/dependencies | Digest pinning, SBOM, scanning, signed releases |

**Trust boundary:** the BFF is the highest-value service because it can act as any signed-in user inside Forgejo. Treat it like an authentication service: minimal image, no shell access from the browser, strict egress, separate secrets, prompt patching and least-privilege runtime.


#### Network and headers

- Forgejo API private only; never exposed through the public edge.
- The public edge strips client-provided `X-WEBAUTH-*` headers on every route.
- TLS with HSTS; HTTP redirects to HTTPS.
- Strong CSP; no inline scripts except nonce/hashes where unavoidable.
- `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`, frame-ancestors restrictions.
- Rate limits are enforced in the BFF per user/IP/route for auth, search, mutations and SSE. Stock Caddy has no built-in rate limiter; edge-level limits require a Caddy plugin, WAF or upstream proxy. Do not claim Caddy rate limiting in the base deployment.
- Same-site cookies, Origin checks, CSRF tokens for mutating requests.

#### Auth and authorisation

- Every BFF route authenticates and resolves a Forgejo user.
- Disable open registration by default for private instances; expose an explicit invitation/registration policy in the setup wizard.
- Validate OAuth `state`, use the exact registered redirect URI, and reject open redirects on post-login return paths.
- Every repository request checks the effective Forgejo permissions; do not rely solely on UI hiding.
- Admin endpoints re-check `is_admin` at request time.
- No OAuth access/refresh tokens, PATs or reverse-proxy identity headers in localStorage, sessionStorage, URLs or logs. Token-response bodies are never logged or traced.
- Sessions rotate on login and privilege changes; logout invalidates server-side state.
- Treat Forgejo reverse-proxy header auth as a root-equivalent trust boundary: only BFF can reach the API, and no public path can inject the header. Construct outbound headers from an allowlist, never by copying the inbound request.
- PAT creation and one-time reveal require a recent session/step-up check and are audited without logging the token value.

#### Webhooks

- Verify Forgejo signatures before accepting relay deliveries.
- Validate outbound URLs and protect against SSRF (private ranges, link-local, metadata endpoints, DNS rebinding) unless an admin explicitly allowlists them.
- Timeouts, response body limits, redirect limits and retry policies.
- Encrypt stored webhook secrets.
- Define a delivery-history retention period (for example 30 days) and redact stored headers before display.
- Never log full secrets or full payloads containing sensitive data.
- Minimise PII in the BFF: store only the identity fields needed for sessions and preferences, and document retention/deletion for webhook payloads and indexes.

#### CI/CD runner isolation

Forgejo Actions run untrusted workflow code. Follow the principle that a workflow is remote code execution by design.

- Use rootless runners, unprivileged containers and ephemeral workers.
- The runner process may need a container runtime socket to create job containers; never expose that socket, host paths or Docker API to the job itself. Dedicated runner hosts are strongly preferred for multi-user or public instances.
- Isolate runners from the Forgejo/BFF hosts and from production credentials. For the small “all-in-one” profile, document the accepted risk and make moving the runner to a separate host a one-line configuration change.
- Require approval for workflows from forks/untrusted contributors.
- Set strict CPU/memory/disk/time quotas and network policies.
- Rotate runner registration tokens and scope runners to the least-needed owner/repo.
- Monitor runner logs and anomalies.

#### Supply chain

- Pin container images by digest in production and scan them.
- Generate SBOMs and sign release artifacts.
- Run dependency audits in CI.
- Keep Node/Python/Go/OS base images patched.
- Use least-privilege tokens in CI.

### 6.6 Observability

- OpenTelemetry traces for browser → BFF → Forgejo, with trace IDs correlated in logs.
- Prometheus metrics:
  - HTTP request rate, latency and errors by route;
  - Forgejo API latency and error rate;
  - session failures and CSRF rejections;
  - SSE connections and dropped clients;
  - cache hit ratio;
  - webhook relay queue depth, delivery failures and retry counts;
  - git worker duration/timeouts;
  - login success/failure.
- Structured JSON logs; no secrets or full tokens.
- Health endpoints:
  - `/healthz` (liveness)
  - `/readyz` (BFF process + BFF database only; do **not** remove the BFF just because Forgejo is down)
  - `/health/upstream` (Forgejo/API and dependency health, for dashboards and degraded-mode UI)
- Dashboards and alerts for:
  - Forgejo unreachable;
  - database/storage pressure;
  - login failure spike;
  - runner offline/queue growth;
  - webhook delivery backlog;
  - BFF 5xx and upstream 403 spikes.
- During a Forgejo outage the BFF stays live and reports upstream degraded. It may serve explicitly public cached pages and private read-only data covered by an unexpired authorization lease; it does not serve uncached private data or perform writes until Forgejo is reachable.
- SLOs and alert thresholds are defined in §6.9; use them as release gates and operations dashboards.

### 6.7 Licensing and commercial notes

- Forgejo v9.0+ is licensed **GPL v3+**. Earlier versions were MIT.
- Running Forgejo unmodified as a separate service and communicating with it over network APIs is very different from distributing a modified Forgejo build. However, this is a legal question; obtain counsel before shipping a commercially licensed product.
- If ForgeLite forks or modifies Forgejo, the combined distribution likely carries GPLv3+ obligations (source availability, licence notices, etc.).
- Keep ForgeLite’s own code separate from Forgejo code where possible. Do not copy Forgejo source into the proprietary frontend/BFF.
- Gitea is MIT-licensed and is a fallback engine if GPLv3+ is a blocker. The BFF should abstract Forgejo/Gitea API differences enough to keep that option viable.
- If the product distributes Forgejo container images or binaries, include the GPL notices and a corresponding-source offer for the Forgejo version shipped. Confirm this with counsel; do not rely on the fact that the service is “only” accessed over a network.
- Check Forgejo's current trademark and branding guidance before launch and do not imply endorsement. This is a brand/legal review item, not a settled conclusion; “ForgeLite” as a separate product name still needs a clearance check.

### 6.8 What “easy to host” means concretely

- One Compose file with clear comments and no mandatory external dependencies for the hobby profile.
- Two DNS records and automatic TLS.
- A setup wizard that validates configuration and prints actionable errors.
- No manual database surgery.
- A documented upgrade path with a preflight check.
- A documented backup/restore and a `forgelite doctor` command.
- Clear capability detection when running against an existing Forgejo.
- A minimal resource footprint when idle; no mandatory Redis/Elasticsearch/object storage for small installs.

### 6.9 Operational readiness (GA requirements)

#### SLOs and alert thresholds

| Signal | Target | Alert |
| --- | --- | --- |
| App availability | 99.9% monthly | 5xx rate > 2% for 5 min |
| BFF API p95 | ≤ 300 ms cached; ≤ 900 ms uncached | p95 > 1 s for 10 min |
| Login success | > 99.5% | failure rate > 2% for 10 min |
| Webhook delivery success | > 99% within 5 min | backlog > 100 or oldest due > 5 min |
| CI log first byte | ≤ 2 s | p95 > 5 s for 10 min |
| Runner availability | at least one online runner per required label | queue > 10 jobs for 10 min |
| TLS certificate | valid | expiry < 14 days |
| Disk / DB | < 80% used | > 80% for 30 min; > 90% page |

These are starting thresholds; tune them during the load test and first month of operations.

#### RPO and RTO

| Profile | RPO | RTO | Mechanism |
| --- | --- | --- | --- |
| Hobby / small team | 24 h | 4 h | Nightly Forgejo dump + repo/object backup; documented restore |
| Team | 1 h | 2 h | Frequent DB/WAL archiving; object versioning; tested restore |
| Larger org | 15 min | 1 h | Managed PostgreSQL PITR; replicated object storage; documented failover |

A backup is not complete until a restore drill has passed. Schedule a restore drill before GA and quarterly thereafter.

#### Key rotation

- OAuth client secret: rotate on a schedule (for example every 90 days) and immediately after suspected exposure.
- BFF session signing/encryption keys: rotate with an overlap window; old sessions expire naturally.
- Service-account PAT: rotate every 90 days or on personnel change.
- Webhook ingest and target secrets: rotate on demand and on suspected exposure; keep old/new during a bounded window.
- Store keys in a secret manager or root-owned secret file, never in Git, images or logs. Do not build a custom key-escrow scheme without a security review.

#### Incident response and vulnerability disclosure

- Publish a security contact and a disclosure policy; acknowledge reports within 2 business days, triage within 5, and agree a disclosure timeline with the reporter.
- Define severity levels, an incident commander, on-call rotation and customer communication templates.
- Maintain a status page/health endpoint and a postmortem template.
- Track Forgejo security advisories and be able to ship an updated image quickly; test the upgrade path.
- For self-hosted deployments, document who is paged (the operator's team), not an implied 24/7 vendor on-call.

#### Browser support

- Latest two major versions of Chrome/Edge/Firefox/Safari on desktop.
- Safari iOS 16+ and Chrome Android; responsive from 360 px.
- No Internet Explorer; no polyfills that double the bundle for unsupported browsers.
- Test keyboard-only navigation and screen-reader smoke tests in the release matrix.

#### Privacy and retention

- Collect the minimum personal data needed for sessions and preferences; Forgejo remains the system of record for users, issues, reviews and Git metadata.
- Suggested retention: sessions 30 days (idle timeout shorter), webhook delivery payloads 30 days, application logs 14 days, search indexes until repository deletion or explicit reindex.
- Redact tokens, cookies, authorization headers, private code and email addresses from logs where they are not required.
- Document a data export/deletion path; deleting a user or repository in Forgejo must invalidate BFF caches and index entries.

#### Support model

- Community support and documentation for self-hosted users.
- Optional commercial support/SLA with a defined escalation path, upgrade assistance and security-response commitment; do not promise enterprise SLAs in the free profile.
- Publish a supported Forgejo version matrix and an end-of-support policy for ForgeLite releases.

---

## 7. Implementation specification

### 7.1 Repository / monorepo layout

```
forgelite/
  apps/
    web/                    React SPA (existing prototype refactored)
    api/                    TypeScript BFF (Fastify)
  packages/
    contracts/              OpenAPI/TypeScript shared contracts
    design-system/          Tokens and UI primitives (lifted from prototype)
  services/
    git-worker/             Optional separate blame/index worker (can start in-process)
  deploy/
    compose/                Docker Compose profiles
    caddy/                  Reference Caddy config
    helm/                   Later
  docs/                     This spec, runbooks, threat model
  tests/
    e2e/                    Playwright against a seeded Forgejo
    contract/               API contract tests against Forgejo LTS/current
```

### 7.2 BFF technology choice

Recommended default: **Node.js current LTS (26.x at time of writing; 24.x remains supported) + TypeScript + Fastify + PostgreSQL**.

Rationale:

- Shares language and types with the existing frontend.
- Fast enough for an API gateway with cached responses and streaming logs.
- Strong ecosystem for OAuth, OpenAPI, Zod validation and SSE.
- One less language for a small product team.
- Can still spawn a git subprocess for blame/indexing with strict resource controls.

If profiling shows the BFF is CPU-bound, or if a single static binary is a hard product requirement, move the BFF to Go. The HTTP contract stays the same. Do not make the choice before the spike measures real workloads.

### 7.3 Forgejo API adapter

- Generate a typed client from Forgejo's OpenAPI document at a pinned version.
- Add hand-written typed wrappers for endpoints missing from the generated spec or only present in newer majors (feature-gated by version).
- Maintain capability detection:
  - `GET /api/v1/version`
  - availability of native resolve endpoints
  - availability of reverse-proxy API auth (deployment configuration)
  - optional APIs (webhook delivery, blame if upstream lands)
- Do not let raw Forgejo shapes leak into React components; map to stable UI DTOs.
- Contract tests run against Forgejo LTS and current stable in CI using service containers.

### 7.4 Error model

All errors should tell the user what happened and what they can do.

| Upstream case | UI behaviour |
| --- | --- |
| 401 / session expired | Re-authenticate, preserve return URL |
| 403 repository | 403 state with “Request access” guidance; never reveal existence of private repos |
| 404 private repo | Show generic 404 to unauthorised users |
| Forgejo unavailable | Global banner with retry; cached read-only data where safe |
| Rate limited | Backoff and explain |
| Merge blocked | Show exact blocking reasons from Forgejo; no fake success |
| CI logs unavailable | Show retry/download options; keep job metadata |
| Webhook delivery failure | Show attempt number and response summary |
| Token creation failure | Explain requirement, never expose partial secrets |
| Forgejo version unsupported | Capability check screen plus admin guidance |

### 7.5 API gap decisions in the implementation

| Gap | V1 implementation | Migration path |
| --- | --- | --- |
| Blame | Git worker over read-only repo volume; cache by repo + commit SHA + path | Upstream blame API if available |
| Webhook deliveries | BFF relay + durable delivery log | Adopt native endpoints if Forgejo adds them |
| Resolve threads | Native on v18+; BFF resolution metadata on older versions | Remove shim and migrate rows |
| Thread grouping | Group by review ID + path + position, matching Forgejo's own conversation UI | Adopt native thread IDs when exposed |
| Whitespace-ignoring diff | BFF/git-worker diff or display-only filtering; verify fork-PR object availability | Upstream whitespace option on the raw diff endpoint |
| Cross-repo file/commit search | PostgreSQL/trigram index + periodic/webhook refresh | Meilisearch/Zoekt at scale |
| PAT management | Private reverse-proxy API auth | OAuth-scoped first-party API if Forgejo adds it |
| Instance health | BFF health aggregator + optional Prometheus/node metrics | Forgejo native metrics if available |
| OAuth scopes | Treat OAuth as identity only; API auth via trusted proxy | Adopt scoped OAuth if Forgejo adds it |

### 7.6 Observability and testing as acceptance gates

**Contract tests**

- Run against pinned v17 and the next major in the matrix.
- Exercise every endpoint used by BFF, plus the private reverse-proxy auth path.
- Detect response shape changes early.

**E2E**

- Seed a Forgejo instance with repositories, issues, PRs, branches, workflows and users.
- Playwright flows: login, clone URL, browse, edit commit, PR review, merge, CI rerun, token create/revoke, webhook test, admin.
- Run at 1440/1100/768/430 px in dark/light.

**Security testing**

- Authorisation matrix: cross-user, cross-org, private repo, admin vs non-admin.
- CSRF, clickjacking, XSS, SSRF, open redirect, header injection.
- Identity-header spoofing: send `X-WEBAUTH-USER: admin` (and variants) to both public hosts; assert the BFF ignores it, the session identity is unchanged and Forgejo receives only the session-derived header from a trusted BFF address.
- Cache authorisation: prime a repository/diff cache as an authorised user, revoke access or remove team membership, then assert the next request is denied and search/index results disappear within the defined lease/invalidation window.
- OAuth token handling: assert the access/refresh tokens are never persisted, traced or sent upstream; assert login makes no `/admin/*` request.
- Token leakage grep in logs/browser.
- Dependency and container scanning.
- Runner isolation test.

**Performance testing**

- Large tree (10k files), long diff (2k+ lines), large log (1M+ lines), 50 concurrent users.
- Cold and warm cache paths.
- Mobile network throttling.
- Memory/CPU under sustained log streaming.

**Accessibility**

- WCAG 2.2 AA for core flows.
- Keyboard paths for command palette, PR review, merge, token creation.
- Focus traps, dialogs, live regions for streaming logs and toasts.
- Reduced motion.

---

## 8. Delivery plan

### 8.1 Staffing

Minimum credible team:

- 1 product/design engineer who owns the design system and interaction quality.
- 1–2 full-stack engineers who own the BFF, integration and frontend data layer.
- Part-time infra/security reviewer.
- Part-time QA/automation.
- Part-time infrastructure/security support during Phase 0 and Phase 4.

Two full-time engineers plus a product/design engineer is the credible baseline. Single-engineer mode is possible but should be planned as a 10–14 month project with a narrower V1 scope (cut admin telemetry, indexing and full-text-adjacent features first).

### 8.2 Phase 0 — Two-week spike (decision gate)

Deliverables:

1. Dockerised Forgejo v17.0.3 (or the latest stable at the time) on the intended topology.
2. A test ForgeLite/BFF skeleton with:
   - OIDC login through Forgejo using the `openid profile email` scopes and an `id_token`,
   - private reverse-proxy API auth,
   - one authenticated request to a repo and one PAT create/revoke call,
   - one SSE stream from Actions job logs.
3. Validation results for:
   - OIDC identity from a verified `id_token` and admin-role handling via the reverse-proxy `/user` call;
   - the OAuth access token is never used, stored, logged or forwarded; identity comes only from a verified id_token;
   - PAT creation/deletion via reverse-proxy auth;
   - API access blocked from public edge, header spoofing blocked, BFF source address accepted only on the dedicated API network;
   - blame over the read-only repository volume;
   - webhook test + relay signature verification;
   - whitespace-aware diff approach (git worker or display-only) with correct counts;
   - resolve endpoint availability on target version;
   - performance on a large repo/diff.
4. A capability matrix and a go/no-go recommendation.

Exit criteria:

- **Go:** id_token-only login verifies with no access-token use; spoofed identity headers are ignored; reverse-proxy auth is restricted to the BFF; a PAT can be created/used/deleted; one authenticated repo read and one Actions log stream work.
- **Conditional go:** blame or webhook relay fails but the core PR flows work; ship with those features deferred and document the gap.
- **No-go / revisit engine:** the BFF cannot avoid using a privileged OAuth access token, the identity-header boundary cannot be made safe, or Forgejo is unreliable at target scale. Consider a minimal API-only Forgejo patch before considering a UI fork or a different engine.

### 8.3 Phase 1 — Foundation (4–5 weeks)

- Monorepo, CI, linting, formatting, test scaffolding.
- Auth/session flow and login screens.
- BFF Forgejo adapter + error model.
- App shell, routing, theme persistence, org/repo switching.
- Dashboard with real review queue, assigned issues, activity and counts.
- Read-only repository explorer: tree, directory table, file viewer, raw mode, README, commit metadata.
- Command palette over repos/issues/PRs and cached file paths.
- Docker Compose “ForgeLite Box” with Forgejo + BFF + Caddy.
- First deployment and backup runbook.

Exit criteria: user can sign in, browse repositories and code, and use the command palette against real Forgejo.

### 8.4 Phase 2 — Collaboration (5–6 weeks)

- PR list with filters, sort, pagination and keyboard navigation.
- PR detail: conversation, commits, checks, files changed.
- Unified/split diff, collapse, whitespace, viewed files.
- Inline comments, replies, resolve/unresolve.
- Review submission and merge flows.
- Issue list/detail/create/comment/close/reopen.
- Notifications inbox.
- Blame, file edit/create and empty-repo onboarding.
- Persisted per-user PR viewing and preferences.

Exit criteria: a team can complete a full “branch → commit → PR → review → merge” loop through ForgeLite, with no direct Forgejo UI needed.

### 8.5 Phase 3 — Operations and settings (4–5 weeks)

- Actions run list, run detail, graph, logs, rerun/cancel/dispatch.
- Runner fleet, repository/branch protection, collaborators, secrets.
- Webhooks with relay and request/response inspector.
- PAT create/reveal/revoke.
- SSH/GPG keys and profile settings.
- Instance admin dashboard, version/update checks, probes.
- Cross-repo file/commit index and search hardening.
- Capability detection for overlay deployments.

Exit criteria: the prototype’s settings/admin/CI surfaces are real and permission-aware.

### 8.6 Phase 4 — GA hardening (4–6 weeks)

- Security review and pen-test fixes.
- Load and soak tests.
- Accessibility audit.
- Browser matrix and responsive QA.
- Upgrade rehearsal: Forgejo v17 → v18 path, BFF migrations, rollback plan.
- Backup/restore drill.
- Documentation: install, configure, SSO, backup, upgrade, troubleshooting, security.
- Installer polish and first-run wizard.
- Release packaging, SBOM and signed images.

Exit criteria: an external evaluator can install from docs on a clean host and complete the golden path without engineering help.

### 8.7 Suggested milestones

| Week | Milestone |
| --- | --- |
| 2 | Spike decision: adopt Forgejo + BFF, fallback decided |
| 8 | Private alpha: auth, browse, code reading |
| 14 | Internal beta: PR review and merge working end-to-end |
| 20 | Operational preview: Actions, settings, tokens, webhooks, admin |
| 24–27 | RC: hardening, docs, upgrade and restore drills |
| 26–30 | GA |

Contingency should be reserved for auth and API-gap surprises, not UI polish.

---

## 9. Risk register

| Risk | Probability | Impact | Mitigation |
| --- | --- | --- | --- |
| Forgejo API gap larger than expected | Medium | High | Phase 0 spike; adapter layer; BFF shims; upstream patches |
| OAuth/admin app semantics surprise | Medium | High | Use id_token-only identity; never use/store access tokens; reverse-proxy API auth; code-level no-admin-call test |
| Reverse-proxy API auth misconfiguration | Medium | Critical | Private network only; edge strips headers; automated security tests; deployment validation |
| PAT endpoint remains restrictive | Medium | Medium | Reverse-proxy auth; if unavailable, explicit feature gate and SSH/OAuth alternatives |
| Review resolve not available on target version | Medium | Medium | Target v18; BFF resolution shim; migrate later |
| Webhook relay becomes a reliability burden | Medium | Medium | Durable queue, retries, monitoring; optional native API when available |
| Forgejo major upgrade breaks BFF | Medium | High | Major-version pinning; contract tests; staged upgrade matrix; feature flags |
| Actions runner compromise | Low–Medium | Critical | Rootless, ephemeral, network-isolated runners on a dedicated host; no Docker socket or host mounts inside job containers; quotas; fork approval |
| Shared cache exposes private repository data | Medium | High | Authorization before cache lookup; short ACL leases; user-scoped keys; ACL-change invalidation |
| Whitespace toggle has no native API | High | Medium | Git-worker diff or display-only filtering; defer if spike fails |
| Large diffs/logs degrade UI | High | Medium | Virtualisation, pagination, lazy hunks, body limits |
| Split-domain complexity confuses self-hosters | Medium | Medium | Installer generates both DNS records and Caddy config; single-origin later |
| Users expect public repo pages/SEO | Medium | Low | SPA acceptable for V1; document future SSR |
| GPLv3+ implications for commercial distribution | Medium | High | Legal review; keep Forgejo unmodified and separate; Gitea fallback |
| Scope creep into packages/wiki/projects | High | Medium | Explicit non-goals; link out to Forgejo for those surfaces |
| Brand mismatch at Forgejo login | High | Low | Branded pre-login screen; Forgejo APP_NAME/logo; clear SSO messaging |

---

## 10. Open questions for the decision owner

1. **Deployment topology:** Is two hostnames (`app.` and `git.`) acceptable? If not, invest in a single-origin path-routing spike before committing.
2. **Licensing:** Is there a requirement for a closed-source distribution? If yes, involve counsel early and consider Gitea as the engine.
3. **PAT experience:** Is a reverse-proxy API auth boundary acceptable for the managed deployment? If not, is the PAT screen allowed to defer to Forgejo settings?
4. **Target version:** Do we ship GA on v19 LTS (15 Apr 2027) with v18 during development, or ship earlier on v18 and plan a v19 migration? The recommended plan starts the spike on v17, develops on v18, and aims GA at v19 LTS.
5. **Overlay deployment:** Is “bring your own Forgejo” a launch requirement, or can it follow after the bundled Box is stable?
6. **Brand:** Is ForgeLite a separate product brand from Forgejo, or a distribution/edition? This affects login copy, legal notices and support promises.
7. **Search depth:** Is file-path/commit search sufficient for V1, or is full-text code search a launch requirement? The latter adds an indexer service and significant operational weight.
8. **Instance admin scope:** How much custom observability is required at launch? Forgejo already provides admin surfaces; ForgeLite’s custom dashboard should show only what the deployment can actually measure.

---

## Appendix A — Verified API capability notes

From the Forgejo OpenAPI 17.0.3 snapshot unless noted. Some endpoints marked “source” exist on Forgejo’s development branch and must be verified against the chosen release.

| Capability | Endpoint(s) |
| --- | --- |
| Repo list/search | `GET /repos/search`, `GET /user/repos`, `GET /orgs/{org}/repos` |
| Repo create/update/delete | `POST /user/repos`, `POST /orgs/{org}/repos`, `PATCH/DELETE /repos/{owner}/{repo}` |
| Branches | `GET/POST /repos/{owner}/{repo}/branches` |
| Tags | `GET /repos/{owner}/{repo}/tags` |
| Tree | `GET /repos/{owner}/{repo}/git/trees/{sha}` |
| File content / raw | `GET /repos/{owner}/{repo}/contents/{filepath}`, `/raw/{filepath}`, `/media/{filepath}` |
| Commit history | `GET /repos/{owner}/{repo}/commits` (supports `path`, `stat`, `verification`, `files`) |
| Commit detail / diff | `GET /repos/{owner}/{repo}/git/commits/{sha}`, `/git/commits/{sha}.{diffType}` |
| Create/update/delete file | `POST/PUT/DELETE /repos/{owner}/{repo}/contents/{filepath}` |
| Issues | `GET/POST /repos/{owner}/{repo}/issues`, `GET/PATCH /repos/{owner}/{repo}/issues/{index}` |
| Issue comments/timeline | `/issues/{index}/comments`, `/issues/{index}/timeline` |
| Issue labels/assignees/milestones | Issue subresources |
| Cross-repo issue/PR search | `GET /repos/issues/search` with boolean query params `review_requested=true`, `assigned=true`, `created=true`, `mentioned=true` |
| Pull requests | `GET/POST /repos/{owner}/{repo}/pulls`, `GET/PATCH /pulls/{index}` |
| PR files | `GET /repos/{owner}/{repo}/pulls/{index}/files` (metadata) |
| PR diff/patch | `GET /repos/{owner}/{repo}/pulls/{index}.{diffType}` |
| PR commits | `GET /repos/{owner}/{repo}/pulls/{index}/commits` |
| PR reviews | `GET/POST /repos/{owner}/{repo}/pulls/{index}/reviews` |
| Review comments | `/pulls/{index}/reviews/{id}/comments`, `/pulls/{index}/reviews/{id}/comments/{comment}` |
| Resolve/unresolve | `POST /repos/{owner}/{repo}/pulls/comments/{id}/resolve` and `/unresolve` (development branch; verify release) |
| PR replies | `/pulls/{index}/comments/{id}/replies` (development branch; verify release) |
| Merge | `POST /repos/{owner}/{repo}/pulls/{index}/merge` with `Do`: `merge`, `rebase`, `rebase-merge`, `squash`, `fast-forward-only`, `manually-merged` |
| Actions runs | `GET /repos/{owner}/{repo}/actions/runs`, `GET /repos/{owner}/{repo}/actions/runs/{run_id}` |
| Actions jobs | `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`, `GET /repos/{owner}/{repo}/actions/jobs/{job_id}` (steps populated here) |
| Actions logs | `GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs` with `attempt`, `step`, `q`, `format=ndjson`, Range support |
| Rerun/cancel | `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun` (all jobs), `POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun` (job + dependents), `POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel` |
| Workflow dispatch | `POST /repos/{owner}/{repo}/actions/workflows/{workflowfilename}/dispatches` |
| Runners | `GET /admin/actions/runners`, repo/org/user runner endpoints |
| Notifications | `GET /notifications`, `GET /notifications/new`, `PATCH /notifications/threads/{id}` |
| Webhooks | `GET/POST /repos/{owner}/{repo}/hooks`, `PATCH/DELETE /hooks/{id}`, `POST /hooks/{id}/tests` (204) |
| Tokens | `GET/POST /users/{username}/tokens`, `DELETE /users/{username}/tokens/{token}` — Basic auth or reverse-proxy auth |
| SSH keys | `GET/POST /user/keys`, `DELETE /user/keys/{id}` |
| OAuth apps | `GET/POST /user/applications/oauth2` |
| User profile/settings | `GET/PATCH /user/settings`, `POST /user/avatar` |
| Orgs/teams | `/orgs`, `/orgs/{org}/teams`, member routes |
| Instance version | `GET /version` |
| API settings | `GET /settings/api` |
| Markdown rendering | `POST /markdown` / raw variants |

Not available in the public API snapshot / requires BFF or upstream:

- Blame.
- Webhook delivery history with request/response bodies.
- Global file/commit content search.
- Instance health metrics and audit log API.
- OAuth2 fine-grained scopes.
- Runner CPU/memory metrics.
- Native whitespace-ignoring diff with hunks; only metadata/count filtering is exposed.
- Failed-only workflow-run rerun (rerun is all jobs; job rerun also runs dependents).
- Explicit review-thread parent IDs; grouping is by review/path/line.
- Native resolve/reply on v17.0.3; present in development source.

---

## Appendix B — Reference edge routing

Two-host default:

```caddyfile
app.example.com {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        Content-Security-Policy "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    }
    # The BFF only ever constructs upstream identity headers from the
    # server-side session; strip any browser-supplied identity headers.
    request_header -X-WEBAUTH-USER
    request_header -X-WEBAUTH-EMAIL
    request_header -X-WEBAUTH-FULLNAME
    handle /api/* {
        reverse_proxy web:8080
    }
    handle {
        reverse_proxy web:8080
    }
}

git.example.com {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
    }
    # Never expose the Forgejo API publicly.
    @api path /api/*
    respond @api 404
    # Strip spoofed reverse-proxy auth headers.
    request_header -X-WEBAUTH-USER
    request_header -X-WEBAUTH-EMAIL
    request_header -X-WEBAUTH-FULLNAME
    reverse_proxy forgejo:3000
}
```

Notes:

- The app still needs `/api/*` proxied to the BFF; the public Git host must block `/api/*` to Forgejo. Both hosts strip browser-supplied `X-WEBAUTH-*` headers; the BFF independently builds outbound Forgejo headers from the session and never forwards inbound headers verbatim.
- Forgejo OAuth/login pages, Git smart HTTP and LFS paths are allowed on the Git host. The Forgejo web UI can remain reachable as an administrator escape hatch or be restricted by the edge; decide per deployment.
- If the edge allows OAuth login, ensure the OAuth redirect URI is exactly the app host callback.
- Forgejo’s `ROOT_URL` must be the public Git URL so generated links, webhooks and Git URLs are correct.

---

## Appendix C — Reference Compose shape

This is illustrative; pin exact image digests and validate all environment variables against the target Forgejo release.

```yaml
services:
  forgejo:
    image: codeberg.org/forgejo/forgejo:17.0.3-rootless  # replace with target LTS digest
    environment:
      FORGEJO__server__ROOT_URL: https://git.example.com/
      FORGEJO__server__SSH_DOMAIN: git.example.com
      FORGEJO__server__SSH_PORT: "2222"
      FORGEJO__server__SSH_LISTEN_PORT: "2222"
      FORGEJO__repository__ROOT: /repositories
      FORGEJO__service__ENABLE_REVERSE_PROXY_AUTHENTICATION_API: "true"
      FORGEJO__security__REVERSE_PROXY_AUTHENTICATION_USER: X-WEBAUTH-USER
      FORGEJO__security__REVERSE_PROXY_TRUSTED_PROXIES: "172.30.0.10/32"
      # Add database/storage/actions configuration via env or app.ini.
    volumes:
      - forgejo-data:/var/lib/forgejo          # config, DB, LFS, attachments
      - forgejo-repositories:/repositories    # Git data only
    ports:
      - "2222:2222"   # SSH only; do not publish HTTP/API 3000
    networks:
      api:
        aliases: [forgejo-api]
      edge: {}

  web:
    image: forgelite/web:0.1.0
    # Match the rootless Forgejo UID/GID so the read-only repo mount is readable.
    # Adjust to the non-root user used by your BFF image.
    user: "1000:1000"
    environment:
      FORGEJO_INTERNAL_URL: http://forgejo-api:3000
      FORGEJO_PUBLIC_GIT_URL: https://git.example.com
      PUBLIC_SSH_PORT: "2222"
      SESSION_SECRET_FILE: /run/secrets/session_secret
      # OAuth client id/secret, BFF database URL, etc.
    volumes:
      # Git repositories only. Never mount app.ini, the DB, LFS or attachments.
      - forgejo-repositories:/repositories:ro
    depends_on: [forgejo]
    networks:
      api:
        ipv4_address: 172.30.0.10
      edge: {}

  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    networks: [edge]

  # runner and optional database/object storage/cache profiles omitted here
volumes:
  forgejo-data:
  forgejo-repositories:
networks:
  api:
    internal: true
    ipam:
      config:
        - subnet: 172.30.0.0/24
  edge:
```

The static BFF address is what Forgejo trusts for reverse-proxy API authentication. The BFF must use the `forgejo-api` alias, which resolves only on the dedicated `api` network; if it accidentally connects over `edge`, its source address is untrusted and reverse-proxy auth fails closed. Add a startup probe that calls `/api/v1/user` with the configured user header and asserts success, not merely that `/api/v1/version` is reachable.

Forgejo's configuration, database, LFS objects and attachments stay in `forgejo-data`, which is never mounted into the BFF. The BFF receives only the dedicated `forgejo-repositories` volume, read-only. This keeps `app.ini` (DB password, `SECRET_KEY`, `INTERNAL_TOKEN`, OAuth client secret) out of the web tier.

The production compose file must:

- use secrets rather than plaintext passwords;
- mount only the dedicated Git repository volume read-only into the web/BFF container, and only if blame/indexing is enabled; never mount `forgejo-data` or its config;
- restrict the internal network;
- pin image versions;
- healthcheck Forgejo and the BFF;
- not expose Forgejo's port to the host by default.

---

## Appendix D — Upstream proposals

If Forgejo upstream is receptive, these additions would remove most BFF shims:

1. **Blame API**
   - `GET /repos/{owner}/{repo}/blame/{ref}/{path}`
   - Response: line number, content, commit SHA, author, timestamp, original line, final line.

2. **Webhook delivery API**
   - `GET /repos/{owner}/{repo}/hooks/{id}/deliveries`
   - `GET /repos/{owner}/{repo}/hooks/{id}/deliveries/{delivery_id}`
   - Include request headers/body, response status/headers/body, duration, redelivery endpoint.

3. **Review thread native resolve/reply**
   - Already present in development source; verify it ships in the target release and document it.
   - Add `resolved_by`/`resolved_at` to the API response if not already fully exposed.

4. **Fine-grained OAuth scopes**
   - Scope definitions and enforcement for repository, issue, PR and admin actions.
   - This would allow OAuth-bearer modes without the current broad-authority caveat.

5. **Global code/commit search API**
   - Optional search endpoints backed by Forgejo's existing indexer. If Forgejo exposes an index abstraction, this would eliminate a separate search service for many deployments.

6. **Health/metrics endpoint**
   - An admin-only summary endpoint for queue, database, storage and runner state. Many self-hosters would value this beyond ForgeLite.

Until these land, the BFF shims documented in this spec are the pragmatic path.

---

## Appendix E — Research sources

Accessed 15 December 2026 unless noted.

1. Forgejo documentation — API Usage, including API major-version compatibility, token authentication, pagination and OAuth notes:  
   https://forgejo.org/docs/latest/user/api/usage/
2. Forgejo API reference / OpenAPI document (v17.0.3 snapshot used for this research):  
   https://try.next.forgejo.org/swagger.v1.json
3. Forgejo documentation — Interface customization (template changes are unsupported and break regularly):  
   https://forgejo.org/docs/latest/admin/advanced/customization/
4. Forgejo documentation — Release schedule (quarterly releases; LTS v15 through July 2027; v18 January 2027):  
   https://forgejo.org/docs/latest/admin/release-schedule/
5. Forgejo documentation — OAuth2 provider (endpoints, client types, current OAuth limitations):  
   https://forgejo.org/docs/latest/user/authentication/oauth2-provider/
6. Forgejo documentation — Configuration cheat sheet (`ENABLE_REVERSE_PROXY_AUTHENTICATION_API`, session/reverse-proxy headers, repository `ROOT`):  
   https://forgejo.org/docs/latest/admin/config-cheat-sheet/
7. Forgejo documentation — Actions administrator guide and workflow locations:  
   https://forgejo.org/docs/latest/admin/actions/  
   https://forgejo.org/docs/latest/user/actions/overview/
8. Forgejo documentation — Backups and backup restoration:  
   https://forgejo.org/docs/latest/admin/setup/backup/
9. Forgejo FAQ — licence (GPLv3+ since v9.0):  
   https://forgejo.org/faq/
10. Forgejo source code (development branch and `v17.0.3` tag) — reverse-proxy API auth, review resolve routes, repository path layout:  
    https://codeberg.org/forgejo/forgejo
11. GitLab documentation — installation requirements (8 vCPU / 16 GB single-node baseline):  
    https://docs.gitlab.com/install/requirements/
12. Gitea project metadata / MIT licence:  
    https://github.com/go-gitea/gitea

---

## Appendix F — Glossary

| Term | Meaning |
| --- | --- |
| Forgejo | Open-source Git forge, used here as the backend engine |
| ForgeLite | The product and React frontend described in this repository |
| BFF | Backend-for-frontend; the private integration/session service between ForgeLite Web and Forgejo |
| PAT | Personal access token, used for Git over HTTPS and API clients |
| LFS | Git Large File Storage |
| SSE | Server-Sent Events, used for live logs and notification updates |
| Reverse-proxy API auth | Forgejo feature where a trusted proxy authenticates API requests with a user header |
| Capability matrix | Feature detection based on Forgejo version and deployment configuration |

---

### Final recommendation in one sentence

**Keep Forgejo as an independently upgradable, unmodified Git engine and authentication authority; build ForgeLite as a typed SPA plus a narrow integration/security service that owns the experience, the missing API shims and the hosted deployment — and reject both a UI fork of Forgejo and a from-scratch forge.**
