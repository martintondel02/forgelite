import { Pool } from 'pg'
import type { PullActor } from '@forgelite/shared'

/**
 * BFF-local resolve overlay for inline review threads (spec 5.7
 * `review_thread_resolution`, Gap C). Forgejo 17 exposes no resolve/unresolve
 * API, so the BFF owns this state and always lets it win over any upstream
 * `resolver` field.
 *
 * Rows are keyed by `(repo_full_name, pull_number, thread_id)` where
 * `thread_id` is the stable hash derived from the comment grouping key. No
 * secrets are written, and no connection string is ever logged.
 */

export interface ThreadResolutionRecord {
  threadId: string
  resolved: boolean
  resolvedBy: PullActor
  /** ISO-8601 timestamp of the last resolve/unresolve action. */
  resolvedAt: string
}

export interface ThreadResolutionStore {
  /** All overlays for one pull request, keyed by thread id. */
  list(repoFullName: string, pullNumber: number): Promise<Map<string, ThreadResolutionRecord>>
  /** Insert or overwrite one thread's resolve state. */
  set(repoFullName: string, pullNumber: number, record: ThreadResolutionRecord): Promise<void>
  dispose(): Promise<void>
}

export const DEFAULT_THREAD_RESOLUTION_TABLE = 'forgelite_review_thread_resolution'

const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/

/** Case-insensitive repository key; Forgejo owner/repo names are not case-sensitive. */
export function normalizeResolutionRepo(repoFullName: string): string {
  return repoFullName.trim().toLowerCase()
}

function quoteTableName(tableName: string): string {
  if (!TABLE_NAME_PATTERN.test(tableName)) {
    throw new Error(
      'thread resolution tableName must be a simple SQL identifier ' +
        '(letters, digits and underscores, at most 63 characters)',
    )
  }
  return `"${tableName}"`
}

/** In-memory fallback for local development and tests. */
export class InMemoryThreadResolutionStore implements ThreadResolutionStore {
  private readonly records = new Map<string, ThreadResolutionRecord>()

  async list(repoFullName: string, pullNumber: number): Promise<Map<string, ThreadResolutionRecord>> {
    const prefix = this.prefix(repoFullName, pullNumber)
    const result = new Map<string, ThreadResolutionRecord>()
    for (const [key, record] of this.records) {
      if (!key.startsWith(prefix)) continue
      result.set(record.threadId, { ...record })
    }
    return result
  }

  async set(
    repoFullName: string,
    pullNumber: number,
    record: ThreadResolutionRecord,
  ): Promise<void> {
    this.records.set(this.prefix(repoFullName, pullNumber) + record.threadId, { ...record })
  }

  async dispose(): Promise<void> {
    this.records.clear()
  }

  private prefix(repoFullName: string, pullNumber: number): string {
    return `${normalizeResolutionRepo(repoFullName)}#${pullNumber}#`
  }
}

/**
 * The minimal pool surface the store uses. `pg.Pool` structurally satisfies it;
 * tests inject a fake so no live PostgreSQL server is required.
 */
export interface PostgresThreadResolutionPool {
  query(sql: string, values?: readonly unknown[]): Promise<{
    rows: ReadonlyArray<Record<string, unknown>>
  }>
  end(): Promise<void>
}

export interface PostgresThreadResolutionStoreOptions {
  /** PostgreSQL connection string; never logged by this module. */
  connectionString: string
  /** Optional pool override (tests or a lifecycle-managed pool). */
  pool?: PostgresThreadResolutionPool
  /** Simple SQL identifier; defaults to `forgelite_review_thread_resolution`. */
  tableName?: string
}

function toIsoString(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString()
  }
  return null
}

function parseRow(row: Record<string, unknown>): ThreadResolutionRecord | null {
  const threadId = row.thread_id
  if (typeof threadId !== 'string' || threadId.length === 0) return null
  if (typeof row.resolved !== 'boolean') return null
  const resolvedAt = toIsoString(row.resolved_at)
  if (resolvedAt === null) return null
  const login = typeof row.resolved_by_login === 'string' ? row.resolved_by_login : 'unknown'
  return {
    threadId,
    resolved: row.resolved,
    resolvedBy: {
      login,
      name: typeof row.resolved_by_name === 'string' && row.resolved_by_name.length > 0
        ? row.resolved_by_name
        : login,
      avatarUrl:
        typeof row.resolved_by_avatar_url === 'string' ? row.resolved_by_avatar_url : '',
    },
    resolvedAt,
  }
}

/** PostgreSQL-backed resolve overlay; schema is created automatically. */
export class PostgresThreadResolutionStore implements ThreadResolutionStore {
  readonly tableName: string

  private readonly pool: PostgresThreadResolutionPool
  private readonly sql: { createTable: string; select: string; upsert: string }
  private bootstrap: Promise<void> | null = null
  private disposed = false

  constructor(options: PostgresThreadResolutionStoreOptions) {
    if (typeof options.connectionString !== 'string' || options.connectionString.trim() === '') {
      throw new Error('PostgresThreadResolutionStore requires a non-empty connectionString')
    }
    this.tableName = options.tableName ?? DEFAULT_THREAD_RESOLUTION_TABLE
    const table = quoteTableName(this.tableName)
    this.pool =
      options.pool ??
      new Pool({
        connectionString: options.connectionString,
        application_name: 'forgelite-api',
      })

    this.sql = {
      createTable: `create table if not exists ${table} (
        repo_full_name text not null,
        pull_number integer not null,
        thread_id text not null,
        resolved boolean not null,
        resolved_by_login text not null,
        resolved_by_name text not null,
        resolved_by_avatar_url text not null,
        resolved_at timestamptz not null,
        updated_at timestamptz not null default now(),
        primary key (repo_full_name, pull_number, thread_id)
      )`,
      select: `select thread_id, resolved, resolved_by_login, resolved_by_name,
          resolved_by_avatar_url, resolved_at
        from ${table}
        where repo_full_name = $1 and pull_number = $2`,
      upsert: `insert into ${table} (
          repo_full_name, pull_number, thread_id, resolved,
          resolved_by_login, resolved_by_name, resolved_by_avatar_url, resolved_at, updated_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, now())
        on conflict (repo_full_name, pull_number, thread_id) do update
          set resolved = excluded.resolved,
              resolved_by_login = excluded.resolved_by_login,
              resolved_by_name = excluded.resolved_by_name,
              resolved_by_avatar_url = excluded.resolved_by_avatar_url,
              resolved_at = excluded.resolved_at,
              updated_at = now()`,
    }

    // Create the schema eagerly; every operation awaits the same promise.
    void this.initialize().catch(() => {
      // Surfaced by the first operation; a rejected bootstrap promise must
      // never become an unhandled rejection.
    })
  }

  /** Create the overlay table if missing. Idempotent. */
  initialize(): Promise<void> {
    if (!this.bootstrap) this.bootstrap = this.createSchema()
    return this.bootstrap
  }

  async list(
    repoFullName: string,
    pullNumber: number,
  ): Promise<Map<string, ThreadResolutionRecord>> {
    await this.ensureInitialized()
    const result = await this.pool.query(this.sql.select, [
      normalizeResolutionRepo(repoFullName),
      pullNumber,
    ])
    const records = new Map<string, ThreadResolutionRecord>()
    for (const row of result.rows) {
      const record = parseRow(row)
      if (record) records.set(record.threadId, record)
    }
    return records
  }

  async set(
    repoFullName: string,
    pullNumber: number,
    record: ThreadResolutionRecord,
  ): Promise<void> {
    await this.ensureInitialized()
    await this.pool.query(this.sql.upsert, [
      normalizeResolutionRepo(repoFullName),
      pullNumber,
      record.threadId,
      record.resolved,
      record.resolvedBy.login,
      record.resolvedBy.name,
      record.resolvedBy.avatarUrl,
      record.resolvedAt,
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
