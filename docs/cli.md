# The `opengit` CLI

`opengit` is the command-line client for OpenGit. It works the same way for
agents and humans: the commands are identical, and agent mode is just an
attribution flag (`OPENGIT_AGENT`) that also adds the commit trailer.

The CLI is optional. The Agents page playbook still includes the raw
git + curl fallback, and the existing task API remains supported.

## Install

Requirements: Node.js **24+** and `git`.

The CLI is attached to every GitHub release as a tarball:

```bash
npm install -g https://github.com/martintondel02/opengit/releases/latest/download/opengit-cli.tgz
opengit --version
```

For a pinned version use the versioned asset
`.../releases/download/vX.Y.Z/opengit-cli-X.Y.Z.tgz`. If you run a fork, replace
the repository path in the URL. The CLI has no runtime dependencies.

From a checkout (development):

```bash
npm install
npm run build -w @opengit/cli
node apps/cli/dist/cli.js --help
```

## Authenticate and configure

The CLI reads configuration from environment variables. It never reads a token
from a flag and never writes the token to disk.

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENGIT_URL` | server commands | OpenGit app URL (BFF), e.g. `https://app.example.com` |
| `OPENGIT_TOKEN` | server commands | Forgejo personal access token from the Agents page or Settings → Personal access tokens |
| `OPENGIT_GIT_URL` | `clone` | Git host base URL, e.g. `https://git.example.com` |
| `OPENGIT_USER` | no | Git HTTP username and fallback commit identity (defaults to `opengit`) |
| `OPENGIT_EMAIL` | no | Fallback commit email when git has no `user.email` (default `<user>@noreply.<git host>`) |
| `OPENGIT_REPO` | no | Default repository, `owner/name` |
| `OPENGIT_AGENT` | no | Agent name. When set, the CLI is in **agent mode**: usage is attributed to that agent and `opengit commit` adds the `OpenGit-Agent: <name>` trailer |
| `OPENGIT_TASK_ID` | no | Active task id override (otherwise read from local state) |
| `OPENGIT_NO_USAGE` | no | `1`/`true` disables usage reporting (same as `--no-usage`) |
| `OPENGIT_DEBUG` | no | `1`/`true` prints debug notes for optional operations to stderr |

The token needs the same scopes the Agents page creates:
`read:user`, `read:repository`, `write:repository`. Humans can create such a
token in **Settings → Personal access tokens**. The CLI talks to the Git host
for Git/AGit and to the OpenGit BFF for tasks/usage; the Forgejo API remains
private.

```bash
export OPENGIT_URL="https://app.example.com"
export OPENGIT_GIT_URL="https://git.example.com"
export OPENGIT_USER="your-login"
export OPENGIT_TOKEN="<your token>"
export OPENGIT_REPO="your-login/your-repo"

# Agent mode (set by the Agents page playbook):
export OPENGIT_AGENT="DeepSeek Harness"

# Human mode: leave OPENGIT_AGENT unset.
```

All commands accept `--json` where noted, `--help`, and `--version`. The exit
code is `0` on success, `1` for a configuration/API/git failure and `2` for a
usage error; git failures may propagate git's own non-zero exit code.

## Commands

### `opengit status [--json]`

Shows the app URL, the login returned by `GET /api/agent/whoami`, agent mode,
repository, git URL, active task and whether usage reporting is on. Requires a
valid token; exits non-zero when the token is rejected.

### `opengit clone [owner/repo] [--dir <dir>]`

Clones `${OPENGIT_GIT_URL}/<owner/repo>.git` using a one-shot git credential
helper that reads `OPENGIT_USER` and `OPENGIT_TOKEN` from the environment. The
repository defaults to `OPENGIT_REPO`; the directory defaults to the repository
name. The token is never put in the URL or argv. If git has no `user.name` or
`user.email` configured, the clone gets a repository-local fallback identity
from `OPENGIT_USER`/`OPENGIT_EMAIL` (email defaults to `<user>@noreply.<git
host>`), so a fresh agent machine can commit immediately; existing git identity
is preserved.

### `opengit task start --title <title> [--branch <topic>] [--message <text>]`

Creates a task with `POST /api/agent/tasks`. The repository is `OPENGIT_REPO` or
is inferred from the git origin remote. Inside a git repository the CLI saves
`{taskId, repo, branch, prNumber?}` to `.git/opengit/state.json` (mode `0600`;
inside `.git`, so it never appears in commits). Outside git the task is still
created and the missing state is noted on stderr. In agent mode the agent name
is included with the task. In human mode the CLI omits it; if a server still
requires an agent name the CLI retries once with `"human"` while usage attribution
stays `human`.

### `opengit task update [--status running|completed|failed|blocked] [--pr <n>] [--summary <text>] [--message <text>] [--branch <topic>] [--task <id>]`

Updates a task with `PATCH /api/agent/tasks/:id`. At least one field is required.
The task id comes from `--task`, `OPENGIT_TASK_ID`, or local state. `--pr` and
`--branch` are also saved to state.

### `opengit task done [--pr <n>] [--summary <text>] [--message <text>] [--task <id>]`

Marks the task completed. `--pr` defaults to the PR number saved in state. On
success the local task state is cleared.

### `opengit task list [--limit <n>] [--json]` / `opengit task show [--task <id>] [--json]`

Lists your tasks or shows one task and its timeline. `task show` uses
`GET /api/agent/tasks/:id`.

### `opengit pr create --title <title> [--description <text>] [--base <branch>] [--topic <slug>] [--remote origin] [--force]`

Run inside a git repository. Pushes `HEAD` to the Forgejo **AGit** ref:

```bash
git push <remote> HEAD:refs/for/<base>/<topic> \
  -o title=<title> -o description=<description> [-o force-push=true]
```

- `--base` defaults to the saved base, then `<remote>/HEAD`, then `main`.
- `--topic` defaults to the saved topic, then the sanitized current branch, then
  a generated topic (letters, digits, `.`, `_`, `-`; max 80 characters).
- A multiline description is encoded as `{base64}<...>` on one line.
- `--force` only passes the AGit `force-push=true` option; it never passes git's
  `--force`.
- The CLI parses the PR number from `/pulls/<n>` in git's output, prints the PR
  URL (`<OPENGIT_URL>/repos/<owner>/<name>/pull/<n>`) and updates the active
  task best-effort with the PR number and `Opened pull request #<n>`.
- Git HTTP auth uses the same one-shot credential helper (only when
  `OPENGIT_USER`/`OPENGIT_TOKEN` are set); `GIT_TERMINAL_PROMPT=0` prevents
  hangs. A plain branch push is not used; the default branch is never pushed.

### `opengit commit -m <message> [-m <message>...] [--all] [-- <paths>...]`

Runs `git commit`. Stage the intended files first with `git add <files>` (or pass `--all` for tracked changes). In agent mode an extra `-m "OpenGit-Agent: <agent>"` trailer
is appended unless a message already contains that trailer line. `--all` adds
`-a`; explicit paths are passed after `--`. If git has no `user.name`/`user.email`
configured (common on fresh agent machines), the missing fields are supplied
for this commit via `-c` from `OPENGIT_USER`/`OPENGIT_EMAIL` (default
`<user>@noreply.<git host>`); configured identities always win. The commit
message content is never reported to the usage endpoint.

## Usage tracking

Each recognized CLI command sends one small record to
`POST /api/agent/commands` (Bearer token) after it finishes, best-effort with a
short timeout. A logging failure never fails the underlying command. Records are
visible in the **Agents → Usage** tab and as the per-task command trace on the
Activity tab.

- **Actor:** `OPENGIT_AGENT` set (or `--agent <name>`) → `actor: agent` with the
  agent name; otherwise `actor: human` with `agent: null`. Attribution is
  **self-declared** by the CLI; the token still authenticates the account, and a
  client could claim any agent name. It is an audit aid, not an authorization
  boundary.
- **Recorded:** command path (e.g. `task start`, `pr create`), redacted argument
  list, actor/agent, repository, branch, active task id, exit code, duration and
  timestamp.
- **Redacted:** free-text values (`--title`, `--description`, `--message`,
  `--summary`, `-m`) are replaced with `…`; the token, environment, commit
  messages, commit contents and command output are never recorded. The BFF does
  not re-redact, so the CLI redacts before sending. Arguments are limited to 20
  items of 200 characters each.
- **Opt out:** `--no-usage` or `OPENGIT_NO_USAGE=1` disables reporting for that
  invocation (mainly for humans). Help/version are never reported. The Agents
  playbook does not set the opt-out for agents.
- **Retention:** the BFF keeps at most 1,000 commands per login and deletes
  records older than 30 days; the UI shows the latest 200. Storage is the
  PostgreSQL table `opengit_cli_command` when `DATABASE_URL` is set, otherwise
  in-memory (lost on restart). Records are login-scoped; only the token owner can
  read their own usage.
- **Rate limit:** `POST /api/agent/commands` has its own per-IP limit (default
  240/min, `RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE`), separate from the general
  mutation limit. If it fails or is rate-limited, the CLI continues; the row is
  simply missing.
- **Command coverage:** only commands run through the CLI are recorded. Shell
  commands, raw `git` and curl fallback calls are not observable; task reports
  from the fallback still appear, and the CLI commands that call them are logged.
- **Self-declared vs server checks:** the server validates the PAT live (mutating
  agent routes re-verify upstream even after a positive cache hit), validates
  the command shape/args/bounds, requires a referenced task to belong to the
  login, and rejects session-cookie-only requests.

## Typical agent run

```bash
export OPENGIT_URL="https://app.example.com"
export OPENGIT_GIT_URL="https://git.example.com"
export OPENGIT_USER="alice"
export OPENGIT_TOKEN="<agent token>"
export OPENGIT_REPO="alice/proj"
export OPENGIT_AGENT="DeepSeek Harness"

opengit clone "$OPENGIT_REPO"
cd proj
opengit task start --title "Fix login redirect"
# ... edit files, run tests ...
git add <files you changed>
opengit commit -m "feat: fix login redirect"
opengit pr create --title "Fix login redirect" --description "Preserve the return path after sign-in"
opengit task done --summary "Tests pass; PR opened"
```

In human mode the same session works after unsetting `OPENGIT_AGENT`; the usage
rows show a Human badge instead of the agent name.

## State and security notes

- `.git/opengit/state.json` contains only task/PR/branch context; it is created
  with mode `0600` and is never committed. `OPENGIT_TASK_ID` overrides it.
- The token is read only from `OPENGIT_TOKEN`; it is never printed, stored in
  state, passed as a command-line argument, or written to `.git/config`. A
  one-shot credential helper passes it to git through the environment.
- The CLI never calls the Forgejo REST API directly; Git/AGit go to the public
  Git host and task/usage calls go to the OpenGit BFF. Nothing is sent to any
  third-party service.
- `opengit pr create` and `opengit task update` can be run by a human too; the
  same permissions as the token owner apply.

## Limitations (v0.9.0)

- No issue/review/merge commands yet; those need dedicated Bearer-authenticated
  BFF operations. Use the Forgejo UI or the web UI for those.
- Only CLI invocations are recorded, not arbitrary shell/git commands.
- Attribution is self-declared (see above).
- The CLI install command in the Agents page points at the
  `martintondel02/opengit` GitHub release asset; forks should adjust it.
- Commands run after the fact are logged; there is no live "currently running"
  command status yet.
- Node.js 24+ is required on the machine running the CLI. If the agent's
  environment lacks it, use the raw git + curl fallback from the Agents page.
