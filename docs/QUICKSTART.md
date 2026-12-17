# Start using OpenGit

OpenGit has two modes. Pick the one you need.

## 1. Preview the UI (no backend, 1 minute)

Requirements: Node.js 24+.

```bash
npm install
npm run dev:web
```

Open <http://127.0.0.1:5173>. This is the demo build: real UI and interactions, but fixture data. It is the fastest way to review the product and design.

## 2. Run the real platform locally

Requirements: Node.js 24+, a **Forgejo 17.x** binary, `openssl`, and about 15 minutes. This runs a real Forgejo, the real OpenGit BFF and the live SPA without Docker.

Follow the complete, copy-paste runbook: **[docs/runbooks/local-dev.md](runbooks/local-dev.md)**.

The short version:

1. Start Forgejo locally with SQLite, reverse-proxy API auth enabled, and an admin user.
2. Create a Forgejo **OAuth2 application** with redirect URI
   `http://127.0.0.1:5173/auth/callback` and scopes `openid profile email`.
3. Fill `.opengit-data/api.env` with the client ID/secret, `SESSION_SECRET`, and start
   `npm run dev:api`.
4. Create `apps/web/.env.local` with:
   ```bash
   VITE_LIVE_API=true
   ```
   then run `npm run dev:web` and open <http://127.0.0.1:5173>.
5. Click **Continue with OpenGit**, sign in on Forgejo, and authorize the app.

Real Forgejo 17.0.3 OIDC discovery, JWKS/id_token verification and the full browser
login flow have been exercised end to end. If login fails, see the troubleshooting
table in the runbook (the usual cause is a redirect URI or `127.0.0.1` vs
`localhost` mismatch).

### What works once signed in

- Dashboard with real repository/PR/issue/run counts and activity.
- Repository creation at `/new` (personal or organization owner, README bootstrap) and repository **General settings**: description, website, visibility, default branch, Issues/Pull-request toggles, archive/unarchive and typed-confirmation delete.
- Repository code explorer, branches/tags, file viewer, README.
- Commit history with branch/tag filtering and "Load older commits" pagination; commit detail with parsed diffs, stats and parent links.
- Compare branches and open a pull request from the UI (also reachable from the PR list's "New pull request" button), with existing-PR detection and blocked states.
- Pull requests: list, detail, conversation, commits, checks, diff, reviews, merge,
  close/reopen, inline threads and resolve, inline edit/delete.
- Issues: list/detail/create, comments, close/reopen, labels/assignees/milestone.
- Actions: read-only runs, jobs and ANSI logs (a runner is needed to produce new runs).
- Notifications inbox and command palette (repos, PRs, issues, people, repository files).
- User profiles, account settings/PATs, repository webhooks and an admin overview.
- **Agents** at `/agents`: create a Forgejo token, install the `opengit` CLI, generate a reusable CLI-first playbook (raw git/curl fallback included) for DeepSeek Harness / OpenCode / Claude Code / Codex, and follow reported tasks, pull requests and CLI usage (agent vs human). See [agent-setup.md](agent-setup.md) and [cli.md](cli.md).

## 3. Deploy for real

Requirements: a Docker host, two DNS names and ports 80/443/2222.

Follow **[deploy/README.md](../deploy/README.md)**. It covers secrets, the full
Compose stack, creating the first Forgejo admin, registering the OAuth app, TLS,
backup/restore and the security model.

> The Compose stack is statically validated and its production image is built and
> smoke-tested in CI, but Caddy/DNS/TLS must be exercised on your own host. The
> optional runner profile is not part of the validated default path.

## Current limits

- Forgejo 17 has no API for resolving review threads or editing review comments;
  OpenGit uses a PostgreSQL resolve overlay and delete+recreate for edits.
- Actions are read-only unless you run and register the optional Forgejo Runner.
- Webhook delivery history and some secondary settings sections (repository Access and
  Integrations, account appearance/notifications, runner fleet) are still not exposed;
  use the Forgejo UI for those.
- Repository creation initializes a README only (no `.gitignore`/license templates);
  repository rename/transfer/fork and access/team management stay in the Forgejo UI.
- The compare page lists commits and changed paths/statuses; Forgejo's compare API has
  no hunks, so line-by-line diffs are shown in commit detail and in the pull request
  after you open it. Compare selectors list branches; tags can be filtered in commit
  history.
- OpenGit is pre-1.0: the v0.6.0 rename is a breaking identifier change for existing
  deployments; see [REBRAND.md](REBRAND.md).
