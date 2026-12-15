import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import type { AgentTask, AgentTaskEvent, AgentTaskStatus } from '@opengit/shared'

/**
 * Local mirror of the shared `AGENT_TASK_STATUSES` value. The compiled BFF is
 * started with plain Node and must not import runtime values from the
 * TypeScript-only shared package; `agents.test.ts` asserts these stay in sync.
 */
export const AGENT_TASK_STATUS_VALUES = [
  'running',
  'completed',
  'failed',
  'blocked',
] as const satisfies readonly AgentTaskStatus[]

/**
 * BFF-local storage for coding-agent task reports (`/agents`). The agent
 * authenticates with a Forgejo personal access token on every request, but the
 * BFF keeps only the verified Forgejo login plus the task payload — never the
 * token and never any credential derived from it.
 *
 * Rows/tasks are scoped by the verified login. Every read and delete is
 * `login`-scoped, so a valid token for one account can never observe or modify
 * another account's tasks.
 */

export interface AgentTaskStore {
  /** Newest `updatedAt` first; default 50, maximum 100. */
  list(login: string, limit?: number): Promise<AgentTask[]>
  /** Fetch one task owned by `login`, or null when missing/owned by someone else. */
  get(login: string, id: string): Promise<AgentTask | null>
  /** Insert or overwrite a task, then enforce the per-login cap. */
  save(task: AgentTask): Promise<void>
  /** Remove one task owned by `login`; true when a row was removed. */
  remove(login: string, id: string): Promise<boolean>
  dispose(): Promise<void>
}

export const DEFAULT_AGENT_TASK_TABLE = 'opengit_agent_task'
export const DEFAULT_AGENT_TASK_LIST_LIMIT = 50
export const MAX_AGENT_TASK_LIST_LIMIT = 100
/** Keep at most this many tasks per verified login (oldest are evicted). */
export const MAX_AGENT_TASKS_PER_LOGIN = 200
/** The routes cap task timelines; the store refuses rows beyond the contract. */
export const MAX_AGENT_TASK_EVENTS = 50
/** PostgreSQL identifier limit. */
const MAX_PG_IDENTIFIER_LENGTH = 63

const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const TASK_ID_PATTERN = /^agt_[a-f0-9]{24}$/
const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const REPO_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STATUSES = new Set<string>(AGENT_TASK_STATUS_VALUES)

/** Clamp a requested page size; a non-number falls back to the default. */
export function normalizeAgentTaskLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_AGENT_TASK_LIST_LIMIT
  }
  const integer = Math.trunc(limit)
  return Math.min(Math.max(integer, 1), MAX_AGENT_TASK_LIST_LIMIT)
}

function isAgentTaskStatus(value: unknown): value is AgentTaskStatus {
  return typeof value === 'string' && STATUSES.has(value)
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  return Number.isFinite(Date.parse(value))
}

function parseEvent(value: unknown): AgentTaskEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (!isIsoTimestamp(record.at)) return null
  const { message } = record
  if (typeof message !== 'string' || message.length === 0 || message.length > 500) return null
  const { status } = record
  if (status !== null && !isAgentTaskStatus(status)) return null
  return { at: record.at, message, status }
}

/**
 * Defensive task validation for persisted JSON. Anything not matching the
 * shared `AgentTask` contract (and its route-imposed bounds) is skipped rather
 * than surfaced to the UI.
 */
function parseAgentTask(value: unknown): AgentTask | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>

  const { id, login, agent, repo, title, branch, status, prNumber, summary, createdAt, updatedAt } =
    record
  if (typeof id !== 'string' || !TASK_ID_PATTERN.test(id)) return null
  if (typeof login !== 'string' || !LOGIN_PATTERN.test(login)) return null
  if (typeof agent !== 'string' || agent.length === 0 || agent.length > 60) return null
  if (typeof repo !== 'string' || !REPO_PATTERN.test(repo)) return null
  if (typeof title !== 'string' || title.length === 0 || title.length > 160) return null
  if (branch !== null && (typeof branch !== 'string' || branch.length === 0 || branch.length > 200)) {
    return null
  }
  if (!isAgentTaskStatus(status)) return null
  if (
    prNumber !== null &&
    (typeof prNumber !== 'number' ||
      !Number.isInteger(prNumber) ||
      prNumber < 1 ||
      prNumber > 9_999_999)
  ) {
    return null
  }
  if (summary !== null && (typeof summary !== 'string' || summary.length > 2000)) return null
  if (!isIsoTimestamp(createdAt) || !isIsoTimestamp(updatedAt)) return null

  if (!Array.isArray(record.events) || record.events.length > MAX_AGENT_TASK_EVENTS) return null
  const events: AgentTaskEvent[] = []
  for (const rawEvent of record.events) {
    const event = parseEvent(rawEvent)
    if (!event) return null
    events.push(event)
  }

  return {
    id,
    login,
    agent,
    repo,
    title,
    branch,
    status,
    prNumber,
    summary,
    createdAt,
    updatedAt,
    events,
  }
}

function cloneTask(task: AgentTask): AgentTask {
  return { ...task, events: task.events.map((event) => ({ ...event })) }
}

function compareNewestFirst(left: AgentTask, right: AgentTask): number {
  const leftTime = Date.parse(left.updatedAt)
  const rightTime = Date.parse(right.updatedAt)
  if (leftTime !== rightTime) return rightTime - leftTime
  return right.id.localeCompare(left.id)
}

/** In-memory fallback for local development and tests. */
export class InMemoryAgentTaskStore implements AgentTaskStore {
  /** login -> (task id -> task) */
  private readonly tasks = new Map<string, Map<string, AgentTask>>()

  async list(login: string, limit?: number): Promise<AgentTask[]> {
    const owned = this.tasks.get(login)
    if (!owned) return []
    return [...owned.values()]
      .sort(compareNewestFirst)
      .slice(0, normalizeAgentTaskLimit(limit))
      .map(cloneTask)
  }

  async get(login: string, id: string): Promise<AgentTask | null> {
    const task = this.tasks.get(login)?.get(id)
    return task ? cloneTask(task) : null
  }

  async save(task: AgentTask): Promise<void> {
    let owned = this.tasks.get(task.login)
    if (!owned) {
      owned = new Map<string, AgentTask>()
      this.tasks.set(task.login, owned)
    }
    owned.set(task.id, cloneTask(task))

    if (owned.size > MAX_AGENT_TASKS_PER_LOGIN) {
      const oldest = [...owned.values()]
        .sort((left, right) => -compareNewestFirst(left, right))
        .slice(0, owned.size - MAX_AGENT_TASKS_PER_LOGIN)
      for (const stale of oldest) owned.delete(stale.id)
    }
  }

  async remove(login: string, id: string): Promise<boolean> {
    const owned = this.tasks.get(login)
    if (!owned || !owned.delete(id)) return false
    if (owned.size === 0) this.tasks.delete(login)
    return true
  }

  async dispose(): Promise<void> {
    this.tasks.clear()
  }
}

/**
 * The minimal pool surface the store uses. `pg.Pool` structurally satisfies it;
 * tests inject a fake so no live PostgreSQL server is required.
 */
export interface PostgresAgentTaskPool {
  query(sql: string, values?: readonly unknown[]): Promise<{
    rows: ReadonlyArray<Record<string, unknown>>
  }>
  end(): Promise<void>
}

export interface PostgresAgentTaskStoreOptions {
  /** PostgreSQL connection string; never logged by this module. */
  connectionString: string
  /** Optional pool override (tests or a lifecycle-managed pool). */
  pool?: PostgresAgentTaskPool
  /** Simple SQL identifier; defaults to `opengit_agent_task`. */
  tableName?: string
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
 * `${table}_login_updated_at_idx` name get silently truncated by PostgreSQL
 * (and risk colliding with another index); append a hash instead.
 */
function indexNameFor(tableName: string): string {
  const candidate = `${tableName}_login_updated_at_idx`
  if (candidate.length <= MAX_PG_IDENTIFIER_LENGTH) return candidate
  const hash = createHash('sha256').update(tableName, 'utf8').digest('hex').slice(0, 12)
  const prefix = tableName.slice(0, MAX_PG_IDENTIFIER_LENGTH - 'idx__'.length - hash.length)
  return `idx_${hash}_${prefix}`
}

function parseTaskRow(row: Record<string, unknown>): AgentTask | null {
  const raw = row.task
  if (typeof raw === 'string') {
    try {
      return parseAgentTask(JSON.parse(raw))
    } catch {
      return null
    }
  }
  return parseAgentTask(raw)
}

/** PostgreSQL-backed task store; schema and index are created automatically. */
export class PostgresAgentTaskStore implements AgentTaskStore {
  readonly tableName: string
  readonly indexName: string

  private readonly pool: PostgresAgentTaskPool
  private readonly sql: {
    createTable: string
    createIndex: string
    selectList: string
    selectOne: string
    upsert: string
    prune: string
    deleteOne: string
  }
  private bootstrap: Promise<void> | null = null
  private disposed = false

  constructor(options: PostgresAgentTaskStoreOptions) {
    if (typeof options.connectionString !== 'string' || options.connectionString.trim() === '') {
      throw new Error('PostgresAgentTaskStore requires a non-empty connectionString')
    }
    this.tableName = options.tableName ?? DEFAULT_AGENT_TASK_TABLE
    const table = quoteIdentifier(this.tableName, 'agent task tableName')
    this.indexName = indexNameFor(this.tableName)
    const index = quoteIdentifier(this.indexName, 'agent task index name')
    this.pool =
      options.pool ??
      new Pool({
        connectionString: options.connectionString,
        application_name: 'opengit-api',
      })

    this.sql = {
      createTable: `create table if not exists ${table} (
        id text primary key,
        login text not null,
        repo text not null,
        updated_at timestamptz not null,
        task jsonb not null
      )`,
      createIndex: `create index if not exists ${index} on ${table} (login, updated_at desc)`,
      selectList: `select task from ${table}
        where login = $1
        order by updated_at desc, id desc
        limit $2`,
      selectOne: `select task from ${table}
        where login = $1 and id = $2`,
      upsert: `insert into ${table} (id, login, repo, updated_at, task)
        values ($1, $2, $3, $4::timestamptz, $5::jsonb)
        on conflict (id) do update
          set repo = excluded.repo,
              updated_at = excluded.updated_at,
              task = excluded.task
          where ${table}.login = excluded.login`,
      prune: `delete from ${table}
        where login = $1 and id in (
          select id from ${table}
          where login = $1
          order by updated_at desc, id desc
          offset $2
        )`,
      deleteOne: `delete from ${table}
        where login = $1 and id = $2
        returning id`,
    }

    // Create the schema eagerly; every operation awaits the same promise.
    void this.initialize().catch(() => {
      // Surfaced by the first operation; a rejected bootstrap promise must
      // never become an unhandled rejection.
    })
  }

  /** Create the task table and index if missing. Idempotent. */
  initialize(): Promise<void> {
    if (!this.bootstrap) this.bootstrap = this.createSchema()
    return this.bootstrap
  }

  async list(login: string, limit?: number): Promise<AgentTask[]> {
    await this.ensureInitialized()
    const result = await this.pool.query(this.sql.selectList, [
      login,
      normalizeAgentTaskLimit(limit),
    ])
    const tasks: AgentTask[] = []
    for (const row of result.rows) {
      const task = parseTaskRow(row)
      if (task && task.login === login) tasks.push(task)
    }
    return tasks
  }

  async get(login: string, id: string): Promise<AgentTask | null> {
    await this.ensureInitialized()
    const result = await this.pool.query(this.sql.selectOne, [login, id])
    const row = result.rows[0]
    if (!row) return null
    const task = parseTaskRow(row)
    if (!task || task.login !== login || task.id !== id) return null
    return task
  }

  async save(task: AgentTask): Promise<void> {
    await this.ensureInitialized()
    // Rows are validated when read (malformed rows are skipped); saves carry
    // the typed `AgentTask` built by the route.
    await this.pool.query(this.sql.upsert, [
      task.id,
      task.login,
      task.repo,
      task.updatedAt,
      JSON.stringify(task),
    ])
    await this.pool.query(this.sql.prune, [task.login, MAX_AGENT_TASKS_PER_LOGIN])
  }

  async remove(login: string, id: string): Promise<boolean> {
    await this.ensureInitialized()
    const result = await this.pool.query(this.sql.deleteOne, [login, id])
    return result.rows.length > 0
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
