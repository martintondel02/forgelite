import type {
  AgentTask,
  AgentTaskEvent,
  AgentTaskStatus,
  CliActor,
  CliCommandRecord,
} from '@opengit/shared';
import { appRelativeHref } from '../command/app-href.ts';
import type { AgentCatalogEntry, AgentPromptFile } from './agent-catalog.ts';

/**
 * Pure helpers for the live Agents page.
 *
 * The prompt builder is the security-sensitive part: it interpolates
 * repository, account and instance values into a shell playbook that an agent
 * will execute. Every value is either strictly validated or shell-escaped, and
 * the real access token is never an input here — the prompt only ever contains
 * the `<your agent token>` placeholder. Task rows come from the BFF and are
 * treated as untrusted: malformed ids, repositories, statuses and hrefs are
 * dropped instead of being rendered.
 */

/* ------------------------------------------------------------------ */
/* Task contract constants                                             */
/* ------------------------------------------------------------------ */

/**
 * Mirrors `AGENT_TASK_STATUSES` from `@opengit/shared`. Kept as a local value
 * (and type-only import above) because Node’s native test runner cannot load
 * the shared package’s `.js`-suffixed runtime re-exports; the format tests pin
 * the exact order.
 */
export const AGENT_TASK_STATUS_VALUES: readonly AgentTaskStatus[] = [
  'running',
  'completed',
  'failed',
  'blocked',
];

/** Opaque server ids: `agt_` + 24 lowercase hex characters. */
export const AGENT_TASK_ID_PATTERN = /^agt_[a-f0-9]{24}$/;

/** The BFF caps a task’s event timeline at 50 entries. */
export const AGENT_TASK_EVENT_LIMIT = 50;

/** Mirrors the BFF agent-route bounds (`apps/api/src/routes/agents.ts`). */
export const AGENT_TASK_LIMITS = {
  login: 100,
  agent: 60,
  title: 160,
  branch: 200,
  summary: 2000,
  message: 500,
} as const;

const OWNER_OR_REPO_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/* ------------------------------------------------------------------ */
/* CLI usage contract constants                                        */
/* ------------------------------------------------------------------ */

/**
 * Install command for the `opengit` CLI. The CLI is distributed as a GitHub
 * release tarball; `latest` deliberately avoids a fake version pin. The same
 * string is shown in the setup UI and embedded in the generated playbook.
 */
export const AGENT_CLI_INSTALL_COMMAND =
  'npm install -g https://github.com/martintondel02/opengit/releases/latest/download/opengit-cli.tgz';

/** Opaque CLI usage ids: `cmd_` + 24 lowercase hex characters. */
export const CLI_COMMAND_ID_PATTERN = /^cmd_[a-f0-9]{24}$/;

/** The UI fetches and shows the latest 200 CLI usage records. */
export const CLI_COMMAND_LIST_LIMIT = 200;

/** Mirrors the BFF usage-route bounds (`apps/api/src/auth/cli-command-store.ts`). */
export const CLI_COMMAND_LIMITS = {
  login: 100,
  agent: 60,
  command: 80,
  arg: 200,
  args: 20,
  branch: 200,
} as const;

/** The BFF rejects anything longer than a day; treat it as unknown. */
export const CLI_COMMAND_MAX_DURATION_MS = 24 * 60 * 60 * 1000;

const CLI_COMMAND_MIN_EXIT_CODE = -128;
const CLI_COMMAND_MAX_EXIT_CODE = 255;

/** Mirrors the BFF command-path allowlist; display-only, no shell syntax. */
const CLI_COMMAND_TEXT_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]*$/;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/* ------------------------------------------------------------------ */
/* Small validation helpers                                            */
/* ------------------------------------------------------------------ */

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function boundedStringOrNull(value: unknown, max: number): string | null {
  return boundedString(value, max);
}

function isoString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

export function isAgentTaskId(value: unknown): value is string {
  return typeof value === 'string' && AGENT_TASK_ID_PATTERN.test(value);
}

export function isSafeAgentRepoSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    OWNER_OR_REPO_SEGMENT.test(value) &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('..')
  );
}

/** `owner/name` or `null` when any part is missing/unsafe. */
export function normalizeAgentRepo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.trim().split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  if (!isSafeAgentRepoSegment(owner) || !isSafeAgentRepoSegment(repo)) return null;
  return `${owner}/${repo}`;
}

export function isAgentTaskStatus(value: unknown): value is AgentTaskStatus {
  return (
    typeof value === 'string' &&
    (AGENT_TASK_STATUS_VALUES as readonly string[]).includes(value)
  );
}

export function isValidAgentPrNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 9_999_999
  );
}

/* ------------------------------------------------------------------ */
/* Task normalisation                                                  */
/* ------------------------------------------------------------------ */

/**
 * Valid events only, oldest first (the UI renders a chronological timeline).
 * An event with an invalid `status` value is dropped; a missing/null status
 * is valid per the shared contract. The newest 50 valid events are kept.
 */
export function normalizeAgentTaskEvents(raw: unknown): AgentTaskEvent[] {
  if (!Array.isArray(raw)) return [];
  const rows: Array<{ event: AgentTaskEvent; index: number }> = [];

  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const record = entry as Record<string, unknown>;
    const at = isoString(record.at);
    const message = boundedString(record.message, AGENT_TASK_LIMITS.message);
    if (!at || !message) return;

    let status: AgentTaskStatus | null = null;
    if (record.status !== undefined && record.status !== null) {
      if (!isAgentTaskStatus(record.status)) return;
      status = record.status;
    }

    rows.push({ event: { at, message, status }, index });
  });

  rows.sort((left, right) => {
    const diff = Date.parse(left.event.at) - Date.parse(right.event.at);
    if (diff !== 0) return diff;
    return left.index - right.index;
  });

  return rows.slice(-AGENT_TASK_EVENT_LIMIT).map((row) => row.event);
}

export function normalizeAgentTask(raw: unknown): AgentTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!isAgentTaskId(id)) return null;

  const repo = normalizeAgentRepo(record.repo);
  if (!repo) return null;

  if (!isAgentTaskStatus(record.status)) return null;

  const login = boundedString(record.login, AGENT_TASK_LIMITS.login);
  const agent = boundedString(record.agent, AGENT_TASK_LIMITS.agent);
  const title = boundedString(record.title, AGENT_TASK_LIMITS.title);
  const createdAt = isoString(record.createdAt);
  const updatedAt = isoString(record.updatedAt);
  if (!login || !agent || !title || !createdAt || !updatedAt) return null;

  return {
    id,
    login,
    agent,
    repo,
    title,
    branch: boundedStringOrNull(record.branch, AGENT_TASK_LIMITS.branch),
    status: record.status,
    prNumber: isValidAgentPrNumber(record.prNumber) ? record.prNumber : null,
    summary: boundedStringOrNull(record.summary, AGENT_TASK_LIMITS.summary),
    createdAt,
    updatedAt,
    events: normalizeAgentTaskEvents(record.events),
  };
}

/** Newest `updatedAt` first; id breaks ties so rendering is deterministic. */
export function sortAgentTasks(tasks: ReadonlyArray<AgentTask>): AgentTask[] {
  return [...tasks].sort((left, right) => {
    const leftTime = Date.parse(left.updatedAt);
    const rightTime = Date.parse(right.updatedAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    return left.id.localeCompare(right.id);
  });
}

/**
 * `GET /api/agents/tasks` returns `AgentTaskListResponse`; a bare array is
 * tolerated for older/overlay BFF builds. `null` means the payload was not a
 * list at all, which the API client turns into `invalid_response`.
 */
export function normalizeAgentTaskList(raw: unknown): AgentTask[] | null {
  let rows: unknown[] | null = null;
  if (Array.isArray(raw)) {
    rows = raw;
  } else if (raw && typeof raw === 'object') {
    const items = (raw as { items?: unknown }).items;
    if (Array.isArray(items)) rows = items;
  }
  if (!rows) return null;

  const byId = new Map<string, AgentTask>();
  for (const row of rows) {
    const task = normalizeAgentTask(row);
    if (!task) continue;
    const existing = byId.get(task.id);
    if (
      !existing ||
      Date.parse(task.updatedAt) >= Date.parse(existing.updatedAt)
    ) {
      byId.set(task.id, task);
    }
  }
  return sortAgentTasks([...byId.values()]);
}

/**
 * Defensive guard for the UI: the BFF only lists the caller’s own tasks, but
 * the page never renders a task whose reporting login is someone else.
 */
export function filterAgentTasksByLogin(
  tasks: ReadonlyArray<AgentTask>,
  login: string,
): AgentTask[] {
  const target = typeof login === 'string' ? login.trim().toLowerCase() : '';
  if (!target) return [];
  return tasks.filter((task) => task.login.toLowerCase() === target);
}

/* ------------------------------------------------------------------ */
/* CLI usage normalisation                                             */
/* ------------------------------------------------------------------ */

export function isCliCommandId(value: unknown): value is string {
  return typeof value === 'string' && CLI_COMMAND_ID_PATTERN.test(value);
}

export function isCliActor(value: unknown): value is CliActor {
  return value === 'agent' || value === 'human';
}

function optionalCliText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/**
 * Already-redacted CLI arguments. Non-array input yields `[]`; non-string or
 * empty entries are ignored, and both the count and each value are bounded.
 */
export function normalizeCliCommandArgs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const args: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const arg = entry.trim();
    if (!arg || CONTROL_CHARS.test(arg)) continue;
    args.push(arg.length > CLI_COMMAND_LIMITS.arg ? arg.slice(0, CLI_COMMAND_LIMITS.arg) : arg);
    if (args.length >= CLI_COMMAND_LIMITS.args) break;
  }
  return args;
}

function normalizeCliExitCode(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < CLI_COMMAND_MIN_EXIT_CODE ||
    value > CLI_COMMAND_MAX_EXIT_CODE
  ) {
    return null;
  }
  return value;
}

function normalizeCliDurationMs(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > CLI_COMMAND_MAX_DURATION_MS
  ) {
    return null;
  }
  return value;
}

/**
 * One CLI usage record from `GET /api/agents/commands`. Required fields
 * (id, login, actor, command, createdAt) must be valid or the row is dropped.
 * Optional fields are sanitised to `null`/`[]` instead of rejecting the row.
 */
export function normalizeCliCommand(raw: unknown): CliCommandRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!isCliCommandId(id)) return null;

  const login = boundedString(record.login, CLI_COMMAND_LIMITS.login);
  if (!login) return null;

  if (!isCliActor(record.actor)) return null;
  const actor = record.actor;

  const command = typeof record.command === 'string' ? record.command.trim() : '';
  if (
    !command ||
    command.length > CLI_COMMAND_LIMITS.command ||
    !CLI_COMMAND_TEXT_PATTERN.test(command)
  ) {
    return null;
  }

  const createdAt = isoString(record.createdAt);
  if (!createdAt) return null;

  /* A malformed args value is a broken row, not silently empty args. */
  if (record.args !== undefined && record.args !== null && !Array.isArray(record.args)) {
    return null;
  }

  const agent =
    actor === 'agent' ? optionalCliText(record.agent, CLI_COMMAND_LIMITS.agent) : null;
  const taskIdRaw = typeof record.taskId === 'string' ? record.taskId.trim() : '';
  const taskId = isAgentTaskId(taskIdRaw) ? taskIdRaw : null;

  return {
    id,
    login,
    actor,
    agent,
    command,
    args: normalizeCliCommandArgs(record.args),
    repo: normalizeAgentRepo(record.repo),
    branch: optionalCliText(record.branch, CLI_COMMAND_LIMITS.branch),
    taskId,
    exitCode: normalizeCliExitCode(record.exitCode),
    durationMs: normalizeCliDurationMs(record.durationMs),
    createdAt,
  };
}

/** Newest `createdAt` first; id breaks ties so rendering is deterministic. */
export function sortCliCommands(
  commands: ReadonlyArray<CliCommandRecord>,
): CliCommandRecord[] {
  return [...commands].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    return left.id.localeCompare(right.id);
  });
}

/**
 * `GET /api/agents/commands` returns `CliCommandListResponse`; a bare array is
 * tolerated for older/overlay BFF builds. `null` means the payload was not a
 * list at all, which the API client turns into `invalid_response`. Invalid
 * rows are dropped, duplicate ids collapse, and only the newest 200 remain.
 */
export function normalizeCliCommandList(raw: unknown): CliCommandRecord[] | null {
  let rows: unknown[] | null = null;
  if (Array.isArray(raw)) {
    rows = raw;
  } else if (raw && typeof raw === 'object') {
    const items = (raw as { items?: unknown }).items;
    if (Array.isArray(items)) rows = items;
  }
  if (!rows) return null;

  const byId = new Map<string, CliCommandRecord>();
  for (const row of rows) {
    const command = normalizeCliCommand(row);
    if (!command) continue;
    const existing = byId.get(command.id);
    if (
      !existing ||
      Date.parse(command.createdAt) >= Date.parse(existing.createdAt)
    ) {
      byId.set(command.id, command);
    }
  }
  return sortCliCommands([...byId.values()]).slice(0, CLI_COMMAND_LIST_LIMIT);
}

/** Alias for callers that read the payload as a collection of commands. */
export const normalizeCliCommands = normalizeCliCommandList;

/** Defensive guard like `filterAgentTasksByLogin`: only your own usage. */
export function filterCliCommandsByLogin(
  commands: ReadonlyArray<CliCommandRecord>,
  login: string,
): CliCommandRecord[] {
  const target = typeof login === 'string' ? login.trim().toLowerCase() : '';
  if (!target) return [];
  return commands.filter((command) => command.login.toLowerCase() === target);
}

export type CliActorFilter = 'all' | CliActor;

export function filterCliCommandsByActor(
  commands: ReadonlyArray<CliCommandRecord>,
  filter: CliActorFilter,
): CliCommandRecord[] {
  if (filter === 'all') return [...commands];
  if (filter !== 'agent' && filter !== 'human') return [];
  return commands.filter((command) => command.actor === filter);
}

export function filterCliCommandsByTask(
  commands: ReadonlyArray<CliCommandRecord>,
  taskId: string,
): CliCommandRecord[] {
  if (!isAgentTaskId(taskId)) return [];
  return commands.filter((command) => command.taskId === taskId);
}

/* ------------------------------------------------------------------ */
/* CLI usage presentation                                              */
/* ------------------------------------------------------------------ */

export type CliActorTone = 'info' | 'muted';

const CLI_ACTOR_LABELS: Record<CliActor, string> = {
  agent: 'Agent',
  human: 'Human',
};

const CLI_ACTOR_TONES: Record<CliActor, CliActorTone> = {
  agent: 'info',
  human: 'muted',
};

export function cliActorLabel(actor: CliActor): string {
  return CLI_ACTOR_LABELS[actor] ?? 'Unknown';
}

export function cliActorTone(actor: CliActor): CliActorTone {
  return CLI_ACTOR_TONES[actor] ?? 'muted';
}

/** Redacted display arguments, already ordered by the BFF, joined by spaces. */
export function formatCliArgs(args: ReadonlyArray<string> | null | undefined): string {
  if (!Array.isArray(args)) return '';
  return args
    .filter((arg): arg is string => typeof arg === 'string')
    .map((arg) => arg.trim())
    .filter((arg) => arg.length > 0)
    .join(' ');
}

/** `850ms`, `1.2s`, `12s`, `1m 5s`, `1h` — or `null` when unknown. */
export function formatCliDuration(durationMs: number | null | undefined): string | null {
  if (
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  ) {
    return null;
  }
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  if (durationMs < 10_000) return `${(durationMs / 1_000).toFixed(1)}s`;
  if (durationMs < 60_000) return `${Math.round(durationMs / 1_000)}s`;
  const totalSeconds = Math.round(durationMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
  }
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export type CliExitTone = 'success' | 'danger' | 'muted';

export function cliExitTone(exitCode: number | null | undefined): CliExitTone {
  if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) return 'muted';
  return exitCode === 0 ? 'success' : 'danger';
}

export function cliExitLabel(exitCode: number | null | undefined): string {
  if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) return 'Exit unknown';
  if (exitCode === 0) return 'Success';
  return `Failed · exit ${exitCode}`;
}

export function cliExitFailed(exitCode: number | null | undefined): boolean {
  return (
    typeof exitCode === 'number' &&
    Number.isInteger(exitCode) &&
    exitCode !== 0
  );
}

/* ------------------------------------------------------------------ */
/* Status presentation                                                 */
/* ------------------------------------------------------------------ */

export type AgentStatusTone = 'info' | 'success' | 'danger' | 'warning' | 'muted';

const AGENT_STATUS_LABELS: Record<AgentTaskStatus, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  blocked: 'Blocked',
};

const AGENT_STATUS_TONES: Record<AgentTaskStatus, AgentStatusTone> = {
  running: 'info',
  completed: 'success',
  failed: 'danger',
  blocked: 'warning',
};

export function agentStatusLabel(status: AgentTaskStatus): string {
  return AGENT_STATUS_LABELS[status] ?? status;
}

export function agentStatusTone(status: AgentTaskStatus): AgentStatusTone {
  return AGENT_STATUS_TONES[status] ?? 'muted';
}

/* ------------------------------------------------------------------ */
/* Safe app-relative hrefs                                             */
/* ------------------------------------------------------------------ */

function encodeHrefSegment(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed === '.' || trimmed === '..') return null;
  return encodeURIComponent(trimmed);
}

/**
 * `/repos/<owner>/<repo>/pull/<number>` with every segment encoded, then
 * re-validated by the shared app-relative guard (rejects `/api`, `/auth`,
 * protocol-relative and encoded-traversal targets). `null` means “do not link”.
 */
export function agentPullHref(
  owner: string,
  repo: string,
  prNumber: number,
): string | null {
  if (!isValidAgentPrNumber(prNumber)) return null;
  const safeOwner = encodeHrefSegment(owner);
  const safeRepo = encodeHrefSegment(repo);
  if (!safeOwner || !safeRepo) return null;
  return appRelativeHref(`/repos/${safeOwner}/${safeRepo}/pull/${prNumber}`);
}

/** Pull-request link for a normalised task repo, or `null` when the pair is invalid. */
export function agentTaskPullHref(
  repo: string,
  prNumber: number | null | undefined,
): string | null {
  const normalized = normalizeAgentRepo(repo);
  if (!normalized || !isValidAgentPrNumber(prNumber)) return null;
  const slash = normalized.indexOf('/');
  return agentPullHref(
    normalized.slice(0, slash),
    normalized.slice(slash + 1),
    prNumber,
  );
}

/** App-relative settings route used by the token setup card. */
export const AGENT_TOKENS_SETTINGS_HREF = '/settings/tokens';

/* ------------------------------------------------------------------ */
/* Token naming                                                        */
/* ------------------------------------------------------------------ */

const TOKEN_NAME_MAX = 64;
const TOKEN_SLUG_MAX = 24;

function slugifyAgentName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const clipped = (slug || 'agent').slice(0, TOKEN_SLUG_MAX).replace(/-+$/g, '');
  return clipped || 'agent';
}

function tokenTimestamp(date: Date): string {
  const valid = Number.isFinite(date.getTime()) ? date : new Date(0);
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(valid.getUTCFullYear(), 4)}${pad(valid.getUTCMonth() + 1)}${pad(
    valid.getUTCDate(),
  )}-${pad(valid.getUTCHours())}${pad(valid.getUTCMinutes())}${pad(
    valid.getUTCSeconds(),
  )}`;
}

/**
 * Auto-generated, human-readable token name:
 * `opengit-agent-<agent-slug>-<YYYYMMDD>-<HHmmss>` (UTC). Names already used
 * in this browser session get a `-2`, `-3`, … suffix so creating another
 * token never reuses a name; the final value always fits Forgejo’s 64-char
 * token-name limit.
 */
export function buildAgentTokenName(
  agent: string | Pick<AgentCatalogEntry, 'name'>,
  now: Date = new Date(),
  existingNames: ReadonlyArray<string> = [],
): string {
  const rawName = typeof agent === 'string' ? agent : agent.name;
  const base = `opengit-agent-${slugifyAgentName(rawName)}-${tokenTimestamp(now)}`;
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));

  let candidate = base.slice(0, TOKEN_NAME_MAX);
  if (!taken.has(candidate.toLowerCase())) return candidate;

  for (let suffixNumber = 2; suffixNumber < 10_000; suffixNumber += 1) {
    const suffix = `-${suffixNumber}`;
    candidate = `${base.slice(0, TOKEN_NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }

  /* Practically unreachable; still returns a bounded, non-duplicate-looking name. */
  const suffix = `-${Date.now().toString(36)}`;
  return `${base.slice(0, TOKEN_NAME_MAX - suffix.length)}${suffix}`;
}

/* ------------------------------------------------------------------ */
/* Setup copy: plain-language token scopes                             */
/* ------------------------------------------------------------------ */

export const AGENT_SCOPE_NOTES: Record<string, string> = {
  'read:user': 'Confirm which account the agent token belongs to.',
  'read:repository': 'Read repository metadata and clone private repositories.',
  'write:repository': 'Push the agent’s topic branch and open pull requests through AGit.',
  'read:issue': 'Read issues and pull requests for the selected repository.',
  'write:issue': 'Comment on issues and pull requests when the agent needs to.',
};

export function agentScopeNote(scope: string): string {
  return AGENT_SCOPE_NOTES[scope] ?? 'Granted by the agent token.';
}

/* ------------------------------------------------------------------ */
/* Prompt builder                                                      */
/* ------------------------------------------------------------------ */

export interface AgentPromptRepoInput {
  owner: string;
  name: string;
  defaultBranch: string;
}

export interface AgentPromptInput {
  agent: Pick<AgentCatalogEntry, 'name' | 'promptFile' | 'runHint'>;
  login: string;
  repo: AgentPromptRepoInput;
  /** `window.location.origin` — must be a plain http(s) origin. */
  appUrl: string;
  /** `instance.publicGitUrl` — http(s) base URL used for cloning. */
  gitBaseUrl: string;
}

const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const AGENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._+'()-]{0,59}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/@+-]+$/;
const UNSAFE_URL_CHARS = /[\u0000-\u001f\u007f\s"'`$\\<>]/;

function normalizePromptLogin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const login = value.trim();
  if (!login || login.length > 100 || !LOGIN_PATTERN.test(login) || login.includes('..')) {
    return null;
  }
  return login;
}

function normalizePromptAgentName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const name = value.trim().replace(/\s+/g, ' ');
  if (
    !name ||
    name.length > 60 ||
    !AGENT_NAME_PATTERN.test(name) ||
    name.includes('..')
  ) {
    return null;
  }
  return name;
}

function normalizePromptBranch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const branch = value.trim();
  if (!branch || branch.length > 200) return null;
  /* Git ref rules plus a shell-safe allowlist. The branch is interpolated
   * into unquoted AGit refspec commands, so characters such as `;`, `$` or
   * quotes must never reach it. */
  if (!BRANCH_PATTERN.test(branch)) return null;
  if (branch.includes('..') || branch.includes('@{') || branch === '@') return null;
  if (
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.startsWith('.') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('//')
  ) {
    return null;
  }
  return branch;
}

function parseHttpUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (UNSAFE_URL_CHARS.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Plain http(s) origin, or `null` for anything else. */
export function normalizeAgentAppUrl(value: unknown): string | null {
  const url = parseHttpUrl(value);
  return url ? url.origin : null;
}

/** Http(s) git base URL without a trailing slash, query or fragment. */
export function normalizeAgentGitBaseUrl(value: unknown): string | null {
  const url = parseHttpUrl(value);
  if (!url) return null;
  if (url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path === '/' ? '' : path}`;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function jsonArg(payload: unknown): string {
  return shellSingleQuote(JSON.stringify(payload));
}

/**
 * Builds the reusable agent playbook (saved as `AGENTS.md` or `CLAUDE.md`).
 * Returns `null` when any interpolated value is missing or unsafe, so the UI
 * can show an honest “no prompt yet” state instead of a broken playbook.
 *
 * The token is deliberately not part of the input or the output: the playbook
 * only ever references `$OPENGIT_TOKEN`, which the operator sets in the shell.
 */
export function buildAgentPrompt(input: AgentPromptInput): string | null {
  if (!input || typeof input !== 'object') return null;
  const rawAgent = input.agent;
  if (!rawAgent || typeof rawAgent !== 'object') return null;

  const agentName = normalizePromptAgentName(rawAgent.name);
  const promptFile: AgentPromptFile | null =
    rawAgent.promptFile === 'AGENTS.md' || rawAgent.promptFile === 'CLAUDE.md'
      ? rawAgent.promptFile
      : null;
  const runHint =
    typeof rawAgent.runHint === 'string' &&
    rawAgent.runHint.trim().length > 0 &&
    rawAgent.runHint.length <= 500
      ? rawAgent.runHint.trim()
      : '';
  if (!agentName || !promptFile || !runHint) return null;

  const login = normalizePromptLogin(input.login);
  const repoInput = input.repo;
  if (!repoInput || typeof repoInput !== 'object') return null;
  const owner = repoInput.owner;
  const repoName = repoInput.name;
  if (!isSafeAgentRepoSegment(owner) || !isSafeAgentRepoSegment(repoName)) return null;
  const defaultBranch = normalizePromptBranch(repoInput.defaultBranch);
  const appUrl = normalizeAgentAppUrl(input.appUrl);
  const gitBaseUrl = normalizeAgentGitBaseUrl(input.gitBaseUrl);
  if (!login || !defaultBranch || !appUrl || !gitBaseUrl) return null;

  const repoSlug = `${owner}/${repoName}`;
  const agentTrailer = `OpenGit-Agent: ${agentName}`;
  const startPayload = jsonArg({
    agent: agentName,
    repo: repoSlug,
    title: '<short task>',
    branch: '<topic>',
    message: 'Starting',
  });

  const lines: string[] = [];
  lines.push(`# Agent playbook — ${agentName}`);
  lines.push('');
  lines.push(
    `You are ${agentName}, a coding agent working on \`${repoSlug}\` for the OpenGit account \`${login}\`.`,
  );
  lines.push('');
  lines.push('## First response');
  lines.push('');
  lines.push(
    'Read this file and any existing repository guidance first. Reply with a short plan, then immediately report your task as running to OpenGit: `opengit task start --title "<short task>"` when the CLI is installed, or the fallback curl command below. Do not wait for another instruction after reporting.',
  );
  lines.push('');
  lines.push('## Context');
  lines.push('');
  lines.push(`- OpenGit account: \`${login}\``);
  lines.push(`- Agent: \`${agentName}\``);
  lines.push(`- Repository: \`${repoSlug}\``);
  lines.push(`- Default branch: \`${defaultBranch}\``);
  lines.push(`- OpenGit app: ${appUrl}`);
  lines.push(`- Git base URL: ${gitBaseUrl}`);
  lines.push('');
  lines.push('## Environment');
  lines.push('');
  lines.push(
    'These commands are for the agent, not the browser: run them in a shell, never in the OpenGit web UI.',
  );
  lines.push('');
  lines.push(
    'Set these variables in the shell that runs the agent. Never print, commit or paste the token value. The agent token is shown only once when you create it.',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(`export OPENGIT_URL="${appUrl}"`);
  lines.push(`export OPENGIT_GIT_URL="${gitBaseUrl}"`);
  lines.push(`export OPENGIT_USER="${login}"`);
  lines.push('export OPENGIT_TOKEN="<your agent token>"');
  lines.push(`export OPENGIT_REPO="${repoSlug}"`);
  lines.push(`export OPENGIT_AGENT="${agentName}"`);
  lines.push('```');
  lines.push('');
  lines.push(
    '`OPENGIT_AGENT` marks CLI usage as agent mode and makes `opengit commit` add the agent trailer. Unset it for human mode; the same commands work. Humans can set `OPENGIT_NO_USAGE=1` to opt out of usage records; agents should not set it.',
  );
  lines.push('');
  lines.push(
    'Usage records contain redacted arguments and never the token. Never print, commit or paste the token — not in this playbook, logs, commits, PR descriptions, task messages or chat output.',
  );
  lines.push('');
  lines.push('## Install the OpenGit CLI');
  lines.push('');
  lines.push(
    'The CLI is distributed as a GitHub release tarball and installs as `opengit`. It is optional: the raw git + curl fallback at the end of this playbook does the same work.',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(AGENT_CLI_INSTALL_COMMAND);
  lines.push('```');
  lines.push('');
  lines.push('## CLI workflow');
  lines.push('');
  lines.push(
    'These commands are for the agent, not the browser: run them in a shell, never in the OpenGit web UI. Use the environment variables above.',
  );
  lines.push('');
  lines.push('```bash');
  lines.push('opengit clone "$OPENGIT_REPO"');
  lines.push(`cd "${repoName}" # after cloning, or cd into an existing clone`);
  lines.push('opengit task start --title "<short task>"');
  lines.push('opengit status');
  lines.push('# ... work and run tests ...');
  lines.push('git add <files you changed>');
  lines.push('opengit commit -m "feat: <summary>"');
  lines.push('opengit pr create --title "<PR title>" --description "<one-line summary>"');
  lines.push('opengit task done --summary "<outcome>"');
  lines.push('```');
  lines.push('');
  lines.push(
    '- `opengit task start --title "<short task>"` creates the task, prints its id and saves it as the active task for later commands.',
  );
  lines.push(
    '- `opengit status` shows the current repository, active task, branch and pull-request context.',
  );
  lines.push(
    `- \`opengit commit -m "feat: <summary>"\` commits the work. In agent mode it adds the trailer \`${agentTrailer}\` automatically; plain \`git commit\` is still allowed if you add that trailer yourself.`,
  );
  lines.push(
    '- `opengit pr create --title "<PR title>" --description "<one-line summary>"` opens the pull request through AGit, prints the PR URL and number and updates the active task.',
  );
  lines.push(
    '- `opengit task done --summary "<outcome>"` completes the task with the pull request from task state; pass `--pr <number>` to override it. If you cannot finish, use the fallback below to mark the task `blocked` or `failed`.',
  );
  lines.push('');
  lines.push(
    'Replace placeholders such as `<short task>`, `<topic>`, `<PR title>` and `<one-line summary>` with real values before running the commands.',
  );
  lines.push('');
  lines.push('## Fallback: raw git + API');
  lines.push('');
  lines.push(
    'Use this section when the CLI is unavailable or you prefer raw commands. It does the same work and reports the same tasks; set the environment variables above first.',
  );
  lines.push('');
  lines.push('### Clone and authenticate');
  lines.push('');
  lines.push(
    'Clone with the agent token through a one-off credential helper, then save the same helper in the repository so later `git fetch` and `git push` calls authenticate:',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(
    `git -c credential.helper='!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f' clone "$OPENGIT_GIT_URL/${repoSlug}.git" "${repoName}"`,
  );
  lines.push(`cd "${repoName}"`);
  lines.push(
    'git config credential.helper \'!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f\'',
  );
  lines.push('```');
  lines.push('');
  lines.push(
    'Never print, commit or paste the token — not in this playbook, logs, commits, PR descriptions, task messages or chat output.',
  );
  lines.push('');
  lines.push('### Report task progress');
  lines.push('');
  lines.push(
    'These API commands are for the agent, not the browser: run them with `curl` in a shell, never in the OpenGit web UI. They use your agent token.',
  );
  lines.push('');
  lines.push(
    'Create a task. The response is the new task JSON with its id at the top level (`agt_…`); save that id as `TASK_ID`:',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(
    `curl -sS -X POST "$OPENGIT_URL/api/agent/tasks" -H "Authorization: Bearer $OPENGIT_TOKEN" -H "Content-Type: application/json" -d ${startPayload}`,
  );
  lines.push('export TASK_ID="<id from the response>"');
  lines.push('```');
  lines.push('');
  lines.push(
    'Keep `TASK_ID` for every later update. Send updates with `PATCH /api/agent/tasks/$TASK_ID`; use any of `status`, `prNumber`, `summary` and `message`. Valid statuses are `running`, `completed`, `failed` and `blocked`:',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(
    'curl -sS -X PATCH "$OPENGIT_URL/api/agent/tasks/$TASK_ID" -H "Authorization: Bearer $OPENGIT_TOKEN" -H "Content-Type: application/json" -d \'{"status":"running","message":"<short progress note>"}\'',
  );
  lines.push(
    'curl -sS -X PATCH "$OPENGIT_URL/api/agent/tasks/$TASK_ID" -H "Authorization: Bearer $OPENGIT_TOKEN" -H "Content-Type: application/json" -d \'{"status":"completed","prNumber":123,"summary":"<one-line outcome>","message":"<what changed>"}\'',
  );
  lines.push('```');
  lines.push('');
  lines.push(
    'Replace `123` with the real pull-request number from the push output. Update the task to `blocked` or `failed` if you cannot finish, and keep `message` short and factual.',
  );
  lines.push('');
  lines.push(
    'Replace placeholders such as `<topic>`, `<PR title>` and `<one-line summary>` with real values before running the commands.',
  );
  lines.push('');
  lines.push('## Workflow rules');
  lines.push('');
  lines.push(
    `1. Never push to the default branch (\`${defaultBranch}\`). Work on a topic branch or use the AGit ref below.`,
  );
  lines.push('2. Keep changes focused and add or update tests for every behaviour change.');
  lines.push(
    `3. End every commit message with the trailer \`${agentTrailer}\` as its last line. In agent mode \`opengit commit\` adds it automatically; a plain \`git commit\` still needs it.`,
  );
  lines.push(
    '4. Open pull requests with Forgejo AGit. Do not call the Forgejo API directly — it is not publicly available.',
  );
  lines.push('');
  lines.push('Push your topic to the AGit ref instead of pushing a normal branch:');
  lines.push('');
  lines.push('```bash');
  lines.push(
    `git push origin HEAD:refs/for/${defaultBranch}/<topic> -o title="<PR title>" -o description="<one-line summary>"`,
  );
  lines.push('```');
  lines.push('');
  lines.push(
    '- The push output prints the pull-request URL ending in `/pulls/<number>`. Report that number to OpenGit as `prNumber`.',
  );
  lines.push(
    '- Pushing again to the same refspec updates the existing pull request. If Forgejo reports that the pull request already exists, add `-o force-push=true`.',
  );
  lines.push(
    '- PR descriptions must be one line. For a multiline description, base64-encode it:',
  );
  lines.push('');
  lines.push('```bash');
  lines.push(
    `git push origin HEAD:refs/for/${defaultBranch}/<topic> -o title="<PR title>" -o description="{base64}$(printf '%s' '<multiline description>' | base64 | tr -d '\\n')"`,
  );
  lines.push('```');
  lines.push('');
  lines.push(
    '- If a pull request cannot be opened or checks fail, update the task to `blocked` (waiting for a human) or `failed` (the attempt failed) with a short `message`.',
  );
  lines.push('');
  lines.push(`## How to run ${agentName}`);
  lines.push('');
  lines.push(
    `Save this file as \`${promptFile}\` in the repository root, then start the agent:`,
  );
  lines.push('');
  lines.push('```bash');
  lines.push(runHint);
  lines.push('```');
  lines.push('');
  lines.push(
    'Run the agent from the repository root so it reads the playbook. Keep the playbook in the repository for later runs.',
  );
  lines.push('');

  return lines.join('\n');
}
