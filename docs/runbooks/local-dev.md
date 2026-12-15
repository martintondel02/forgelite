# Runbook: local development

Run Forgejo, the ForgeLite BFF and the ForgeLite web app locally **without
Docker**, using the Node.js toolchain and a Forgejo binary. This mirrors the
production topology closely enough to develop login, sessions and the Forgejo
API adapter:

```
browser ──▶ Vite dev server (127.0.0.1:5173)
              ├─ /api, /auth ──▶ BFF (127.0.0.1:8787) ──▶ Forgejo API (127.0.0.1:3000)
              └─ SPA (demo mode or live mode)

browser ──▶ Forgejo web/OAuth UI (http://localhost:3000)
```

The BFF uses Forgejo's **private reverse-proxy API authentication**: every API
call carries `X-WEBAUTH-USER` derived from the server-side session. Locally,
Forgejo trusts that header only from loopback addresses
(`127.0.0.1/32,::1/128`), so keep Forgejo bound to `127.0.0.1` and never expose
its API port. Production trusts only the BFF's fixed container address.

> Docker is not required for this runbook and is not installed on the machine
> this repository was authored on. Everything below uses local processes.

---

## 1. Prerequisites

- Node.js **24** (repo `engines`) and npm.
- A Forgejo **17.x** binary matching your OS/architecture. Download it from
  <https://codeberg.org/forgejo/forgejo/releases> (or the
  <https://data.forgejo.org> mirror), verify the published checksum, and place
  it on your `PATH` (for example `~/.local/bin/forgejo`).
- `openssl` for secrets.

```bash
cd /path/to/forgelite        # repository root
npm install                  # installs all workspaces
node --version               # must be v24.x
forgejo --version            # must be 17.x for parity with deploy/compose.yaml
```

---

## 2. Run a local Forgejo

State stays under `.forgelite-data/` (already git-ignored).

```bash
REPO="$(pwd)"
FORGEJO_DIR="$REPO/.forgelite-data/forgejo"
mkdir -p "$FORGEJO_DIR/custom/conf" "$FORGEJO_DIR/data" "$FORGEJO_DIR/log"

# Generate stable local secrets once.
SECRET_KEY="$(openssl rand -hex 32)"
INTERNAL_TOKEN="$(openssl rand -hex 32)"
# Forgejo decodes [oauth2] JWT_SECRET as unpadded URL-safe base64 of exactly
# 32 random bytes. Plain base64 output (with +, / and =) is rejected and
# Forgejo then writes its own JWT_SECRET next to your value, which conflicts
# on the next start ("Cannot specify both JWT_SECRET_URI and JWT_SECRET").
JWT_SECRET="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
```

Create `$FORGEJO_DIR/custom/conf/app.ini` (replace the three `REPLACE_…`
values and `YOUR_LOGIN` with your OS user from `whoami`):

```ini
APP_NAME = ForgeLite Dev
RUN_USER = YOUR_LOGIN
WORK_PATH = /absolute/path/to/repo/.forgelite-data/forgejo

[server]
PROTOCOL = http
HTTP_ADDR = 127.0.0.1
HTTP_PORT = 3000
ROOT_URL = http://localhost:3000/
DISABLE_SSH = true
OFFLINE_MODE = false

[database]
; The bare binary defaults to MySQL, so select SQLite explicitly for local dev.
DB_TYPE = sqlite3
; PATH defaults to <WORK_PATH>/data/forgejo.db.

[security]
INSTALL_LOCK = true
SECRET_KEY = REPLACE_WITH_SECRET_KEY
INTERNAL_TOKEN = REPLACE_WITH_INTERNAL_TOKEN
REVERSE_PROXY_AUTHENTICATION_USER = X-WEBAUTH-USER
; Trust ONLY loopback: the BFF runs on the same machine. Never add LAN ranges.
REVERSE_PROXY_TRUSTED_PROXIES = 127.0.0.1/32,::1/128

[service]
ENABLE_REVERSE_PROXY_AUTHENTICATION_API = true
; Registration can stay open locally so you can create test users in the UI.
DISABLE_REGISTRATION = false
REQUIRE_SIGNIN_VIEW = false

[oauth2]
; Unpadded URL-safe base64 of exactly 32 bytes (see the openssl pipeline above).
JWT_SECRET = REPLACE_WITH_JWT_SECRET

[log]
MODE = console
LEVEL = Info
```

Start Forgejo in its own terminal:

```bash
GITEA_WORK_DIR="$REPO/.forgelite-data/forgejo" \
GITEA_APP_INI="$REPO/.forgelite-data/forgejo/custom/conf/app.ini" \
  forgejo web
```

Create the administrator (in the same terminal, after the server is up; a
second shell with the same two environment variables works too):

```bash
GITEA_WORK_DIR="$REPO/.forgelite-data/forgejo" \
GITEA_APP_INI="$REPO/.forgelite-data/forgejo/custom/conf/app.ini" \
  forgejo admin user create --admin \
    --username forgeadmin \
    --email forgeadmin@example.com \
    --password 'choose-a-strong-local-password'
```

> Forgejo reserves `admin`, `root` and similar names for internal use; the
> command fails with `name is reserved [name: admin]`. Use another login such
> as `forgeadmin`.

Sign in at <http://localhost:3000> and confirm the instance is healthy.

### Register the local OAuth application

1. As the admin (`forgeadmin`): **Site Administration → Applications → Create
   OAuth2 Application** (or the user-level OAuth applications page).
2. **Redirect URI:** `http://127.0.0.1:5173/auth/callback` — exactly, no
   trailing slash. The callback must use the **Vite dev origin** (port 5173):
   Vite proxies `/auth` to the BFF on 8787, so the browser stays on the SPA
   origin and the post-login redirect returns to the app. Using the BFF port
   directly (8787) would store the cookie on the wrong origin and redirect the
   browser to a server that does not serve the SPA.
3. Enable the `openid`, `profile` and `email` scopes; use a confidential client.
4. Copy the **Client ID** and **Client Secret** for the next step.

> `localhost` and `127.0.0.1` are **different origins** and different cookie
> hosts. Use `127.0.0.1` consistently in the registered redirect URI, in
> `OIDC_REDIRECT_URI`, and in the browser URL. Mixing them loses the OAuth
> state cookie or fails the redirect-URI check — the most common local login
> failure.

> ForgeLite uses **id_token-only** login: the OAuth callback verifies the
> `id_token`, reads the username, then discards the access/refresh tokens
> (spec §5.5). All Forgejo API calls use the reverse-proxy identity, not the
> OAuth token. If the callback reports a missing/invalid id_token, check the
> Forgejo version and the OAuth application settings — do not "fix" it by using
> the access token.

---

## 3. Run the BFF

Create a git-ignored env file for your shell (e.g.
`.forgelite-data/api.env`) and export it. Variable names match the production
image and `deploy/compose.yaml`:

```bash
cat > "$REPO/.forgelite-data/api.env" <<'EOF'
export NODE_ENV=development
export PORT=8787
export FORGEJO_PUBLIC_URL=http://localhost:3000
export FORGEJO_INTERNAL_URL=http://127.0.0.1:3000
export OIDC_CLIENT_ID=replace-with-local-oauth-client-id
export OIDC_CLIENT_SECRET=replace-with-local-oauth-client-secret
export OIDC_REDIRECT_URI=http://127.0.0.1:5173/auth/callback
export SESSION_SECRET=replace-with-openssl-rand-base64-48
export COOKIE_SECURE=false
export PUBLIC_GIT_URL=http://localhost:3000
export PUBLIC_SSH_PORT=2222
# Optional: PostgreSQL-backed sessions. Without DATABASE_URL the BFF uses its
# in-memory store (a restart signs you out). The production Compose stack always
# sets this via the forgelite_database_url secret.
# export DATABASE_URL=postgres://forgelite_app:YOUR_PASSWORD@127.0.0.1:5432/forgelite
EOF

# The OAuth app must be registered with exactly this redirect URI
# (http://127.0.0.1:5173/auth/callback), and the browser must use
# http://127.0.0.1:5173 (not localhost) so the session cookie origin matches.
# Fill in the OAuth values and a real SESSION_SECRET, then:
$EDITOR "$REPO/.forgelite-data/api.env"
set -a; . "$REPO/.forgelite-data/api.env"; set +a

npm run dev:api          # tsx watch apps/api/src/server.ts, listens on :8787
```

Smoke test the BFF:

```bash
curl -sS http://127.0.0.1:8787/api/health
curl -sS http://127.0.0.1:8787/api/ready
curl -sS http://127.0.0.1:8787/api/session   # unauthenticated JSON
```

Verify the private API trust path from loopback (expect `200` and the user:

```bash
curl -sS -H 'X-WEBAUTH-USER: admin' http://127.0.0.1:3000/api/v1/user
```

`COOKIE_SECURE=false` is required for plain-HTTP localhost. If the BFF uses a
`__Host-` cookie prefix even in dev, plain HTTP cannot set that cookie: use
`https://app.localhost` via a local Caddy with its internal CA (see
`deploy/Caddyfile`) or a tunnel, and keep `COOKIE_SECURE=true`.

**Session storage.** By default the BFF keeps server-side sessions in memory, so
restarting it signs you out. Set `DATABASE_URL` to a local PostgreSQL database
to use the durable Postgres store instead (the BFF owns its schema
initialisation). If you want the same database/role the Compose stack creates,
run `deploy/postgres/init/01-create-forgelite-db.sh` against your local server or
create the role/database manually, then use that URL. `/api/ready` returns `503`
when the configured session store cannot be reached.

---

## 4. Run the web app in live mode

The prototype runs in demo mode by default. Live mode is opt-in through
`VITE_LIVE_API` (task-5 contract):

```bash
printf 'VITE_LIVE_API=true\n' > apps/web/.env.local   # git-ignored (*.local)
npm run dev:web          # Vite on http://127.0.0.1:5173
```

Vite proxies `/api` and `/auth` to `http://127.0.0.1:8787`
(`apps/web/vite.config.ts`), so the browser sees a single origin and
same-origin session cookies work.

Open <http://127.0.0.1:5173>, click **Continue with ForgeLite**, sign in on
Forgejo as `forgeadmin`, and you should land back on the live dashboard at
`http://127.0.0.1:5173/` (the BFF redirects to the app origin derived from
`OIDC_REDIRECT_URI`). Signing out calls the
BFF logout route and destroys the server-side session.

Demo mode remains available by removing `apps/web/.env.local` (or setting
`VITE_LIVE_API=false`); never make demo numbers look like real instance data.

---

## 5. Creating users, PATs and service accounts

```bash
# Create a normal user in Forgejo (registration is disabled in production).
GITEA_WORK_DIR="$REPO/.forgelite-data/forgejo" \
GITEA_APP_INI="$REPO/.forgelite-data/forgejo/custom/conf/app.ini" \
  forgejo admin user create --username alice --email alice@example.com \
    --password 'choose-a-strong-local-password'
```

- **Personal access tokens (PATs):** Forgejo → user settings → Applications →
  Access Tokens. Use them for Git-over-HTTPS or scripts — not for the ForgeLite
  browser, which uses server-side sessions and reverse-proxy identity only.
  Tokens are revealed once; never commit them.
- **Service account:** optional, non-admin, only for system tasks without a user
  context (health probes/index reconciliation). Do not route user requests
  through it (spec §5.5).

---

## 6. Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `401`/`403` from `/api/v1/*` on loopback | `ENABLE_REVERSE_PROXY_AUTHENTICATION_API`, `REVERSE_PROXY_AUTHENTICATION_USER` or `REVERSE_PROXY_TRUSTED_PROXIES` missing/typo'd in `app.ini`; restart Forgejo and retry. |
| Forgejo API works from the BFF but not from another machine | Intended: only loopback is trusted locally. Production trusts only the BFF container IP. |
| OAuth callback fails with state mismatch | Redirect URI mismatch or the browser blocked the OAuth state cookie; compare `OIDC_REDIRECT_URI` with the registered URI byte-for-byte (host included). |
| Logged in on 3000 but the app on 5173 is unauthenticated | `localhost` vs `127.0.0.1` (or 3000 vs 5173) mismatch: cookies are host-scoped. Register and use `http://127.0.0.1:5173/auth/callback` consistently. |
| `name is reserved [name: admin]` | Forgejo reserves `admin`; create `forgeadmin` (or another non-reserved login). |
| `id_token` missing/invalid | Forgejo version or OAuth app scopes; see the note in §2. |
| Sign-in succeeds but `/api/session` is unauthenticated | Cookie blocked: check `COOKIE_SECURE`, `SameSite`, and that the browser uses `localhost` (not a mixed `127.0.0.1`/`localhost` origin switch). |
| Vite does not proxy | Start the BFF on 8787 first; `apps/web/vite.config.ts` proxies `/api` and `/auth` there. |
| Port 3000/8787 already in use | Stop the conflicting process (`ss -ltnp \| grep -E '3000\|8787'`). |

For a full-stack test closer to production (Caddy + TLS + PostgreSQL +
rootless Forgejo), use `deploy/compose.yaml` on a Docker host; see
[`deploy/README.md`](../../deploy/README.md).
