/**
 * Local mirrors of the OpenGit BFF contracts.
 *
 * The CLI is a self-contained package and deliberately does not import from
 * `@opengit/shared` at runtime (that package is TypeScript-only and cannot be
 * resolved by plain Node). Keep these shapes in sync with
 * `packages/shared/src/agents.ts` and `packages/shared/src/cli.ts`.
 */

export type AgentTaskStatus = 'running' | 'completed' | 'failed' | 'blocked'

export interface AgentTaskEvent {
  at: string
  message: string
  status: AgentTaskStatus | null
}

export interface AgentTask {
  id: string
  login: string
  agent: string
  repo: string
  title: string
  branch: string | null
  status: AgentTaskStatus
  prNumber: number | null
  summary: string | null
  createdAt: string
  updatedAt: string
  events: AgentTaskEvent[]
}

export interface AgentTaskListResponse {
  items: AgentTask[]
  generatedAt: string
}

export interface AgentWhoAmIResponse {
  login: string
}

export interface CreateAgentTaskRequest {
  /** Omitted in human mode; the CLI retries with `human` if the BFF requires it. */
  agent?: string
  repo: string
  title: string
  branch?: string
  status?: AgentTaskStatus
  prNumber?: number
  summary?: string
  message?: string
}

export interface UpdateAgentTaskRequest {
  status?: AgentTaskStatus
  branch?: string
  prNumber?: number | null
  summary?: string
  message?: string
}

/** Body of `POST /api/agent/commands` (Bearer token). */
export interface CreateCliCommandRequest {
  command: string
  args?: string[]
  /** Presence of an agent name marks the invocation as agent usage. */
  agent?: string
  repo?: string
  branch?: string
  taskId?: string
  exitCode?: number
  durationMs?: number
}

/** The only fields ever written to `.git/opengit/state.json`. */
export interface OpengitState {
  taskId?: string
  repo?: string
  base?: string
  topic?: string
  branch?: string
  prNumber?: number
}

export type RawEnv = Record<string, string | undefined>

export interface Connection {
  url: string
  token: string
}

export interface GitAuth {
  user?: string
  token?: string
}
