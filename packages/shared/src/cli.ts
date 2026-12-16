/**
 * CLI usage contracts.
 *
 * Every `opengit` CLI invocation can report a small, secret-free usage record to
 * the instance so the Agents page can show which commands were run, by an agent
 * or by a human. Attribution is self-declared by the CLI caller (the agent name
 * comes from `OPENGIT_AGENT`); the token still authenticates the account.
 */

export type CliActor = 'agent' | 'human'

export interface CliCommandRecord {
  /** Opaque id: `cmd_` + 24 hex characters. */
  id: string
  /** Forgejo login the reporting token belongs to. */
  login: string
  /** `agent` when the CLI ran with an agent name, `human` otherwise. */
  actor: CliActor
  /** Self-declared agent name (e.g. `DeepSeek Harness`) or null for humans. */
  agent: string | null
  /** Command path without the binary, e.g. `task start`, `pr create`. */
  command: string
  /** Already-redacted display arguments (free-text values replaced by `…`). */
  args: string[]
  /** `owner/name` when known. */
  repo: string | null
  /** Branch/topic when known. */
  branch: string | null
  /** Active task id when the command was associated with one. */
  taskId: string | null
  /** Process exit code; null when not reported. */
  exitCode: number | null
  /** Wall-clock duration in milliseconds. */
  durationMs: number | null
  createdAt: string
}

/** Body of `POST /api/agent/commands` (Bearer agent token). */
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

export interface CliCommandListResponse {
  items: CliCommandRecord[]
  generatedAt: string
}

/** `GET /api/agent/whoami` (Bearer agent token). */
export interface AgentWhoAmIResponse {
  login: string
}
