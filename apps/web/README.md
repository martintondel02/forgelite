# @forgelite/web

ForgeLite's React + TypeScript SPA. The original high-craft prototype is the
**default build**; the live production path is opt-in at build time and is
code-split into its own chunk.

```bash
npm run dev       -w @forgelite/web   # Vite on http://127.0.0.1:5173
npm run typecheck -w @forgelite/web
npm run test      -w @forgelite/web   # Node 24 `node --test` (no extra deps)
npm run build     -w @forgelite/web   # → apps/web/dist
npm run preview   -w @forgelite/web
```

## Demo mode (default)

`VITE_LIVE_API` is unset → `src/App.tsx` renders `DemoApp` exactly as before:
mock data, command palette, all views, both themes. No live code is loaded
(the live slice lives in a lazy chunk). Nothing in `src/data/**` or the demo
views was changed.

## Live mode

Build or serve the app with `VITE_LIVE_API=true`:

```bash
# Local development, with the BFF on :8787 (Vite proxies /api and /auth there)
VITE_LIVE_API=true npm run dev -w @forgelite/web

# Production bundle embedded in the BFF image
VITE_LIVE_API=true npm run build -w @forgelite/web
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
| `GET /api/dashboard` | Live `DashboardResponse` (stats + activity) rendered on the dashboard. |

`X-CSRF-Token` (cached in memory from the session response) is attached to
mutations. A `403 csrf_invalid` triggers one session refresh and a single
retry. Every failure is normalised to `ApiError` (`status`, `code`, `message`,
`fieldErrors`, `upstreamStatus`).

### Expired sessions

A `401` from any API call other than the `GET /api/session` probe dispatches a
`forgelite:session-expired` event on `window`. `LiveSessionProvider` listens,
re-reads the session once and renders the sign-in screen; the dashboard drops
its stale snapshot and shows its error state instead of a refresh banner. A
ref guard allows only one automatic re-check per expiry, so a server that
keeps returning 401 cannot cause a reload loop. Re-arming happens only after
the session re-check confirms the user is signed out (a new sign-in is a full
page load). The sign-out flow also walks `POST /auth/logout` →
`POST /api/auth/logout` → `GET /auth/logout` on 404/405 only.

### Live screens and states

- **Boot** — branded "connecting" splash while `GET /api/session` runs.
- **Sign-in** — polished handoff screen ("Continue with ForgeLite") using the
  existing design tokens, with the Forgejo/self-hosted explanation, instance
  version and OAuth `auth_error` codes surfaced.
- **Header** — real avatar (Forgejo URL with generated-initials fallback),
  display name, site-admin badge, Forgejo version, theme toggle, sign-out.
- **Dashboard** — four real stats, live activity feed with kind filters,
  session/instance side cards, `Updated …` freshness, manual refresh plus a
  gentle 60 s visible-tab refresh. Skeleton, retryable error and empty states.
- **Live indicator** — "Live" chips in the header, dashboard eyebrow and
  footer. There are no fixture fallbacks in live mode: if the API is down the
  surface says so instead of showing demo numbers.
- **Unwired routes** — any non-dashboard path shows an honest "not wired to the
  live API yet" screen instead of demo content.

## Source map

```
src/live/
  config.ts        VITE_LIVE_API flag
  api.ts           typed same-origin client, ApiError, CSRF, endpoints
  useLiveQuery.ts  minimal fetch/abort/retry state primitive
  theme.ts         shared theme storage + Shift+D (matches demo)
  session.tsx      LiveSessionProvider / useLiveSession (boot + sign-out)
  identity.tsx     Forgejo avatar/initials, brand mark, version label
  LoginView.tsx    sign-in handoff screen
  LiveHeader.tsx   real user/admin/sign-out header
  LiveShell.tsx    shell + footer + unwired-route fallback
  LiveDashboard.tsx live dashboard, skeleton/error/empty states
  LiveRoot.tsx     live root: boot states → login → shell
src/styles/live.css  live-only styles; reuses global tokens
```

`src/App.tsx` only gains the flag branch (`LiveRoot` is `React.lazy`); the demo
`App` body was renamed to `DemoApp` and is otherwise untouched.

## Remaining parity work

The live slice intentionally stops at session + dashboard. Still demo-only:
repository/code, pull requests/review, issues, Actions/logs, settings and
instance admin. The next frontend steps are router-level data loading with the
BFF contracts in `@forgelite/shared`, `GET /api/repos/...`, PR/diff and Actions
endpoints as they land, SSE for logs/notifications, and eventually replacing
`useLiveQuery` with TanStack Query plus an OpenAPI-generated client (see
`docs/FORGELITE_PRODUCTION_SPEC.md` §5.9).
