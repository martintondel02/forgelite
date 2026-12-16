import { describe, expect, it } from 'vitest'
import type { CliActor, CliCommandRecord } from '@opengit/shared'
import {
  CLI_ACTOR_VALUES,
  CLI_COMMAND_RETENTION_DAYS,
  CLI_COMMAND_RETENTION_MS,
  DEFAULT_CLI_COMMAND_LIST_LIMIT,
  DEFAULT_CLI_COMMAND_TABLE,
  InMemoryCliCommandStore,
  MAX_CLI_COMMANDS_PER_LOGIN,
  MAX_CLI_COMMAND_LIST_LIMIT,
  PostgresCliCommandStore,
  normalizeCliCommandLimit,
  type PostgresCliCommandPool,
} from '../src/auth/cli-command-store.js'

const BASE_TIME = Date.parse('2026-12-15T10:00:00.000Z')

function commandId(n: number): string {
  return `cmd_${n.toString(16).padStart(24, '0')}`
}

function taskId(n: number): string {
  return `agt_${n.toString(16).padStart(24, '0')}`
}

function isoAt(offsetSeconds: number): string {
  return new Date(BASE_TIME + offsetSeconds * 1_000).toISOString()
}

function actorRecord(actor: CliActor): Pick<CliCommandRecord, 'actor' | 'agent'> {
  return actor === 'agent'
    ? { actor, agent: 'DeepSeek Harness' }
    : { actor, agent: null }
}

function makeRecord(overrides: Partial<CliCommandRecord> = {}): CliCommandRecord {
  const actor = overrides.actor ?? 'human'
  return {
    id: commandId(1),
    login: 'alice',
    ...actorRecord(actor),
    command: 'status',
    args: [],
    repo: null,
    branch: null,
    taskId: null,
    exitCode: null,
    durationMs: null,
    createdAt: isoAt(0),
    ...overrides,
  }
}

interface QueryCall {
  sql: string
  values: readonly unknown[]
}

class FakeCliCommandPool implements PostgresCliCommandPool {
  readonly calls: QueryCall[] = []
  rows: Array<Record<string, unknown>> = []
  endCalls = 0

  async query(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<{ rows: ReadonlyArray<Record<string, unknown>> }> {
    this.calls.push({ sql, values })
    const trimmed = sql.trim()
    if (/^select /i.test(trimmed)) return { rows: this.rows }
    return { rows: [] }
  }

  async end(): Promise<void> {
    this.endCalls += 1
  }

  callsMatching(pattern: RegExp): QueryCall[] {
    return this.calls.filter((call) => pattern.test(call.sql.trim()))
  }
}

function makePostgresStore(
  overrides: { tableName?: string; now?: () => number } = {},
): { pool: FakeCliCommandPool; store: PostgresCliCommandStore } {
  const pool = new FakeCliCommandPool()
  const store = new PostgresCliCommandStore({
    connectionString: 'postgres://opengit:secret@db.internal:5432/opengit',
    pool,
    now: overrides.now ?? (() => BASE_TIME),
    ...(overrides.tableName === undefined ? {} : { tableName: overrides.tableName }),
  })
  return { pool, store }
}

// ── In-memory store ─────────────────────────────────────────────────────────

describe('InMemoryCliCommandStore', () => {
  it('orders newest first (id tie-break), clamps limits, filters and isolates logins', async () => {
    const store = new InMemoryCliCommandStore({ now: () => BASE_TIME })
    const human = makeRecord({ id: commandId(1), createdAt: isoAt(1) })
    const agentA = makeRecord({
      id: commandId(2),
      ...actorRecord('agent'),
      taskId: taskId(1),
      createdAt: isoAt(3),
    })
    const agentB = makeRecord({
      id: commandId(3),
      ...actorRecord('agent'),
      taskId: taskId(2),
      createdAt: isoAt(3),
      args: ['…'],
    })
    const bob = makeRecord({ id: commandId(4), login: 'bob', createdAt: isoAt(4) })
    for (const record of [human, agentA, agentB, bob]) await store.save(record)

    expect((await store.list('alice')).map((record) => record.id)).toEqual([
      commandId(3),
      commandId(2),
      commandId(1),
    ])
    expect((await store.list('alice', { limit: 2 })).map((record) => record.id)).toEqual([
      commandId(3),
      commandId(2),
    ])
    expect((await store.list('alice', { limit: 0 })).map((record) => record.id)).toEqual([
      commandId(3),
    ])
    expect((await store.list('alice', { limit: 1_000 })).map((record) => record.id)).toEqual([
      commandId(3),
      commandId(2),
      commandId(1),
    ])
    expect((await store.list('bob')).map((record) => record.id)).toEqual([commandId(4)])
    expect(await store.list('carol')).toEqual([])

    expect((await store.list('alice', { taskId: taskId(1) })).map((record) => record.id)).toEqual([
      commandId(2),
    ])
    expect(await store.list('alice', { taskId: taskId(99) })).toEqual([])
    expect((await store.list('alice', { actor: 'agent' })).map((record) => record.id)).toEqual([
      commandId(3),
      commandId(2),
    ])
    expect((await store.list('alice', { actor: 'human' })).map((record) => record.id)).toEqual([
      commandId(1),
    ])
    expect(
      (await store.list('alice', { taskId: taskId(2), actor: 'agent' })).map(
        (record) => record.id,
      ),
    ).toEqual([commandId(3)])
    expect(await store.list('alice', { taskId: taskId(2), actor: 'human' })).toEqual([])

    // Mutating a returned record must not mutate the stored copy.
    const fetched = (await store.list('alice', { taskId: taskId(2) }))[0]!
    fetched.command = 'mutated'
    fetched.args.push('local only')
    const refetched = (await store.list('alice', { taskId: taskId(2) }))[0]!
    expect(refetched.command).toBe('status')
    expect(refetched.args).toEqual(['…'])

    await store.dispose()
    expect(await store.list('alice')).toEqual([])
    expect(await store.list('bob')).toEqual([])
  })

  it('caps commands per login at 1000 and evicts the oldest', async () => {
    const store = new InMemoryCliCommandStore({ now: () => BASE_TIME })
    for (let n = 1; n <= MAX_CLI_COMMANDS_PER_LOGIN + 5; n += 1) {
      await store.save(
        makeRecord({
          id: commandId(n),
          taskId: taskId(n),
          createdAt: isoAt(n),
        }),
      )
    }
    await store.save(
      makeRecord({
        id: commandId(5_000),
        login: 'bob',
        taskId: taskId(5_000),
        createdAt: isoAt(5_000),
      }),
    )

    const newest = await store.list('alice', { limit: MAX_CLI_COMMAND_LIST_LIMIT })
    expect(newest).toHaveLength(MAX_CLI_COMMAND_LIST_LIMIT)
    expect(newest[0]!.id).toBe(commandId(MAX_CLI_COMMANDS_PER_LOGIN + 5))

    // ids 1..5 were evicted; the 1000 newest (6..1005) remain.
    for (let n = 1; n <= 5; n += 1) {
      expect(await store.list('alice', { taskId: taskId(n) }), `evicted ${n}`).toEqual([])
    }
    expect(await store.list('alice', { taskId: taskId(6) })).toHaveLength(1)
    expect(await store.list('bob', { taskId: taskId(5_000) })).toHaveLength(1)
  })

  it('removes commands older than 30 days on save while keeping recent ones', async () => {
    let now = BASE_TIME
    const store = new InMemoryCliCommandStore({ now: () => now })
    const expiredAt29 = makeRecord({
      id: commandId(1),
      taskId: taskId(1),
      createdAt: isoAt(-29 * 86_400),
    })
    const current = makeRecord({
      id: commandId(2),
      taskId: taskId(2),
      createdAt: isoAt(0),
    })
    await store.save(expiredAt29)
    await store.save(current)
    expect(await store.list('alice', { taskId: taskId(1) })).toHaveLength(1)

    now = BASE_TIME + 2 * 86_400 * 1_000
    await store.save(
      makeRecord({ id: commandId(3), taskId: taskId(3), createdAt: isoAt(2 * 86_400) }),
    )
    expect(CLI_COMMAND_RETENTION_DAYS).toBe(30)
    expect(await store.list('alice', { taskId: taskId(1) })).toEqual([])
    expect(await store.list('alice', { taskId: taskId(2) })).toHaveLength(1)
    expect(await store.list('alice', { taskId: taskId(3) })).toHaveLength(1)

    // A record saved already older than the retention window is pruned at once.
    await store.save(
      makeRecord({
        id: commandId(4),
        taskId: taskId(4),
        createdAt: new Date(now - CLI_COMMAND_RETENTION_MS - 1).toISOString(),
      }),
    )
    expect(await store.list('alice', { taskId: taskId(4) })).toEqual([])
  })

  it('normalizes list limits to 1..200 with a default of 100', () => {
    expect(normalizeCliCommandLimit(undefined)).toBe(100)
    expect(normalizeCliCommandLimit(Number.NaN)).toBe(100)
    expect(normalizeCliCommandLimit(0)).toBe(1)
    expect(normalizeCliCommandLimit(-10)).toBe(1)
    expect(normalizeCliCommandLimit(25)).toBe(25)
    expect(normalizeCliCommandLimit(1_000)).toBe(200)
    expect(DEFAULT_CLI_COMMAND_LIST_LIMIT).toBe(100)
    expect(MAX_CLI_COMMAND_LIST_LIMIT).toBe(200)
  })

  it('keeps the local actor mirror in sync with @opengit/shared', () => {
    expect([...CLI_ACTOR_VALUES]).toEqual(['agent', 'human'])
  })
})

// ── PostgreSQL store ────────────────────────────────────────────────────────

describe('PostgresCliCommandStore', () => {
  it('creates the command table and login/created index on initialize', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()

    expect(store.tableName).toBe(DEFAULT_CLI_COMMAND_TABLE)
    expect(store.tableName).toBe('opengit_cli_command')
    const createTable = pool.calls.find((call) => /^create table/i.test(call.sql.trim()))
    expect(createTable).toBeDefined()
    expect(createTable!.sql).toContain('create table if not exists "opengit_cli_command"')
    expect(createTable!.sql).toContain('id text primary key')
    expect(createTable!.sql).toContain('login text not null')
    expect(createTable!.sql).toContain('actor text not null')
    expect(createTable!.sql).toContain('agent text')
    expect(createTable!.sql).toContain('command text not null')
    expect(createTable!.sql).toContain('task_id text')
    expect(createTable!.sql).toContain('repo text')
    expect(createTable!.sql).toContain('branch text')
    expect(createTable!.sql).toContain('created_at timestamptz not null')
    expect(createTable!.sql).toContain('record jsonb not null')

    const createIndex = pool.calls.find((call) => /^create index/i.test(call.sql.trim()))
    expect(createIndex).toBeDefined()
    expect(createIndex!.sql).toContain('create index if not exists')
    expect(createIndex!.sql).toContain(
      'on "opengit_cli_command" (login, created_at desc)',
    )
    await store.dispose()
  })

  it('validates custom table names and keeps derived index identifiers within 63 chars', async () => {
    for (const bad of ['bad-name', 'has space', '1leading', 'a'.repeat(64), 'x;drop table']) {
      expect(
        () =>
          new PostgresCliCommandStore({
            connectionString: 'postgres://localhost/opengit',
            pool: new FakeCliCommandPool(),
            tableName: bad,
          }),
      ).toThrow(/tableName/)
    }

    const longTable = 'a'.repeat(63)
    const { pool, store } = makePostgresStore({ tableName: longTable })
    await store.initialize()
    expect(store.tableName).toBe(longTable)
    expect(store.indexName.length).toBeLessThanOrEqual(63)
    expect(store.indexName).toMatch(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/)
    expect(store.indexName).not.toBe(`${longTable}_login_created_at_idx`)
    const createIndex = pool.calls.find((call) => /^create index/i.test(call.sql.trim()))
    expect(createIndex!.sql).toContain(`"${store.indexName}"`)
    expect(createIndex!.sql).toContain(`"${longTable}"`)
    await store.dispose()
  })

  it('lists with login scoping, filters, bounded limit and defensive JSON parsing', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    const human = makeRecord({ id: commandId(1), createdAt: isoAt(2) })
    const agent = makeRecord({
      id: commandId(2),
      ...actorRecord('agent'),
      taskId: taskId(1),
      createdAt: isoAt(1),
    })
    pool.rows = [
      { record: human },
      { record: JSON.stringify(agent) },
      { record: 'not-json' },
      { record: null },
      { record: { ...makeRecord({ id: commandId(3) }), command: 'bad command!' } },
      { record: makeRecord({ id: commandId(4), login: 'bob' }) },
      // actor/agent mismatch is malformed.
      { record: makeRecord({ id: commandId(5), actor: 'agent', agent: null }) },
      { record: makeRecord({ id: commandId(6), actor: 'human', agent: 'Nope' }) },
      { record: { ...agent, args: 'nope' } },
      { record: { ...agent, agent: '   ' } },
      { record: { ...agent, args: ['  padded  '] } },
      { record: { ...human, command: ' status' } },
      { record: { ...human, exitCode: 1.5 } },
      { record: { ...human, durationMs: -1 } },
    ]

    const records = await store.list('alice', { limit: 500 })
    expect(records.map((record) => record.id)).toEqual([commandId(1), commandId(2)])
    expect(records[0]).toMatchObject({
      id: commandId(1),
      login: 'alice',
      actor: 'human',
      agent: null,
      command: 'status',
    })
    expect(records[1]).toMatchObject({
      id: commandId(2),
      login: 'alice',
      actor: 'agent',
      agent: 'DeepSeek Harness',
      taskId: taskId(1),
    })

    const plainList = pool.callsMatching(/^select record from/i).at(-1)!
    expect(plainList.values).toEqual(['alice', MAX_CLI_COMMAND_LIST_LIMIT])
    expect(plainList.sql).toContain('where login = $1')
    expect(plainList.sql).toContain('order by created_at desc, id desc')
    expect(plainList.sql).toContain('limit $2')

    await store.list('alice')
    expect(pool.callsMatching(/^select record from/i).at(-1)!.values).toEqual([
      'alice',
      DEFAULT_CLI_COMMAND_LIST_LIMIT,
    ])

    // Filtered queries add parameterized predicates and still return only
    // rows that match the filter in the parsed record.
    pool.rows = [
      { record: human },
      { record: agent },
      { record: makeRecord({ id: commandId(7), ...actorRecord('agent'), taskId: taskId(2) }) },
    ]
    const byTask = await store.list('alice', { taskId: taskId(1) })
    expect(byTask.map((record) => record.id)).toEqual([commandId(2)])
    const byTaskCall = pool.callsMatching(/^select record from/i).at(-1)!
    expect(byTaskCall.sql).toContain('task_id = $2')
    expect(byTaskCall.sql).not.toContain('actor =')
    expect(byTaskCall.sql).toContain('limit $3')
    expect(byTaskCall.values).toEqual(['alice', taskId(1), DEFAULT_CLI_COMMAND_LIST_LIMIT])

    const byActor = await store.list('alice', { actor: 'agent' })
    expect(byActor.map((record) => record.id)).toEqual([commandId(2), commandId(7)])
    const byActorCall = pool.callsMatching(/^select record from/i).at(-1)!
    expect(byActorCall.sql).toContain('actor = $2')
    expect(byActorCall.sql).not.toContain('task_id =')
    expect(byActorCall.values).toEqual(['alice', 'agent', DEFAULT_CLI_COMMAND_LIST_LIMIT])

    const combined = await store.list('alice', {
      actor: 'agent',
      taskId: taskId(2),
      limit: 5,
    })
    expect(combined.map((record) => record.id)).toEqual([commandId(7)])
    const combinedCall = pool.callsMatching(/^select record from/i).at(-1)!
    expect(combinedCall.values).toEqual(['alice', taskId(2), 'agent', 5])
    expect(combinedCall.sql).toContain('task_id = $2')
    expect(combinedCall.sql).toContain('actor = $3')
    expect(combinedCall.sql).toContain('limit $4')
    await store.dispose()
  })

  it('upserts parameterized values, then prunes overflow and commands older than 30 days', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    pool.calls.length = 0
    const record = makeRecord({
      id: commandId(9),
      ...actorRecord('agent'),
      command: 'pr create',
      args: ['…', '--draft'],
      repo: 'acme/proj',
      branch: 'feat/cli',
      taskId: taskId(3),
      exitCode: 0,
      durationMs: 1_234,
      createdAt: isoAt(9),
    })

    await store.save(record)

    const insert = pool.callsMatching(/^insert into/i)
    expect(insert).toHaveLength(1)
    expect(insert[0]!.sql).toContain('insert into "opengit_cli_command"')
    expect(insert[0]!.sql).toContain('on conflict (id) do update')
    expect(insert[0]!.sql).toContain('$10::jsonb')
    expect(insert[0]!.sql).not.toContain('alice')
    expect(insert[0]!.sql).not.toContain(record.id)
    expect(insert[0]!.values).toEqual([
      record.id,
      'alice',
      'agent',
      'DeepSeek Harness',
      'pr create',
      taskId(3),
      'acme/proj',
      'feat/cli',
      record.createdAt,
      JSON.stringify(record),
    ])

    const deletes = pool.callsMatching(/^delete from/i)
    expect(deletes).toHaveLength(2)
    const overflow = deletes.find((call) => call.sql.includes('offset $2'))!
    expect(overflow.sql).toContain('where login = $1 and id in')
    expect(overflow.values).toEqual(['alice', MAX_CLI_COMMANDS_PER_LOGIN])

    const expired = deletes.find((call) => call.sql.includes('created_at < $2::timestamptz'))!
    expect(expired.sql).toContain('where login = $1 and created_at < $2::timestamptz')
    expect(expired.values).toEqual([
      'alice',
      new Date(BASE_TIME - CLI_COMMAND_RETENTION_MS).toISOString(),
    ])
    await store.dispose()
  })

  it('closes the pool once on dispose', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    await store.dispose()
    await store.dispose()
    expect(pool.endCalls).toBe(1)
  })
})
