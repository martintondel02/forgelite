import { describe, expect, it } from 'vitest'
import type { AgentTask } from '@opengit/shared'
import {
  DEFAULT_AGENT_TASK_LIST_LIMIT,
  DEFAULT_AGENT_TASK_TABLE,
  InMemoryAgentTaskStore,
  MAX_AGENT_TASK_LIST_LIMIT,
  MAX_AGENT_TASKS_PER_LOGIN,
  PostgresAgentTaskStore,
  normalizeAgentTaskLimit,
  type PostgresAgentTaskPool,
} from '../src/auth/agent-task-store.js'

const BASE_TIME = Date.parse('2026-12-15T10:00:00.000Z')

function taskId(n: number): string {
  return `agt_${n.toString(16).padStart(24, '0')}`
}

function isoAt(offsetSeconds: number): string {
  return new Date(BASE_TIME + offsetSeconds * 1_000).toISOString()
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  const updatedAt = overrides.updatedAt ?? isoAt(0)
  return {
    id: taskId(1),
    login: 'alice',
    agent: 'DeepSeek Harness',
    repo: 'acme/proj',
    title: 'Fix the tests',
    branch: 'feat/agents',
    status: 'running',
    prNumber: null,
    summary: null,
    createdAt: isoAt(0),
    updatedAt,
    events: [{ at: updatedAt, message: 'Task started', status: 'running' }],
    ...overrides,
  }
}

interface QueryCall {
  sql: string
  values: readonly unknown[]
}

class FakeAgentTaskPool implements PostgresAgentTaskPool {
  readonly calls: QueryCall[] = []
  rows: Array<Record<string, unknown>> = []
  deleteRows: Array<Record<string, unknown>> = []
  endCalls = 0

  async query(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<{ rows: ReadonlyArray<Record<string, unknown>> }> {
    this.calls.push({ sql, values })
    const trimmed = sql.trim()
    if (/^select /i.test(trimmed)) return { rows: this.rows }
    if (/^delete [\s\S]*returning id/i.test(trimmed)) return { rows: this.deleteRows }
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
  overrides: { tableName?: string } = {},
): { pool: FakeAgentTaskPool; store: PostgresAgentTaskStore } {
  const pool = new FakeAgentTaskPool()
  const store = new PostgresAgentTaskStore({
    connectionString: 'postgres://opengit:secret@db.internal:5432/opengit',
    pool,
    ...overrides,
  })
  return { pool, store }
}

// ── In-memory store ─────────────────────────────────────────────────────────

describe('InMemoryAgentTaskStore', () => {
  it('orders newest first, clamps limits, isolates logins and returns copies', async () => {
    const store = new InMemoryAgentTaskStore()
    await store.save(makeTask({ id: taskId(1), updatedAt: isoAt(1) }))
    await store.save(makeTask({ id: taskId(2), updatedAt: isoAt(3) }))
    await store.save(makeTask({ id: taskId(3), updatedAt: isoAt(2) }))
    await store.save(makeTask({ id: taskId(4), login: 'bob', updatedAt: isoAt(4) }))

    expect((await store.list('alice')).map((task) => task.id)).toEqual([
      taskId(2),
      taskId(3),
      taskId(1),
    ])
    expect((await store.list('alice', 2)).map((task) => task.id)).toEqual([taskId(2), taskId(3)])
    expect((await store.list('alice', 1_000)).map((task) => task.id)).toEqual([
      taskId(2),
      taskId(3),
      taskId(1),
    ])
    expect((await store.list('bob')).map((task) => task.id)).toEqual([taskId(4)])
    expect(await store.list('carol')).toEqual([])

    expect(await store.get('alice', taskId(4))).toBeNull()
    expect(await store.get('bob', taskId(2))).toBeNull()
    const fetched = await store.get('alice', taskId(2))
    expect(fetched).toMatchObject({ id: taskId(2), login: 'alice' })

    // Mutating a returned task must not mutate the stored copy.
    fetched!.title = 'mutated locally'
    fetched!.events.push({ at: isoAt(9), message: 'local only', status: null })
    const refetched = await store.get('alice', taskId(2))
    expect(refetched!.title).toBe('Fix the tests')
    expect(refetched!.events).toHaveLength(1)

    // Save is an upsert: same id, updated fields, no duplicate.
    await store.save(
      makeTask({ id: taskId(3), title: 'Updated title', updatedAt: isoAt(5) }),
    )
    expect((await store.list('alice')).map((task) => task.id)).toEqual([
      taskId(3),
      taskId(2),
      taskId(1),
    ])
    expect((await store.get('alice', taskId(3)))!.title).toBe('Updated title')

    expect(await store.remove('bob', taskId(1))).toBe(false)
    expect(await store.remove('alice', taskId(1))).toBe(true)
    expect(await store.remove('alice', taskId(1))).toBe(false)
    expect((await store.list('alice')).map((task) => task.id)).toEqual([taskId(3), taskId(2)])

    await store.dispose()
    expect(await store.list('alice')).toEqual([])
    expect(await store.list('bob')).toEqual([])
  })

  it('caps tasks per login at 200 and evicts the oldest', async () => {
    const store = new InMemoryAgentTaskStore()
    for (let n = 1; n <= MAX_AGENT_TASKS_PER_LOGIN + 5; n += 1) {
      await store.save(makeTask({ id: taskId(n), updatedAt: isoAt(n) }))
    }
    await store.save(
      makeTask({ id: taskId(1_000), login: 'bob', updatedAt: isoAt(1_000) }),
    )

    const defaultList = await store.list('alice')
    expect(defaultList).toHaveLength(DEFAULT_AGENT_TASK_LIST_LIMIT)
    expect(defaultList[0]!.id).toBe(taskId(205))
    expect(defaultList.at(-1)!.id).toBe(taskId(156))

    const hundred = await store.list('alice', 500)
    expect(hundred).toHaveLength(MAX_AGENT_TASK_LIST_LIMIT)
    expect(hundred[0]!.id).toBe(taskId(205))
    expect(hundred.at(-1)!.id).toBe(taskId(106))

    // ids 1..5 were evicted; the 200 newest (6..205) remain.
    for (let n = 1; n <= 5; n += 1) {
      expect(await store.remove('alice', taskId(n))).toBe(false)
      expect(await store.get('alice', taskId(n))).toBeNull()
    }
    expect(await store.get('alice', taskId(6))).not.toBeNull()
    expect(await store.remove('alice', taskId(6))).toBe(true)
    // Another login keeps its own task and cap.
    expect(await store.get('bob', taskId(1_000))).not.toBeNull()
  })

  it('normalizes list limits to 1..100 with a default of 50', () => {
    expect(normalizeAgentTaskLimit(undefined)).toBe(50)
    expect(normalizeAgentTaskLimit(Number.NaN)).toBe(50)
    expect(normalizeAgentTaskLimit(0)).toBe(1)
    expect(normalizeAgentTaskLimit(-10)).toBe(1)
    expect(normalizeAgentTaskLimit(25)).toBe(25)
    expect(normalizeAgentTaskLimit(1_000)).toBe(100)
  })
})

// ── PostgreSQL store ────────────────────────────────────────────────────────

describe('PostgresAgentTaskStore', () => {
  it('creates the table and login/updated index on initialize', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()

    expect(store.tableName).toBe(DEFAULT_AGENT_TASK_TABLE)
    const createTable = pool.calls.find((call) => /^create table/i.test(call.sql.trim()))
    expect(createTable).toBeDefined()
    expect(createTable!.sql).toContain('create table if not exists "opengit_agent_task"')
    expect(createTable!.sql).toContain('id text primary key')
    expect(createTable!.sql).toContain('login text not null')
    expect(createTable!.sql).toContain('repo text not null')
    expect(createTable!.sql).toContain('updated_at timestamptz not null')
    expect(createTable!.sql).toContain('task jsonb not null')

    const createIndex = pool.calls.find((call) => /^create index/i.test(call.sql.trim()))
    expect(createIndex).toBeDefined()
    expect(createIndex!.sql).toContain('create index if not exists')
    expect(createIndex!.sql).toContain(
      'on "opengit_agent_task" (login, updated_at desc)',
    )
    await store.dispose()
  })

  it('validates custom table names and keeps derived index identifiers within 63 chars', async () => {
    for (const bad of ['bad-name', 'has space', '1leading', 'a'.repeat(64), 'x;drop table']) {
      expect(
        () => new PostgresAgentTaskStore({
          connectionString: 'postgres://localhost/opengit',
          pool: new FakeAgentTaskPool(),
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
    expect(store.indexName).not.toBe(`${longTable}_login_updated_at_idx`)
    const createIndex = pool.calls.find((call) => /^create index/i.test(call.sql.trim()))
    expect(createIndex!.sql).toContain(`"${store.indexName}"`)
    expect(createIndex!.sql).toContain(`"${longTable}"`)
    await store.dispose()
  })

  it('lists with login scoping, bounded limit and defensive JSON parsing', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    const first = makeTask({ id: taskId(1), updatedAt: isoAt(2) })
    const second = makeTask({ id: taskId(2), updatedAt: isoAt(1) })
    pool.rows = [
      { task: first },
      { task: JSON.stringify(second) },
      { task: 'not-json' },
      { task: null },
      { task: { ...makeTask({ id: taskId(3) }), title: '' } },
      { task: makeTask({ id: taskId(4), login: 'bob' }) },
      { task: { ...makeTask({ id: taskId(5) }), events: 'nope' } },
    ]

    const tasks = await store.list('alice', 500)
    expect(tasks.map((task) => task.id)).toEqual([taskId(1), taskId(2)])
    expect(tasks[0]).toMatchObject({
      id: taskId(1),
      login: 'alice',
      agent: 'DeepSeek Harness',
      repo: 'acme/proj',
      title: 'Fix the tests',
      status: 'running',
      branch: 'feat/agents',
    })

    const listCalls = pool.callsMatching(/^select task from/i)
    const listCall = listCalls.at(-1)!
    expect(listCall.values).toEqual(['alice', MAX_AGENT_TASK_LIST_LIMIT])
    expect(listCall.sql).toContain('where login = $1')
    expect(listCall.sql).toContain('order by updated_at desc')
    expect(listCall.sql).toContain('limit $2')

    await store.list('alice')
    expect(pool.callsMatching(/^select task from/i).at(-1)!.values).toEqual([
      'alice',
      DEFAULT_AGENT_TASK_LIST_LIMIT,
    ])
    await store.dispose()
  })

  it('reads one task scoped by login and rejects malformed/wrong-login rows', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    const task = makeTask({ id: taskId(7), updatedAt: isoAt(1) })

    pool.rows = [{ task }]
    expect(await store.get('alice', taskId(7))).toEqual(task)

    pool.rows = [{ task: makeTask({ id: taskId(7), login: 'bob' }) }]
    expect(await store.get('alice', taskId(7))).toBeNull()

    pool.rows = [{ task: 'broken' }]
    expect(await store.get('alice', taskId(7))).toBeNull()

    pool.rows = []
    expect(await store.get('alice', taskId(7))).toBeNull()

    const getCall = pool.callsMatching(/^select task from/i).at(-1)!
    expect(getCall.values).toEqual(['alice', taskId(7)])
    expect(getCall.sql).toContain('where login = $1 and id = $2')
    await store.dispose()
  })

  it('upserts parameterized values, then prunes tasks beyond 200 for that login', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    pool.calls.length = 0
    const task = makeTask({
      id: taskId(9),
      updatedAt: isoAt(9),
      events: [
        { at: isoAt(8), message: 'One', status: 'running' },
        { at: isoAt(9), message: 'Two', status: 'completed' },
      ],
      status: 'completed',
    })

    await store.save(task)

    const insert = pool.callsMatching(/^insert into/i)
    expect(insert).toHaveLength(1)
    expect(insert[0]!.sql).toContain('insert into "opengit_agent_task"')
    expect(insert[0]!.sql).toContain('on conflict (id) do update')
    expect(insert[0]!.sql).toContain('$1')
    expect(insert[0]!.sql).not.toContain('alice')
    expect(insert[0]!.sql).not.toContain(task.id)
    expect(insert[0]!.values).toEqual([
      task.id,
      'alice',
      'acme/proj',
      task.updatedAt,
      JSON.stringify(task),
    ])

    const prune = pool.callsMatching(/^delete from/i)
    expect(prune).toHaveLength(1)
    expect(prune[0]!.sql).toContain('where login = $1 and id in')
    expect(prune[0]!.sql).toContain('offset $2')
    expect(prune[0]!.values).toEqual(['alice', MAX_AGENT_TASKS_PER_LOGIN])
    await store.dispose()
  })

  it('removes login-scoped rows and reports whether a row was deleted', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    pool.calls.length = 0

    pool.deleteRows = [{ id: taskId(4) }]
    expect(await store.remove('alice', taskId(4))).toBe(true)
    const removeCall = pool.callsMatching(/^delete [\s\S]*returning id/i).at(-1)!
    expect(removeCall.values).toEqual(['alice', taskId(4)])
    expect(removeCall.sql).toContain('where login = $1 and id = $2')

    pool.deleteRows = []
    expect(await store.remove('bob', taskId(4))).toBe(false)
    expect(pool.callsMatching(/^delete [\s\S]*returning id/i).at(-1)!.values).toEqual([
      'bob',
      taskId(4),
    ])
  })

  it('closes the pool once on dispose', async () => {
    const { pool, store } = makePostgresStore()
    await store.initialize()
    await store.dispose()
    await store.dispose()
    expect(pool.endCalls).toBe(1)
  })
})
