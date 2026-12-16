# `@opengit/cli`

The official command-line client for OpenGit. It reports agent tasks to the
OpenGit BFF, opens pull requests through Forgejo AGit push options, and wraps a
few git commands with optional agent attribution.

- Version: `0.8.0`
- Binary: `opengit`
- Runtime: Node.js 24 or newer (no runtime dependencies)
- Package: self-contained; it does not import `@opengit/shared` or any other
  workspace package at runtime

## Install

From a GitHub release tarball (the stable asset name produced by the release
workflow):

```sh
npm install -g https://github.com/martintondel02/opengit/releases/latest/download/opengit-cli.tgz
opengit --version
```

For a fork, replace the repository path. Pin a version with the versioned
asset:

```sh
npm install -g https://github.com/martintondel02/opengit/releases/download/v0.8.0/opengit-cli-0.8.0.tgz
```

From a local tarball or a checkout:

```sh
npm pack -w @opengit/cli --pack-destination /tmp
npm install -g /tmp/opengit-cli-0.8.0.tgz
```

`npm pack` runs the `prepack` build, so the tarball contains compiled
JavaScript under `dist/` plus this README. Installing from a checkout without
packing is not supported by plain Node for TypeScript under `node_modules`;
use the tarball, a release build, or `node apps/cli/src/cli.ts ...` from the
checkout for development.

## Configuration

All configuration comes from environment variables. The token is never
accepted as a command-line flag.

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENGIT_URL` | Server commands | OpenGit app origin, e.g. `https://app.example.com`. Must be http(s), without embedded credentials, query or fragment. A trailing slash is stripped. |
| `OPENGIT_TOKEN` | Server commands, authenticated git | Forgejo personal access token from the Agents page. Sent only as `Authorization: Bearer …`; never printed, logged, put in argv/URLs or written to state. |
| `OPENGIT_GIT_URL` | `clone` | Git host base, e.g. `https://git.example.com`. Must be http(s), without credentials. |
| `OPENGIT_USER` | No | Optional login for git HTTP auth and fallback commit identity. If unset, the credential helper uses the basic-auth username `opengit`; Forgejo accepts a PAT as the password with any username. |
| `OPENGIT_EMAIL` | No | Fallback commit email when git has no `user.email` configured (default `<user>@noreply.<git host>`). |
| `OPENGIT_REPO` | No | Default repository as `owner/name`. Used by `clone`, `task start`, `pr create` and `status`. |
| `OPENGIT_AGENT` | No | Agent name. When set, the CLI is in agent mode: usage is attributed to the agent, `task start` sends the agent, and `commit` adds an `OpenGit-Agent` trailer. |
| `OPENGIT_TASK_ID` | No | Active task id override. Priority is `--task` > `OPENGIT_TASK_ID` > local state. |
| `OPENGIT_NO_USAGE` | No | `1` or `true` disables usage reporting (same as `--no-usage`). |
| `OPENGIT_DEBUG` | No | `1` or `true` prints debug notes for optional operations (such as failed usage reports) to stderr. |

Agent names must be 1–60 characters and contain no control characters. An
invalid `OPENGIT_AGENT` fails; a valid `--agent <name>` overrides it instead of
silently keeping a bad attribution. The token must be a single line of
printable ASCII without whitespace.

Examples:

```sh
export OPENGIT_URL=https://app.example.com
export OPENGIT_TOKEN=...                 # set in your secret manager, never on the command line
export OPENGIT_GIT_URL=https://git.example.com
export OPENGIT_REPO=owner/repo           # optional default
export OPENGIT_AGENT="DeepSeek Harness"  # optional: enables agent mode
```

## Commands

Global options work after any command: `--json`, `--agent <name>`,
`--no-usage`, `-h`/`--help`, `-V`/`--version`.

### `opengit status`

Shows the OpenGit origin, the login verified with `GET /api/agent/whoami`,
agent mode/name, repository, Git URL, active task id (with its source) and
whether usage reporting is on. Requires `OPENGIT_URL` and `OPENGIT_TOKEN`; a
missing/invalid token is a clear error and exit code 1. Reports `status` only
after authentication succeeds.

```sh
opengit status
opengit status --json
```

`--json` fields: `url`, `login`, `agentMode`, `agent`, `repo`, `gitUrl`,
`taskId`, `taskSource`, `usage`.

### `opengit clone [owner/repo] [--dir <dir>]`

Clones `${OPENGIT_GIT_URL}/<owner/repo>.git`. The repository defaults to
`OPENGIT_REPO`; the directory defaults to the repository name. Auth uses a
one-shot `-c credential.helper=...` entry that reads `OPENGIT_USER` and
`OPENGIT_TOKEN` from the child environment; the token is never in the URL or
argv. `GIT_TERMINAL_PROMPT=0` prevents interactive prompts. If no token is
available the clone is anonymous (useful for public repositories). When git has
no `user.name`/`user.email` configured (fresh agent machines), the clone gets a
repository-local fallback identity from `OPENGIT_USER`/`OPENGIT_EMAIL` (default
`<user>@noreply.<git host>`) so commits work immediately; existing git identity
is preserved.

```sh
opengit clone owner/repo --dir checkout
```

`--json` prints `{cloned, repo, dir, url}`. Reports `clone` with the repo and
git exit code.

### `opengit task start --title <title> [--branch <topic>] [--message <text>]`

Creates a task with `POST /api/agent/tasks`. The repository is `OPENGIT_REPO`
or is inferred from the `origin` remote (https, ssh and scp-style URLs). Saves
`{taskId, repo, branch?}` to `.git/opengit/state.json` (via `git rev-parse
--git-dir`, mode `0600`) when inside a git repository. Outside git the task is
still created and printed, and a note goes to stderr.

In agent mode the `agent` field is sent. In human mode it is omitted; because
the current BFF task schema requires an agent display name, if (and only if)
the server rejects the request specifically for a missing `agent`, the CLI
retries once with `agent: "human"`. Usage attribution stays human (no `agent`
field) in both cases.

```sh
OPENGIT_AGENT="DeepSeek Harness" opengit task start \
  --title "Fix login validation" \
  --branch feature/login-validation \
  --message "Started investigation"
```

### `opengit task update [--status running|completed|failed|blocked] [--pr <n>] [--summary <text>] [--message <text>] [--branch <topic>] [--task <id>]`

Updates a task with `PATCH /api/agent/tasks/:id`. At least one of `--status`,
`--pr`, `--summary`, `--message` or `--branch` is required. The task id comes
from `--task`, `OPENGIT_TASK_ID` or local state. `--pr` and `--branch` update
the state file when the command is run in a git repository.

### `opengit task done [--pr <n>] [--summary <text>] [--message <text>] [--task <id>]`

Sends `PATCH {status:"completed"}`. `--pr` defaults to the PR number saved in
local state. On success the local state file is deleted. (`--task` is accepted
for convenience in addition to the documented override variables.)

### `opengit task list [--limit <n>] [--json]`

Lists your tasks with `GET /api/agent/tasks?limit=<n>`. Limit is 1–100,
default 50. The human output is a table; `--json` prints `{items, generatedAt}`
unchanged from the server.

### `opengit task show [--task <id>] [--json]`

Fetches one task and its timeline with `GET /api/agent/tasks/:id`. `--json`
prints the server task object. A 404 is reported with the server error message
and code; exit code 1.

### `opengit pr create --title <title> [--description <text>] [--base <branch>] [--topic <slug>] [--remote origin] [--force]`

Runs inside a git repository. Pushes `HEAD` with the AGit refspec
`HEAD:refs/for/<base>/<topic>` and push options:

```text
-o title=<title> [-o description=<description>] [-o force-push=true]
```

- `base`: `--base` > saved state `base` > `<remote>/HEAD` (from
  `git symbolic-ref --short refs/remotes/<remote>/HEAD`, stripped) > `main`.
- `topic`: `--topic` > saved state `topic` > sanitized current branch >
  generated `opengit-<timestamp>`. Sanitizing replaces anything outside
  `[A-Za-z0-9._-]` with `-`, strips leading/trailing separators, avoids `..`
  and `.lock`, and caps at 80 characters.
- `description`: omitted when empty. Single-line descriptions are passed
  verbatim; descriptions containing CR/LF are encoded as
  `{base64}<base64-of-UTF-8>` on one line (Forgejo AGit convention).
- `--force` only adds the AGit option `force-push=true`; the CLI never passes
  git's `--force`/`-f`.
- Authentication uses the same one-shot credential helper as `clone`, with
  `GIT_TERMINAL_PROMPT=0`. The token is never an argument.
- The PR number is parsed from `/pulls/<n>` in git's combined output. The
  printed URL is `<OPENGIT_URL>/repos/<owner/name>/pull/<n>`.
- `prNumber`, `base`, `topic` and `repo` are saved to state. If an active task
  exists (env or state), the CLI sends `PATCH {prNumber:n, message:"Opened pull
  request #n"}` best-effort: a failure prints a warning but the command still
  succeeds.
- On push failure, git's stderr (with any token redacted) is printed, the
  failure is reported, and git's non-zero exit code is returned.
- Requires `OPENGIT_URL` and `OPENGIT_TOKEN`.

```sh
opengit pr create --title "Fix login validation" --base main \
  --description "$(printf 'What changed\n\n- validate empty input')"
```

`--json` prints `{repo, base, topic, prNumber, url, taskId, taskUpdated}`.

### `opengit commit -m <message> [-m <message>...] [--all] [-- <paths>...]`

Stage the intended files first with `git add <files>` (or pass `--all` for
tracked changes). Runs `git commit` with the given message(s). In agent mode an
extra `-m "OpenGit-Agent: <agent>"` is appended unless one of the supplied
messages already contains that exact trailer line. `--all` adds git's `-a`.
Explicit paths are passed after `--`; `--all` and paths cannot be combined.
When git has no `user.name`/`user.email` configured, the missing fields are
supplied for that commit via `-c` from `OPENGIT_USER`/`OPENGIT_EMAIL` (default
`<user>@noreply.<git host>`); configured identities win. Message contents are
never sent to the usage endpoint.

```sh
opengit commit -m "Validate empty login input" --all
opengit commit -m "Subject" -m "Body" -- src/login.ts
```

`--json` prints `{committed:true}` on success. Non-agent commits are unchanged.

The usage log is self-reported: the CLI reports only the commands it runs, and any token holder can POST a well-formed record directly to the endpoint. Treat it as an audit aid, not tamper-proof evidence; shell commands and raw git/curl fallback calls are not observable.

## Agent mode vs human mode

Agent mode is enabled only by `OPENGIT_AGENT` or `--agent <name>`. It changes:

- the usage record's `agent` field (the server derives `actor` as `agent` when
  the field is present and `human` otherwise),
- the `agent` field sent by `task start` (subject to the human retry described
  above),
- the `OpenGit-Agent` trailer added by `commit`.

Every command is available to both modes. The token always authenticates the
owning account; the agent name is self-declared attribution.

## Usage reporting

After each recognized command finishes (success or failure), unless disabled,
the CLI sends:

```http
POST ${OPENGIT_URL}/api/agent/commands
Authorization: Bearer $OPENGIT_TOKEN
Content-Type: application/json

{"command":"task start","args":["--title","…"],"agent":"...","repo":"owner/repo",
 "branch":"feature/x","taskId":"agt_...","exitCode":0,"durationMs":420}
```

- Skipped for `--help`, `--version`, `--no-usage`, `OPENGIT_NO_USAGE=1|true`,
  and when no usable `OPENGIT_URL` + `OPENGIT_TOKEN` pair is available.
- Best effort, ~1.5s timeout. Network/API failures are swallowed and never
  change the command's exit code; `OPENGIT_DEBUG=1` prints a redacted debug
  note to stderr.
- Free-text values are replaced by `…`: `--title`, `--description`,
  `--message`, `--summary`, `-m`. Safe values are restricted to an allowlist
  (`--branch`, `--status`, `--pr`, `--task`, `--limit`, `--base`, `--topic`,
  `--remote`, `--dir`, clone's repository positional, and the boolean
  `--json`, `--no-usage`, `--force`, `--all`). `--agent` is omitted because it
  is already the `agent` field. Unknown flags and commit paths are omitted.
  At most 20 args, each at most 200 characters.
- `status` is only reported after `whoami` succeeds.
- Early command-line/configuration failures that occur before a command can be
  attributed are not reported.

## Local state and security

- State lives in `<git-dir>/opengit/state.json`, resolved with
  `git rev-parse --git-dir`. Only these fields are ever written:
  `{taskId?, repo?, base?, topic?, branch?, prNumber?}`. It never contains the
  token, username, URL or arbitrary extra data.
- Writes are atomic (unique temp file in the same directory + rename) with
  mode `0600`; the directory is created with mode `0700`. Existing state is
  re-read before updates. Missing, unreadable or corrupt state is tolerated
  with a warning, and only allowlisted fields are loaded.
- `task done` deletes the state file when it belongs to the completed task.
- The token is read only from `OPENGIT_TOKEN`. It is never accepted as a flag,
  never placed in a URL, argv or state file, never printed, and is redacted
  from error/git output as defense in depth. API requests use only a Bearer
  header (no cookies).
- Git HTTP auth uses the Forgejo-compatible credential helper
  `!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f`
  in a one-shot `-c` option; the values are inherited from the environment and
  `GIT_TERMINAL_PROMPT=0` is set.
- `OPENGIT_URL` and `OPENGIT_GIT_URL` must be http(s) and may not embed
  credentials, query strings or fragments.

## Exit codes and output

- `0` success.
- `1` configuration, API, authentication or validation failure (including
  missing active task, not a git repository, invalid URLs, API error
  envelopes).
- `2` command-line usage error (unknown command/option, missing required
  option, invalid flag value).
- Git failures propagate git's non-zero exit code (`clone`, `commit`,
  `pr create`).
- Human output goes to stdout, warnings/errors/debug to stderr. `--json`
  guarantees stdout is valid JSON on success; errors go to stderr. Warnings
  (e.g. corrupt state, state not saved) remain on stderr.

API errors use the OpenGit envelope `{error:{code,message,fieldErrors?}}`; the
CLI prints the server's message and code, plus field-level messages when
present.

## Development

From the repository root:

```sh
npm run typecheck -w @opengit/cli
npm test -w @opengit/cli
npm run build -w @opengit/cli
node apps/cli/src/cli.ts --help   # development: Node 24 executes the TS entrypoint directly
```

- `src/` is TypeScript. Node 24 can execute `src/cli.ts` directly outside
  `node_modules`; the published tarball ships compiled `dist/*.js` because
  Node does not strip TypeScript under `node_modules`.
- Tests use `node --test test/*.test.ts` and include unit tests plus
  integration tests with a local fake BFF over HTTP, real git repositories
  under `os.tmpdir()`, a local dumb-HTTP clone server, an AGit push through a
  bare repository with a pre-receive hook, and a real `npm pack` + global
  install into a temp prefix.
- Build output is generated by `tsc -p tsconfig.build.json` and run by
  `prepack`; do not commit `dist/` (it is git-ignored).

## Limitations

- Only the documented commands are implemented. There is no generic API
  passthrough and `pr` only has `create`.
- `pr create` opens PRs through Forgejo AGit push options. The git remote must
  be a Forgejo remote with push-option support; the PR URL and number are
  parsed from AGit's `/pulls/<n>` output. If the push succeeds but no number is
  found, the CLI warns and exits 0 (state still saves base/topic).
- Task titles are limited to 160 characters (matching the BFF); messages to 500
  and summaries to 2000. PR titles are limited to 200 and branches/topics to
  200 (base) and 80 (topic).
- `task start` always starts in `running`; use `task update --status` for other
  states. Task summaries/messages are trimmed; messages must be non-empty.
- The CLI does not inspect repository access for `task start`; the BFF does.
- Usage records are display metadata, not an audit log; attribution is
  self-declared.
