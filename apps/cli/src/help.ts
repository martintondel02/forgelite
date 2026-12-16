import { getVersion } from './version.ts'

const ENV_HELP = `Environment:
  OPENGIT_URL         OpenGit app URL, e.g. https://app.example.com (required for server commands)
  OPENGIT_TOKEN       Forgejo personal access token from the Agents page (never printed or stored)
  OPENGIT_GIT_URL     Git host base URL, e.g. https://git.example.com (required for clone)
  OPENGIT_USER        Optional login for git HTTP auth and fallback commit identity (defaults to "opengit")
  OPENGIT_EMAIL       Optional commit email fallback (defaults to <user>@noreply.<git host>)
  OPENGIT_REPO        Optional default repository, owner/name
  OPENGIT_AGENT       Optional agent name: enables agent mode, usage attribution and commit trailers
  OPENGIT_TASK_ID     Optional active task id override
  OPENGIT_NO_USAGE    1/true disables usage reporting (same as --no-usage)
  OPENGIT_DEBUG       1/true prints debug notes for optional operations to stderr`

const GLOBAL_HELP = `Global options:
  --json              Machine-readable JSON output on stdout where supported
  --agent <name>      Agent mode / override (same as OPENGIT_AGENT)
  --no-usage          Do not report this command for usage statistics
  -h, --help          Show help (also works after a command)
  -V, --version       Show the version

Exit codes:
  0 success, 1 configuration/API/git failure, 2 command-line usage error.
Git failures may propagate git's own non-zero exit code.
The token is read only from OPENGIT_TOKEN and is never accepted as a flag.`

function globalHelp(): string {
  return `opengit ${getVersion()} — command-line client for OpenGit

Usage:
  opengit <command> [options]
  opengit task <start|update|done|list|show> [options]
  opengit pr create [options]

Commands:
  status                    Show configuration and verify the token (whoami)
  clone [owner/repo]        Clone a repository from OPENGIT_GIT_URL
  task start                Create a task and make it the active task
  task update               Update the active task
  task done                 Complete the active task and clear local task state
  task list                 List your tasks
  task show                 Show one task and its timeline
  pr create                 Push HEAD through AGit and open a pull request
  commit                    git commit, with an OpenGit-Agent trailer in agent mode

${GLOBAL_HELP}

${ENV_HELP}

Examples:
  export OPENGIT_URL=https://app.example.com
  export OPENGIT_TOKEN=...              # never on the command line, never stored
  export OPENGIT_GIT_URL=https://git.example.com
  opengit status
  opengit clone owner/repo --dir repo
  OPENGIT_AGENT="My Agent" opengit task start --title "Fix login" --branch fix/login
  opengit commit -m "Fix login" --all
  opengit pr create --title "Fix login" --base main
  opengit task update --status blocked --message "Waiting for review"
  opengit task list --json
`
}

const COMMAND_HELP: Record<string, string> = {
  status: `Usage: opengit status [--json]

Show the OpenGit URL, the login verified with GET /api/agent/whoami, agent mode,
repository, git URL, active task id and whether usage reporting is on.
Requires OPENGIT_URL and OPENGIT_TOKEN.`,
  clone: `Usage: opengit clone [owner/repo] [--dir <dir>]

Clone \${OPENGIT_GIT_URL}/<owner/repo>.git. The repository defaults to
OPENGIT_REPO; the directory defaults to the repository name. Authentication
uses a one-shot git credential helper that reads OPENGIT_USER/OPENGIT_TOKEN
from the environment; the token is never placed in the URL or argv. When no
git user.name/user.email is configured, the new clone gets a repository-local
fallback identity from OPENGIT_USER/OPENGIT_EMAIL (or OPENGIT_GIT_URL host).`,
  'task start': `Usage: opengit task start --title <title> [--branch <topic>] [--message <text>]

Create a task with POST /api/agent/tasks. The repository is OPENGIT_REPO or is
inferred from the origin remote. Saves {taskId, repo, branch} to
.git/opengit/state.json when inside a git repository (mode 0600); outside git
the task is still created and the state note is printed to stderr.
In agent mode (OPENGIT_AGENT or --agent) the agent name is sent with the task.
In human mode it is omitted; if the server requires an agent name the CLI
retries once with "human" while usage attribution stays human.`,
  'task update': `Usage: opengit task update [--status running|completed|failed|blocked]
                           [--pr <n>] [--summary <text>] [--message <text>]
                           [--branch <topic>] [--task <id>]

Update a task with PATCH /api/agent/tasks/:id. At least one of --status, --pr,
--summary, --message or --branch is required. The task id comes from --task,
OPENGIT_TASK_ID or the local state file. --pr and --branch are saved to state.`,
  'task done': `Usage: opengit task done [--pr <n>] [--summary <text>] [--message <text>]
                           [--task <id>]

Mark a task completed with PATCH /api/agent/tasks/:id {status:"completed"}.
--pr defaults to the PR number saved in local state. On success the local
task state file is cleared. The task id comes from --task, OPENGIT_TASK_ID or
the local state file.`,
  'task list': `Usage: opengit task list [--limit <n>] [--json]

List your tasks with GET /api/agent/tasks?limit=<n> (limit 1-100, default 50).
--json prints the server response ({items, generatedAt}) as valid JSON.`,
  'task show': `Usage: opengit task show [--task <id>] [--json]

Show one task and its timeline with GET /api/agent/tasks/:id. The task id
comes from --task, OPENGIT_TASK_ID or the local state file. --json prints the
task object as returned by the server.`,
  'pr create': `Usage: opengit pr create --title <title> [--description <text>]
                          [--base <branch>] [--topic <slug>] [--remote origin]
                          [--force]

Run inside a git repository. Pushes HEAD to refs/for/<base>/<topic> using
Forgejo AGit push options:
  -o title=<title> -o description=<description> [-o force-push=true]
--base defaults to the saved base, then <remote>/HEAD, then main.
--topic defaults to the saved topic, then the sanitized current branch, then
a generated topic (allowed characters: letters, digits, '.', '_', '-'; max 80).
A multiline description is base64-encoded as {base64}<...> on one line.
The PR number is parsed from /pulls/<n> in git output; the URL is
<OPENGIT_URL>/repos/<owner/name>/pull/<n>. The active task (if any) is patched
best-effort with the PR number and "Opened pull request #<n>". --force only
passes the AGit option, never git's --force flag.`,
  commit: `Usage: opengit commit -m <message> [-m <message>...] [--all] [-- <paths>...]

Stage the intended files first with git add (or use --all for tracked changes).
Run git commit with the given message(s). In agent mode an extra
-m "OpenGit-Agent: <agent>" trailer is appended unless one of the messages
already contains that trailer line. --all adds git's -a. Explicit paths are
passed after --. When git has no user.name/user.email configured (fresh agent
machines), a one-shot fallback identity from OPENGIT_USER/OPENGIT_EMAIL (or
<user>@noreply.<git host>) is passed via -c; configured identities win. The
commit message content is never reported to the usage endpoint.`,
}

function taskGroupHelp(): string {
  return `Usage: opengit task <start|update|done|list|show> [options]

Subcommands:
  start     Create a task and activate it
  update    Update the active task
  done      Complete the active task and clear local state
  list      List your tasks
  show      Show one task and its timeline

Run 'opengit task <subcommand> --help' for details.`
}

function prGroupHelp(): string {
  return `Usage: opengit pr create [options]

Subcommands:
  create    Push HEAD via AGit and open a pull request

Run 'opengit pr create --help' for details.`
}

/** Render global or command-specific help (always ends with a newline). */
export function renderHelp(topic: readonly string[]): string {
  const first = topic[0]
  if (first === undefined) return globalHelp()
  if (first === 'task') {
    const subcommand = topic[1]
    if (subcommand !== undefined) {
      const text = COMMAND_HELP[`task ${subcommand}`]
      if (text !== undefined) return `${text}\n`
    }
    return `${taskGroupHelp()}\n`
  }
  if (first === 'pr') {
    if (topic[1] === 'create') {
      const text = COMMAND_HELP['pr create']
      if (text !== undefined) return `${text}\n`
    }
    return `${prGroupHelp()}\n`
  }
  const text = COMMAND_HELP[first]
  if (text !== undefined) return `${text}\n`
  return globalHelp()
}
