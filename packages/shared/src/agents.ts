/**
 * Agent task contracts.
 *
 * Coding agents authenticated with a Forgejo personal access token report their
 * work to the OpenGit BFF so the Agents page can show what they are doing. The
 * token itself is never stored by the BFF: each request is verified against
 * Forgejo and only the resulting login is used.
 */

export const AGENT_TASK_STATUSES = ['running', 'completed', 'failed', 'blocked'] as const

export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number]

/** Scopes requested for an agent token by the Agents setup page. */
/** Least-privilege scopes: verify identity, clone, and push branches/AGit refs. */
export const AGENT_TOKEN_SCOPES = ['read:user', 'read:repository', 'write:repository'] as const

export interface AgentTaskEvent {
  /** ISO-8601 timestamp. */
  at: string
  message: string
  status: AgentTaskStatus | null
}

export interface AgentTask {
  /** Opaque id: `agt_` + 24 hex characters. */
  id: string
  /** Forgejo login the reporting token belongs to. */
  login: string
  /** Display name of the agent (e.g. `DeepSeek Harness`). */
  agent: string
  /** `owner/name` of the repository the task works on. */
  repo: string
  title: string
  /** Git branch or AGit topic the agent is working on. */
  branch: string | null
  status: AgentTaskStatus
  /** Pull request number opened for this task, when known. */
  prNumber: number | null
  /** Short free-form outcome/result summary. */
  summary: string | null
  createdAt: string
  updatedAt: string
  /** Most recent updates first or last is renderer-defined; capped at 50. */
  events: AgentTaskEvent[]
}

/** Body of `POST /api/agent/tasks` (Bearer agent token). */
export interface CreateAgentTaskRequest {
  agent: string
  /** `owner/name` of an accessible repository. */
  repo: string
  title: string
  branch?: string
  status?: AgentTaskStatus
  prNumber?: number
  summary?: string
  /** Optional first progress note. */
  message?: string
}

/** Body of `PATCH /api/agent/tasks/:id` (Bearer agent token). */
export interface UpdateAgentTaskRequest {
  status?: AgentTaskStatus
  branch?: string
  prNumber?: number | null
  summary?: string
  /** Appends a progress note to the task timeline. */
  message?: string
}

export interface AgentTaskListResponse {
  items: AgentTask[]
  generatedAt: string
}
