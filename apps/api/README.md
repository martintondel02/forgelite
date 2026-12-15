# @forgelite/api — ForgeLite BFF

Fastify 5 + TypeScript BFF for ForgeLite. It is the only server-side component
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
  notification inbox mapped to the stable contracts in `@forgelite/shared`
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
(`ApiErrorBody` in `@forgelite/shared`).

| Method | Route | Auth | Response contract |
| --- | --- | --- | --- |
| GET | `/api/health` | public | `HealthResponse` — liveness; returns the **last cached** upstream snapshot and never awaits a probe (safe for a 5 s Docker healthcheck) |
| GET | `/api/ready` | public | `ReadyResponse` — BFF + `SessionStore.checkHealth()`; `503` only if the configured session store is unhealthy; independent of Forgejo |
| GET | `/api/health/upstream` | public | `UpstreamStatusResponse` — Forgejo state, version and `checkedAt`; always `200` |
| GET | `/api/session` | optional | `SessionResponse` — always `200`; includes `user`, `csrfToken`, `instance` when signed in |
| GET | `/api/config` | public | `ConfigResponse` — clone URLs, public git/SSH settings, feature flags |
| GET | `/auth/login?returnTo=` | public | `302` to Forgejo authorize; sets signed, short-lived OIDC flow cookie |
| GET | `/auth/callback` | public | `302` to the validated `returnTo`, or `/?auth_error=<code>` |
| POST | `/auth/logout` | session | `204`; alias `POST /api/auth/logout`; `GET /auth/logout` supported as a no-JS fallback |
| GET | `/api/dashboard` | session | `DashboardResponse` — real totals + recent activity, cached 20 s per user; `activeRuns` is scoped to the 5 most recently updated repos (≤20 runs each) |
| GET | `/api/notifications` | session | `NotificationsResponse` — inbox + unread count |
| GET | `/api/repos/:owner/:repo/overview` | session | `RepoOverviewResponse` — repo, branches, tags, latest commit |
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

`auth_error` codes redirected to the SPA: `state_mismatch`, `missing_code`,
`provider_error`, `missing_id_token`, `invalid_id_token`, `identity_mismatch`,
`session_failed`, `unexpected_error`.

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
| `FORGEJO_TIMEOUT_MS` | no | `8000` | Upstream request timeout |
| `SESSION_IDLE_TTL_MINUTES` | no | `720` | Idle session timeout (12 h) |
| `SESSION_ABSOLUTE_TTL_HOURS` | no | `168` | Absolute session lifetime (7 d) |
| `OIDC_ISSUER` | no | `FORGEJO_PUBLIC_URL` | Pin the exact `id_token.iss` value |
| `OIDC_DISCOVERY_URL` | no | `${FORGEJO_INTERNAL_URL}/.well-known/openid-configuration` | OIDC discovery document (fetched server-side) |
| `OIDC_TOKEN_ENDPOINT` | no | discovered/fallback value rewritten to the internal origin | Pin the server-to-server token endpoint, e.g. `http://forgejo-api:3000/login/oauth/access_token` |
| `OIDC_JWKS_URI` | no | discovery value rewritten to the internal origin, else `${FORGEJO_INTERNAL_URL}/login/oauth/keys` | JWKS for asymmetric id_token signatures |
| `WEB_DIST` | no | `../web/dist` relative to `apps/api` | Built SPA directory |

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
npm run dev -w @forgelite/api              # BFF on http://127.0.0.1:8787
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

With `COOKIE_SECURE=false` the session cookie is named `forgelite_session` and
`http://127.0.0.1:5173`/`:4173` are accepted origins so the Vite dev proxy works.
In production the cookie becomes `__Host-forgelite_session`.

Build/run a production bundle:

```bash
npm run build -w @forgelite/api            # tsc -> apps/api/dist
WEB_DIST=apps/web/dist npm run start -w @forgelite/api
```

## Tests

```bash
npm run typecheck -w @forgelite/api
npm run build -w @forgelite/api
npm test -w @forgelite/api
```

Vitest covers id_token rejection/happy paths (HS256, RSA+JWKS, nonce, issuer,
audience and expiry), fail-closed code exchange (access/refresh tokens never
surface), session id hashing/expiry/CSRF, Forgejo header allowlisting (no
cookies, authorization or inbound headers), URL/injection validation and
full-route integration via `app.inject` with a fake Forgejo upstream.

## Integration gaps / TODOs

- **Session store**: `InMemorySessionStore` is for development and
  single-instance use. A PostgreSQL store keyed by session-id hash (spec 5.7)
  is marked `TODO(production)` in `src/auth/sessions.ts`; multi-replica
  deployments must not use the in-memory store.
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
  configured session store via `SessionStore.checkHealth()`. The in-memory
  development store always reports `ok` (so readiness cannot flap), while a
  future PostgreSQL store must implement a short-timeout ping and can make the
  route return `503` — TODO(production). `/api/health/upstream` is the explicit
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
  by session login with an IP fallback; health probes exempt). Production
  multi-replica deployments need Redis/Valkey counters so quotas are shared.
- **Not implemented** (outside this task): PRs/issues/reviews/actions routes,
  SSE log streaming, search, blame, webhook relay, preferences/persistence.
- Activity/notification `href`s are app-relative paths (`/repos/{owner}/{repo}/...`)
  matching the SPA router; they are not Forgejo UI links.
- **Raw file previews**: `/raw` is download-only by design. Inert raster images
  (PNG/JPEG/GIF/WebP/AVIF/BMP/ICO) keep their MIME type and can still be used as
  `<img>` sources — browsers ignore `Content-Disposition` for image subresources
  — but they are still sent as attachments. SVG/HTML/XML/PDF/JS are always
  coerced to `application/octet-stream` and must be previewed through a
  sandboxed viewer, never loaded into the app document. Range requests are not
  proxied yet; large files rely on the 4 MiB cap.
