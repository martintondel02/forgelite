/**
 * Command-line parsing, command-specific validation and the usage-report
 * argument allowlist.
 *
 * Pure functions only: no I/O and no process access. `parseArgv` is a small
 * permissive tokenizer so help/version can win over unknown flags; the stricter
 * per-command validation lives in `buildParsedCli`.
 */

import {
  hasControlCharacters,
  isSafeAgentName,
  isSafeBranchName,
  isSafeRepoName,
  isSafeTaskId,
} from './config.ts'
import { UsageError } from './errors.ts'
import type { AgentTaskStatus } from './types.ts'

export const COMMANDS = [
  'status',
  'clone',
  'task start',
  'task update',
  'task done',
  'task list',
  'task show',
  'pr create',
  'commit',
] as const

export type CommandName = (typeof COMMANDS)[number]

export const TASK_STATUSES: readonly AgentTaskStatus[] = [
  'running',
  'completed',
  'failed',
  'blocked',
]

const TASK_SUBCOMMANDS = ['start', 'update', 'done', 'list', 'show'] as const
const PR_SUBCOMMANDS = ['create'] as const

interface FlagSpec {
  kind: 'boolean' | 'value'
  /** Commands that accept this flag; `all` means every command. */
  commands: readonly CommandName[] | 'all'
}

const FLAG_SPECS: Record<string, FlagSpec> = {
  '--help': { kind: 'boolean', commands: 'all' },
  '--version': { kind: 'boolean', commands: 'all' },
  '--json': { kind: 'boolean', commands: 'all' },
  '--no-usage': { kind: 'boolean', commands: 'all' },
  '--agent': { kind: 'value', commands: 'all' },
  '--dir': { kind: 'value', commands: ['clone'] },
  '--title': { kind: 'value', commands: ['task start', 'pr create'] },
  '--branch': { kind: 'value', commands: ['task start', 'task update'] },
  '--message': { kind: 'value', commands: ['task start', 'task update', 'task done'] },
  '--status': { kind: 'value', commands: ['task update'] },
  '--pr': { kind: 'value', commands: ['task update', 'task done'] },
  '--summary': { kind: 'value', commands: ['task update', 'task done'] },
  '--task': { kind: 'value', commands: ['task update', 'task done', 'task show'] },
  '--limit': { kind: 'value', commands: ['task list'] },
  '--description': { kind: 'value', commands: ['pr create'] },
  '--base': { kind: 'value', commands: ['pr create'] },
  '--topic': { kind: 'value', commands: ['pr create'] },
  '--remote': { kind: 'value', commands: ['pr create'] },
  '--force': { kind: 'boolean', commands: ['pr create'] },
  '--all': { kind: 'boolean', commands: ['commit'] },
  '-m': { kind: 'value', commands: ['commit'] },
}

const GLOBAL_FLAG_NAMES = new Set([
  '--help',
  '--version',
  '--json',
  '--no-usage',
  '--agent',
])

export interface RawParse {
  flags: Record<string, string[] | true>
  positionals: string[]
  errors: string[]
  help: boolean
  version: boolean
}

function canonicalFlagName(name: string): string {
  if (name === '-h') return '--help'
  if (name === '-V') return '--version'
  return name
}

/**
 * Split argv into flags and positionals without knowing the command. Value
 * flags always consume the next token so text such as `-m --help` is treated
 * as a message, not as the help flag.
 */
export function parseArgv(argv: readonly string[]): RawParse {
  const flags: Record<string, string[] | true> = {}
  const positionals: string[] = []
  const errors: string[] = []
  let endOfOptions = false

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? ''
    if (!endOfOptions && token === '--') {
      endOfOptions = true
      continue
    }
    if (!endOfOptions && token.startsWith('-') && token !== '-') {
      let rawName = token
      let inline: string | undefined
      if (token.startsWith('--')) {
        const equals = token.indexOf('=')
        if (equals !== -1) {
          rawName = token.slice(0, equals)
          inline = token.slice(equals + 1)
        }
      } else if (token === '-m' || token.startsWith('-m=')) {
        const equals = token.indexOf('=')
        if (equals !== -1) {
          rawName = token.slice(0, equals)
          inline = token.slice(equals + 1)
        }
      }
      const name = canonicalFlagName(rawName)
      const spec = FLAG_SPECS[name]
      if (spec === undefined) {
        errors.push(`Unknown option: ${name}.`)
        continue
      }
      if (spec.kind === 'boolean') {
        if (inline !== undefined) errors.push(`Option ${name} does not take a value.`)
        flags[name] = true
        continue
      }
      let value = inline
      if (value === undefined) {
        if (index + 1 >= argv.length) {
          errors.push(`Option ${name} requires a value.`)
          continue
        }
        index += 1
        value = argv[index] ?? ''
      }
      const existing = flags[name]
      if (existing === undefined || existing === true) flags[name] = [value]
      else existing.push(value)
      continue
    }
    positionals.push(token)
  }

  return {
    flags,
    positionals,
    errors,
    help: flags['--help'] === true,
    version: flags['--version'] === true,
  }
}

export interface ResolvedCommand {
  command?: CommandName
  error?: string
  rest: string[]
}

export function resolveCommand(positionals: readonly string[]): ResolvedCommand {
  const first = positionals[0]
  if (first === undefined) {
    return { error: "No command specified. Run 'opengit --help' for usage.", rest: [] }
  }
  if (first === 'status' || first === 'clone' || first === 'commit') {
    return { command: first, rest: positionals.slice(1) }
  }
  if (first === 'task') {
    const subcommand = positionals[1]
    if (subcommand === undefined) {
      return {
        error:
          "Missing subcommand for 'task'. Expected one of: start, update, done, list, show.",
        rest: [],
      }
    }
    if ((TASK_SUBCOMMANDS as readonly string[]).includes(subcommand)) {
      return { command: `task ${subcommand}` as CommandName, rest: positionals.slice(2) }
    }
    return {
      error: `Unknown task subcommand: ${subcommand}. Expected one of: start, update, done, list, show.`,
      rest: [],
    }
  }
  if (first === 'pr') {
    const subcommand = positionals[1]
    if (subcommand === undefined) {
      return { error: "Missing subcommand for 'pr'. Expected: create.", rest: [] }
    }
    if ((PR_SUBCOMMANDS as readonly string[]).includes(subcommand)) {
      return { command: 'pr create', rest: positionals.slice(2) }
    }
    return { error: `Unknown pr subcommand: ${subcommand}. Expected: create.`, rest: [] }
  }
  return { error: `Unknown command: ${first}. Run 'opengit --help' for usage.`, rest: [] }
}

/** Help topic derived from positionals, including group-level help. */
export function helpTopicFor(positionals: readonly string[]): string[] {
  const first = positionals[0]
  if (first === undefined) return []
  if (first === 'task') {
    const subcommand = positionals[1]
    if (subcommand !== undefined && (TASK_SUBCOMMANDS as readonly string[]).includes(subcommand)) {
      return ['task', subcommand]
    }
    return ['task']
  }
  if (first === 'pr') {
    const subcommand = positionals[1]
    if (subcommand === 'create') return ['pr', 'create']
    return ['pr']
  }
  if (first === 'status' || first === 'clone' || first === 'commit') return [first]
  return []
}

export interface CommandOptions {
  json: boolean
  noUsage: boolean
  agent?: string
  dir?: string
  title?: string
  branch?: string
  message?: string
  status?: AgentTaskStatus
  pr?: number
  summary?: string
  task?: string
  limit?: number
  description?: string
  base?: string
  topic?: string
  remote?: string
  force: boolean
  all: boolean
  messages: string[]
  paths: string[]
  repoArg?: string
}

export interface ParsedCli {
  command: CommandName
  options: CommandOptions
}

function lastValue(raw: RawParse, name: string): string | undefined {
  const value = raw.flags[name]
  if (!Array.isArray(value)) return undefined
  return value[value.length - 1]
}

function allValues(raw: RawParse, name: string): string[] | undefined {
  const value = raw.flags[name]
  return Array.isArray(value) ? value.slice() : undefined
}

function booleanFlag(raw: RawParse, name: string): boolean {
  return raw.flags[name] === true
}

function requireValue(raw: RawParse, name: string): string {
  const value = lastValue(raw, name)
  if (value === undefined) throw new UsageError(`Missing required option ${name}.`)
  return value
}

function normalizeTitle(rawValue: string, flag: string, maxLength: number): string {
  const value = rawValue.trim()
  if (value.length === 0) throw new UsageError(`${flag} requires a non-empty title.`)
  if (value.length > maxLength) {
    throw new UsageError(`${flag} must be at most ${maxLength} characters.`)
  }
  if (hasControlCharacters(value)) {
    throw new UsageError(`${flag} must not contain control characters or newlines.`)
  }
  return value
}

function normalizeBranch(rawValue: string, flag: string): string {
  const value = rawValue.trim()
  if (!isSafeBranchName(value)) {
    throw new UsageError(
      `${flag} must be a safe Git branch/topic name (letters, digits, '.', '_', '-', '/', '@', '+'; no '..', '//', '@{', leading/trailing slash or dot, or '.lock' suffix).`,
    )
  }
  return value
}

function normalizeMessage(rawValue: string, flag: string, maxLength = 500): string {
  const value = rawValue.trim()
  if (value.length === 0) throw new UsageError(`${flag} requires a non-empty message.`)
  if (value.length > maxLength) {
    throw new UsageError(`${flag} must be at most ${maxLength} characters.`)
  }
  return value
}

function normalizeSummary(rawValue: string, flag: string): string {
  const value = rawValue.trim()
  if (value.length > 2000) {
    throw new UsageError(`${flag} must be at most 2000 characters.`)
  }
  return value
}

function parsePrNumber(rawValue: string, flag: string): number {
  const value = rawValue.trim()
  if (!/^\d+$/.test(value)) {
    throw new UsageError(`${flag} must be a positive integer.`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 9_999_999) {
    throw new UsageError(`${flag} must be an integer between 1 and 9999999.`)
  }
  return parsed
}

function parseLimit(rawValue: string): number {
  const value = rawValue.trim()
  if (!/^\d+$/.test(value)) {
    throw new UsageError('--limit must be an integer between 1 and 100.')
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new UsageError('--limit must be an integer between 1 and 100.')
  }
  return parsed
}

function normalizeTaskId(rawValue: string, flag: string): string {
  const value = rawValue.trim()
  if (!isSafeTaskId(value)) throw new UsageError(`${flag} is not a valid task id.`)
  return value
}

function normalizeRemote(rawValue: string): string {
  const value = rawValue.trim()
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value) ||
    value.includes('..') ||
    value.includes('//')
  ) {
    throw new UsageError('--remote must be a valid git remote name.')
  }
  return value
}

function normalizeDir(rawValue: string): string {
  if (rawValue.length === 0 || rawValue.trim().length === 0) {
    throw new UsageError('--dir requires a non-empty directory path.')
  }
  if (hasControlCharacters(rawValue)) {
    throw new UsageError('--dir must not contain control characters.')
  }
  return rawValue
}

function normalizeAgentFlag(rawValue: string): void {
  // Agent name validation and trimming live in config; this only rejects an
  // empty explicit value early with a usage error.
  if (!isSafeAgentName(rawValue.trim())) {
    throw new UsageError('--agent must be 1-60 characters and must not contain control characters.')
  }
}

export function buildParsedCli(
  command: CommandName,
  raw: RawParse,
  rest: readonly string[],
): ParsedCli {
  const allowed = new Set<string>(GLOBAL_FLAG_NAMES)
  for (const [name, spec] of Object.entries(FLAG_SPECS)) {
    if (spec.commands === 'all' || spec.commands.includes(command)) allowed.add(name)
  }
  for (const name of Object.keys(raw.flags)) {
    if (!allowed.has(name)) {
      throw new UsageError(`Option ${name} is not valid for '${command}'.`)
    }
  }

  const options: CommandOptions = {
    json: booleanFlag(raw, '--json'),
    noUsage: booleanFlag(raw, '--no-usage'),
    force: false,
    all: false,
    messages: [],
    paths: [],
  }
  const agent = lastValue(raw, '--agent')
  if (agent !== undefined) {
    normalizeAgentFlag(agent)
    options.agent = agent
  }

  const rejectRest = (): void => {
    if (rest.length > 0) {
      throw new UsageError(`Unexpected argument: ${rest[0]}. Run 'opengit --help' for usage.`)
    }
  }

  switch (command) {
    case 'status': {
      rejectRest()
      break
    }
    case 'clone': {
      if (rest.length > 1) {
        throw new UsageError('clone accepts at most one repository argument (owner/name).')
      }
      const repo = rest[0]
      if (repo !== undefined) {
        if (!isSafeRepoName(repo)) {
          throw new UsageError('Repository must be "owner/name" using safe repository name characters.')
        }
        options.repoArg = repo
      }
      const dir = lastValue(raw, '--dir')
      if (dir !== undefined) options.dir = normalizeDir(dir)
      break
    }
    case 'task start': {
      rejectRest()
      options.title = normalizeTitle(requireValue(raw, '--title'), '--title', 160)
      const branch = lastValue(raw, '--branch')
      if (branch !== undefined) options.branch = normalizeBranch(branch, '--branch')
      const message = lastValue(raw, '--message')
      if (message !== undefined) options.message = normalizeMessage(message, '--message')
      break
    }
    case 'task update': {
      rejectRest()
      let hasField = false
      const status = lastValue(raw, '--status')
      if (status !== undefined) {
        if (!(TASK_STATUSES as readonly string[]).includes(status)) {
          throw new UsageError('--status must be one of: running, completed, failed, blocked.')
        }
        options.status = status as AgentTaskStatus
        hasField = true
      }
      const pr = lastValue(raw, '--pr')
      if (pr !== undefined) {
        options.pr = parsePrNumber(pr, '--pr')
        hasField = true
      }
      const summary = lastValue(raw, '--summary')
      if (summary !== undefined) {
        options.summary = normalizeSummary(summary, '--summary')
        hasField = true
      }
      const message = lastValue(raw, '--message')
      if (message !== undefined) {
        options.message = normalizeMessage(message, '--message')
        hasField = true
      }
      const branch = lastValue(raw, '--branch')
      if (branch !== undefined) {
        options.branch = normalizeBranch(branch, '--branch')
        hasField = true
      }
      const task = lastValue(raw, '--task')
      if (task !== undefined) options.task = normalizeTaskId(task, '--task')
      if (!hasField) {
        throw new UsageError(
          'task update requires at least one of --status, --pr, --summary, --message, or --branch.',
        )
      }
      break
    }
    case 'task done': {
      rejectRest()
      const pr = lastValue(raw, '--pr')
      if (pr !== undefined) options.pr = parsePrNumber(pr, '--pr')
      const summary = lastValue(raw, '--summary')
      if (summary !== undefined) options.summary = normalizeSummary(summary, '--summary')
      const message = lastValue(raw, '--message')
      if (message !== undefined) options.message = normalizeMessage(message, '--message')
      const task = lastValue(raw, '--task')
      if (task !== undefined) options.task = normalizeTaskId(task, '--task')
      break
    }
    case 'task list': {
      rejectRest()
      const limit = lastValue(raw, '--limit')
      options.limit = limit === undefined ? 50 : parseLimit(limit)
      break
    }
    case 'task show': {
      rejectRest()
      const task = lastValue(raw, '--task')
      if (task !== undefined) options.task = normalizeTaskId(task, '--task')
      break
    }
    case 'pr create': {
      rejectRest()
      options.title = normalizeTitle(requireValue(raw, '--title'), '--title', 200)
      const description = lastValue(raw, '--description')
      if (description !== undefined) options.description = description
      const base = lastValue(raw, '--base')
      if (base !== undefined) options.base = normalizeBranch(base, '--base')
      const topic = lastValue(raw, '--topic')
      if (topic !== undefined) options.topic = topic
      const remote = lastValue(raw, '--remote')
      if (remote !== undefined) options.remote = normalizeRemote(remote)
      options.force = booleanFlag(raw, '--force')
      break
    }
    case 'commit': {
      const messages = allValues(raw, '-m')
      if (messages === undefined || messages.length === 0) {
        throw new UsageError('Missing required option -m <message>.')
      }
      for (const message of messages) {
        if (message.trim().length === 0) {
          throw new UsageError('Option -m requires a non-empty message.')
        }
      }
      options.messages = messages
      options.all = booleanFlag(raw, '--all')
      options.paths = rest.slice()
      if (options.all && options.paths.length > 0) {
        throw new UsageError('Cannot combine --all with explicit paths.')
      }
      break
    }
  }

  return { command, options }
}

/** Arguments that may appear verbatim in a usage record. */
const SAFE_BOOLEAN_ARGS = new Set(['--json', '--no-usage', '--force', '--all'])
/** Free-text values are always replaced with this single character. */
export const REDACTED_VALUE = '\u2026'
const REDACTED_VALUE_ARGS = new Set(['--title', '--description', '--message', '--summary', '-m'])
const SAFE_VALUE_ARGS = new Set([
  '--branch',
  '--status',
  '--pr',
  '--task',
  '--limit',
  '--base',
  '--topic',
  '--remote',
  '--dir',
])

const MAX_USAGE_ARGS = 20
const MAX_USAGE_ARG_LENGTH = 200

function boundUsageArgs(args: string[]): string[] {
  return args
    .slice(0, MAX_USAGE_ARGS)
    .map((arg) => (arg.length > MAX_USAGE_ARG_LENGTH ? arg.slice(0, MAX_USAGE_ARG_LENGTH) : arg))
}

/**
 * Produce the already-redacted display arguments for a usage record. This is
 * an allowlist: unknown flags, the agent flag, commit paths and help/version
 * are omitted, so free text can never slip through.
 */
export function buildSafeArgs(command: CommandName, argv: readonly string[]): string[] {
  const output: string[] = []
  const positionals: string[] = []
  let endOfOptions = false

  const pushPair = (name: string, value: string): void => {
    if (value.trim().length === 0 || hasControlCharacters(value)) return
    output.push(name, value)
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? ''
    if (!endOfOptions && token === '--') {
      endOfOptions = true
      continue
    }
    if (!endOfOptions && token.startsWith('-') && token !== '-') {
      let rawName = token
      let inline: string | undefined
      if (token.startsWith('--')) {
        const equals = token.indexOf('=')
        if (equals !== -1) {
          rawName = token.slice(0, equals)
          inline = token.slice(equals + 1)
        }
      } else if (token === '-m' || token.startsWith('-m=')) {
        const equals = token.indexOf('=')
        if (equals !== -1) {
          rawName = token.slice(0, equals)
          inline = token.slice(equals + 1)
        }
      }
      const name = canonicalFlagName(rawName)
      if (name === '--help' || name === '--version') continue
      if (SAFE_BOOLEAN_ARGS.has(name)) {
        if (inline === undefined) output.push(name)
        continue
      }
      if (REDACTED_VALUE_ARGS.has(name)) {
        let value = inline
        if (value === undefined && index + 1 < argv.length) {
          index += 1
          value = argv[index]
        }
        if (value !== undefined) output.push(name, REDACTED_VALUE)
        continue
      }
      if (SAFE_VALUE_ARGS.has(name)) {
        let value = inline
        if (value === undefined && index + 1 < argv.length) {
          index += 1
          value = argv[index]
        }
        if (value !== undefined) pushPair(name, value)
        continue
      }
      if (name === '--agent') {
        if (inline === undefined && index + 1 < argv.length) index += 1
        continue
      }
      const spec = FLAG_SPECS[name]
      if (spec !== undefined && spec.kind === 'value' && inline === undefined && index + 1 < argv.length) {
        index += 1
      }
      continue
    }
    positionals.push(token)
    if (command === 'clone' && positionals.length === 2) {
      if (!hasControlCharacters(token) && token.trim().length > 0) output.push(token)
    }
  }

  return boundUsageArgs(output)
}
