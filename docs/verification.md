# Local verification

**Date:** 2026-12-15  
**Tree:** production foundation before first public release commit  
**Environment:** Node.js 24.22.3, npm 11.19.1, Podman 6.2.1, disposable Forgejo 17.0.3 binary

This page records what was actually exercised while building the foundation. It is not a production security certification.

## Static checks

| Check | Result |
| --- | --- |
| `npm run typecheck` (web, API, CLI, shared) | exit 0 |
| `npm test` | 909 tests passed (423 API + 67 CLI + 419 web; 3 opt-in live-Postgres tests skipped) |
| `npm run build` | web + API + CLI build successfully; demo SPA is the default local build |
| `VITE_LIVE_API=true npm run build -w @opengit/web` | live SPA builds; separate `LiveRoot-*.js` chunk |
| `python3 deploy/scripts/validate-deployment.py` | 197 checks passed |
| Real-host LAN deployment (v0.9.1) | Ubuntu 24.04 · Docker 29.10.1 · Compose v5.8.1: fresh v0.9.1 stack started, `/api/ready` OK with PostgreSQL `sessionStore: ok`, OAuth sign-in, dashboard, `/agents`, repository creation, HTTPS clone/push, OAuth bootstrap and internal-CA trust all verified |
| GitHub Actions CI (`main`) | success: typecheck, 423 API + 67 CLI + 419 web tests, demo + live builds, production-image build/smoke, deployment validator |
| Podman production image build | success; live SPA hashed bundle + separate `LiveRoot-*.js` chunk; scoped prod dependencies |
| Container runtime smoke | user `node` (UID 1000), `/api/health` 200 with upstream unavailable, SPA 200, JSON 404 for unknown API paths |

`docker compose config` and `caddy validate` were run by the infra workstream with the standalone Compose/Caddy binaries; Docker itself is not installed on this machine. Run both again on the deployment host.

## Real Forgejo integration

A disposable Forgejo **17.0.3** instance was run with SQLite local to the workspace, API reverse-proxy authentication trusted only from loopback, and a user-owned confidential OAuth application. The BFF ran on a separate loopback port with a real server-side session.

Verified end to end:

1. `GET /auth/login` created a state/nonce/PKCE flow and redirected to Forgejo's OAuth authorize page.
2. Forgejo login and consent completed through the browser-equivalent HTTP flow.
3. The BFF exchanged the code, verified the RS256 `id_token` through the internal JWKS, discarded the access/refresh tokens, resolved the user through `X-WEBAUTH-USER`, and set an authenticated session.
4. `GET /api/session` returned the real authenticated user, CSRF token and instance version.
5. `GET /api/dashboard` returned real counts and commit activity from a seeded repository.
6. `GET /api/repos/testadmin/demo/overview`, `/tree`, `/file`, `/raw` and `/api/notifications` returned real Forgejo data through the session.
7. `GET /api/health` / `/api/ready` stayed healthy while the upstream was reachable; `/api/health/upstream` reported the Forgejo version.
8. A BFF boot against real PostgreSQL 17 created `opengit_session`, returned `/api/ready` 200 with `sessionStore: "ok"`, and served health while Forgejo was unavailable.
9. Inline review threads, issues, notification read/unread, and search routes are covered by BFF integration tests. The live Issues, inbox and ⌘K palette were browser-QAed against a temporary mocked BFF (36/36 Issues checks, 15/15 command/inbox checks), including mobile widths and zero console errors.
10. The repository code explorer was browser-QAed against a mock BFF (50/50 checks: refs, lazy tree, README, blob highlighting, deep links, binary/404/retry, light/dark, 430 px). Issue metadata editing (13/13 checks), settings/tokens/webhooks/admin UI (SSR smoke) and inline comment edit/delete wire paths are covered by API/UI tests.
11. **OpenGit rebrand (v0.6.0):** all product/package/deployment identifiers were renamed from ForgeLite; the live shell, demo, docs and real-Forgejo browser smoke were re-run after the rename (11/11 checks). Migration notes are in `docs/REBRAND.md`.
12. A disposable real Forgejo 17.0.3 instance (SQLite, reverse-proxy API identity) plus the real live BFF and a mock OIDC issuer passed an 11/11 headless-browser smoke on 2026-12-15: dashboard data, code tree/blob deep links, command-palette file search, PR list/detail, issues + metadata editor, user profile, settings profile/tokens, admin overview and repository webhooks. The same pass found and fixed the SPA fallback bug that returned JSON 404s for dotted `/blob/**` deep links. A runner-backed Actions pass is still pending (runner binary/registration not part of this environment).
13. **Real Forgejo OIDC login** (not the mock issuer) was exercised after the rebrand: discovery, JWKS, id_token signature/issuer/audience/nonce, Forgejo login + consent, callback, server-side session and the live dashboard all succeeded. This confirms the local/production Forgejo OAuth application path in `docs/runbooks/local-dev.md` and `deploy/README.md`.
14. **Agents page (v0.7.0)** was tested against real Forgejo 17.0.3 and the real live BFF with real OIDC login: `/agents` rendered the catalog, repository and scope list; creating an agent token returned a 40-char PAT shown once and kept out of the prompt and Web Storage; the generated playbook contained the real repo/branch/AGit refspec/task commands and no token; a simulated shell agent using only the playbook workflow (credential-helper clone, commit trailer, AGit push with title/description, task POST/PATCH) opened a pull request via AGit (PR #5 on the first pass; later passes opened #6–#8); Activity showed the completed task, timeline and a working pull-request link; a mock-BFF browser smoke additionally passed 47/47 checks (responsive, delete/restore, polling, own-task filter). The same pass found and fixed stale zero PR stats for AGit PRs (BFF now derives stats from the diff when upstream reports zero), and `/api/session` now warms the cached Forgejo version so the live shell shows the real version instead of "Version pending". After an independent security review of the slice (no high/medium findings), mutation routes were changed to re-verify the PAT upstream even on a cache hit, the Postgres task upsert was made login-scoped, the PR-stats fallback now skips truncated diffs, and the unauthenticated session bootstrap no longer waits on the version probe.

15. **CLI + CLI usage tracking (v0.8.0)** passed a real Forgejo 17.0.3 / live BFF / real OIDC browser pass: the page exposed the CLI install step and a CLI-first playbook with the raw fallback; the CLI was installed from the packed release tarball; `opengit clone`, `status`, `task start`, `commit` (agent trailer), `pr create` (AGit PR #9–#12 across passes; the final clean-store pass after audit fixes opened #12 and produced 8 usage rows), `task done`, human-mode `status` and `task list` all worked; the usage API contained agent and human rows with redacted free-text arguments, exit codes, durations and task links and never the token; the Activity card showed the task, PR and its CLI commands; the Usage tab listed/filtered All/Agents/Humans; the PR link opened a real pull request with one changed file; zero page/console errors (13/13 checks). The pass found and fixed two UX issues: a git-identity fallback for fresh agent machines (`opengit clone`/`commit` now use `OPENGIT_USER`/`OPENGIT_EMAIL` when git has no identity) and never using the base branch as the default AGit topic. A mock-BFF browser smoke additionally passed 15/15 and 10/10 checks (polling, 430px, error/empty states, token handling). An independent security review of the slice found no high/medium issues; low findings were addressed: method-aware CSRF exemption for agent routes, token scrubbing in usage payloads, URL user-info redaction (including token-as-username), active-task-only state updates/deletes, base-branch topic guards (explicit/saved too), clone/commit identity validation, refusal of CLI HTTP redirects, and non-persisted checkout credentials in the release workflow. Usage is documented as self-reported and forgeable within the account.

16. **Repository creation, General settings, commit history, compare/open PR (v0.9.0)** passed a real Forgejo 17.0.3 + live BFF + real OIDC browser pass (11/11 checks, zero console/page errors): the dashboard and header linked to `/new`; a private repository with a README was created through the form and opened on its code page; 31 empty commits plus a `feature/demo` branch with two commits were seeded with git; commit history showed 30 rows on the first page, loaded the remaining two ("30 → 32"), filtered to `feature/demo`, and opened a commit detail with author, parent, stats and parsed diff hunks; the compare page compared `main...feature/demo`, listed commits and the affected file, and opened PR #1 through the form, which then appeared with its file diff on the PR files tab; reopening compare detected the existing PR and offered its link, while comparing the reverse direction showed the blocked "no commits" state; General settings persisted description, website, visibility and a default-branch change, archived/unarchived the repository, and deleted a second repository after typing its exact `owner/name` confirmation (the repository's overview then returned 404). The pass caught a Forgejo compare quirk — its `files` array repeats one entry per commit for a path changed in several commits (for example Modified then Added) — and the BFF now dedupes compare files to one net status per path; a regression unit test covers it. An organization-owned repository (`e2e-org/org-demo`) was also created through the same owner picker and opened its General settings with admin access. The deploy docs also gained the OAuth first-boot bootstrap order. An independent security/correctness review found no high-severity issues; its medium/low findings were addressed in a follow-up commit: duplicated compare paths are now resolved against real base/head existence (with a bounded fallback) instead of a priority guess, commit/PR diffs use a streaming byte cap, existing-PR detection ignores fork heads and raises the lookup limit, branch/org lists paginate past 50, the commit workspace resets per repository, delete confirmation is case-insensitive, compare file truncation is reported, settings mutations can’t overlap, and docs route/casing/bootstrapping wording was corrected.

17. **Real-host deployment (v0.9.1)** on Ubuntu 24.04 (Docker 29.10.1, Compose v5.8.1, 15 GB RAM) at `192.168.1.230` with LAN hostnames `app.192.168.1.230.nip.io` / `git.192.168.1.230.nip.io` and Caddy's internal CA. The bring-up exposed three defects that static validation and CI's image smoke test could not: environment-backed Compose secrets are rejected on a `read_only` service (the preflight service now runs without `read_only`), the BFF was not attached to the `data` network so it could not resolve `db` (`EAI_AGAIN db`; web now joins `data`), and the BFF was allocated Caddy's fixed proxy IP `.2` (web is now pinned at `172.31.0.3`; Caddy remains `.2` and `TRUST_PROXY` still trusts only `.2`). After those fixes a fresh `docker compose up -d --build` started cleanly. The full OAuth first-boot sequence was exercised with temporary non-placeholder OIDC values: admin created (initially blocked by `must-change-password` until cleared), OAuth application created through Forgejo's API with the exact `https://app.../auth/callback` redirect, credentials written to `.env`, and `web` recreated. Verified: `/api/health` 200, `/api/ready` `{ready:true, sessionStore:"ok"}` (PostgreSQL), Forgejo API 404 through the public Git host, only ports 80/443/2222 published, real OIDC browser sign-in as the admin, dashboard, `/agents`, repository creation at `/new`, HTTPS clone + push with the admin credentials, and Caddy internal-CA trust (NSS + explicit `--cacert`; root CA extracted from the `caddy-data` volume). Caddy's `local_certs` is a server-local Caddyfile edit for this LAN deployment; the repo's default remains public ACME. The temporary verification repository was deleted afterwards.

### Security hardening after independent audit

- Repository webhook creation requires HTTPS by default, resolves hostnames at write time and rejects private/loopback/link-local answers; private targets require an explicit operator opt-in. Forgejo's delivery egress remains the final SSRF control. PATs require an explicit least-privilege scope (no implicit all-scope token). Admin routes re-verify the live Forgejo admin flag rather than trusting the OIDC login claim.

- Markdown links are restricted to safe app paths and HTTP(S)/mailto; percent-encoded/traversal spellings of `/auth` and `/api` are rejected, and the state-changing `GET /auth/logout` was removed. Logout now requires POST + CSRF.
- Inline thread resolve and replies require repository write permission; the resolve overlay cannot be self-granted by replying first.
- Commit-status `target_url` links are coerced to HTTP(S) or single-slash app paths.
- Mutating routes have a separate per-identity rate limit (default 60/min).
- `/api/health/upstream` exposes exact Forgejo version only to signed-in sessions and is no longer rate-limit exempt.
- Issue-list counts are cached per viewer, not shared across identities.
- `npm audit --omit=dev` reported 0 vulnerabilities.

The disposable instance, browser-equivalent test script, secrets and test data were removed after verification and are not in this repository.

## Not yet verified

- Runner-backed Actions end-to-end: a real Forgejo Runner registering and executing a workflow, plus rerun/cancel/dispatch mutations.
- CLI issue/review/merge commands (not in v0.9.1), npm publishing of `@opengit/cli`, a standalone no-Node binary, and live in-progress command state.
- Each vendor agent CLI (DeepSeek Harness, OpenCode, Claude Code, Codex) consuming the generated playbook; the workflow was verified with a real Forgejo + the installed `opengit` CLI and a simulated agent invoking the prompt commands.
- Browser QA of `/agents` against a real Forgejo instance with `opengit_agent_task`/`opengit_cli_command` on a real PostgreSQL instance; the E2E used the in-memory stores, and the Postgres stores are covered by fake-pool SQL tests and the existing live-Postgres test pattern.
- The public-DNS + Let's Encrypt/ACME deployment path (public DNS, internet-reachable ports 80/443, Caddy ACME issuance). The LAN/internal-CA Compose boot is now verified (item 17).
- Public-edge `X-WEBAUTH-*` spoofing from a genuinely external network; the trust boundary and Caddy header stripping are implemented and unit/static checked.
- Native Forgejo thread resolve/edit APIs (the BFF overlay and delete+recreate remain until upstream APIs exist).
- Webhook delivery history, cross-repo file search, repository rename/transfer/fork, Access/Integrations settings and `.gitignore`/license templates at creation (those remain in the Forgejo UI).
- Independent external penetration test and production load test.
