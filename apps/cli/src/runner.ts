/**
 * CLI orchestration: parse, resolve configuration, execute a command and
 * report best-effort usage. Kept separate from `cli.ts` so tests can invoke it
 * in-process with injected env/cwd/stdout/stderr/fetch.
 */

import { performance } from 'node:perf_hooks'
import { ApiClient } from './api.ts'
import {
  buildParsedCli,
  buildSafeArgs,
  helpTopicFor,
  parseArgv,
  resolveCommand,
} from './args.ts'
import type { CommandName, CommandOptions } from './args.ts'
import { executeCommand } from './commands.ts'
import type { CommandContext, UsageMeta } from './commands.ts'
import {
  isDebug,
  resolveAgentName,
  resolveConnection,
} from './config.ts'
import {
  CliError,
  UsageError,
  formatError,
  redactSecrets,
} from './errors.ts'
import { renderHelp } from './help.ts'
import type { Connection, RawEnv } from './types.ts'
import { reportUsage, usageDisabled } from './usage.ts'
import { getVersion } from './version.ts'

export interface RunOptions {
  env?: RawEnv
  cwd?: string
  stdout?: (text: string) => void
  stderr?: (text: string) => void
  fetchImpl?: typeof fetch
  /** Override the ~1.5s usage-report timeout (tests). */
  usageTimeoutMs?: number
}

function defaultStdout(text: string): void {
  process.stdout.write(text)
}

function defaultStderr(text: string): void {
  process.stderr.write(text)
}

export async function runCli(argv: readonly string[], options: RunOptions = {}): Promise<number> {
  const startedAt = performance.now()
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  const out = options.stdout ?? defaultStdout
  const err = options.stderr ?? defaultStderr
  const debug = isDebug(env)

  const raw = parseArgv(argv)
  if (raw.help) {
    out(renderHelp(helpTopicFor(raw.positionals)))
    return 0
  }
  if (raw.version) {
    out(`${getVersion()}\n`)
    return 0
  }

  let connection: Connection | undefined
  const printFailure = (error: unknown): number => {
    const exitCode = error instanceof CliError ? error.exitCode : 1
    const message = redactSecrets(formatError(error), [
      connection?.token,
      env.OPENGIT_TOKEN,
    ])
    err(message.endsWith('\n') ? message : `${message}\n`)
    return exitCode
  }

  let command: CommandName
  let parsedOptions: CommandOptions
  let agent: string | undefined
  let noUsage: boolean
  let connectionForUsage: Connection | undefined
  try {
    const resolved = resolveCommand(raw.positionals)
    if (resolved.command === undefined) {
      throw new UsageError(resolved.error ?? 'No command specified.')
    }
    command = resolved.command
    if (raw.errors.length > 0) throw new UsageError(raw.errors.join(' '))
    const parsed = buildParsedCli(command, raw, resolved.rest)
    parsedOptions = parsed.options

    agent = resolveAgentName(env, parsed.options.agent)
    noUsage = usageDisabled(env, parsed.options.noUsage)

    const needsServer = command !== 'clone' && command !== 'commit'
    if (needsServer) {
      connection = resolveConnection(env, { require: true })
    } else {
      // Server config is optional for clone/commit; invalid/partial values
      // simply disable usage reporting rather than failing the git command.
      try {
        connection = resolveConnection(env, { require: false })
      } catch {
        connection = undefined
      }
    }
    connectionForUsage = connection
  } catch (error) {
    return printFailure(error)
  }

  const safeArgs = buildSafeArgs(command, argv)
  const usage: UsageMeta = { report: true }
  const ctx: CommandContext = {
    command,
    options: parsedOptions,
    env,
    cwd,
    out,
    err,
    api:
      connectionForUsage !== undefined
        ? new ApiClient({
            baseUrl: connectionForUsage.url,
            token: connectionForUsage.token,
            fetchImpl: options.fetchImpl,
          })
        : undefined,
    connection: connectionForUsage,
    agent,
    noUsage,
    debug,
    fetchImpl: options.fetchImpl,
    usage,
    usageTimeoutMs: options.usageTimeoutMs ?? 1500,
  }

  let exitCode: number
  try {
    exitCode = await executeCommand(ctx)
  } catch (error) {
    exitCode = printFailure(error)
  }

  if (
    !noUsage &&
    ctx.usage.report &&
    connectionForUsage !== undefined
  ) {
    const durationMs = Math.max(
      0,
      Math.min(86_400_000, Math.round(performance.now() - startedAt)),
    )
    await reportUsage({
      connection: connectionForUsage,
      record: {
        command,
        args: safeArgs,
        ...(agent !== undefined ? { agent } : {}),
        ...(ctx.usage.repo !== undefined ? { repo: ctx.usage.repo } : {}),
        ...(ctx.usage.branch !== undefined ? { branch: ctx.usage.branch } : {}),
        ...(ctx.usage.taskId !== undefined ? { taskId: ctx.usage.taskId } : {}),
        exitCode: Math.max(-128, Math.min(255, exitCode)),
        durationMs,
      },
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      timeoutMs: options.usageTimeoutMs ?? 1500,
      debug,
      stderr: err,
    })
  }

  return exitCode
}
