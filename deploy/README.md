# OpenGit deployment stack

Reference Docker Compose deployment for **profile 1 ("OpenGit Box")** from
[`docs/OPENGIT_PRODUCTION_SPEC.md`](../docs/OPENGIT_PRODUCTION_SPEC.md)
(spec §5.3, §6, Appendix B/C):

- **Caddy 2** — public edge, automatic TLS for the two hostnames, compression,
  security headers, identity-header stripping, `/api` blocked on the Git host.
  Stock Caddy has **no rate limiter**; the BFF applies in-memory fixed-window
  limiter (stricter limits on auth routes, plus a global authenticated `/api/*`
  read limit) keyed on the client IP that Caddy forwards over an isolated
  network (spec §6.5).
- **Forgejo 17.0.3 (rootless)** — Git data, users, permissions, OAuth provider,
  Actions. Its HTTP/API port 3000 is never published; only SSH is public.
- **OpenGit web + BFF** — one image built from the repository root
  [`Dockerfile`](../Dockerfile); the Fastify BFF serves the React SPA from
  `WEB_DIST` and uses Forgejo's private reverse-proxy API authentication.
- **PostgreSQL 17** — Forgejo database plus the OpenGit BFF database, which
  stores server-side sessions and BFF state when `OPENGIT_DATABASE_URL` is
  configured (the default in this stack).
- **Forgejo Runner** (optional, `runner` profile) — executes Actions jobs.

Start by reading the security model below, then follow the quick start.

---

## 1. Prerequisites

- Docker Engine 24+ with the Compose v2 plugin (rootful Docker is fine; the
  containers themselves run unprivileged: rootless Forgejo, UID/GID 1000 BFF,
  Caddy as the only process binding host ports 80/443).
- Two DNS `A`/`AAAA` records pointing at this host:
  `APP_HOST` (e.g. `app.example.com`) and `GIT_HOST` (e.g. `git.example.com`).
  For a LAN-only deployment with no public DNS, use nip.io hostnames and Caddy's
  internal CA instead — see §2.3.
- TCP 80 and 443 reachable from the internet (ACME HTTP-01 + HTTPS). If you use
  DNS-01 instead, add the Caddy DNS plugin; this stock stack assumes HTTP-01.
- The public SSH port (`PUBLIC_SSH_PORT`, default 2222) reachable for Git over
  SSH.
- ~2 vCPU / 4 GB RAM / 40 GB disk for a small team. Repository and attachment
  growth is the main disk driver; monitor the `opengit-forgejo-*` volumes.

> Docker is **not** installed in the environment where this stack was authored.
> The files are validated statically by
> `python3 deploy/scripts/validate-deployment.py`, and CI's `production-image`
> job builds the image and smoke-tests the container (health + static SPA).
> Run `docker compose config -q` on the deployment host before the first start.
>
> **Verified on a real host (v0.9.1):** Ubuntu 24.04, Docker 29.10, Compose
> v5.8.1, LAN hostnames via nip.io and Caddy's internal CA (see §2.3). That
> bring-up exposed three Compose defects fixed in this release: the one-shot
> preflight could not receive environment-backed secrets while `read_only`, the
> BFF was missing the `data` network (so it could not resolve `db`), and the BFF
> could be allocated Caddy's fixed proxy address. The stack now starts cleanly
> from a fresh clone. The public-DNS + ACME path still needs a host with public
> DNS and ports 80/443 (see §2.3 for the LAN alternative).

---

## 2. Quick start

All commands run from the repository's `deploy/` directory. Compose loads
`deploy/.env` automatically and the Docker build context resolves to the
repository root (`..`).

```bash
cd deploy

# 1. Create the local environment file (git-ignored) and replace placeholders.
cp ../.env.example .env
$EDITOR .env

# 2. Generate real secrets and paste them into .env. Never commit .env.
openssl rand -base64 24   # POSTGRES_PASSWORD
# URL-safe so it can be embedded verbatim in OPENGIT_DATABASE_URL:
openssl rand -base64 24 | tr '+/' '-_' | tr -d '='   # OPENGIT_DB_PASSWORD
openssl rand -base64 48   # FORGEJO_SECRET_KEY, SESSION_SECRET
# FORGEJO_JWT_SECRET must be unpadded URL-safe base64 of exactly 32 bytes;
# Forgejo rejects other formats and would generate a conflicting key:
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
# OIDC_CLIENT_ID / OIDC_CLIENT_SECRET are NOT generated here: they come from the
# Forgejo OAuth application you create in step 2.2. For the very first boot use
# temporary bootstrap values that do NOT start with "replace-with-" (for
# example OIDC_CLIENT_ID=bootstrap-pending and
# OIDC_CLIENT_SECRET=bootstrap-pending-secret). This lets preflight pass and
# brings up Forgejo/Caddy so you can create the OAuth app; app sign-in at
# APP_HOST will fail until step 2.2 replaces them with the real values.
# Do NOT choose a bootstrap value containing words the BFF rejects as
# placeholders: change-me, replace-me, placeholder, example, secret-here or
# generate-me (the production config refuses those).
# Then build the BFF database URL with the SAME OPENGIT_DB_PASSWORD:
#   OPENGIT_DATABASE_URL=postgres://opengit_app:<that-password>@db:5432/opengit

# 3. Validate the rendered configuration (no daemon contact needed for config).
docker compose config -q

# 4. Build the OpenGit image and start the stack.
docker compose up -d --build

# 5. Watch the first boot (Forgejo DB migrations can take a minute).
docker compose ps
docker compose logs -f forgejo web caddy
```

The one-shot `secrets-preflight` service validates all seven secrets before
`db`/`forgejo`/`web`/`caddy` start: missing, empty, `replace-with-*` or malformed
JWT values abort the start with an actionable error
(`docker compose logs secrets-preflight`). When Caddy logs
`certificate obtained successfully` for both hosts, continue with the one-time
bootstrap.

> **OAuth bootstrap order.** `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` can only be
> obtained after Forgejo is running, but the preflight refuses `.env.example`
> placeholders. That is why step 2 starts with non-placeholder bootstrap values:
> the stack comes up, you create the admin and OAuth application, then replace
> the bootstrap values with the real client credentials and recreate `web`.
> OpenGit sign-in at `APP_HOST` stays unavailable until that last step; the
> Forgejo UI at `GIT_HOST` works as soon as Forgejo is healthy.

### 2.1 Create the Forgejo administrator

The stack disables open registration (`DISABLE_REGISTRATION=true`); the
administrator creates every account.

```bash
# Choose a strong password yourself; it is printed in shell history.
docker compose exec forgejo forgejo admin user create \
  --admin \
  --username forgeadmin \
  --email admin@example.com \
  --password 'a-long-random-password'
```

Forgejo reserves logins such as `admin`/`root`; use `forgeadmin` or another
non-reserved name. Log in to Forgejo's own UI at `https://GIT_HOST` as that
admin. This UI is the
operator escape hatch for identity, runners and OAuth applications; the product
UI is OpenGit at `https://APP_HOST`.

### 2.2 Register the OpenGit OAuth application

1. In Forgejo: **Site Administration → Applications → Create OAuth2
   Application** (or user settings → Applications → Manage OAuth2
   Applications for a user-owned app).
2. Set the **redirect URI exactly** to
   `https://APP_HOST/auth/callback` (matching `OIDC_REDIRECT_URI` computed by
   Compose). Use a confidential client and enable the `openid`, `profile` and
   `email` scopes.
3. Copy the **Client ID** into `OIDC_CLIENT_ID` and the **Client Secret** into
   `OIDC_CLIENT_SECRET` in `deploy/.env`, replacing the bootstrap values.
4. Recreate the BFF with the new secret:
   ```bash
   docker compose up -d --force-recreate web
   ```
   (Re-run `docker compose run --rm secrets-preflight` if you want to confirm
   all seven secrets still validate; it checks patterns, not that the OAuth
   credentials are accepted by Forgejo.)
5. Sign in at `https://APP_HOST`. OpenGit redirects to the Forgejo OAuth
   authorize page and creates a server-side session on callback. The OAuth
   access token is discarded; all API calls use the private reverse-proxy
   identity (spec §5.5).

> If sign-in fails closed with an id_token error, verify that the registered
> redirect URI is byte-for-byte identical to
> `https://APP_HOST/auth/callback` and that the OAuth app is confidential.

### 2.3 LAN / internal deployment without public DNS

If the server is only reachable on a private network (for example a home lab)
and you do not have public DNS or port forwarding, use nip.io hostnames plus
Caddy's internal CA. The stack is otherwise identical.

1. Choose hostnames based on the server's LAN IP:
   - `APP_HOST=app.<LAN-IP>.nip.io`
   - `GIT_HOST=git.<LAN-IP>.nip.io`

   nip.io resolves these to `<LAN-IP>` from any client with internet DNS. If
   clients cannot use nip.io, add both names to their `/etc/hosts` instead.
2. In `deploy/Caddyfile`, uncomment the global `local_certs` line. Caddy now
   issues certificates from its internal CA for both hostnames instead of
   contacting Let's Encrypt. Never enable this on a public host.
3. Set the matching hostnames in `deploy/.env`, and register the OAuth redirect
   URI as `https://app.<LAN-IP>.nip.io/auth/callback` (the bootstrap order in
   §2 still applies).
4. Extract the CA certificate after Caddy starts:
   ```bash
   docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt \
     > opengit-root-ca.crt
   chmod 644 opengit-root-ca.crt
   ```
5. Trust that CA on every client that will use the browser or git over HTTPS:
   - **Debian/Ubuntu:** `sudo cp opengit-root-ca.crt /usr/local/share/ca-certificates/opengit-root-ca.crt && sudo update-ca-certificates`
   - **Fedora/RHEL:** copy to `/etc/pki/ca-trust/source/anchors/` and run `sudo update-ca-trust`
   - **Chrome/Chromium on Linux:** `certutil -A -d sql:$HOME/.pki/nssdb -t "C,," -n "OpenGit Local CA" -i opengit-root-ca.crt` (create the NSS DB with `certutil -N --empty-password -d sql:$HOME/.pki/nssdb` if needed)
   - **Firefox:** Settings → Privacy & Security → Certificates → View Certificates → Authorities → Import
   - **macOS/Windows:** import the certificate into the system trust store / "Trusted Root Certification Authorities".
   - For git, either trust the system store or set `git config --global http.sslCAInfo /path/to/opengit-root-ca.crt`. Prefer that over disabling TLS verification.
6. Until the CA is trusted, the browser shows a certificate warning; clicking through still works for a quick test, but OAuth/git are smoother once the CA is trusted.

**DHCP:** nip.io hostnames embed the IP. Reserve the server's LAN address on
your router (or configure a static address) so the names, OAuth redirect URI and
bookmarks keep working after a reboot. If the IP changes, update
`APP_HOST`/`GIT_HOST` in `deploy/.env`, the Caddyfile hostnames and the OAuth
app's redirect URI; then recreate `web` and `caddy`.

The deployed verification in `docs/verification.md` used this path on Ubuntu
24.04 with Docker 29.10 / Compose v5.8.1; the public ACME path is unchanged and
still requires public DNS and reachable ports 80/443.

---

## 3. Security model (read before exposing anything)

### Network and trust boundary

| Network | Members | Exposure |
| --- | --- | --- |
| `opengit-edge` | Caddy, forgejo, runner | Caddy publishes 80/443; nothing else publishes a port |
| `opengit-proxy` (internal, `172.31.0.0/24`) | Caddy at **172.31.0.2**, web | No internet route; only Caddy can reach the BFF |
| `opengit-api` (internal, `172.30.0.0/24`) | Forgejo (alias `forgejo-api`), web at **172.30.0.10** | No internet route. Forgejo accepts `X-WEBAUTH-USER` **only** from `172.30.0.10/32` |
| `opengit-data` (internal) | PostgreSQL, Forgejo | No internet route |

The BFF is the highest-value service: for any signed-in user it can act as that
user inside Forgejo. It is therefore unprivileged (UID 1000), has
`no-new-privileges`, drops all Linux capabilities, and obtains its Forgejo
identity only from the server-side session — never from browser-supplied
headers. Caddy strips `X-WEBAUTH-USER/EMAIL/FULLNAME` on **both** hostnames as
defence in depth, and the public Git host answers `404` for `/api/*`.

The BFF is deliberately **not** attached to `opengit-edge`: Forgejo, the
runner and any other edge peer cannot reach it, and the BFF has no internet
egress. Caddy reaches it only over `opengit-proxy`, where Caddy has the fixed
address `172.31.0.2`; `TRUST_PROXY=172.31.0.2/32` makes Fastify honour
`X-Forwarded-For` only from that address, so rate-limit/log client IPs cannot be
forged by other peers. If you change Caddy's proxy address, update `TRUST_PROXY`
and the validator expectation together.

The Forgejo web UI on `GIT_HOST` is reachable (it is required for OAuth login).
If your policy forbids that, restrict it with an additional Caddy matcher or a
VPN — do not remove OAuth login paths.

`REQUIRE_SIGNIN_VIEW` is intentionally `false`: the BFF performs an anonymous
`GET /api/v1/version` capability probe, which Forgejo rejects with `403` when
anonymous access is disabled. Private repositories and all mutations still
require authentication (registration is disabled). If the Forgejo web UI must
be entirely private, set it to `true` and expect the BFF to report the Forgejo
version as `unknown` until a service-account probe is implemented.

### Storage split

| Volume | Contents | Mounted into |
| --- | --- | --- |
| `opengit-forgejo-data` | `app.ini` (SECRET_KEY, DB password), SQLite fallback, LFS, attachments, queues, indexers, SSH host keys | Forgejo only |
| `opengit-forgejo-repositories` | bare Git repositories only | Forgejo (rw) only; no BFF mount today |
| `opengit-postgres-data` | PostgreSQL data directory | db only |
| `opengit-caddy-data` / `-caddy-config` | TLS certificates/account, Caddy config | Caddy only |
| `opengit-runner-data` | runner registration + config | runner only |

`forgejo-data` is **never** mounted into the BFF. The repository volume is not
mounted into the BFF either: it is reserved for a future blame/index worker
(spec Appendix C: mount it read-only only when that consumer exists).

### Secrets

- No credentials live in this repository. `.env.example` contains placeholders
  only; `deploy/.env` is git-ignored.
- Compose delivers secrets as files under `/run/secrets/` (never as plaintext in
  `docker inspect`): PostgreSQL reads `POSTGRES_PASSWORD_FILE`, Forgejo reads its
  database/security/OAuth2 secrets through the documented `*_URI` settings
  (`FORGEJO__database__PASSWD_URI=file:/run/secrets/…`,
  `FORGEJO__security__SECRET_KEY_URI`, `FORGEJO__oauth2__JWT_SECRET_URI`), and
  `deploy/docker-entrypoint.sh` maps `SESSION_SECRET_FILE` /
  `OIDC_CLIENT_SECRET_FILE` / `DATABASE_URL_FILE` to the environment names the
  BFF expects (`DATABASE_URL` carries the PostgreSQL session-store URL).
- `secrets-preflight` validates **all seven** secrets (non-empty, not
  `replace-with-*`, correct JWT encoding, and a `postgres://` BFF database URL)
  before `db`/`forgejo`/`web`/`caddy` start. `deploy/docker-entrypoint.sh`
  additionally fails closed on the BFF secrets (including `DATABASE_URL`) while
  a secret still begins with `replace-with-`.
- `OPENGIT_DATABASE_URL` is the BFF PostgreSQL session-store URL
  (`postgres://opengit_app:<OPENGIT_DB_PASSWORD>@db:5432/opengit`). It must
  use the **same password** as `OPENGIT_DB_PASSWORD`, because the first-boot
  init script creates that role with that secret. Generate the password
  URL-safe (no `+`, `/`, `=`) so it can be embedded unchanged, or percent-encode
  it. Delete the URL from `.env` only for a local in-memory fallback.
- `FORGEJO_JWT_SECRET` must be unpadded URL-safe base64 of exactly 32 bytes
  (`openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`); other encodings make
  Forgejo generate its own `JWT_SECRET`, which then conflicts with
  `JWT_SECRET_URI` on the next boot. It is Forgejo's **general signing secret**
  (CSRF/account-validation tokens), not the id_token key: OAuth2 id_token
  signing is pinned to `RS256` with an asymmetric key kept in `forgejo-data`.
- For production hardening, switch the top-level `secrets` sources to your
  secret manager (for example `file:` over root-owned files or an external
  secret provider) instead of environment-backed Compose secrets.

### Session storage

With `OPENGIT_DATABASE_URL` set (the Compose default), the BFF persists
server-side sessions in the `opengit` PostgreSQL database, so they survive
BFF restarts and redeploys and are covered by the PostgreSQL backup. The BFF
falls back to in-memory sessions only when `DATABASE_URL` is absent (local
development); in that mode a restart logs every user out. `/api/ready` reports
the session-store health and returns `503` if the configured store cannot be
reached.

### Production build mode

`deploy/compose.yaml` builds the web image with `VITE_LIVE_API=true`, so the
image ships the **live** OpenGit app (API/BFF driven), not the demo prototype
with mock data. The root Dockerfile sets the same value by default
(`ARG VITE_LIVE_API=true`); pass
`docker build --build-arg VITE_LIVE_API=false` only when you intentionally want
a demo image. A plain local `npm run build` (without the variable) still builds
the demo app, which is the expected development default.

### Not in the base profile

- No edge rate limiting (Caddy core has none) and no shared/distributed limiter:
  the BFF limiter is in-memory and per process (fine for the single-BFF profile;
  a Redis/Valkey-backed limiter is a later step).
- No object storage/MinIO (LFS/attachments use the data volume).
- No Valkey/Redis: sessions are durable in PostgreSQL for the single-BFF
  profile; a shared cache is only needed for multiple BFF replicas.
- No Kubernetes/HA. Forgejo is a single writable instance; do not scale the
  `forgejo` service.

---

## 4. Operations

```bash
cd deploy

docker compose ps                     # service health
docker compose logs -f --tail=200 web forgejo caddy
docker compose restart web            # e.g. after rotating a BFF secret
docker compose exec web node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>r.text()).then(console.log)"
docker compose run --rm secrets-preflight   # re-validate all seven secrets (incl. OPENGIT_DATABASE_URL) after editing deploy/.env
```

### Health endpoints (BFF)

| Path | Meaning |
| --- | --- |
| `/api/health` | liveness; 200 while the process serves, returns the **last cached** upstream snapshot and never awaits a Forgejo probe |
| `/api/ready` | BFF process + its session store only. With `DATABASE_URL` configured this is the PostgreSQL store and can return `503` when it is unreachable; without it the in-memory fallback is always ok. Never depends on Forgejo |
| `/api/health/upstream` | real Forgejo probe for dashboards/degraded UI; never used for load-balancer decisions |

### Verify the trust boundary

```bash
# Positive: the BFF (172.30.0.10 on the api network) is trusted.
docker compose exec web node -e "fetch('http://forgejo-api:3000/api/v1/user',{headers:{'X-WEBAUTH-USER':'admin'}}).then(async r=>console.log(r.status, await r.text()))"

# Negative: any other container's address is NOT trusted (expect 401/403).
docker compose exec forgejo curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'X-WEBAUTH-USER: admin' http://forgejo-api:3000/api/v1/user

# Public edge must not expose Forgejo's API (expect 404).
curl -sS -o /dev/null -w '%{http_code}\n' https://GIT_HOST/api/v1/version

# Browser-supplied identity headers must be ignored by the BFF.
curl -sS -H 'X-WEBAUTH-USER: admin' https://APP_HOST/api/session

# The BFF is isolated from the edge: Forgejo cannot reach it (expect failure).
docker compose exec forgejo curl -sS --max-time 2 http://172.31.0.2:8787/api/health   && echo 'UNEXPECTED: BFF reachable from edge' || echo 'expected: BFF unreachable from edge'
```

If the negative tests return `200`, stop and fix the network/trust settings
before exposing the instance.

### Upgrades

The spec requires pinned tags in production; replace the tags in
`deploy/compose.yaml` with digests before going live:

```bash
docker buildx imagetools inspect codeberg.org/forgejo/forgejo:17.0.3-rootless
docker pull codeberg.org/forgejo/forgejo:17.0.3-rootless
docker inspect --format='{{index .RepoDigests 0}}' codeberg.org/forgejo/forgejo:17.0.3-rootless
```

Procedure:

1. Read the Forgejo release/upgrade notes; confirm the BFF contract tests pass
   against the new version.
2. Take a full backup ([backup-restore runbook](../docs/runbooks/backup-restore.md)).
3. Pin the new tag/digest in `deploy/compose.yaml`.
4. `docker compose pull && docker compose up -d`.
5. Verify health endpoints, login, Git clone over HTTPS/SSH, and the trust
   boundary tests above.

Forgejo releases quarterly; patch security fixes within days. The LTS line is
15.0.x at the time of the spec and v19 is the next LTS — pick a line
deliberately rather than tracking `latest`.

### Optional Forgejo Actions runner

The `runner` service is behind the `runner` Compose profile and is not started
by default. The runner needs a container runtime to execute jobs (a rootless
dind sidecar or, preferably, a separate runner host — spec §6.5). Do not give
job containers the Docker socket or host paths.

```bash
cd deploy
# Create a runner registration token in Forgejo: Site Administration → Actions → Runners.
docker compose --profile runner run --rm runner \
  forgejo-runner register --no-interactive \
  --instance http://forgejo:3000 \
  --token '<RUNNER_REGISTRATION_TOKEN>' \
  --name opengit-runner \
  --labels docker
docker compose --profile runner up -d runner
docker compose logs -f runner
```

The runner uses the internal `edge` address to reach Forgejo; jobs still clone
through the public `ROOT_URL`, so the host must be able to resolve and reach
`https://GIT_HOST` (add split-horizon DNS or an egress proxy if hairpin NAT is
not available).

### Backups

Nightly backups and restore drills are mandatory before GA (spec §6.4, §6.9).
See [`docs/runbooks/backup-restore.md`](../docs/runbooks/backup-restore.md) for
the commands, RPO/RTO targets and the restore checklist.

---

## 5. Rotating secrets

| Secret | Action |
| --- | --- |
| `SESSION_SECRET` | Replace, `docker compose up -d web`; all users are logged out. |
| `OIDC_CLIENT_SECRET` | Rotate in Forgejo's OAuth app, update `.env`, `docker compose up -d web`. |
| `POSTGRES_PASSWORD` | `ALTER ROLE` via `docker compose exec db psql`, update `.env`, recreate `db` and `forgejo` (the same secret backs Forgejo's DB connection). |
| `FORGEJO_SECRET_KEY` | Do **not** rotate casually: it decrypts stored webhook/Actions/2FA secrets. Follow the Forgejo docs. |
| `FORGEJO_JWT_SECRET` | Forgejo's general signing secret: rotation invalidates CSRF/account-validation tokens (users may need to re-submit forms/re-verify) but not id_tokens, which use the pinned RS256 key in `forgejo-data`. |

After any change: `docker compose up -d --force-recreate <service>` so the
secret bind mount is refreshed.

---

## 6. Troubleshooting

- **Caddy serves the default page / certificate errors** — `APP_HOST` or
  `GIT_HOST` in `deploy/.env` do not match DNS, or ports 80/443 are blocked.
  Check `docker compose logs caddy`.
- **`502` from Caddy on the app host** — the BFF is not healthy. Check
  `docker compose logs web`; the entrypoint refuses placeholder secrets.
- **Forgejo API calls return `401`/`403`** — verify the BFF address is
  `172.30.0.10` on `opengit-api` and
  `FORGEJO__security__REVERSE_PROXY_TRUSTED_PROXIES` is still
  `172.30.0.10/32`, then re-run the trust-boundary tests. A BFF moved to another
  network fails closed by design.
- **Forgejo cannot write repositories** — the `forgejo-volume-init` service
  must complete before Forgejo starts; check its logs and rerun
  `docker compose up -d`.
- **Login redirects back to sign-in** — redirect URI mismatch, `COOKIE_SECURE`
  left at `true` on plain HTTP, or the browser blocks the OAuth state cookie.
  See the local-dev runbook for the HTTPS/dev caveat.
- **Disk growth** — check `docker system df`, the Forgejo data/repository
  volumes, and log rotation (services use the `json-file` driver capped at
  10 MB × 3 files).

---

## 7. File map

| Path | Purpose |
| --- | --- |
| `deploy/compose.yaml` | Stack definition (services, networks, volumes, secrets) |
| `deploy/Caddyfile` | Edge routing, TLS, headers, compression, header stripping |
| `deploy/docker-entrypoint.sh` | Maps Compose secret files to BFF env vars; placeholder guard |
| `deploy/postgres/init/01-create-opengit-db.sh` | First-boot creation of the BFF database/role |
| `deploy/scripts/preflight-secrets.sh` | Fail-closed validation of all six secrets before services start |
| `deploy/scripts/validate-deployment.py` | Static checks used by CI (no Docker daemon) |
| `.env.example` | Every variable with safe placeholders (copy to `deploy/.env`) |
| `Dockerfile` / `.dockerignore` | Multi-stage web+BFF image, non-root UID 1000 |
| `.github/workflows/ci.yml` | Install, typecheck, build on Node 24 + config checks |
| `docs/runbooks/local-dev.md` | Local Forgejo + BFF + Vite development |
| `docs/runbooks/backup-restore.md` | Backup, restore and RPO/RTO |

**Webhooks:** repository webhooks default to public `http(s)` targets. Set `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` only when Forgejo must deliver to private/loopback/container hosts; the BFF's URL filter is a first line, and Forgejo network/egress policy remains the final control.
