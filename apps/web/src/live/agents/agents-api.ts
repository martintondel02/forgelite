import type { AgentTask, CliActor, CliCommandRecord } from '@opengit/shared';
import { ApiError, apiRequest } from '../api.ts';
import { normalizeAgentTaskList, normalizeCliCommandList } from './agents-format.ts';

/**
 * Typed client for the user-facing Agents endpoints.
 *
 * `GET /api/agents/tasks` lists the signed-in user’s own agent tasks;
 * `DELETE /api/agents/tasks/:id` dismisses one. `GET /api/agents/commands`
 * lists the signed-in user’s own CLI usage records. All three go through the
 * shared `apiRequest` client, so the same-origin session cookie and the
 * in-memory `X-CSRF-Token` (required by the DELETE) are handled there. Agent
 * reporting itself uses a separate bearer-token API and is never called from
 * the browser.
 */

export const AGENT_TASKS_PATH = '/api/agents/tasks';
export const AGENT_TASKS_LIMIT = 50;

export function agentTasksPath(limit: number = AGENT_TASKS_LIMIT): string {
  const safeLimit = Number.isFinite(limit)
    ? Math.min(100, Math.max(1, Math.trunc(limit)))
    : AGENT_TASKS_LIMIT;
  return `${AGENT_TASKS_PATH}?limit=${safeLimit}`;
}

export function agentTaskPath(id: string): string {
  return `${AGENT_TASKS_PATH}/${encodeURIComponent(id)}`;
}

export const AGENT_COMMANDS_PATH = '/api/agents/commands';
export const AGENT_COMMANDS_LIMIT = 200;

export interface AgentCommandsQuery {
  /** 1..200, default 200. */
  limit?: number;
  /** Restrict to commands associated with one `agt_…` task. */
  taskId?: string;
  /** Restrict to agent or human usage. */
  actor?: CliActor;
}

export function agentCommandsPath(query: AgentCommandsQuery = {}): string {
  const safeLimit =
    typeof query.limit === 'number' && Number.isFinite(query.limit)
      ? Math.min(AGENT_COMMANDS_LIMIT, Math.max(1, Math.trunc(query.limit)))
      : AGENT_COMMANDS_LIMIT;
  const parts = [`limit=${safeLimit}`];
  if (typeof query.taskId === 'string' && query.taskId.trim().length > 0) {
    parts.push(`taskId=${encodeURIComponent(query.taskId.trim())}`);
  }
  if (query.actor === 'agent' || query.actor === 'human') {
    parts.push(`actor=${query.actor}`);
  }
  return `${AGENT_COMMANDS_PATH}?${parts.join('&')}`;
}

function invalidResponse(url: string, what: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'invalid_response',
    message: `The API returned ${what} OpenGit could not read.`,
    url,
  });
}

/** `GET /api/agents/tasks?limit=50` → validated tasks, newest first. */
export async function fetchAgentTasks(signal?: AbortSignal): Promise<AgentTask[]> {
  const url = agentTasksPath(AGENT_TASKS_LIMIT);
  const raw = await apiRequest<unknown>(url, { signal });
  const tasks = normalizeAgentTaskList(raw);
  if (!tasks) throw invalidResponse(url, 'an agent task list');
  return tasks;
}

/** `DELETE /api/agents/tasks/:id` (CSRF-protected); resolves on 204. */
export async function deleteAgentTask(id: string): Promise<void> {
  await apiRequest<unknown>(agentTaskPath(id), { method: 'DELETE' });
}

export interface FetchCliCommandsOptions extends AgentCommandsQuery {
  signal?: AbortSignal;
}

/**
 * `GET /api/agents/commands?limit=200` → validated usage records, newest first.
 * The endpoint is session-authenticated and scoped to the caller’s own login.
 */
export async function fetchCliCommands(
  options: FetchCliCommandsOptions = {},
): Promise<CliCommandRecord[]> {
  const { signal, ...query } = options;
  const url = agentCommandsPath(query);
  const raw = await apiRequest<unknown>(url, { signal });
  const commands = normalizeCliCommandList(raw);
  if (!commands) throw invalidResponse(url, 'a CLI usage list');
  return commands;
}
