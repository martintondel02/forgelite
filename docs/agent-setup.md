# Coding agents on OpenGit

OpenGit includes a dedicated **Agents** page at `/agents` for setting up a coding
agent (DeepSeek Harness, OpenCode, Claude Code, Codex, or any shell-capable agent),
giving it the `opengit` CLI + a reusable playbook, and following the work and
commands it runs.

The page has three tabs:

- **Set up agent** — choose the agent, choose a repository, create a one-time
  Forgejo token, install the CLI, and generate a reusable playbook (`AGENTS.md`
  or `CLAUDE.md`) with per-agent run instructions and a raw git/curl fallback.
- **Activity** — tasks your agents reported, with status, progress messages,
  branch/topic, summary, pull-request link and the CLI commands associated with
  the task.
- **Usage** — every reported CLI command (by agents and humans), filterable by
  All / Agents / Humans, with redacted arguments, exit status and duration.

![Agents setup page](screenshots/agents-setup.png)

![Agents CLI install and prompt](screenshots/agents-setup-cli.png)

![Agents activity feed](screenshots/agents-activity.png)

![Agents usage feed](screenshots/agents-usage.png)

## Requirements

- You can sign in to OpenGit.
- The account can access at least one repository. If you have none yet, create
  one in Forgejo's own UI for now (OpenGit live repository creation is not wired
  yet); it will appear in the Agents repository picker after a reload.
- Forgejo 17.x (AGit is used to open pull requests; verified against 17.0.3).
- For the CLI: Node.js 24+ on the machine running the agent. Without it, the
  playbook's raw git + curl fallback still works.

## Setup, step by step

1. Open **Agents** (the robot icon in the header, or `/agents`).
2. Pick your agent. The prompt file follows the agent's convention: `AGENTS.md`
   for DeepSeek Harness, OpenCode, Codex and Generic; `CLAUDE.md` for Claude Code.
3. Pick a repository. The prompt uses its real `owner/name`, default branch and
   Git URL.
4. Click **Create agent token**. The token is a Forgejo personal access token with
   least-privilege scopes:
   - `read:user` — lets OpenGit verify who the token belongs to;
   - `read:repository` — read repository metadata and clone private repositories;
   - `write:repository` — push the agent's topic and open pull requests via AGit.

   Copy it immediately: it is shown **once**, never stored by the Agents page,
   never put in the prompt or browser storage. Revoke it later in **Settings →
   Personal access tokens**.
5. Install the CLI (the page shows the copyable command):

   ```bash
   npm install -g https://github.com/martintondel02/opengit/releases/latest/download/opengit-cli.tgz
   opengit --version
   ```

6. Copy or download the generated prompt and save it as `AGENTS.md` (or
   `CLAUDE.md`) in the repository root.
7. In the shell that runs the agent, export the values the prompt lists:

   ```bash
   export OPENGIT_URL="https://app.example.com"
   export OPENGIT_GIT_URL="https://git.example.com"
   export OPENGIT_USER="your-login"
   export OPENGIT_TOKEN="<the agent token>"
   export OPENGIT_REPO="your-login/your-repo"
   export OPENGIT_AGENT="DeepSeek Harness"   # agent mode; unset for human mode
   ```

   - **DeepSeek Harness** — save as `AGENTS.md`; run `dsh web` (or
     `dsh --profile headless "<task>"`).
   - **OpenCode** — save as `AGENTS.md`; run `opencode`.
   - **Claude Code** — save as `CLAUDE.md`; run `claude`.
   - **Codex** — save as `AGENTS.md`; run `codex`.
   - **Generic** — any agent that can read files and run a shell.
8. Give the agent a task (for example, “Follow AGENTS.md and fix issue #12”).
9. Watch **Activity** and **Usage** (10-second polling while visible, plus Refresh).
   The Activity card shows the task, PR and its CLI commands; Usage shows every
   command with Agent/Human attribution.

Already have a token? Export it as `OPENGIT_TOKEN` and skip the create step. It
needs the `read:user` scope for reporting.

## What the agent does

The CLI-first playbook tells the agent to:

```bash
opengit clone "$OPENGIT_REPO"
cd your-repo
opengit task start --title "Fix login redirect"
# ... work and tests ...
git add <files you changed>
opengit commit -m "feat: fix login redirect"
opengit pr create --title "Fix login redirect" --description "Preserve the return path"
opengit task done --summary "Tests pass; PR opened"
opengit status
```

- `opengit task start` creates a task and saves it as the active task in
  `.git/opengit/state.json` (inside `.git`, mode `0600`, never committed).
- Stage the intended files with `git add <files>` first; `opengit commit` commits them (or use `--all` for tracked changes). In agent mode it appends the
  `OpenGit-Agent: <agent>` trailer automatically. Plain `git commit` is allowed
  if the trailer is added manually.
- `opengit pr create` pushes `HEAD` through Forgejo **AGit**
  (`refs/for/<base>/<topic>` with `-o title=...` and `-o description=...`), opens
  or updates the PR without exposing the Forgejo API, prints the PR URL/number,
  and updates the active task with the PR number.
- `opengit task done` marks the task complete using the PR from state.

The playbook also contains the **fallback**: raw credential-helper clone, `curl`
`POST /api/agent/tasks` + `PATCH`, AGit `git push`, `{base64}` multiline
descriptions and status values. Use it when the CLI is unavailable or the agent
environment lacks Node 24. Both paths report tasks and use the same API.

The prompt never contains the token (only `OPENGIT_TOKEN="<your agent token>"`),
and usage records never contain the token.

## CLI

See **[docs/cli.md](cli.md)** for the full command reference, environment
variables, redaction, state and packaging. Summary:

| Command | Purpose |
| --- | --- |
| `opengit status` | Verify the token and show context/mode |
| `opengit clone [owner/repo] [--dir <dir>]` | Clone using the token via a one-shot credential helper |
| `opengit task start/update/done/list/show` | Manage the active task |
| `opengit pr create --title ...` | AGit pull request, PR number, task update |
| `opengit commit -m ...` | Git commit with agent trailer in agent mode |

**Agent vs human:** the same CLI and commands work for both. `OPENGIT_AGENT`
(or `--agent <name>`) marks usage as agent mode and adds the commit trailer; with
it unset the usage is attributed to `human`. `--no-usage` / `OPENGIT_NO_USAGE=1`
opts a human invocation out of usage records; the playbook does not set it for
agents. Attribution is self-declared (the token is still your account PAT), so
treat it as an audit aid, not an authorization boundary.

## API reference

Browser routes use the normal session cookie and CSRF protection:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/agents/tasks?limit=` | List your tasks, newest first (default 50, max 100) |
| `DELETE` | `/api/agents/tasks/:id` | Dismiss a task from Activity (does not delete branches/PRs) |
| `GET` | `/api/agents/commands?limit=&taskId=&actor=` | List your CLI usage (default 100, max 200; optional `taskId`, `actor=agent|human`) |

The CLI uses Bearer-only routes (`Authorization: Bearer <token>`; session cookies
are ignored):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/agent/whoami` | Verified login (`opengit status`) |
| `GET` | `/api/agent/tasks?limit=` | List your tasks |
| `GET` | `/api/agent/tasks/:id` | Fetch one own task (`opengit task show`) |
| `POST` | `/api/agent/tasks` | Create a task (`opengit task start`) |
| `PATCH` | `/api/agent/tasks/:id` | Update a task (`opengit task update/done`, `pr create`) |
| `POST` | `/api/agent/commands` | Report one CLI usage record (CLI best-effort) |

The agent routes authenticate with the Forgejo PAT verified live; mutations
re-verify upstream even after a positive cache hit, so revoked tokens cannot
create/update tasks. They are exempt from the session/CSRF hook (only the exact
agent route shapes), while Origin/Sec-Fetch-Site checks and the normal security
headers still apply. `/api/agents/*` browser routes remain session+CSRF
protected. `POST /api/agent/commands` has its own per-IP rate limit (default
240/min).

### Usage record fields

`{ id, login, actor, agent, command, args, repo, branch, taskId, exitCode,
durationMs, createdAt }`. `actor` is `agent` when an agent name is supplied, else
`human`; `args` are already redacted by the CLI (free-text values become `…`).
Only the token owner sees their own tasks and commands. Tasks are capped at 200
per login and 50 events each; usage is capped at 1,000 rows per login with 30-day
retention. With `DATABASE_URL` set, state lives in PostgreSQL tables
`opengit_agent_task` and `opengit_cli_command`; otherwise both use in-memory
stores that reset on restart.

## Security model and recommendations

- The agent token is a Forgejo personal access token for **your** account. Treat
  an agent like a collaborator with limited scope and revoke the token if it leaks.
- Protect the default branch in Forgejo if you want to require review before
  merging. The prompt forbids pushing to the default branch, but only branch
  protection is enforced.
- The token is never stored by the task/usage API, never logged and never placed
  in the playbook. The CLI never accepts it as a flag and never writes it to
  `.git/config`, URLs or state. Do not paste it into commits or PR descriptions.
- Token revocation is immediate for Git operations and for task/usage mutations
  (fresh verification). Read-only agent calls (e.g. task list, whoami) may reuse
  a positive cache for up to 60 seconds; they grant no code access.
- The agent only talks to the public Git host for Git/AGit and to the OpenGit BFF
  for task/usage reporting. The Forgejo API remains private.
- Usage records stay in your instance; nothing is sent to a third party. The
  CLI reports only its own invocations — raw shell/git commands and raw fallback
  calls are not visible (task reports from the fallback still are). The
  `/api/agent/commands` endpoint accepts self-reported records from any valid
  token, so usage (including the agent name) is an audit aid, not tamper-proof
  evidence.
- The CLI command log does not grant permissions; every Forgejo operation still
  runs as the token owner and is re-checked by Forgejo.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `401 agent_unauthorized` from the CLI or `/api/agent/tasks` | `OPENGIT_TOKEN` missing, mistyped, revoked, or the token lacks `read:user`. Create a new agent token on the Agents page. |
| `404 repo_not_found` | The token's account cannot access that repository, or `repo` is not `owner/name`. |
| `400 validation_failed` | A field is outside its bounds (title > 160, summary > 2000, message > 500, unsafe branch/topic, or an unknown property). The CLI prints the server message. |
| `opengit: command not found` | Install the CLI (`npm install -g ...`) or use the prompt's raw fallback. Node 24+ is required. |
| `opengit clone` fails with auth | Check `OPENGIT_GIT_URL`, `OPENGIT_USER`, `OPENGIT_TOKEN` and that the token has `read:repository`/`write:repository`. |
| `pr create` says a PR already exists | Add `--force` (AGit `force-push=true` only; it never force-pushes git) or use a new `--topic`. |
| PR description is one line only | AGit supports a single-line description. `opengit pr create` base64-encodes multiline descriptions automatically. |
| Activity is empty | The agent did not call `task start` / the task API. Check the token and whether the prompt was followed. |
| Usage is empty | The agent used the raw fallback instead of the CLI, or logging was disabled/rate-limited. The CLI reports only its own commands; raw fallback calls are not logged. |
| Task/usage rows disappear after restart | `DATABASE_URL` is not set, so the in-memory stores were used. Configure PostgreSQL for durable state. |
| Pull request shows the wrong file count | Fixed in v0.7.0: Forgejo can report zero stats for AGit PRs; OpenGit derives stats from the diff when upstream says zero. |

## Limits

- Agent Activity and Usage show only what is reported; unreported agent
  branches/PRs are not auto-discovered.
- Agents run on your machine; there is no hosted/scheduled agent runner.
- There are no issue/review/merge CLI commands yet; those operations remain in
  the web UI / Forgejo UI. The CLI covers clone, tasks, commits, AGit PR creation,
  status and usage.
- The Agents page install command points at the `martintondel02/opengit` GitHub
  release (`opengit-cli.tgz`); self-hosted forks should adjust the URL.
- Usage shows the latest 200 records in the UI; up to 1,000 rows per login are
  retained for 30 days and can be read through the API with `limit`, `taskId`
  and `actor` filters.
