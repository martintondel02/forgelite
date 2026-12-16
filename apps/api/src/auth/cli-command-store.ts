import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import type { CliActor, CliCommandRecord } from '@opengit/shared'

/**
 * BFF-local storage for CLI usage reports. The CLI authenticates with a
 * Forgejo personal access token; the BFF keeps only the verified login and the
 * already-redacted command record — never the token or any credential derived
 * from it.
 *
 * Attribution is self-declared by the caller: the token authenticates the
 * account (and therefore the owning login), while `actor`/`agent` describe
 * whether the invocation ran under an agent name. Every read/save is
 * `login`-scoped, so a token for one account can never observe another
 * account's commands.
 */

export interface CliCommandListFilter {
  /** Default 100, maximum 200. */
  limit?: number
  /** Only commands associated with this task id. */
  taskId?: string
  /** Only agent- or human-attributed commands. */
  actor?: CliActor
}

export interface CliCommandStore {
  /** Newest `createdAt` first, then id descending. Login-scoped. */
  list(login: string, filter?: CliCommandListFilter): Promise<CliCommandRecord[]>
  /** Insert or overwrite a command, then enforce per-login retention. */
  save(record: CliCommandRecord): Promise<void>
  dispose(): Promise<void>
}

/** Local runtime mirror of the shared `CliActor` union. */
export const CLI_ACTOR_VALUES = ['agent', 'human'] as const satisfies readonly CliActor[]
const ACTORS = new Set<string>(CLI_ACTOR_VALUES)

export const DEFAULT_CLI_COMMAND_TABLE = 'opengit_cli_command'
export const DEFAULT_CLI_COMMAND_LIST_LIMIT = 100
export const MAX_CLI_COMMAND_LIST_LIMIT = 200
/** Keep at most this many commands per verified login (oldest are evicted). */
export const MAX_CLI_COMMANDS_PER_LOGIN = 1000
/** Commands older than this are removed on the next save for that login. */
export const CLI_COMMAND_RETENTION_DAYS = 30
export const CLI_COMMAND_RETENTION_MS =
  CLI_COMMAND_RETENTION_DAYS * 24 * 60 * 60 * 1000

/** Input bounds shared by the route schemas and defensive row parsing. */
export const MAX_CLI_COMMAND_LENGTH = 80
export const CLI_COMMAND_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]*$/
export const MAX_CLI_COMMAND_ARGS = 20
export const MAX_CLI_COMMAND_ARG_LENGTH = 200
export const CLI_COMMAND_TASK_ID_PATTERN = /^agt_[a-f0-9]{24}$/
export const CLI_COMMAND_BRANCH_CHARACTERS = /^[A-Za-z0-9._/@+-]+$/
export const CLI_COMMAND_BRANCH_MAX_LENGTH = 200

/** PostgreSQL identifier limit. */
const MAX_PG_IDENTIFIER_LENGTH = 63

const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const COMMAND_ID_PATTERN = /^cmd_[a-f0-9]{24}$/
const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const REPO_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const CONTROL_CHARACTERS = /[\p{Cc}]/u

export function hasCliCommandControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value)
}

/** Branch/topic shape accepted by the agent task and CLI command routes. */
export function isSafeCliCommandBranch(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= CLI_COMMAND_BRANCH_MAX_LENGTH &&
    CLI_COMMAND_BRANCH_CHARACTERS.test(value) &&
    !value.startsWith('-') &&
    !value.startsWith('.') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.endsWith('.') &&
    !value.endsWith('.lock') &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.includes('@{') &&
    value !== '@'
  )
}

function isCliActor(value: unknown): value is CliActor {
  return typeof value === 'string' && ACTORS.has(value)
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  return Number.isFinite(Date.parse(value))
}

function isValidArg(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_CLI_COMMAND_ARG_LENGTH &&
    value === value.trim() &&
    !hasCliCommandControlCharacters(value)
  )
}

/**
 * Defensive validation for persisted command JSON (and the column-backed
 * fields). Anything that does not match the shared `CliCommandRecord` contract
 * and its route bounds is skipped rather than surfaced to the UI.
 */
function parseCliCommandRecord(value: unknown): CliCommandRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>

  const {
    id,
    login,
    actor,
    agent,
    command,
    args,
    repo,
    branch,
    taskId,
    exitCode,
    durationMs,
    createdAt,
  } = record

  if (typeof id !== 'string' || !COMMAND_ID_PATTERN.test(id)) return null
  if (typeof login !== 'string' || !LOGIN_PATTERN.test(login)) return null
  if (!isCliActor(actor)) return null
  if (
    agent !== null &&
    (typeof agent !== 'string' ||
      agent.length === 0 ||
      agent.length > 60 ||
      agent !== agent.trim())
  ) {
    return null
  }
  if ((actor === 'agent' && agent === null) || (actor === 'human' && agent !== null)) {
    return null
  }
  if (
    typeof command !== 'string' ||
    command.length === 0 ||
    command.length > MAX_CLI_COMMAND_LENGTH ||
    command !== command.trim() ||
    !CLI_COMMAND_PATTERN.test(command)
  ) {
    return null
  }
  if (!Array.isArray(args) || args.length > MAX_CLI_COMMAND_ARGS) return null
  for (const arg of args) {
    if (!isValidArg(arg)) return null
  }
  if (repo !== null && (typeof repo !== 'string' || !REPO_PATTERN.test(repo))) return null
  if (
    branch !== null &&
    (typeof branch !== 'string' || !isSafeCliCommandBranch(branch))
  ) {
    return null
  }
  if (
    taskId !== null &&
    (typeof taskId !== 'string' || !CLI_COMMAND_TASK_ID_PATTERN.test(taskId))
  ) {
    return null
  }
  if (
    exitCode !== null &&
    (typeof exitCode !== 'number' ||
      !Number.isInteger(exitCode) ||
      exitCode < -128 ||
      exitCode > 255)
  ) {
    return null
  }
  if (
    durationMs !== null &&
    (typeof durationMs !== 'number' ||
      !Number.isInteger(durationMs) ||
      durationMs < 0 ||
      durationMs > 86_400_000)
  ) {
    return null
  }
  if (!isIsoTimestamp(createdAt)) return null

  return {
    id,
    login,
    actor,
    agent: agent as string | null,
    command,
    args: [...(args as string[])],
    repo: repo as string | null,
    branch: branch as string | null,
    taskId: taskId as string | null,
    exitCode: exitCode as number | null,
    durationMs: durationMs as number | null,
    createdAt,
  }
}

function cloneRecord(record: CliCommandRecord): CliCommandRecord {
  return { ...record, args: [...record.args] }
}

function compareNewestFirst(left: CliCommandRecord, right: CliCommandRecord): number {
  const leftTime = Date.parse(left.createdAt)
  const rightTime = Date.parse(right.createdAt)
  if (leftTime !== rightTime) return rightTime - leftTime
  return right.id.localeCompare(left.id)
}

/** Clamp a requested page size; a non-number falls back to the default. */
export function normalizeCliCommandLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_CLI_COMMAND_LIST_LIMIT
  }
  const integer = Math.trunc(limit)
  return Math.min(Math.max(integer, 1), MAX_CLI_COMMAND_LIST_LIMIT)
}

function matchesFilter(record: CliCommandRecord, filter?: CliCommandListFilter): boolean {
  if (filter?.taskId !== undefined && record.taskId !== filter.taskId) return false
  if (filter?.actor !== undefined && record.actor !== filter.actor) return false
  return true
}

/** In-memory fallback for local development and tests. */
export class InMemoryCliCommandStore implements CliCommandStore {
  /** login -> (command id -> command) */
  private readonly commands = new Map<string, Map<string, CliCommandRecord>>()
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  async list(login: string, filter?: CliCommandListFilter): Promise<CliCommandRecord[]> {
    const owned = this.commands.get(login)
    if (!owned) return []
    return [...owned.values()]
      .filter((record) => matchesFilter(record, filter))
      .sort(compareNewestFirst)
      .slice(0, normalizeCliCommandLimit(filter?.limit))
      .map(cloneRecord)
  }

  async save(record: CliCommandRecord): Promise<void> {
    let owned = this.commands.get(record.login)
    if (!owned) {
      owned = new Map<string, CliCommandRecord>()
      this.commands.set(record.login, owned)
    }
    owned.set(record.id, cloneRecord(record))
    this.prune(owned)
    if (owned.size === 0) this.commands.delete(record.login)
  }

  private prune(owned: Map<string, CliCommandRecord>): void {
    const cutoff = this.now() - CLI_COMMAND_RETENTION_MS
    for (const [id, record] of owned) {
      if (Date.parse(record.createdAt) < cutoff) owned.delete(id)
    }
    if (owned.size > MAX_CLI_COMMANDS_PER_LOGIN) {
      const oldest = [...owned.values()]
        .sort((left, right) => -compareNewestFirst(left, right))
        .slice(0, owned.size - MAX_CLI_COMMANDS_PER_LOGIN)
      for (const stale of oldest) owned.delete(stale.id)
    }
  }

  async dispose(): Promise<void> {
    this.commands.clear()
  }
}

/**
 * The minimal pool surface the store uses. `pg.Pool` structurally satisfies it;
 * tests inject a fake so no live PostgreSQL server is required.
 */
export interface PostgresCliCommandPool {
  query(sql: string, values?: readonly unknown[]): Promise<{
    rows: ReadonlyArray<Record<string, unknown>>
  }>
  end(): Promise<void>
}

export interface PostgresCliCommandStoreOptions {
  /** PostgreSQL connection string; never logged by this module. */
  connectionString: string
  /** Optional pool override (tests or a lifecycle-managed pool). */
  pool?: PostgresCliCommandPool
  /** Simple SQL identifier; defaults to `opengit_cli_command`. */
  tableName?: string
  /** Clock override for deterministic retention tests. */
  now?: () => number
}

function quoteIdentifier(name: string, label: string): string {
  if (!TABLE_NAME_PATTERN.test(name)) {
    throw new Error(
      `${label} must be a simple SQL identifier ` +
        '(letters, digits and underscores, at most 63 characters)',
    )
  }
  return `"${name}"`
}

/**
 * Derive the index name while respecting PostgreSQL's 63-byte identifier
 * limit. A long table name would otherwise make the naive
 * `${table}_login_created_at_idx` name get silently truncated by PostgreSQL
 * (and risk colliding with another index); append a hash instead.
 */
function indexNameFor(tableName: string): string {
  const candidate = `${tableName}_login_created_at_idx`
  if (candidate.length <= MAX_PG_IDENTIFIER_LENGTH) return candidate
  const hash = createHash('sha256').update(tableName, 'utf8').digest('hex').slice(0, 12)
  const prefix = tableName.slice(0, MAX_PG_IDENTIFIER_LENGTH - 'idx__'.length - hash.length)
  return `idx_${hash}_${prefix}`
}

function parseCommandRow(row: Record<string, unknown>): CliCommandRecord | null {
  const raw = row.record
  if (typeof raw === 'string') {
    try {
      return parseCliCommandRecord(JSON.parse(raw))
    } catch {
      return null
    }
  }
  return parseCliCommandRecord(raw)
}

/** PostgreSQL-backed command store; schema and index are created automatically. */
export class PostgresCliCommandStore implements CliCommandStore {
  readonly tableName: string
  readonly indexName: string

  private readonly pool: PostgresCliCommandPool
  private readonly now: () => number
  private readonly sql: {
    createTable: string
    createIndex: string
    upsert: string
    pruneOverflow: string
    pruneExpired: string
  }
  private bootstrap: Promise<void> | null = null
  private disposed = false

  constructor(options: PostgresCliCommandStoreOptions) {
    if (typeof options.connectionString !== 'string' || options.connectionString.trim() === '') {
      throw new Error('PostgresCliCommandStore requires a non-empty connectionString')
    }
    this.tableName = options.tableName ?? DEFAULT_CLI_COMMAND_TABLE
    const table = quoteIdentifier(this.tableName, 'CLI command tableName')
    this.indexName = indexNameFor(this.tableName)
    const index = quoteIdentifier(this.indexName, 'CLI command index name')
    this.pool =
      options.pool ??
      new Pool({
        connectionString: options.connectionString,
        application_name: 'opengit-api',
      })
    this.now = options.now ?? Date.now

    this.sql = {
      createTable: `create table if not exists ${table} (
        id text primary key,
        login text not null,
        actor text not null,
        agent text,
        command text not null,
        task_id text,
        repo text,
        branch text,
        created_at timestamptz not null,
        record jsonb not null
      )`,
      createIndex: `create index if not exists ${index} on ${table} (login, created_at desc)`,
      upsert: `insert into ${table}
          (id, login, actor, agent, command, task_id, repo, branch, created_at, record)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::jsonb)
        on conflict (id) do update
          set actor = excluded.actor,
              agent = excluded.agent,
              command = excluded.command,
              task_id = excluded.task_id,
              repo = excluded.repo,
              branch = excluded.branch,
              created_at = excluded.created_at,
              record = excluded.record
          where ${table}.login = excluded.login`,
      pruneOverflow: `delete from ${table}
        where login = $1 and id in (
          select id from ${table}
          where login = $1
          order by created_at desc, id desc
          offset $2
        )`,
      pruneExpired: `delete from ${table}
        where login = $1 and created_at < $2::timestamptz`,
    }

    // Create the schema eagerly; every operation awaits the same promise.
    void this.initialize().catch(() => {
      // Surfaced by the first operation; a rejected bootstrap promise must
      // never become an unhandled rejection.
    })
  }

  /** Create the command table and index if missing. Idempotent. */
  initialize(): Promise<void> {
    if (!this.bootstrap) this.bootstrap = this.createSchema()
    return this.bootstrap
  }

  async list(login: string, filter?: CliCommandListFilter): Promise<CliCommandRecord[]> {
    await this.ensureInitialized()
    const conditions = ['login = $1']
    const values: unknown[] = [login]
    if (filter?.taskId !== undefined) {
      values.push(filter.taskId)
      conditions.push(`task_id = $${values.length}`)
    }
    if (filter?.actor !== undefined) {
      values.push(filter.actor)
      conditions.push(`actor = $${values.length}`)
    }
    values.push(normalizeCliCommandLimit(filter?.limit))
    const limitPlaceholder = `$${values.length}`
    const result = await this.pool.query(
      `select record from ${quoteIdentifier(this.tableName, 'CLI command tableName')}
        where ${conditions.join(' and ')}
        order by created_at desc, id desc
        limit ${limitPlaceholder}`,
      values,
    )
    const records: CliCommandRecord[] = []
    for (const row of result.rows) {
      const record = parseCommandRow(row)
      if (record && record.login === login && matchesFilter(record, filter)) {
        records.push(record)
      }
    }
    return records
  }

  async save(record: CliCommandRecord): Promise<void> {
    await this.ensureInitialized()
    await this.pool.query(this.sql.upsert, [
      record.id,
      record.login,
      record.actor,
      record.agent,
      record.command,
      record.taskId,
      record.repo,
      record.branch,
      record.createdAt,
      JSON.stringify(record),
    ])
    await this.pool.query(this.sql.pruneOverflow, [
      record.login,
      MAX_CLI_COMMANDS_PER_LOGIN,
    ])
    await this.pool.query(this.sql.pruneExpired, [
      record.login,
      new Date(this.now() - CLI_COMMAND_RETENTION_MS).toISOString(),
    ])
  }

  /** End the pool. Safe to call more than once. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.pool.end()
  }

  private async createSchema(): Promise<void> {
    await this.pool.query(this.sql.createTable)
    await this.pool.query(this.sql.createIndex)
  }

  private async ensureInitialized(): Promise<void> {
    try {
      await this.initialize()
    } catch (error) {
      // A transient outage at boot must not poison the store forever.
      this.bootstrap = null
      throw error
    }
  }
}
