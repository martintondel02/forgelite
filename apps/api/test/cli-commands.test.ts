import { describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type {
  AgentTask,
  CliCommandListResponse,
  CliCommandRecord,
} from '@opengit/shared'
import { buildApp } from '../src/app.js'
import { InMemoryCliCommandStore } from '../src/auth/cli-command-store.js'
import { InMemorySessionStore } from '../src/auth/sessions.js'
import { isAgentBearerPath, isAgentCsrfExemptPath } from '../src/lib/agent-paths.js'
import {
  buildTestApp,
  createFakeForgejo,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  testConfig,
  type FakeRoute,
} from './helpers.js'

const ALICE_TOKEN = 'alice-cli-pat-0123456789'
const BOB_TOKEN = 'bob-cli-pat-0123456789'

interface AgentHarness {
  routes: FakeRoute[]
  setTokenRevoked: (revoked: boolean) => void
}

function makeAgentRoutes(): AgentHarness {
  let tokenRevoked = false
  const routes: FakeRoute[] = [
    {
      method: 'GET',
      path: (url) => url.pathname === '/api/v1/user',
      respond: (_url, call) => {
        if (!tokenRevoked && call.headers.authorization === `token ${ALICE_TOKEN}`) {
          return jsonResponse({ login: 'alice' })
        }
        if (call.headers.authorization === `token ${BOB_TOKEN}`) {
          return jsonResponse({ login: 'bob' })
        }
        return jsonResponse({ message: 'unauthorized' }, { status: 401 })
      },
    },
    {
      method: 'GET',
      path: (url) => url.pathname.startsWith('/api/v1/repos/'),
      respond: (url) =>
        jsonResponse({
          id: 1,
          full_name: decodeURIComponent(url.pathname.slice('/api/v1/repos/'.length)),
        }),
    },
  ]
  return {
    routes,
    setTokenRevoked: (revoked) => {
      tokenRevoked = revoked
    },
  }
}

async function buildCliTestApp(overrides: Record<string, string | undefined> = {}) {
  const harness = makeAgentRoutes()
  const cliCommands = new InMemoryCliCommandStore()
  const built = await buildTestApp(
    harness.routes,
    {
      RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '1000',
      RATE_LIMIT_API_MAX_PER_MINUTE: '10000',
      RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '10000',
      ...overrides,
    },
    { cliCommandStore: cliCommands },
  )
  return {
    ...built,
    cliCommands,
    setTokenRevoked: harness.setTokenRevoked,
  }
}

function agentHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  }
}

function sessionHeaders(session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}): Record<string, string> {
  return {
    cookie: sessionCookieHeader(session),
    'x-csrf-token': session.csrfToken,
  }
}

async function createCommand(
  app: FastifyInstance,
  token: string,
  body: Record<string, unknown> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/agent/commands',
    headers: agentHeaders(token),
    payload: { command: 'status', ...body },
  })
}

async function listCommands(
  app: FastifyInstance,
  session: { cookieName: string; cookieValue: string },
  query = '',
) {
  return app.inject({
    method: 'GET',
    url: `/api/agents/commands${query}`,
    headers: { cookie: sessionCookieHeader(session) },
  })
}

const DEFAULT_TASK_BODY = {
  agent: 'DeepSeek Harness',
  repo: 'acme/proj',
  title: 'Fix the tests',
}

async function createTask(
  app: FastifyInstance,
  token: string,
  body: Record<string, unknown> = {},
): Promise<AgentTask> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/agent/tasks',
    headers: agentHeaders(token),
    payload: { ...DEFAULT_TASK_BODY, ...body },
  })
  expect(response.statusCode).toBe(201)
  return response.json() as AgentTask
}

function commandId(n: number): string {
  return `cmd_${n.toString(16).padStart(24, '0')}`
}

function seededCommand(n: number, overrides: Partial<CliCommandRecord> = {}): CliCommandRecord {
  const actor = overrides.actor ?? 'human'
  return {
    id: commandId(n),
    login: 'alice',
    actor,
    agent: actor === 'agent' ? 'DeepSeek Harness' : null,
    command: 'status',
    args: [],
    repo: null,
    branch: null,
    taskId: null,
    exitCode: null,
    durationMs: null,
    // Newer n is newer; keep everything within the 30-day retention window.
    createdAt: new Date(Date.now() - (1_000 - n) * 1_000).toISOString(),
    ...overrides,
  }
}

// ── POST /api/agent/commands: authentication ────────────────────────────────

describe('POST /api/agent/commands authentication', () => {
  it('rejects missing, malformed and unknown Bearer credentials', async () => {
    const { app, fake, cliCommands } = await buildCliTestApp()

    const noAuth = await app.inject({
      method: 'POST',
      url: '/api/agent/commands',
      headers: { 'content-type': 'application/json' },
      payload: { command: 'status' },
    })
    expect(noAuth.statusCode).toBe(401)
    expect(noAuth.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    for (const authorization of ['Basic abc', 'Bearer short', 'Bearer', 'token abc']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/agent/commands',
        headers: { authorization, 'content-type': 'application/json' },
        payload: { command: 'status' },
      })
      expect(response.statusCode).toBe(401)
      expect(response.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    }
    // Malformed/short tokens never reach Forgejo.
    expect(fake.calls).toHaveLength(0)

    const badToken = 'not-a-real-token-0123456789'
    const invalid = await createCommand(app, badToken)
    expect(invalid.statusCode).toBe(401)
    expect(invalid.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    expect(invalid.body).not.toContain(badToken)

    const userCalls = fake.calls.filter((call) => call.url.pathname === '/api/v1/user')
    expect(userCalls).toHaveLength(1)
    expect(userCalls[0]!.headers.authorization).toBe(`token ${badToken}`)
    expect(userCalls[0]!.headers.cookie).toBeUndefined()
    expect(await cliCommands.list('alice')).toEqual([])
  })

  it('does not accept a browser session in place of a Bearer token', async () => {
    const { app, config, store, cliCommands, fake } = await buildCliTestApp()
    const session = await createTestSession(config, store)

    const withCsrf = await app.inject({
      method: 'POST',
      url: '/api/agent/commands',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { command: 'status' },
    })
    expect(withCsrf.statusCode).toBe(401)
    expect(withCsrf.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const cookieOnly = await app.inject({
      method: 'POST',
      url: '/api/agent/commands',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { command: 'status' },
    })
    expect(cookieOnly.statusCode).toBe(401)
    expect(cookieOnly.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    expect(fake.calls).toHaveLength(0)
    expect(await cliCommands.list('alice')).toEqual([])

    // The browser-facing list still works with the session and no CSRF header.
    const list = await listCommands(app, session)
    expect(list.statusCode).toBe(200)
    expect((list.json() as CliCommandListResponse).items).toEqual([])
  })

  it('creates a full CliCommandRecord for a valid Bearer token', async () => {
    const { app, fake, cliCommands } = await buildCliTestApp()

    const response = await createCommand(app, ALICE_TOKEN, {
      command: 'task start',
      args: ['…', '--draft'],
      repo: 'acme/proj',
      branch: 'feat/cli',
      exitCode: 0,
      durationMs: 1_234,
    })
    expect(response.statusCode).toBe(201)
    const record = response.json() as CliCommandRecord

    expect(record.id).toMatch(/^cmd_[a-f0-9]{24}$/)
    expect(record).toMatchObject({
      login: 'alice',
      actor: 'human',
      agent: null,
      command: 'task start',
      args: ['…', '--draft'],
      repo: 'acme/proj',
      branch: 'feat/cli',
      taskId: null,
      exitCode: 0,
      durationMs: 1_234,
    })
    expect(Number.isFinite(Date.parse(record.createdAt))).toBe(true)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.body).not.toContain(ALICE_TOKEN)
    expect(await cliCommands.list('alice')).toEqual([record])

    const userCalls = fake.calls.filter((call) => call.url.pathname === '/api/v1/user')
    expect(userCalls).toHaveLength(1)
    expect(userCalls[0]!.headers.authorization).toBe(`token ${ALICE_TOKEN}`)
    expect(userCalls[0]!.headers.cookie).toBeUndefined()
    // Commands do not need a repository permission check.
    expect(fake.calls.some((call) => call.url.pathname.startsWith('/api/v1/repos/'))).toBe(false)
    for (const call of fake.calls) {
      expect(call.headers.cookie).toBeUndefined()
      if (call.url.pathname !== '/api/v1/user') {
        expect(call.headers.authorization).toBeUndefined()
      }
    }
  })

  it('accepts inclusive bounds for command fields and agent attribution', async () => {
    const { app } = await buildCliTestApp()
    const maxArgs = Array.from({ length: 20 }, (_value, index) =>
      index === 0 ? '…' : index === 1 ? 'a'.repeat(200) : 'arg',
    )

    const agent = await createCommand(app, ALICE_TOKEN, {
      command: `A${'b'.repeat(79)}`,
      args: maxArgs,
      agent: 'A'.repeat(60),
      exitCode: -128,
      durationMs: 0,
    })
    expect(agent.statusCode).toBe(201)
    expect(agent.json()).toMatchObject({
      actor: 'agent',
      agent: 'A'.repeat(60),
      exitCode: -128,
      durationMs: 0,
    })
    expect((agent.json() as CliCommandRecord).args).toHaveLength(20)
    expect((agent.json() as CliCommandRecord).args[1]).toHaveLength(200)

    const human = await createCommand(app, ALICE_TOKEN, {
      command: 'status',
      exitCode: 255,
      durationMs: 86_400_000,
    })
    expect(human.statusCode).toBe(201)
    expect(human.json()).toMatchObject({
      actor: 'human',
      agent: null,
      exitCode: 255,
      durationMs: 86_400_000,
    })
  })

  it('derives actor from agent presence and trims the agent name', async () => {
    const { app } = await buildCliTestApp()

    const human = await createCommand(app, ALICE_TOKEN, { command: 'status' })
    expect(human.statusCode).toBe(201)
    expect(human.json()).toMatchObject({ actor: 'human', agent: null, args: [] })

    const agent = await createCommand(app, ALICE_TOKEN, {
      command: 'pr create',
      agent: '  OpenCode  ',
    })
    expect(agent.statusCode).toBe(201)
    expect(agent.json()).toMatchObject({ actor: 'agent', agent: 'OpenCode' })
  })

  it('re-verifies revoked tokens on command mutations even after a cache hit', async () => {
    const { app, setTokenRevoked, cliCommands, fake } = await buildCliTestApp()

    // Default verify (no `fresh`) primes the positive-login cache.
    const who = await app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(who.statusCode).toBe(200)
    expect(fake.calls.filter((call) => call.url.pathname === '/api/v1/user')).toHaveLength(1)

    setTokenRevoked(true)
    const post = await createCommand(app, ALICE_TOKEN)
    expect(post.statusCode).toBe(401)
    expect(post.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    // The mutation ignored the cached login and asked Forgejo again.
    expect(fake.calls.filter((call) => call.url.pathname === '/api/v1/user')).toHaveLength(2)
    expect(await cliCommands.list('alice')).toEqual([])
  })

  it('never echoes or logs the Bearer token', async () => {
    const harness = makeAgentRoutes()
    const fake = createFakeForgejo(harness.routes)
    const logs: string[] = []
    const config = testConfig({
      RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '1000',
      RATE_LIMIT_API_MAX_PER_MINUTE: '10000',
      RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '1000',
    })
    const app = await buildApp({
      config,
      deps: {
        sessionStore: new InMemorySessionStore({ sweepIntervalMs: 0 }),
        forgejoFetch: fake.fetchImpl,
        oidcFetch: fake.fetchImpl,
        cliCommandStore: new InMemoryCliCommandStore(),
      },
      logger: {
        level: 'info',
        stream: {
          write(message: string) {
            logs.push(message)
          },
        },
        redact: {
          paths: ['req.headers.authorization', 'req.headers.cookie', 'headers.authorization'],
          censor: '[redacted]',
        },
      },
    })

    const ok = await createCommand(app, ALICE_TOKEN)
    expect(ok.statusCode).toBe(201)
    expect(ok.body).not.toContain(ALICE_TOKEN)

    const badToken = 'not-a-real-token-0123456789'
    const bad = await createCommand(app, badToken)
    expect(bad.statusCode).toBe(401)
    expect(bad.body).not.toContain(badToken)

    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join('\n')).not.toContain(ALICE_TOKEN)
    expect(logs.join('\n')).not.toContain(badToken)
    await app.close()
  })
})

// ── POST /api/agent/commands: validation and task ownership ─────────────────

describe('POST /api/agent/commands validation', () => {
  it('rejects bodies outside the strict schema', async () => {
    const { app, cliCommands } = await buildCliTestApp()
    const invalidBodies: Array<{
      label: string
      body: Record<string, unknown>
      field: string
    }> = [
      { label: 'empty command', body: { command: '' }, field: 'command' },
      { label: 'blank command', body: { command: '   ' }, field: 'command' },
      { label: 'command too long', body: { command: 'a'.repeat(81) }, field: 'command' },
      { label: 'command starts with digit', body: { command: '1status' }, field: 'command' },
      { label: 'command leading space', body: { command: ' status' }, field: 'command' },
      { label: 'command trailing space', body: { command: 'status ' }, field: 'command' },
      { label: 'command unsafe chars', body: { command: 'status;rm -rf' }, field: 'command' },
      { label: 'command control char', body: { command: 'status\u0000' }, field: 'command' },
      { label: 'command wrong type', body: { command: 5 }, field: 'command' },
      {
        label: 'too many args',
        body: { command: 'status', args: Array.from({ length: 21 }, () => 'x') },
        field: 'args',
      },
      { label: 'empty arg', body: { command: 'status', args: [''] }, field: 'args' },
      { label: 'blank arg', body: { command: 'status', args: ['   '] }, field: 'args' },
      {
        label: 'arg too long',
        body: { command: 'status', args: ['a'.repeat(201)] },
        field: 'args',
      },
      { label: 'arg control char', body: { command: 'status', args: ['a\u0000b'] }, field: 'args' },
      { label: 'arg newline', body: { command: 'status', args: ['a\nb'] }, field: 'args' },
      { label: 'arg wrong type', body: { command: 'status', args: [5] }, field: 'args' },
      { label: 'args not array', body: { command: 'status', args: 'x' }, field: 'args' },
      { label: 'agent blank', body: { command: 'status', agent: '   ' }, field: 'agent' },
      {
        label: 'agent too long',
        body: { command: 'status', agent: 'a'.repeat(61) },
        field: 'agent',
      },
      { label: 'repo without owner', body: { command: 'status', repo: 'proj' }, field: 'repo' },
      {
        label: 'repo extra segment',
        body: { command: 'status', repo: 'acme/proj/extra' },
        field: 'repo',
      },
      { label: 'repo traversal', body: { command: 'status', repo: '../secret' }, field: 'repo' },
      {
        label: 'branch with space',
        body: { command: 'status', branch: 'feat agents' },
        field: 'branch',
      },
      { label: 'branch leading dash', body: { command: 'status', branch: '-bad' }, field: 'branch' },
      { label: 'branch double dot', body: { command: 'status', branch: 'a..b' }, field: 'branch' },
      {
        label: 'branch too long',
        body: { command: 'status', branch: 'b'.repeat(201) },
        field: 'branch',
      },
      {
        label: 'taskId malformed',
        body: { command: 'status', taskId: 'agt_nothex' },
        field: 'taskId',
      },
      {
        label: 'taskId uppercase hex',
        body: { command: 'status', taskId: `agt_${'A'.repeat(24)}` },
        field: 'taskId',
      },
      {
        label: 'exitCode below min',
        body: { command: 'status', exitCode: -129 },
        field: 'exitCode',
      },
      { label: 'exitCode above max', body: { command: 'status', exitCode: 256 }, field: 'exitCode' },
      {
        label: 'exitCode fractional',
        body: { command: 'status', exitCode: 1.5 },
        field: 'exitCode',
      },
      {
        label: 'exitCode string',
        body: { command: 'status', exitCode: '0' },
        field: 'exitCode',
      },
      {
        label: 'duration below min',
        body: { command: 'status', durationMs: -1 },
        field: 'durationMs',
      },
      {
        label: 'duration above max',
        body: { command: 'status', durationMs: 86_400_001 },
        field: 'durationMs',
      },
      {
        label: 'duration fractional',
        body: { command: 'status', durationMs: 1.5 },
        field: 'durationMs',
      },
      { label: 'unknown field', body: { command: 'status', extra: true }, field: 'body' },
    ]

    for (const { label, body, field } of invalidBodies) {
      const response = await createCommand(app, ALICE_TOKEN, body)
      expect(response.statusCode, label).toBe(400)
      const payload = response.json() as {
        error: { code: string; fieldErrors?: Record<string, string> }
      }
      expect(payload.error.code, label).toBe('validation_failed')
      const keys = Object.keys(payload.error.fieldErrors ?? {})
      expect(
        keys.some((key) => key === field || key.startsWith(`${field}.`)),
        `${label}: ${keys.join(', ')}`,
      ).toBe(true)
      expect(response.body).not.toContain(ALICE_TOKEN)
    }
    expect(await cliCommands.list('alice')).toEqual([])
  })

  it('requires taskId to belong to the verified login', async () => {
    const { app, fake, cliCommands } = await buildCliTestApp()
    const aliceTask = await createTask(app, ALICE_TOKEN, { title: 'Alice task' })
    const bobTask = await createTask(app, BOB_TOKEN, { title: 'Bob task' })

    const own = await createCommand(app, ALICE_TOKEN, {
      command: 'task start',
      taskId: aliceTask.id,
    })
    expect(own.statusCode).toBe(201)
    expect(own.json()).toMatchObject({ login: 'alice', taskId: aliceTask.id })

    const foreign = await createCommand(app, BOB_TOKEN, {
      command: 'task start',
      taskId: aliceTask.id,
    })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const missing = await createCommand(app, ALICE_TOKEN, {
      command: 'task start',
      taskId: `agt_${'f'.repeat(24)}`,
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const bobOwn = await createCommand(app, BOB_TOKEN, {
      command: 'task show',
      taskId: bobTask.id,
    })
    expect(bobOwn.statusCode).toBe(201)
    expect(bobOwn.json()).toMatchObject({ login: 'bob', taskId: bobTask.id })

    expect((await cliCommands.list('alice')).map((record) => record.id)).toEqual([
      (own.json() as CliCommandRecord).id,
    ])
    expect((await cliCommands.list('bob')).map((record) => record.id)).toEqual([
      (bobOwn.json() as CliCommandRecord).id,
    ])

    // Identity-scoped repository calls use X-WEBAUTH-USER, never the inbound
    // Authorization header; only the dedicated /user verification call carries
    // the PAT (and never a cookie).
    const repoCalls = fake.calls.filter((call) =>
      call.url.pathname.startsWith('/api/v1/repos/'),
    )
    expect(repoCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of repoCalls) {
      expect(call.headers['x-webauth-user']).toMatch(/^(alice|bob)$/)
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    for (const call of fake.calls) {
      expect(call.headers.cookie).toBeUndefined()
      if (call.url.pathname !== '/api/v1/user') {
        expect(call.headers.authorization).toBeUndefined()
      }
    }
  })
})

// ── GET /api/agents/commands (session) ──────────────────────────────────────

describe('GET /api/agents/commands', () => {
  it('requires a session and lists only the session login own commands', async () => {
    const { app, config, store, fake } = await buildCliTestApp()
    const anonymous = await app.inject({ method: 'GET', url: '/api/agents/commands' })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: { code: 'unauthenticated' } })

    const aliceSession = await createTestSession(config, store, { login: 'alice' })
    const bobSession = await createTestSession(config, store, {
      login: 'bob',
      forgejoUserId: 7,
    })
    const aliceA = (await createCommand(app, ALICE_TOKEN, { command: 'status' })).json() as CliCommandRecord
    const aliceB = (await createCommand(app, ALICE_TOKEN, { command: 'pr create' })).json() as CliCommandRecord
    const bob = (await createCommand(app, BOB_TOKEN, { command: 'clone' })).json() as CliCommandRecord

    const callsBefore = fake.calls.length
    const aliceList = await listCommands(app, aliceSession)
    expect(aliceList.statusCode).toBe(200)
    const aliceBody = aliceList.json() as CliCommandListResponse & { generatedAt: string }
    expect(new Set(aliceBody.items.map((item) => item.id))).toEqual(
      new Set([aliceA.id, aliceB.id]),
    )
    expect(aliceBody.items.every((item) => item.login === 'alice')).toBe(true)
    expect(Number.isFinite(Date.parse(aliceBody.generatedAt))).toBe(true)
    expect(aliceList.headers['cache-control']).toBe('no-store')

    const bobList = await listCommands(app, bobSession)
    expect(bobList.statusCode).toBe(200)
    expect((bobList.json() as CliCommandListResponse).items.map((item) => item.id)).toEqual([
      bob.id,
    ])
    // The browser list is served from the BFF store; no Forgejo call is made.
    expect(fake.calls).toHaveLength(callsBefore)
  })

  it('filters by taskId and actor and rejects malformed query parameters', async () => {
    const { app, config, store } = await buildCliTestApp()
    const session = await createTestSession(config, store)
    const task = await createTask(app, ALICE_TOKEN, { title: 'CLI task' })
    const humanWithTask = (
      await createCommand(app, ALICE_TOKEN, { command: 'task show', taskId: task.id })
    ).json() as CliCommandRecord
    const agentNoTask = (
      await createCommand(app, ALICE_TOKEN, { command: 'pr create', agent: 'OpenCode' })
    ).json() as CliCommandRecord
    const agentWithTask = (
      await createCommand(app, ALICE_TOKEN, {
        command: 'task start',
        agent: 'DeepSeek Harness',
        taskId: task.id,
      })
    ).json() as CliCommandRecord

    const byTask = await listCommands(app, session, `?taskId=${task.id}`)
    expect(byTask.statusCode).toBe(200)
    expect(new Set((byTask.json() as CliCommandListResponse).items.map((item) => item.id))).toEqual(
      new Set([humanWithTask.id, agentWithTask.id]),
    )

    const byAgent = await listCommands(app, session, '?actor=agent')
    expect(
      new Set((byAgent.json() as CliCommandListResponse).items.map((item) => item.id)),
    ).toEqual(new Set([agentNoTask.id, agentWithTask.id]))
    const byHuman = await listCommands(app, session, '?actor=human')
    expect((byHuman.json() as CliCommandListResponse).items.map((item) => item.id)).toEqual([
      humanWithTask.id,
    ])

    const combined = await listCommands(app, session, `?taskId=${task.id}&actor=agent`)
    expect((combined.json() as CliCommandListResponse).items.map((item) => item.id)).toEqual([
      agentWithTask.id,
    ])

    const invalidTask = await listCommands(app, session, '?taskId=bad')
    expect(invalidTask.statusCode).toBe(400)
    expect(invalidTask.json()).toMatchObject({
      error: { code: 'validation_failed', fieldErrors: { taskId: expect.any(String) } },
    })
    const emptyTask = await listCommands(app, session, '?taskId=')
    expect(emptyTask.statusCode).toBe(400)
    expect(emptyTask.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const invalidActor = await listCommands(app, session, '?actor=robot')
    expect(invalidActor.statusCode).toBe(400)
    expect(invalidActor.json()).toMatchObject({
      error: { code: 'validation_failed', fieldErrors: { actor: expect.any(String) } },
    })
    const emptyActor = await listCommands(app, session, '?actor=')
    expect(emptyActor.statusCode).toBe(400)
    const upperActor = await listCommands(app, session, '?actor=AGENT')
    expect(upperActor.statusCode).toBe(400)
  })

  it('clamps limit to 1..200 with a default of 100 and sets no-store', async () => {
    const { app, config, store, cliCommands } = await buildCliTestApp()
    const session = await createTestSession(config, store)
    for (let n = 1; n <= 205; n += 1) {
      await cliCommands.save(seededCommand(n))
    }

    const defaults = await listCommands(app, session)
    expect(defaults.statusCode).toBe(200)
    expect(defaults.headers['cache-control']).toBe('no-store')
    const defaultItems = (defaults.json() as CliCommandListResponse).items
    expect(defaultItems).toHaveLength(100)
    expect(defaultItems[0]!.id).toBe(commandId(205))
    expect(defaultItems.at(-1)!.id).toBe(commandId(106))

    const high = await listCommands(app, session, '?limit=999')
    const highItems = (high.json() as CliCommandListResponse).items
    expect(highItems).toHaveLength(200)
    expect(highItems[0]!.id).toBe(commandId(205))
    expect(highItems.at(-1)!.id).toBe(commandId(6))

    const low = await listCommands(app, session, '?limit=0')
    expect((low.json() as CliCommandListResponse).items).toHaveLength(1)
    expect((low.json() as CliCommandListResponse).items[0]!.id).toBe(commandId(205))

    const invalid = await listCommands(app, session, '?limit=abc')
    expect((invalid.json() as CliCommandListResponse).items).toHaveLength(100)
  })
})

// ── GET /api/agent/whoami ───────────────────────────────────────────────────

describe('GET /api/agent/whoami', () => {
  it('requires a Bearer token and returns the verified login', async () => {
    const { app, config, store, fake } = await buildCliTestApp()
    const anonymous = await app.inject({ method: 'GET', url: '/api/agent/whoami' })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const session = await createTestSession(config, store)
    const sessionOnly = await app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(sessionOnly.statusCode).toBe(401)
    expect(sessionOnly.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: 'Bearer not-a-real-token-0123456789' },
    })
    expect(invalid.statusCode).toBe(401)
    expect(invalid.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const alice = await app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(alice.statusCode).toBe(200)
    expect(alice.json()).toEqual({ login: 'alice' })
    expect(alice.headers['cache-control']).toBe('no-store')
    expect(alice.body).not.toContain(ALICE_TOKEN)

    const bob = await app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: `Bearer ${BOB_TOKEN}` },
    })
    expect(bob.statusCode).toBe(200)
    expect(bob.json()).toEqual({ login: 'bob' })

    for (const call of fake.calls) {
      expect(call.headers.cookie).toBeUndefined()
      if (call.url.pathname !== '/api/v1/user') {
        expect(call.headers.authorization).toBeUndefined()
      }
    }
  })
})

// ── GET /api/agent/tasks/:id ────────────────────────────────────────────────

describe('GET /api/agent/tasks/:id', () => {
  it('returns only the verified login own task and requires a Bearer token', async () => {
    const { app, config, store, fake } = await buildCliTestApp()
    const aliceTask = await createTask(app, ALICE_TOKEN, { title: 'Alice task' })
    const bobTask = await createTask(app, BOB_TOKEN, { title: 'Bob task' })
    const session = await createTestSession(config, store)

    const sessionOnly = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/${aliceTask.id}`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(sessionOnly.statusCode).toBe(401)
    expect(sessionOnly.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const anonymous = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/${aliceTask.id}`,
    })
    expect(anonymous.statusCode).toBe(401)

    const repoCallsBefore = fake.calls.filter((call) =>
      call.url.pathname.startsWith('/api/v1/repos/'),
    ).length
    const own = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/${aliceTask.id}`,
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(own.statusCode).toBe(200)
    expect(own.json()).toEqual(aliceTask)
    expect(own.headers['cache-control']).toBe('no-store')
    expect(own.body).not.toContain(ALICE_TOKEN)
    // Showing a task is a BFF-store read; no repository call is made.
    expect(
      fake.calls.filter((call) => call.url.pathname.startsWith('/api/v1/repos/')),
    ).toHaveLength(repoCallsBefore)

    const bobOwn = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/${bobTask.id}`,
      headers: { authorization: `Bearer ${BOB_TOKEN}` },
    })
    expect(bobOwn.statusCode).toBe(200)
    expect(bobOwn.json()).toEqual(bobTask)

    const foreign = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/${bobTask.id}`,
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const unknown = await app.inject({
      method: 'GET',
      url: `/api/agent/tasks/agt_${'f'.repeat(24)}`,
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const malformed = await app.inject({
      method: 'GET',
      url: '/api/agent/tasks/agt_nothex',
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json()).toMatchObject({ error: { code: 'invalid_task_id' } })
  })
})

// ── Rate limiting and path classification ───────────────────────────────────

describe('CLI usage rate limiting', () => {
  it('caps POST /api/agent/commands with its own configurable per-IP limiter', async () => {
    const { app, cliCommands } = await buildCliTestApp({
      RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '2',
    })

    const first = await createCommand(app, ALICE_TOKEN)
    expect(first.statusCode).toBe(201)
    expect(first.headers['x-ratelimit-limit']).toBe('2')
    expect(first.headers['x-ratelimit-remaining']).toBe('1')

    const second = await createCommand(app, ALICE_TOKEN)
    expect(second.statusCode).toBe(201)
    expect(second.headers['x-ratelimit-remaining']).toBe('0')

    const limited = await createCommand(app, ALICE_TOKEN)
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ error: { code: 'rate_limited' } })
    expect(limited.headers['x-ratelimit-limit']).toBe('2')
    expect(limited.headers['x-ratelimit-remaining']).toBe('0')
    expect(limited.headers['retry-after']).toBeDefined()
    expect(await cliCommands.list('alice')).toHaveLength(2)
  })

  it('does not charge command reports to the normal mutation limiter', async () => {
    const { app } = await buildCliTestApp({
      RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '2',
      RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '100',
    })

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await createCommand(app, ALICE_TOKEN)).statusCode).toBe(201)
    }

    // Other agent mutations still share the normal mutation limiter.
    expect((await createTask(app, ALICE_TOKEN)).login).toBe('alice')
    expect((await createTask(app, ALICE_TOKEN)).login).toBe('alice')
    const limited = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: agentHeaders(ALICE_TOKEN),
      payload: DEFAULT_TASK_BODY,
    })
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ error: { code: 'rate_limited' } })
  })

  it('keys command and whoami agent requests by IP even with a session cookie', async () => {
    const commandApp = await buildCliTestApp({
      RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '2',
    })
    const commandSession = await createTestSession(commandApp.config, commandApp.store)
    const cookieOnly = await commandApp.app.inject({
      method: 'POST',
      url: '/api/agent/commands',
      headers: { ...sessionHeaders(commandSession), 'content-type': 'application/json' },
      payload: { command: 'status' },
    })
    expect(cookieOnly.statusCode).toBe(401)
    expect((await createCommand(commandApp.app, ALICE_TOKEN)).statusCode).toBe(201)
    const commandLimited = await createCommand(commandApp.app, ALICE_TOKEN)
    expect(commandLimited.statusCode).toBe(429)

    const readApp = await buildCliTestApp({ RATE_LIMIT_API_MAX_PER_MINUTE: '2' })
    const readSession = await createTestSession(readApp.config, readApp.store)
    const whoCookie = await readApp.app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { cookie: sessionCookieHeader(readSession) },
    })
    expect(whoCookie.statusCode).toBe(401)
    const whoOk = await readApp.app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(whoOk.statusCode).toBe(200)
    const whoLimited = await readApp.app.inject({
      method: 'GET',
      url: '/api/agent/whoami',
      headers: { authorization: `Bearer ${ALICE_TOKEN}` },
    })
    expect(whoLimited.statusCode).toBe(429)
    expect(whoLimited.json()).toMatchObject({ error: { code: 'rate_limited' } })
  })
})

describe('agent path classification', () => {
  it('exempts only exact agent mutation method + paths from session + CSRF', () => {
    for (const [method, path] of [
      ['POST', '/api/agent/tasks'],
      ['PATCH', '/api/agent/tasks/agt_abc123'],
      ['POST', '/api/agent/commands'],
    ] as const) {
      expect(isAgentCsrfExemptPath(method, path), `${method} ${path}`).toBe(true)
    }
    for (const [method, path] of [
      ['POST', '/api/agent/commands/'],
      ['POST', '/api/agent/commands/extra'],
      ['POST', '/api/agent/commands//'],
      ['POST', '/api/agent/../settings/tokens'],
      ['POST', '/api/agent/tasks/'],
      ['POST', '/api/agent/tasks/a/b'],
      ['POST', '/api/agent/tasks/..'],
      ['POST', '/api/agent/tasks/%2e%2e'],
      ['POST', '/api/agent/tasks/agt_abc/extra'],
      ['POST', '/api/agent/tasks/agt_abc123'],
      ['POST', '/api/agent/whoami'],
      ['POST', '/api/agent/whoami/extra'],
      ['POST', '/api/agents/tasks'],
      ['POST', '/api/agents/commands'],
      ['DELETE', '/api/agent/tasks/agt_abc123'],
      ['PUT', '/api/agent/tasks/agt_abc123'],
      ['PATCH', '/api/agent/tasks'],
      ['PATCH', '/api/agent/commands'],
      ['GET', '/api/agent/tasks/agt_abc123'],
    ] as const) {
      expect(isAgentCsrfExemptPath(method, path), `${method} ${path}`).toBe(false)
    }
  })

  it('treats every bearer agent route as IP-keyed', () => {
    for (const path of [
      '/api/agent/tasks',
      '/api/agent/tasks/agt_abc123',
      '/api/agent/commands',
      '/api/agent/whoami',
    ]) {
      expect(isAgentBearerPath(path), path).toBe(true)
    }
    for (const path of [
      '/api/agent/commands/',
      '/api/agent/commands/extra',
      '/api/agent/whoami/',
      '/api/agent/whoami/extra',
      '/api/agent/tasks/a/b',
      '/api/agent/tasks/agt_abc/extra',
      '/api/agent/../settings/tokens',
      '/api/agents/commands',
    ]) {
      expect(isAgentBearerPath(path), path).toBe(false)
    }
  })

  it('does not let lookalike agent paths bypass session + CSRF checks', async () => {
    const { app, config, store, cliCommands } = await buildCliTestApp()
    const session = await createTestSession(config, store)
    const headers = { cookie: sessionCookieHeader(session), 'content-type': 'application/json' }

    for (const path of [
      '/api/agent/commands/extra',
      '/api/agent/commands/',
      '/api/agent/../settings/tokens',
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: path,
        headers,
        payload: { command: 'status' },
      })
      expect(response.statusCode, path).toBe(403)
      expect(response.json(), path).toMatchObject({ error: { code: 'csrf_invalid' } })
    }

    // Even with a valid Bearer token, a lookalike path is not exempt: the
    // session-based CSRF check still runs.
    const withBearer = await app.inject({
      method: 'POST',
      url: '/api/agent/commands/extra',
      headers: { ...agentHeaders(ALICE_TOKEN), cookie: sessionCookieHeader(session) },
      payload: { command: 'status' },
    })
    expect(withBearer.statusCode).toBe(403)
    expect(withBearer.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    // The exact commands path is exempt from CSRF but still requires Bearer.
    const sessionOnly = await app.inject({
      method: 'POST',
      url: '/api/agent/commands',
      headers,
      payload: { command: 'status' },
    })
    expect(sessionOnly.statusCode).toBe(401)
    expect(sessionOnly.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    expect(await cliCommands.list('alice')).toEqual([])
  })
})
