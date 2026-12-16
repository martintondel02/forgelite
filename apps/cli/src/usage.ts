/**
 * Best-effort usage reporting (`POST /api/agent/commands`).
 *
 * Reporting failures are swallowed; only `OPENGIT_DEBUG=1` prints a debug note
 * (which is itself redacted). Attribution is self-declared: the `agent` field
 * is present only in agent mode, so the server can derive actor=agent|human.
 */

import { ApiClient } from './api.ts'
import { isNoUsage } from './config.ts'
import { redactSecrets } from './errors.ts'
import type {
  Connection,
  CreateCliCommandRequest,
  RawEnv,
} from './types.ts'

export function usageDisabled(env: RawEnv, noUsageFlag: boolean): boolean {
  return isNoUsage(env, noUsageFlag)
}

export interface UsageRecordInput {
  command: string
  args: string[]
  agent?: string
  repo?: string
  branch?: string
  taskId?: string
  exitCode: number
  durationMs: number
}

/** Replace the configured token anywhere in a reported string. */
function scrubToken(value: string, token: string | undefined): string {
  if (token === undefined || token.length < 3) return value
  return value.split(token).join('***')
}

/**
 * Build the exact POST body for `/api/agent/commands`. When `token` is given,
 * it is scrubbed from every string as a final guard: even if a caller passes
 * the PAT in a value that the safe-arg allowlist normally accepts (for example
 * a mistaken `--dir`), it never reaches the usage endpoint.
 */
export function toUsageRequest(input: UsageRecordInput, token?: string): CreateCliCommandRequest {
  const body: CreateCliCommandRequest = {
    command: scrubToken(input.command, token),
    args: input.args.map((arg) => scrubToken(arg, token)),
    exitCode: input.exitCode,
    durationMs: input.durationMs,
  }
  if (input.agent !== undefined) body.agent = scrubToken(input.agent, token)
  if (input.repo !== undefined) body.repo = scrubToken(input.repo, token)
  if (input.branch !== undefined) body.branch = scrubToken(input.branch, token)
  if (input.taskId !== undefined) body.taskId = scrubToken(input.taskId, token)
  return body
}

export interface ReportUsageOptions {
  connection: Connection
  record: UsageRecordInput
  fetchImpl?: typeof fetch
  timeoutMs?: number
  debug?: boolean
  stderr?: (text: string) => void
}

/** Send one usage record; resolves even when the network/API fails. */
export async function reportUsage(options: ReportUsageOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 1500
  try {
    const client = new ApiClient({
      baseUrl: options.connection.url,
      token: options.connection.token,
      fetchImpl: options.fetchImpl,
      timeoutMs,
    })
    await client.reportCommand(toUsageRequest(options.record, options.connection.token), { timeoutMs })
  } catch (error) {
    if (options.debug === true) {
      const reason = error instanceof Error ? error.message : String(error)
      const safe = redactSecrets(reason, [options.connection.token])
      options.stderr?.(`debug: failed to report command usage: ${safe}\n`)
    }
  }
}
