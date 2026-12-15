import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pool } from 'pg'
import {
  DEFAULT_SESSION_TABLE,
  PostgresSessionStore,
  SESSION_HEALTH_TIMEOUT_MS,
  type PostgresSessionQueryResult,
  type PostgresSessionStoreOptions,
  type PostgresSessionStorePool,
} from '../src/auth/postgres-store.js'
import {
  generateSessionId,
  hashCsrfToken,
  hashSessionId,
  type SessionRecord,
} from '../src/auth/sessions.js'

/**
 * Unit tests use an injected fake pool: no PostgreSQL server is required.
 *
 * An opt-in integration suite at the bottom runs against a real server when
 * `FORGELITE_TEST_POSTGRES_URL` is set, e.g.:
 *
 *   podman run --rm -d --name forgelite-pg-test \
 *     -e POSTGRES_PASSWORD=forgelite -p 127.0.0.1:55432:5432 postgres:17-alpine
 *   FORGELITE_TEST_POSTGRES_URL=postgres://postgres:forgelite@127.0.0.1:55432/postgres \
 *     npm test -w @forgelite/api
 *
 * The suite is skipped by default and creates/drops its own uniquely named table.
 */

const NOW = 1_700_000_000_000
const SESSION_ID = generateSessionId()

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    login: 'alice',
    forgejoUserId: 42,
    name: 'Alice Example',
    email: 'alice@example.test',
    avatarUrl: 'https://git.example.test/avatars/alice',
    isAdmin: false,
    csrfTokenHash: hashCsrfToken('unit-test-csrf-token'),
    createdAt: NOW - 1_000,
    lastSeenAt: NOW - 500,
    expiresAt: NOW + 3_600_000,
    ...overrides,
  }
}

interface QueryCall {
  sql: string
  params: readonly unknown[]
}

interface Gate {
  promise: Promise<void>
  release: () => void
}

function deferred(): Gate {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

const CREATE_TABLE = /^create table if not exists/i
const SELECT_ONE = /^select 1$/i
const SELECT_ROWS = /^select /i
const INSERT = /^insert into/i
const UPDATE = /^update /i
const DELETE = /^delete from/i

/** Records every statement and lets tests script schema failures and SELECT rows. */
class FakePool implements PostgresSessionStorePool {
  readonly calls: QueryCall[] = []
  /** Rows returned by the session SELECT. */
  rows: Array<Record<string, unknown>> = []
  /** When set, CREATE TABLE rejects (transient bootstrap failure). */
  schemaError: Error | null = null
  /** When set, statements other than CREATE TABLE reject. */
  queryError: Error | null = null
  /** When set, CREATE TABLE waits for the gate before resolving. */
  bootstrapGate: Gate | null = null
  /** When true, the `select 1` health ping never settles. */
  hangPing = false
  endCalls = 0

  async query(sql: string, params: readonly unknown[] = []): Promise<PostgresSessionQueryResult> {
    this.calls.push({ sql, params })
    const trimmed = sql.trim()

    if (CREATE_TABLE.test(trimmed)) {
      if (this.bootstrapGate) await this.bootstrapGate.promise
      if (this.schemaError) throw this.schemaError
      return { rows: [] }
    }
    if (this.queryError) throw this.queryError
    if (SELECT_ONE.test(trimmed)) {
      if (this.hangPing) return new Promise<never>(() => {})
      return { rows: [{ '?column?': 1 }] }
    }
    if (SELECT_ROWS.test(trimmed)) return { rows: this.rows }
    return { rows: [] }
  }

  async end(): Promise<void> {
    this.endCalls += 1
  }

  callsMatching(pattern: RegExp): QueryCall[] {
    return this.calls.filter((call) => pattern.test(call.sql.trim()))
  }
}

function makeStore(overrides: Partial<PostgresSessionStoreOptions> = {}): {
  pool: FakePool
  store: PostgresSessionStore
} {
  const pool = new FakePool()
  const store = new PostgresSessionStore({
    connectionString: 'postgres://forgelite:not-a-real-secret@db.example.test:5432/forgelite',
    pool,
    sweepIntervalMs: 0,
    now: () => NOW,
    ...overrides,
  })
  return { pool, store }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('PostgresSessionStore schema bootstrap', () => {
  it('creates the session table with the hash-keyed JSONB shape', async () => {
    const { pool, store } = makeStore()
    await store.initialize()

    const creates = pool.callsMatching(CREATE_TABLE)
    expect(creates).toHaveLength(1)
    const sql = creates[0]!.sql
    expect(sql).toContain(`"${DEFAULT_SESSION_TABLE}"`)
    expect(sql).toContain('id_hash text primary key')
    expect(sql).toContain('record jsonb not null')
    expect(sql).toContain('expires_at timestamptz not null')
    expect(store.tableName).toBe(DEFAULT_SESSION_TABLE)
    await store.dispose()
  })

  it('awaits the schema bootstrap before the first store operation', async () => {
    const { pool, store } = makeStore()
    const gate = deferred()
    pool.bootstrapGate = gate

    const creating = store.create(SESSION_ID, makeRecord())
    await Promise.resolve()
    // CREATE TABLE is in flight; the INSERT must not race the schema.
    expect(pool.callsMatching(CREATE_TABLE)).toHaveLength(1)
    expect(pool.callsMatching(INSERT)).toHaveLength(0)

    gate.release()
    pool.bootstrapGate = null
    await creating
    expect(pool.callsMatching(INSERT)).toHaveLength(1)
    await store.dispose()
  })

  it('quotes a custom table name and rejects unsafe identifiers', async () => {
    const { pool, store } = makeStore({ tableName: 'custom_session_table' })
    await store.create(SESSION_ID, makeRecord())
    const allSql = pool.calls.map((call) => call.sql).join('\n')
    expect(allSql).toContain('"custom_session_table"')
    expect(allSql).not.toContain(`"${DEFAULT_SESSION_TABLE}"`)
    expect(store.tableName).toBe('custom_session_table')
    await store.dispose()

    expect(() => makeStore({ tableName: 'sessions; drop table users' })).toThrow(/tableName/)
    expect(() => makeStore({ tableName: 'bad-name' })).toThrow(/tableName/)
    expect(() => makeStore({ tableName: '' })).toThrow(/tableName/)
    expect(
      () => new PostgresSessionStore({ connectionString: '   ' }),
    ).toThrow(/connectionString/)
  })

  it('retries the bootstrap after a transient database failure', async () => {
    const pool = new FakePool()
    pool.schemaError = new Error('database is starting up')
    const store = new PostgresSessionStore({
      connectionString: 'postgres://forgelite:not-a-real-secret@db.example.test:5432/forgelite',
      pool,
      sweepIntervalMs: 0,
      now: () => NOW,
    })

    await expect(store.checkHealth()).resolves.toBe('unavailable')
    expect(pool.callsMatching(CREATE_TABLE)).toHaveLength(1)

    pool.schemaError = null
    await expect(store.checkHealth()).resolves.toBe('ok')
    expect(pool.callsMatching(CREATE_TABLE)).toHaveLength(2)
    await store.dispose()
  })
})

describe('PostgresSessionStore.create', () => {
  it('stores only the hashed id with fully parameterized values', async () => {
    const { pool, store } = makeStore()
    const record = makeRecord()
    await store.create(SESSION_ID, record)

    const inserts = pool.callsMatching(INSERT)
    expect(inserts).toHaveLength(1)
    const statement = inserts[0]!
    expect(statement.sql).toContain('$1')
    expect(statement.sql).toContain('$2::jsonb')
    expect(statement.sql).toContain('$3')
    expect(statement.sql).toContain('on conflict (id_hash) do update')
    expect(statement.params).toHaveLength(3)

    // Primary key is the SHA-256 hash, never the raw session id.
    expect(statement.params[0]).toBe(hashSessionId(SESSION_ID))
    expect(statement.params[0]).not.toBe(SESSION_ID)
    expect(statement.sql).not.toContain(SESSION_ID)

    // The JSONB payload is the record only; it cannot leak the session id.
    expect(statement.params[1]).toBe(JSON.stringify(record))
    expect(JSON.stringify(statement.params[1])).not.toContain(SESSION_ID)

    // expires_at is bound as a timestamp for the sweeper.
    const expiresAt = statement.params[2]
    expect(expiresAt).toBeInstanceOf(Date)
    expect((expiresAt as Date).getTime()).toBe(record.expiresAt)
    await store.dispose()
  })

  it('never sends the raw session id to the database in any operation', async () => {
    const { pool, store } = makeStore()
    const record = makeRecord()
    await store.create(SESSION_ID, record)
    pool.rows = [{ record: JSON.stringify(record) }]
    await expect(store.find(SESSION_ID)).resolves.toEqual(record)
    await store.touch(SESSION_ID, NOW)
    await store.destroy(SESSION_ID)

    expect(pool.calls.length).toBeGreaterThanOrEqual(5)
    const serialized = JSON.stringify(pool.calls)
    expect(serialized).not.toContain(SESSION_ID)
    for (const call of pool.calls) expect(call.sql).not.toContain(SESSION_ID)
    await store.dispose()
  })
})

describe('PostgresSessionStore.find', () => {
  it('returns a parsed SessionRecord for a valid row', async () => {
    const { pool, store } = makeStore()
    const record = makeRecord()

    // `pg` normally returns JSONB as an already-parsed object.
    pool.rows = [{ record }]
    await expect(store.find(SESSION_ID)).resolves.toEqual(record)

    // A text/custom-parsed column may surface the document as a JSON string.
    pool.rows = [{ record: JSON.stringify(record) }]
    await expect(store.find(SESSION_ID)).resolves.toEqual(record)

    const selects = pool.callsMatching(SELECT_ROWS)
    expect(selects).toHaveLength(2)
    for (const select of selects) {
      expect(select.params).toEqual([hashSessionId(SESSION_ID)])
      expect(select.sql).not.toContain(SESSION_ID)
    }
    expect(pool.callsMatching(DELETE)).toHaveLength(0)
    await store.dispose()
  })

  it('does not leak unexpected JSONB keys into the session record', async () => {
    const { pool, store } = makeStore()
    const record = makeRecord()
    pool.rows = [{ record: { ...record, injected: 'ignored', isAdmin: false } }]
    const found = await store.find(SESSION_ID)
    expect(found).toEqual(record)
    expect(found).not.toHaveProperty('injected')
    await store.dispose()
  })

  it('returns null without deleting when no row matches', async () => {
    const { pool, store } = makeStore()
    pool.rows = []
    await expect(store.find(SESSION_ID)).resolves.toBeNull()
    expect(pool.callsMatching(DELETE)).toHaveLength(0)
    await store.dispose()
  })

  it('rejects expired records and deletes them', async () => {
    const { pool, store } = makeStore()
    pool.rows = [{ record: makeRecord({ expiresAt: NOW, lastSeenAt: NOW - 1 }) }]

    await expect(store.find(SESSION_ID)).resolves.toBeNull()
    const deletes = pool.callsMatching(DELETE)
    expect(deletes).toHaveLength(1)
    expect(deletes[0]!.sql).toContain('where id_hash = $1')
    expect(deletes[0]!.params).toEqual([hashSessionId(SESSION_ID)])
    await store.dispose()
  })

  it('handles malformed JSONB gracefully', async () => {
    const { pool, store } = makeStore()

    // Truncated/invalid JSON: not parseable.
    pool.rows = [{ record: '{"login":' }]
    await expect(store.find(SESSION_ID)).resolves.toBeNull()

    // Valid JSON that is not a SessionRecord.
    pool.rows = [{ record: { login: 42, csrfTokenHash: 'x' } }]
    await expect(store.find(SESSION_ID)).resolves.toBeNull()

    // JSON scalar instead of an object.
    pool.rows = [{ record: 'null' }]
    await expect(store.find(SESSION_ID)).resolves.toBeNull()

    const deletes = pool.callsMatching(DELETE)
    expect(deletes).toHaveLength(3)
    for (const entry of deletes) {
      expect(entry.params).toEqual([hashSessionId(SESSION_ID)])
    }
    await store.dispose()
  })
})

describe('PostgresSessionStore.touch and destroy', () => {
  it('updates lastSeenAt inside the stored record with bound parameters', async () => {
    const { pool, store } = makeStore()
    const touchedAt = NOW + 12_345
    await expect(store.touch(SESSION_ID, touchedAt)).resolves.toBeUndefined()

    const updates = pool.callsMatching(UPDATE)
    expect(updates).toHaveLength(1)
    const statement = updates[0]!
    expect(statement.sql).toContain('jsonb_set(record, \'{lastSeenAt}\'')
    expect(statement.sql).toContain('to_jsonb($2::bigint)')
    expect(statement.sql).toContain('where id_hash = $1')
    expect(statement.sql).not.toContain(SESSION_ID)
    expect(statement.params).toEqual([hashSessionId(SESSION_ID), touchedAt])
    await store.dispose()
  })

  it('touches a missing session without throwing (no row updated)', async () => {
    const { pool, store } = makeStore()
    await expect(store.touch(generateSessionId(), NOW)).resolves.toBeUndefined()
    expect(pool.callsMatching(UPDATE)).toHaveLength(1)
    await store.dispose()
  })

  it('deletes by hashed id only', async () => {
    const { pool, store } = makeStore()
    await store.destroy(SESSION_ID)

    const deletes = pool.callsMatching(DELETE)
    expect(deletes).toHaveLength(1)
    expect(deletes[0]!.sql).toBe(`delete from "${DEFAULT_SESSION_TABLE}" where id_hash = $1`)
    expect(deletes[0]!.params).toEqual([hashSessionId(SESSION_ID)])
    expect(JSON.stringify(deletes[0]!.params)).not.toContain(SESSION_ID)
    await store.dispose()
  })
})

describe('PostgresSessionStore.checkHealth', () => {
  it('reports ok after a parameterless SELECT 1 ping', async () => {
    const { pool, store } = makeStore()
    await expect(store.checkHealth()).resolves.toBe('ok')

    const pings = pool.callsMatching(SELECT_ONE)
    expect(pings).toHaveLength(1)
    expect(pings[0]!.sql).toBe('select 1')
    expect(pings[0]!.params).toEqual([])
    await store.dispose()
  })

  it('reports unavailable instead of throwing when the ping fails', async () => {
    const { pool, store } = makeStore()
    await store.initialize()
    pool.queryError = new Error('connection refused')

    await expect(store.checkHealth()).resolves.toBe('unavailable')
    await expect(store.checkHealth()).resolves.toBe('unavailable')
    await store.dispose()
  })

  it('times out a hung ping with the short health timeout', async () => {
    vi.useFakeTimers()
    const { pool, store } = makeStore()
    await store.initialize()
    pool.hangPing = true

    const health = store.checkHealth()
    await vi.advanceTimersByTimeAsync(SESSION_HEALTH_TIMEOUT_MS)
    await expect(health).resolves.toBe('unavailable')
    await store.dispose()
  })
})

describe('PostgresSessionStore cleanup and disposal', () => {
  it('sweeps expired rows on the configured interval using the injected clock', async () => {
    vi.useFakeTimers()
    let now = NOW
    const { pool, store } = makeStore({ sweepIntervalMs: 5_000, now: () => now })
    await store.initialize()

    now = NOW + 10_000
    await vi.advanceTimersByTimeAsync(5_000)

    const sweeps = pool.callsMatching(DELETE)
    expect(sweeps.length).toBeGreaterThanOrEqual(1)
    const statement = sweeps[0]!
    expect(statement.sql).toContain('where expires_at <= $1')
    expect(statement.params[0]).toBeInstanceOf(Date)
    expect((statement.params[0] as Date).getTime()).toBe(now)

    // Disposal clears the timer: no further cleanup statements are issued.
    await store.dispose()
    const callsAfterDispose = pool.calls.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(pool.calls.length).toBe(callsAfterDispose)
  })

  it('ends the pool exactly once and is safe to dispose twice', async () => {
    const { pool, store } = makeStore({ sweepIntervalMs: 60_000 })
    await store.initialize()
    await store.dispose()
    expect(pool.endCalls).toBe(1)
    await store.dispose()
    expect(pool.endCalls).toBe(1)
  })

  it('never logs the connection string or session ids', async () => {
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ]
    const { pool, store } = makeStore()
    await store.create(SESSION_ID, makeRecord())

    pool.queryError = new Error('connection refused')
    await expect(store.checkHealth()).resolves.toBe('unavailable')
    pool.queryError = null
    pool.rows = [{ record: '{"broken":' }]
    await expect(store.find(SESSION_ID)).resolves.toBeNull()
    await store.dispose()

    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Opt-in integration suite (skipped unless FORGELITE_TEST_POSTGRES_URL is set).
// ---------------------------------------------------------------------------

const POSTGRES_TEST_URL = process.env.FORGELITE_TEST_POSTGRES_URL ?? ''

describe.skipIf(POSTGRES_TEST_URL === '')('PostgresSessionStore (live PostgreSQL)', () => {
  let admin: Pool
  let store: PostgresSessionStore
  let tableName: string

  beforeEach(async () => {
    admin = new Pool({ connectionString: POSTGRES_TEST_URL })
    tableName = `forgelite_session_it_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}`
    store = new PostgresSessionStore({
      connectionString: POSTGRES_TEST_URL,
      tableName,
      sweepIntervalMs: 0,
      now: () => NOW,
    })
    await store.initialize()
  })

  afterEach(async () => {
    await store.dispose()
    await admin.query(`drop table if exists "${tableName}"`)
    await admin.end()
  })

  it('round-trips a session and stores only the hashed id', async () => {
    const sessionId = generateSessionId()
    const record = makeRecord()
    await store.create(sessionId, record)
    await expect(store.find(sessionId)).resolves.toEqual(record)

    const { rows } = await admin.query(
      `select id_hash, record, expires_at from "${tableName}"`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id_hash).toBe(hashSessionId(sessionId))
    expect(rows[0]!.id_hash).not.toBe(sessionId)
    expect(JSON.stringify(rows[0])).not.toContain(sessionId)
    expect(rows[0]!.record).toEqual(record)
    expect(new Date(rows[0]!.expires_at).getTime()).toBe(record.expiresAt)
  })

  it('rejects expired sessions and unreadable rows', async () => {
    const expiredId = generateSessionId()
    await store.create(expiredId, makeRecord({ expiresAt: NOW - 1, lastSeenAt: NOW - 1 }))
    await expect(store.find(expiredId)).resolves.toBeNull()
    const expiredRows = await admin.query(
      `select 1 from "${tableName}" where id_hash = $1`,
      [hashSessionId(expiredId)],
    )
    expect(expiredRows.rowCount).toBe(0)

    const malformedId = generateSessionId()
    await admin.query(
      `insert into "${tableName}" (id_hash, record, expires_at) values ($1, $2::jsonb, now())`,
      [hashSessionId(malformedId), '{"login":42}'],
    )
    await expect(store.find(malformedId)).resolves.toBeNull()
    const malformedRows = await admin.query(
      `select 1 from "${tableName}" where id_hash = $1`,
      [hashSessionId(malformedId)],
    )
    expect(malformedRows.rowCount).toBe(0)
  })

  it('touches lastSeenAt, destroys and reports health', async () => {
    const sessionId = generateSessionId()
    await store.create(sessionId, makeRecord())

    const touchedAt = NOW + 12_345
    await store.touch(sessionId, touchedAt)
    await expect(store.find(sessionId)).resolves.toMatchObject({ lastSeenAt: touchedAt })

    await store.destroy(sessionId)
    await expect(store.find(sessionId)).resolves.toBeNull()
    await expect(store.checkHealth()).resolves.toBe('ok')
  })
})
