# Coding agents on OpenGit

![Agents setup page](screenshots/agents-setup.png)

![Agents activity feed](screenshots/agents-activity.png)

OpenGit includes a dedicated **Agents** page at `/agents` for setting up a coding
agent (DeepSeek Harness, OpenCode, Claude Code, Codex, or any shell-capable agent)
and following the work it reports.

The page has two tabs:

- **Set up agent** — choose the agent, choose a repository, create a one-time
  Forgejo token, and generate a reusable playbook (`AGENTS.md` or `CLAUDE.md`)
  plus per-agent run instructions.
- **Activity** — the tasks your agents reported, with status, progress messages,
  branch/topic, summary and a link to the pull request.

## Requirements

- You can sign in to OpenGit.
- The account can access at least one repository. If you have none yet, create
  one in Forgejo's own UI for now (OpenGit live repository creation is not wired
  yet); it will appear in the Agents repository picker after a reload.
- Forgejo 17.x (AGit is used to open pull requests; verified against 17.0.3).

## Setup, step by step

1. Open **Agents** (the robot icon in the header, or `/agents`).
2. Pick your agent. The prompt file name follows the agent's convention:
   `AGENTS.md` for DeepSeek Harness, OpenCode, Codex and Generic; `CLAUDE.md`
   for Claude Code.
3. Pick a repository. The prompt uses its real `owner/name`, default branch and
   Git URL.
4. Click **Create agent token**. The token is a Forgejo personal access token
   with only these scopes:
   - `read:user` — lets OpenGit verify who the token belongs to when the agent
     reports progress;
   - `read:repository` — read repository metadata and clone private repositories;
   - `write:repository` — push the agent's topic and open pull requests via AGit.

   Copy the token immediately: it is shown **once** and is never stored by the
   Agents page, put in the prompt, or written to browser storage. You can revoke
   it later in **Settings → Personal access tokens**.
5. Copy or download the generated prompt and save it as `AGENTS.md` (or
   `CLAUDE.md`) in the repository root.
6. In a shell, export the token and URLs shown in the prompt, then start your
   agent from the repository:

   ```bash
   export OPENGIT_URL="https://app.example.com"
   export OPENGIT_GIT_URL="https://git.example.com"
   export OPENGIT_USER="your-login"
   export OPENGIT_TOKEN="<the agent token>"
   ```

   - **DeepSeek Harness** — save as `AGENTS.md`; run `dsh web` (or
     `dsh --profile headless "<task>"`).
   - **OpenCode** — save as `AGENTS.md`; run `opencode`.
   - **Claude Code** — save as `CLAUDE.md`; run `claude`.
   - **Codex** — save as `AGENTS.md`; run `codex`.
   - **Generic** — any agent that can read files and run `git` and `curl`.
7. Give the agent a task (for example, “Follow AGENTS.md and fix issue #12”).
8. Open the **Activity** tab while it works. The page refreshes every 10 seconds
   while the tab is visible; the Refresh button fetches immediately.

Already have a token you want to use? Export it as `OPENGIT_TOKEN` and skip the
create-token step. It needs the `read:user` scope for task reporting.

## What the agent does

The playbook tells the agent to:

1. Clone the repository over HTTPS using a credential helper that reads
   `$OPENGIT_USER` / `$OPENGIT_TOKEN` (the token is never written to the remote
   URL or committed).
2. Report a task to OpenGit with `POST /api/agent/tasks` and keep the returned
   task id.
3. Work on a topic branch and commit with an `OpenGit-Agent: <agent>` trailer.
4. Open (or update) a pull request without calling the Forgejo API directly, using
   Forgejo's **AGit** workflow:

   ```bash
   git push origin HEAD:refs/for/<default-branch>/<topic> \
     -o title="<PR title>" \
     -o description="<one-line summary>"
   ```

   AGit creates the pull request and prints its URL (`/pulls/<number>`). Pushing
   again to the same ref updates the PR. Forgejo's public Git host does not expose
   `/api/*`, which is why the prompt uses AGit instead of the REST API.
5. Report completion with `PATCH /api/agent/tasks/<task-id>`: `status`
   (`running`, `completed`, `failed`, `blocked`), `prNumber`, `summary` and a
   progress `message`. Valid statuses are shown in the prompt.

The prompt never contains the token itself; it only references
`$OPENGIT_TOKEN`. It is a reusable playbook, not a single task, so you can keep it
in the repository for future agent runs.

## Agent task API

Browser routes use the normal session cookie and CSRF protection:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/agents/tasks?limit=` | List your agent tasks, newest first (default 50, max 100) |
| `DELETE` | `/api/agents/tasks/:id` | Remove one of your tasks from Activity (does not delete branches or PRs) |

Agent routes authenticate only with `Authorization: Bearer <token>`; a browser
session alone is not accepted. They have no CSRF token and are exempt from the
session/CSRF hook, but Origin/Sec-Fetch-Site checks still apply and the Bearer
token is verified against Forgejo on every request for mutations; read-only
calls may reuse a positive result cached for up to 60 seconds.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/agent/tasks` | Create a task (`agent`, `repo`, `title`, optional `branch`, `status`, `prNumber`, `summary`, `message`) |
| `PATCH` | `/api/agent/tasks/:id` | Update your task (`status`, `branch`, `prNumber`, `summary`, `message`); at least one field |
| `GET` | `/api/agent/tasks?limit=` | List your tasks as the token owner |

Response shape is the shared `AgentTask`: `id` (`agt_` + 24 hex), `login`,
`agent`, `repo`, `title`, `branch`, `status`, `prNumber`, `summary`,
`createdAt`, `updatedAt` and an `events` timeline.

Limits and storage:

- Task reports are scoped to the verified token owner; another login's task is
  invisible and returns `404 task_not_found`.
- Each login keeps up to 200 tasks; each task keeps the newest 50 events.
- Agent routes share the global mutation rate limit (default 60 requests per
  minute per IP) and the BFF's normal body/field bounds. Titles are capped at 160
  characters, summaries at 2000, progress messages at 500 and agent names at 60.
- With `DATABASE_URL` configured, tasks are stored in PostgreSQL table
  `opengit_agent_task`. Without it (local development), they live in memory and
  disappear on restart.

## Security model and recommendations

- The agent token is a Forgejo personal access token for **your** account. The
  agent can do anything that token permits. Treat an agent like a collaborator
  with limited scope and revoke the token if it leaks.
- Protect the default branch in Forgejo if you want to require review before
  merging. The playbook forbids pushing to the default branch, but only branch
  protection is enforced.
- The token is not stored by the task API, not logged and not placed in the
  prompt. Do not paste it into the playbook, commits or PR descriptions.
- Token revocation is immediate for Git operations (Forgejo enforces it) and for
  task create/update (those routes re-verify the PAT upstream even after a cache
  hit). The read-only task list may accept a revoked token for up to the
  60-second verification cache window; it grants no code access.
- The agent only talks to the public Git host for Git and to the OpenGit BFF for
  task reporting. The Forgejo API remains private.
- Task text is rendered as plain React text; only a validated `owner/name` and a
  positive PR number become links.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `401 agent_unauthorized` from `/api/agent/tasks` | `OPENGIT_TOKEN` is missing, mistyped, revoked, or the token lacks `read:user`. Create a new agent token on the Agents page. |
| `404 repo_not_found` | The token's account cannot access that repository, or `repo` is not `owner/name`. |
| `400 validation_failed` | A field is outside its bounds (title > 160, summary > 2000, message > 500, unsafe branch/topic, or an unknown property). |
| Agent push says a PR already exists | Add `-o force-push=true` to the AGit push, or use a new topic. |
| PR description is one line only | AGit supports a single-line description. The prompt shows the `{base64}` form for multiline descriptions. |
| Activity is empty | The agent did not call `POST /api/agent/tasks`, or you are on a different login. Check the token and the prompt's task-report commands. |
| Task disappears after a restart | `DATABASE_URL` is not set, so tasks use the in-memory store. Set PostgreSQL for durable task history. |
| Pull request shows the wrong file count | Fixed in v0.7.0: Forgejo can report zero stats for AGit PRs; OpenGit derives stats from the diff when upstream says zero. |
