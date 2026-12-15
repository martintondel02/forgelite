import { Pool } from 'pg'
import {
  hashSessionId,
  type SessionRecord,
  type SessionStore,
} from './sessions.js'

/**
 * PostgreSQL-backed session storage (spec 5.7).
 *
 * Rows are keyed by the SHA-256 hash of the opaque session id, never by the id
 * itself: a database dump does not yield usable session cookies. The whole
 * `SessionRecord` is persisted as JSONB so identity fields can evolve without
 * a migration; `expires_at` is duplicated as a `timestamptz` column so the
 * periodic cleanup can find expired rows without parsing JSON. Every value
 * that reaches the database is a bound parameter; the only interpolated
 * identifier is a strictly validated `tableName`.
 */
export interface PostgresSessionStoreOptions {
  /** PostgreSQL connection string; never logged by this module. */
  connectionString: string
  /**
   * Optional pool override (tests, or a lifecycle-managed pool). The store
   * always ends the pool on `dispose()`.
   */
  pool?: PostgresSessionStorePool
  /** Clock used for expiry checks and cleanup; injectable for tests. */
  now?: () => number
  /** Expired-row cleanup interval in milliseconds; `0` disables the sweeper. */
  sweepIntervalMs?: number
  /** Simple SQL identifier for the session table; defaults to `forgelite_session`. */
  tableName?: string
}

/**
 * The minimal pool surface the store uses. `pg.Pool` structurally satisfies
 * it; tests inject a fake so no live PostgreSQL server is required.
 */
export interface PostgresSessionStorePool {
  query(sql: string, values?: readonly unknown[]): Promise<PostgresSessionQueryResult>
  end(): Promise<void>
}

export interface PostgresSessionQueryResult {
  rows: ReadonlyArray<Record<string, unknown>>
}

export const DEFAULT_SESSION_TABLE = 'forgelite_session'
export const DEFAULT_SESSION_SWEEP_INTERVAL_MS = 60_000
/** A readiness probe must fail fast instead of waiting on a dead socket. */
export const SESSION_HEALTH_TIMEOUT_MS = 2_000

const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/

function quoteTableName(tableName: string): string {
  if (!TABLE_NAME_PATTERN.test(tableName)) {
    throw new Error(
      'PostgresSessionStore tableName must be a simple SQL identifier ' +
        '(letters, digits and underscores, at most 63 characters)',
    )
  }
  // The identifier is validated above; values are still always parameterized.
  return `"${tableName}"`
}

/** Reject anything that is not a plain, complete `SessionRecord`. */
function parseSessionRecord(raw: unknown): SessionRecord | null {
  let value = raw
  // `pg` parses JSONB columns, but a text column, a custom type parser or an
  // older row may surface the stored document as a JSON string.
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  const {
    login,
    forgejoUserId,
    name,
    email,
    avatarUrl,
    isAdmin,
    csrfTokenHash,
    createdAt,
    lastSeenAt,
    expiresAt,
  } = record

  if (typeof login !== 'string' || login.length === 0) return null
  if (typeof forgejoUserId !== 'number' || !Number.isSafeInteger(forgejoUserId)) return null
  if (typeof name !== 'string') return null
  if (email !== null && typeof email !== 'string') return null
  if (typeof avatarUrl !== 'string') return null
  if (typeof isAdmin !== 'boolean') return null
  if (typeof csrfTokenHash !== 'string' || csrfTokenHash.length === 0) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) return null
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null

  // Rebuild the record from known fields so unexpected JSON keys never leak
  // into the public session identity.
  return {
    login,
    forgejoUserId,
    name,
    email,
    avatarUrl,
    isAdmin,
    csrfTokenHash,
    createdAt,
    lastSeenAt,
    expiresAt,
  }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    timer.unref()
  })
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export class PostgresSessionStore implements SessionStore {
  /** The validated table identifier (unquoted), useful for diagnostics. */
  readonly tableName: string

  private readonly pool: PostgresSessionStorePool
  private readonly now: () => number
  private readonly sweepIntervalMs: number
  private readonly sql: {
    createTable: string
    insert: string
    select: string
    touch: string
    destroy: string
    sweep: string
    ping: string
  }

  private bootstrap: Promise<void> | null = null
  private sweeper: NodeJS.Timeout | null = null
  private disposed = false

  constructor(options: PostgresSessionStoreOptions) {
    if (typeof options.connectionString !== 'string' || options.connectionString.trim() === '') {
      throw new Error('PostgresSessionStore requires a non-empty connectionString')
    }

    this.tableName = options.tableName ?? DEFAULT_SESSION_TABLE
    const table = quoteTableName(this.tableName)
    this.pool =
      options.pool ??
      new Pool({ connectionString: options.connectionString, application_name: 'forgelite-api' })
    this.now = options.now ?? Date.now
    this.sweepIntervalMs =
      options.sweepIntervalMs === undefined
        ? DEFAULT_SESSION_SWEEP_INTERVAL_MS
        : Number.isFinite(options.sweepIntervalMs) && options.sweepIntervalMs > 0
          ? Math.trunc(options.sweepIntervalMs)
          : 0

    // `$1` is always the session-id hash; `$2` is the JSONB record, a
    // timestamp or the JSONB field value, depending on the statement. The
    // table identifier is the only interpolated SQL fragment.
    this.sql = {
      createTable: `create table if not exists ${table} (
        id_hash text primary key,
        record jsonb not null,
        expires_at timestamptz not null
      )`,
      insert: `insert into ${table} (id_hash, record, expires_at)
        values ($1, $2::jsonb, $3)
        on conflict (id_hash) do update
          set record = excluded.record, expires_at = excluded.expires_at`,
      select: `select record from ${table} where id_hash = $1 limit 1`,
      // `last_seen_at` lives inside the JSONB record; jsonb_set updates it
      // atomically without a read-modify-write round trip.
      touch: `update ${table}
        set record = jsonb_set(record, '{lastSeenAt}', to_jsonb($2::bigint), true)
        where id_hash = $1`,
      destroy: `delete from ${table} where id_hash = $1`,
      sweep: `delete from ${table} where expires_at <= $1`,
      ping: 'select 1',
    }

    // Create the schema eagerly; every operation awaits the same promise.
    void this.initialize().catch(() => {
      // Surfaced by the first store operation or by checkHealth(); a rejected
      // bootstrap promise must never become an unhandled rejection.
    })
  }

  /**
   * Create the session table if it does not exist and start the expired-row
   * sweeper. Idempotent: safe to call from application bootstrap.
   */
  initialize(): Promise<void> {
    if (!this.bootstrap) {
      this.bootstrap = this.createSchema()
    }
    return this.bootstrap
  }

  async create(sessionId: string, record: SessionRecord): Promise<void> {
    await this.ensureInitialized()
    const key = hashSessionId(sessionId)
    await this.pool.query(this.sql.insert, [
      key,
      JSON.stringify(record),
      new Date(record.expiresAt),
    ])
  }

  async find(sessionId: string): Promise<SessionRecord | null> {
    await this.ensureInitialized()
    const key = hashSessionId(sessionId)
    const result = await this.pool.query(this.sql.select, [key])
    const row = result.rows[0]
    if (!row) return null

    const record = parseSessionRecord(row.record)
    if (!record || record.expiresAt <= this.now()) {
      // Expired or unreadable rows are deleted on read; the sweeper is a
      // safety net, not a prerequisite for rejecting the session.
      await this.deleteByHash(key)
      return null
    }
    return record
  }

  async touch(sessionId: string, lastSeenAt: number): Promise<void> {
    await this.ensureInitialized()
    if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) {
      throw new TypeError('lastSeenAt must be a finite epoch-milliseconds number')
    }
    await this.pool.query(this.sql.touch, [hashSessionId(sessionId), Math.trunc(lastSeenAt)])
  }

  async destroy(sessionId: string): Promise<void> {
    await this.ensureInitialized()
    await this.pool.query(this.sql.destroy, [hashSessionId(sessionId)])
  }

  /**
   * Readiness probe for `GET /api/ready`. Runs `select 1` with a short
   * timeout and never throws: any failure reports 'unavailable'.
   */
  async checkHealth(): Promise<'ok' | 'unavailable'> {
    try {
      await withTimeout(
        this.ensureInitialized(),
        SESSION_HEALTH_TIMEOUT_MS,
        'session store initialization timed out',
      )
      await withTimeout(
        this.pool.query(this.sql.ping),
        SESSION_HEALTH_TIMEOUT_MS,
        'session store health check timed out',
      )
      return 'ok'
    } catch {
      return 'unavailable'
    }
  }

  /** Stop the cleanup timer and end the pool. Safe to call more than once. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.sweeper) {
      clearInterval(this.sweeper)
      this.sweeper = null
    }
    await this.pool.end()
  }

  private async createSchema(): Promise<void> {
    await this.pool.query(this.sql.createTable)
    this.startSweeper()
  }

  private async ensureInitialized(): Promise<void> {
    try {
      await this.initialize()
    } catch (error) {
      // A transient outage at boot must not poison the store forever: the
      // next operation (or readiness probe) retries the schema bootstrap.
      this.bootstrap = null
      throw error
    }
  }

  private startSweeper(): void {
    if (this.sweeper || this.sweepIntervalMs <= 0) return
    this.sweeper = setInterval(() => {
      void this.sweep()
    }, this.sweepIntervalMs)
    // Never keep the process (or a test runner) alive just for cleanup.
    this.sweeper.unref()
  }

  private async sweep(): Promise<void> {
    try {
      await this.ensureInitialized()
      await this.pool.query(this.sql.sweep, [new Date(this.now())])
    } catch {
      // Cleanup is best-effort: readiness probes surface persistent failures.
      // Never log row contents, session ids or the connection string.
    }
  }

  /** Best-effort removal used when a row is expired or unreadable. */
  private async deleteByHash(key: string): Promise<void> {
    try {
      await this.pool.query(this.sql.destroy, [key])
    } catch {
      // The row will be rejected again on the next read; the sweeper retries.
    }
  }
}
