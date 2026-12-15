import { describe, expect, it } from 'vitest'
import { AGENT_TASK_STATUSES } from '@opengit/shared'
import { AGENT_TASK_STATUS_VALUES } from '../src/auth/agent-task-store.js'
import type { AgentTask } from '@opengit/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

const ALICE_TOKEN = 'alice-agent-pat-0123456789'
const BOB_TOKEN = 'bob-agent-pat-0123456789'

interface AgentHarness {
  routes: FakeRoute[]
  setRepoStatus: (status: number) => void
  setTokenRevoked: (revoked: boolean) => void
}

/**
 * Fake Forgejo for agent tests:
 *  - `/api/v1/user` maps Alice's and Bob's PATs to their logins;
 *  - `/api/v1/repos/*` simulates the identity-scoped repository access check.
 */
function makeAgentRoutes(): AgentHarness {
  let repoStatus = 200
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
      respond: (url) => {
        if (repoStatus !== 200) {
          return jsonResponse({ message: 'repo check failed' }, { status: repoStatus })
        }
        return jsonResponse({
          id: 1,
          full_name: decodeURIComponent(url.pathname.slice('/api/v1/repos/'.length)),
        })
      },
    },
  ]
  return {
    routes,
    setRepoStatus: (status) => { repoStatus = status },
    setTokenRevoked: (revoked) => { tokenRevoked = revoked },
  }
}

async function buildAgentTestApp(overrides: Record<string, string | undefined> = {}) {
  const harness = makeAgentRoutes()
  const built = await buildTestApp(harness.routes, {
    RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '1000',
    RATE_LIMIT_API_MAX_PER_MINUTE: '10000',
    ...overrides,
  })
  return {
    ...built,
    setRepoStatus: harness.setRepoStatus,
    setTokenRevoked: harness.setTokenRevoked,
  }
}

type AgentTestApp = Awaited<ReturnType<typeof buildAgentTestApp>>['app']

const DEFAULT_CREATE_BODY = {
  agent: 'DeepSeek Harness',
  repo: 'acme/proj',
  title: 'Fix the tests',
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

async function createTaskRequest(
  app: AgentTestApp,
  token: string,
  body: Record<string, unknown> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/agent/tasks',
    headers: agentHeaders(token),
    payload: { ...DEFAULT_CREATE_BODY, ...body },
  })
}

async function createTaskId(app: AgentTestApp, token: string, body: Record<string, unknown> = {}) {
  const response = await createTaskRequest(app, token, body)
  expect(response.statusCode).toBe(201)
  return (response.json() as AgentTask).id
}

async function patchTaskRequest(
  app: AgentTestApp,
  token: string,
  id: string,
  body: Record<string, unknown>,
) {
  return app.inject({
    method: 'PATCH',
    url: `/api/agent/tasks/${id}`,
    headers: agentHeaders(token),
    payload: body,
  })
}

async function listAgentTasks(app: AgentTestApp, token: string, query = '') {
  return app.inject({
    method: 'GET',
    url: `/api/agent/tasks${query}`,
    headers: { authorization: `Bearer ${token}` },
  })
}

function repoCalls(fake: Awaited<ReturnType<typeof buildAgentTestApp>>['fake']) {
  return fake.calls.filter((call) => call.url.pathname.startsWith('/api/v1/repos/'))
}

// ── Agent authentication ───────────────────────────────────────────────────

describe('agent Bearer authentication', () => {
  it('rejects missing or malformed Bearer credentials without calling Forgejo', async () => {
    const { app, fake } = await buildAgentTestApp()

    const noAuthPost = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: { 'content-type': 'application/json' },
      payload: DEFAULT_CREATE_BODY,
    })
    expect(noAuthPost.statusCode).toBe(401)
    expect(noAuthPost.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const noAuthGet = await app.inject({ method: 'GET', url: '/api/agent/tasks' })
    expect(noAuthGet.statusCode).toBe(401)
    expect(noAuthGet.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const noAuthPatch = await app.inject({
      method: 'PATCH',
      url: `/api/agent/tasks/agt_${'0'.repeat(24)}`,
      headers: { 'content-type': 'application/json' },
      payload: { status: 'completed' },
    })
    expect(noAuthPatch.statusCode).toBe(401)
    expect(noAuthPatch.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    for (const authorization of ['Basic abc', 'Bearer short', 'Bearer', 'token abc']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/agent/tasks',
        headers: { authorization, 'content-type': 'application/json' },
        payload: DEFAULT_CREATE_BODY,
      })
      expect(response.statusCode).toBe(401)
      expect(response.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    }

    // Malformed/short tokens are rejected before any upstream call.
    expect(fake.calls).toHaveLength(0)
  })

  it('does not accept a browser session cookie in place of a Bearer token', async () => {
    const { app, config, store, fake } = await buildAgentTestApp()
    const session = await createTestSession(config, store)

    const post = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: DEFAULT_CREATE_BODY,
    })
    expect(post.statusCode).toBe(401)
    expect(post.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/agent/tasks/agt_${'0'.repeat(24)}`,
      headers: sessionHeaders(session),
      payload: { status: 'completed' },
    })
    expect(patch.statusCode).toBe(401)
    expect(patch.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const get = await app.inject({
      method: 'GET',
      url: '/api/agent/tasks',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(get.statusCode).toBe(401)
    expect(get.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    // No task was created and no token verification was attempted.
    expect(fake.calls).toHaveLength(0)
    const browser = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(browser.statusCode).toBe(200)
    expect((browser.json() as { items: AgentTask[] }).items).toEqual([])
  })

  it('rejects a token Forgejo does not accept and never echoes it', async () => {
    const { app, fake } = await buildAgentTestApp()
    const badToken = 'not-a-real-token-0123456789'

    const response = await createTaskRequest(app, badToken)
    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })
    expect(response.body).not.toContain(badToken)

    const userCall = fake.calls.find((call) => call.url.pathname === '/api/v1/user')
    expect(userCall).toBeDefined()
    expect(userCall!.headers.authorization).toBe(`token ${badToken}`)
    expect(userCall!.headers.cookie).toBeUndefined()
    expect(repoCalls(fake)).toHaveLength(0)
  })

  it('re-verifies revoked tokens for mutations even after a positive cache hit', async () => {
    const { app, setTokenRevoked } = await buildAgentTestApp()
    const created = await createTaskRequest(app, ALICE_TOKEN)
    expect(created.statusCode).toBe(201)
    const task = created.json() as AgentTask

    // The successful POST above primed the positive-login cache.
    setTokenRevoked(true)
    const patch = await patchTaskRequest(app, ALICE_TOKEN, task.id, { status: 'completed' })
    expect(patch.statusCode).toBe(401)
    expect(patch.json()).toMatchObject({ error: { code: 'agent_unauthorized' } })

    const post = await createTaskRequest(app, ALICE_TOKEN)
    expect(post.statusCode).toBe(401)

    // The stored task was not modified by the rejected mutation.
    const list = await listAgentTasks(app, ALICE_TOKEN)
    expect(list.statusCode).toBe(200)
    const items = (list.json() as { items: AgentTask[] }).items
    expect(items).toHaveLength(1)
    expect(items[0]!.status).toBe('running')
    await app.close()
  })

  it('still applies Origin/Sec-Fetch-Site checks to agent mutations', async () => {
    const { app, fake } = await buildAgentTestApp()

    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: {
        ...agentHeaders(ALICE_TOKEN),
        origin: 'https://evil.example.test',
      },
      payload: DEFAULT_CREATE_BODY,
    })
    expect(badOrigin.statusCode).toBe(403)
    expect(badOrigin.json()).toMatchObject({ error: { code: 'origin_not_allowed' } })

    const crossSite = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: {
        ...agentHeaders(ALICE_TOKEN),
        'sec-fetch-site': 'cross-site',
      },
      payload: DEFAULT_CREATE_BODY,
    })
    expect(crossSite.statusCode).toBe(403)
    expect(crossSite.json()).toMatchObject({ error: { code: 'origin_not_allowed' } })
    expect(fake.calls).toHaveLength(0)
  })
})

// ── Create ─────────────────────────────────────────────────────────────────

describe('POST /api/agent/tasks', () => {
  it('creates a task with defaults and verifies the PAT only at /api/v1/user', async () => {
    const { app, fake } = await buildAgentTestApp()
    const response = await createTaskRequest(app, ALICE_TOKEN)
    expect(response.statusCode).toBe(201)
    const task = response.json() as AgentTask

    expect(task.id).toMatch(/^agt_[a-f0-9]{24}$/)
    expect(task).toMatchObject({
      login: 'alice',
      agent: 'DeepSeek Harness',
      repo: 'acme/proj',
      title: 'Fix the tests',
      branch: null,
      status: 'running',
      prNumber: null,
      summary: null,
    })
    expect(task.createdAt).toBe(task.updatedAt)
    expect(Number.isFinite(Date.parse(task.createdAt))).toBe(true)
    expect(task.events).toEqual([
      { at: task.createdAt, message: 'Task started', status: 'running' },
    ])
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.body).not.toContain(ALICE_TOKEN)

    const userCalls = fake.calls.filter((call) => call.url.pathname === '/api/v1/user')
    expect(userCalls).toHaveLength(1)
    const verification = userCalls[0]!
    expect(verification.method).toBe('GET')
    expect(verification.headers.authorization).toBe(`token ${ALICE_TOKEN}`)
    expect(verification.headers.accept).toBe('application/json')
    expect(verification.headers['user-agent']).toMatch(/^OpenGit-BFF\//)
    expect(verification.headers.cookie).toBeUndefined()
    expect(verification.headers['x-webauth-user']).toBeUndefined()

    const repos = repoCalls(fake)
    expect(repos).toHaveLength(1)
    expect(repos[0]!.url.pathname).toBe('/api/v1/repos/acme/proj')
    expect(repos[0]!.headers['x-webauth-user']).toBe('alice')
    expect(repos[0]!.headers.authorization).toBeUndefined()
    expect(repos[0]!.headers.cookie).toBeUndefined()

    // No Forgejo call ever carries browser cookies; only the dedicated PAT
    // verification call carries an Authorization header.
    for (const call of fake.calls) {
      expect(call.headers.cookie).toBeUndefined()
      if (call.url.pathname !== '/api/v1/user') {
        expect(call.headers.authorization).toBeUndefined()
      }
    }
  })

  it('accepts optional fields and trims summary/message', async () => {
    const { app } = await buildAgentTestApp()
    const response = await createTaskRequest(app, ALICE_TOKEN, {
      agent: 'OpenCode',
      title: 'Add the feature',
      branch: 'feat/agents',
      status: 'blocked',
      prNumber: 42,
      summary: '  Waiting on review  ',
      message: 'Started work',
    })
    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      login: 'alice',
      agent: 'OpenCode',
      title: 'Add the feature',
      branch: 'feat/agents',
      status: 'blocked',
      prNumber: 42,
      summary: 'Waiting on review',
      events: [
        {
          message: 'Started work',
          status: 'blocked',
        },
      ],
    })
  })

  it('fails closed when repository access is denied or upstream errors', async () => {
    const { app, config, store, setRepoStatus } = await buildAgentTestApp()
    const session = await createTestSession(config, store)

    setRepoStatus(404)
    let response = await createTaskRequest(app, ALICE_TOKEN)
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({ error: { code: 'repo_not_found' } })

    setRepoStatus(403)
    response = await createTaskRequest(app, ALICE_TOKEN)
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({ error: { code: 'repo_not_found' } })

    setRepoStatus(500)
    response = await createTaskRequest(app, ALICE_TOKEN)
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })

    const list = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(list.statusCode).toBe(200)
    expect((list.json() as { items: AgentTask[] }).items).toEqual([])
  })

  it('rejects bodies outside the strict schema before checking the repository', async () => {
    const { app, fake } = await buildAgentTestApp()
    const invalidBodies: Array<{ label: string; body: Record<string, unknown>; field: string }> = [
      { label: 'agent too long', body: { agent: 'a'.repeat(61) }, field: 'agent' },
      { label: 'agent blank', body: { agent: '   ' }, field: 'agent' },
      { label: 'repo without owner', body: { repo: 'proj' }, field: 'repo' },
      { label: 'repo with extra segment', body: { repo: 'acme/proj/extra' }, field: 'repo' },
      { label: 'repo traversal', body: { repo: '../secret' }, field: 'repo' },
      { label: 'title too long', body: { title: 't'.repeat(161) }, field: 'title' },
      { label: 'title blank', body: { title: '   ' }, field: 'title' },
      { label: 'branch with space', body: { branch: 'feat agents' }, field: 'branch' },
      { label: 'branch leading dash', body: { branch: '-bad' }, field: 'branch' },
      { label: 'branch double dot', body: { branch: 'feat..x' }, field: 'branch' },
      { label: 'branch too long', body: { branch: 'b'.repeat(201) }, field: 'branch' },
      { label: 'unknown status', body: { status: 'paused' }, field: 'status' },
      { label: 'prNumber zero', body: { prNumber: 0 }, field: 'prNumber' },
      { label: 'prNumber fractional', body: { prNumber: 1.5 }, field: 'prNumber' },
      { label: 'prNumber too large', body: { prNumber: 10_000_000 }, field: 'prNumber' },
      { label: 'summary too long', body: { summary: 's'.repeat(2001) }, field: 'summary' },
      { label: 'message too long', body: { message: 'm'.repeat(501) }, field: 'message' },
      { label: 'unknown field', body: { extra: true }, field: 'body' },
    ]

    for (const { label, body, field } of invalidBodies) {
      const response = await createTaskRequest(app, ALICE_TOKEN, body)
      expect(response.statusCode, label).toBe(400)
      const payload = response.json() as {
        error: { code: string; fieldErrors?: Record<string, string> }
      }
      expect(payload.error.code, label).toBe('validation_failed')
      expect(payload.error.fieldErrors?.[field], label).toBeDefined()
      expect(response.body).not.toContain(ALICE_TOKEN)
    }
    expect(repoCalls(fake)).toHaveLength(0)
  })
})

// ── Patch ──────────────────────────────────────────────────────────────────

describe('PATCH /api/agent/tasks/:id', () => {
  it('updates fields, appends events and advances updatedAt', async () => {
    const { app } = await buildAgentTestApp()
    const created = await createTaskRequest(app, ALICE_TOKEN, { message: 'Initial note' })
    expect(created.statusCode).toBe(201)
    const task = created.json() as AgentTask

    const first = await patchTaskRequest(app, ALICE_TOKEN, task.id, {
      status: 'completed',
      branch: 'feat/done',
      prNumber: 17,
      summary: '  All green  ',
      message: 'Finished',
    })
    expect(first.statusCode).toBe(200)
    const updated = first.json() as AgentTask
    expect(updated).toMatchObject({
      id: task.id,
      login: 'alice',
      status: 'completed',
      branch: 'feat/done',
      prNumber: 17,
      summary: 'All green',
      createdAt: task.createdAt,
    })
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(task.updatedAt))
    expect(updated.events).toHaveLength(2)
    expect(updated.events[1]).toMatchObject({
      at: updated.updatedAt,
      message: 'Finished',
      status: 'completed',
    })

    const second = await patchTaskRequest(app, ALICE_TOKEN, task.id, {
      status: 'failed',
      summary: '   ',
      prNumber: null,
    })
    expect(second.statusCode).toBe(200)
    const failed = second.json() as AgentTask
    expect(failed.status).toBe('failed')
    expect(failed.summary).toBeNull()
    expect(failed.prNumber).toBeNull()
    expect(failed.events.at(-1)).toMatchObject({
      at: failed.updatedAt,
      message: 'Status: failed',
      status: 'failed',
    })
    expect(Date.parse(failed.updatedAt)).toBeGreaterThan(Date.parse(updated.updatedAt))

    const third = await patchTaskRequest(app, ALICE_TOKEN, task.id, { message: 'Retrying' })
    expect(third.statusCode).toBe(200)
    const retried = third.json() as AgentTask
    expect(retried.status).toBe('failed')
    expect(retried.events.at(-1)).toMatchObject({
      at: retried.updatedAt,
      message: 'Retrying',
      status: null,
    })
    expect(Date.parse(retried.updatedAt)).toBeGreaterThan(Date.parse(failed.updatedAt))
    expect(retried.events).toHaveLength(4)

    const listed = await listAgentTasks(app, ALICE_TOKEN)
    expect(listed.statusCode).toBe(200)
    expect((listed.json() as { items: AgentTask[] }).items[0]).toEqual(retried)
  })

  it('rejects empty/invalid bodies and malformed ids', async () => {
    const { app } = await buildAgentTestApp()
    const id = await createTaskId(app, ALICE_TOKEN)

    const invalidBodies: Array<{ label: string; body: Record<string, unknown>; field?: string }> = [
      { label: 'empty body', body: {}, field: 'body' },
      { label: 'unknown field', body: { extra: true }, field: 'body' },
      { label: 'unknown status', body: { status: 'paused' }, field: 'status' },
      { label: 'prNumber string', body: { prNumber: '5' }, field: 'prNumber' },
      { label: 'prNumber zero', body: { prNumber: 0 }, field: 'prNumber' },
      { label: 'branch leading dash', body: { branch: '-bad' }, field: 'branch' },
      { label: 'branch double dot', body: { branch: 'a..b' }, field: 'branch' },
      { label: 'summary too long', body: { summary: 's'.repeat(2001) }, field: 'summary' },
      { label: 'message too long', body: { message: 'm'.repeat(501) }, field: 'message' },
    ]
    for (const { label, body, field } of invalidBodies) {
      const response = await patchTaskRequest(app, ALICE_TOKEN, id, body)
      expect(response.statusCode, label).toBe(400)
      const payload = response.json() as {
        error: { code: string; fieldErrors?: Record<string, string> }
      }
      expect(payload.error.code, label).toBe('validation_failed')
      if (field) expect(payload.error.fieldErrors?.[field], label).toBeDefined()
    }

    const badId = await patchTaskRequest(app, ALICE_TOKEN, 'agt_nothex', { status: 'completed' })
    expect(badId.statusCode).toBe(400)
    expect(badId.json()).toMatchObject({ error: { code: 'invalid_task_id' } })

    const listed = await listAgentTasks(app, ALICE_TOKEN)
    const unchanged = (listed.json() as { items: AgentTask[] }).items[0]!
    expect(unchanged.status).toBe('running')
    expect(unchanged.events).toHaveLength(1)
  })

  it('returns 404 task_not_found for another login or an unknown task', async () => {
    const { app, fake } = await buildAgentTestApp()
    const id = await createTaskId(app, ALICE_TOKEN)

    const foreign = await patchTaskRequest(app, BOB_TOKEN, id, { status: 'completed' })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json()).toMatchObject({ error: { code: 'task_not_found' } })
    // Bob's request verified his login but never hit the repo check.
    expect(repoCalls(fake)).toHaveLength(1)

    const unknownId = `agt_${'f'.repeat(24)}`
    const unknown = await patchTaskRequest(app, ALICE_TOKEN, unknownId, { status: 'completed' })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: { code: 'task_not_found' } })
    expect(repoCalls(fake)).toHaveLength(1)

    const listed = await listAgentTasks(app, ALICE_TOKEN)
    const task = (listed.json() as { items: AgentTask[] }).items[0]!
    expect(task.status).toBe('running')
    expect(task.events).toHaveLength(1)
  })

  it('fails closed when repository access is revoked before a PATCH', async () => {
    const { app, setRepoStatus } = await buildAgentTestApp()
    const id = await createTaskId(app, ALICE_TOKEN)

    setRepoStatus(403)
    const response = await patchTaskRequest(app, ALICE_TOKEN, id, { status: 'completed' })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({ error: { code: 'repo_not_found' } })

    const listed = await listAgentTasks(app, ALICE_TOKEN)
    const task = (listed.json() as { items: AgentTask[] }).items[0]!
    expect(task.status).toBe('running')
    expect(task.events).toHaveLength(1)
  })

  it('caps the event timeline at the newest 50 events', async () => {
    const { app } = await buildAgentTestApp()
    const id = await createTaskId(app, ALICE_TOKEN)

    for (let step = 1; step <= 50; step += 1) {
      const response = await patchTaskRequest(app, ALICE_TOKEN, id, {
        message: `step-${step}`,
      })
      expect(response.statusCode).toBe(200)
    }

    const listed = await listAgentTasks(app, ALICE_TOKEN)
    const task = (listed.json() as { items: AgentTask[] }).items[0]!
    expect(task.events).toHaveLength(50)
    expect(task.events[0]!.message).toBe('step-1')
    expect(task.events[49]!.message).toBe('step-50')
    expect(task.events.some((event) => event.message === 'Task started')).toBe(false)
  })
})

// ── Agent list and login isolation ─────────────────────────────────────────

describe('GET /api/agent/tasks', () => {
  it('lists only the verified login own tasks newest first and clamps limit', async () => {
    const { app } = await buildAgentTestApp()
    const aliceA = await createTaskId(app, ALICE_TOKEN, { title: 'Alice A' })
    const aliceB = await createTaskId(app, ALICE_TOKEN, { title: 'Alice B' })
    const bobTask = await createTaskId(app, BOB_TOKEN, { title: 'Bob task' })

    // Patch A so its updatedAt becomes the newest of Alice's tasks.
    const patched = await patchTaskRequest(app, ALICE_TOKEN, aliceA, {
      status: 'completed',
      message: 'done',
    })
    expect(patched.statusCode).toBe(200)

    const alice = await listAgentTasks(app, ALICE_TOKEN)
    expect(alice.statusCode).toBe(200)
    const aliceBody = alice.json() as { items: AgentTask[]; generatedAt: string }
    expect(aliceBody.items.map((task) => task.id)).toEqual([aliceA, aliceB])
    expect(Number.isFinite(Date.parse(aliceBody.generatedAt))).toBe(true)
    expect(alice.headers['cache-control']).toBe('no-store')

    const bob = await listAgentTasks(app, BOB_TOKEN)
    expect(bob.statusCode).toBe(200)
    expect((bob.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([bobTask])

    const one = await listAgentTasks(app, ALICE_TOKEN, '?limit=1')
    expect((one.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([aliceA])

    const zero = await listAgentTasks(app, ALICE_TOKEN, '?limit=0')
    expect((zero.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([aliceA])

    const huge = await listAgentTasks(app, ALICE_TOKEN, '?limit=999')
    expect((huge.json() as { items: AgentTask[] }).items).toHaveLength(2)

    const invalid = await listAgentTasks(app, ALICE_TOKEN, '?limit=abc')
    expect((invalid.json() as { items: AgentTask[] }).items).toHaveLength(2)
  })
})

// ── Browser routes ─────────────────────────────────────────────────────────

describe('browser /api/agents/tasks routes', () => {
  it('GET requires a session and returns only own tasks with no-store', async () => {
    const { app, config, store, fake } = await buildAgentTestApp()
    const anonymous = await app.inject({ method: 'GET', url: '/api/agents/tasks' })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: { code: 'unauthenticated' } })

    const aliceSession = await createTestSession(config, store, { login: 'alice' })
    const bobSession = await createTestSession(config, store, {
      login: 'bob',
      forgejoUserId: 7,
    })

    const aliceA = await createTaskId(app, ALICE_TOKEN, { title: 'Alice A' })
    const aliceB = await createTaskId(app, ALICE_TOKEN, { title: 'Alice B' })
    const bobTask = await createTaskId(app, BOB_TOKEN, { title: 'Bob task' })

    const callsBefore = fake.calls.length
    const alice = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(aliceSession) },
    })
    expect(alice.statusCode).toBe(200)
    const aliceBody = alice.json() as { items: AgentTask[]; generatedAt: string }
    expect(new Set(aliceBody.items.map((task) => task.id))).toEqual(new Set([aliceA, aliceB]))
    expect(Number.isFinite(Date.parse(aliceBody.generatedAt))).toBe(true)
    expect(alice.headers['cache-control']).toBe('no-store')

    const bob = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(bobSession) },
    })
    expect(bob.statusCode).toBe(200)
    expect((bob.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([bobTask])

    const clampedLow = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks?limit=0',
      headers: { cookie: sessionCookieHeader(aliceSession) },
    })
    expect((clampedLow.json() as { items: AgentTask[] }).items).toHaveLength(1)
    const clampedHigh = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks?limit=999',
      headers: { cookie: sessionCookieHeader(aliceSession) },
    })
    expect((clampedHigh.json() as { items: AgentTask[] }).items).toHaveLength(2)

    // Browser reads are served from the BFF store; no Forgejo call is made.
    expect(fake.calls).toHaveLength(callsBefore)
  })

  it('DELETE removes only own tasks, returns 404 otherwise and enforces CSRF', async () => {
    const { app, config, store } = await buildAgentTestApp()
    const aliceSession = await createTestSession(config, store, { login: 'alice' })
    const bobSession = await createTestSession(config, store, {
      login: 'bob',
      forgejoUserId: 7,
    })
    const aliceTask = await createTaskId(app, ALICE_TOKEN, { title: 'Alice task' })
    const bobTask = await createTaskId(app, BOB_TOKEN, { title: 'Bob task' })

    const anonymous = await app.inject({
      method: 'DELETE',
      url: `/api/agents/tasks/${aliceTask}`,
    })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: { code: 'unauthenticated' } })

    const noCsrf = await app.inject({
      method: 'DELETE',
      url: `/api/agents/tasks/${aliceTask}`,
      headers: { cookie: sessionCookieHeader(aliceSession) },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    const otherLogin = await app.inject({
      method: 'DELETE',
      url: `/api/agents/tasks/${bobTask}`,
      headers: sessionHeaders(aliceSession),
    })
    expect(otherLogin.statusCode).toBe(404)
    expect(otherLogin.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const invalidId = await app.inject({
      method: 'DELETE',
      url: '/api/agents/tasks/agt_nothex',
      headers: sessionHeaders(aliceSession),
    })
    expect(invalidId.statusCode).toBe(400)
    expect(invalidId.json()).toMatchObject({ error: { code: 'invalid_task_id' } })

    const aliceBefore = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(aliceSession) },
    })
    expect((aliceBefore.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([
      aliceTask,
    ])
    const bobBefore = await listAgentTasks(app, BOB_TOKEN)
    expect((bobBefore.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([
      bobTask,
    ])

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/agents/tasks/${aliceTask}`,
      headers: sessionHeaders(aliceSession),
    })
    expect(removed.statusCode).toBe(204)
    expect(removed.body).toBe('')

    const removedAgain = await app.inject({
      method: 'DELETE',
      url: `/api/agents/tasks/${aliceTask}`,
      headers: sessionHeaders(aliceSession),
    })
    expect(removedAgain.statusCode).toBe(404)
    expect(removedAgain.json()).toMatchObject({ error: { code: 'task_not_found' } })

    const bobAfter = await app.inject({
      method: 'GET',
      url: '/api/agents/tasks',
      headers: { cookie: sessionCookieHeader(bobSession) },
    })
    expect((bobAfter.json() as { items: AgentTask[] }).items.map((task) => task.id)).toEqual([
      bobTask,
    ])
  })
})

// ── Rate limiting ──────────────────────────────────────────────────────────

describe('agent rate limiting', () => {
  it('keys agent requests by IP even when a session cookie is present', async () => {
    const { app, config, store } = await buildAgentTestApp({
      RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '2',
    })
    const session = await createTestSession(config, store)

    const cookieOnly = await app.inject({
      method: 'POST',
      url: '/api/agent/tasks',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: DEFAULT_CREATE_BODY,
    })
    expect(cookieOnly.statusCode).toBe(401)

    const created = await createTaskRequest(app, ALICE_TOKEN)
    expect(created.statusCode).toBe(201)

    const limited = await createTaskRequest(app, ALICE_TOKEN)
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ error: { code: 'rate_limited' } })
  })
})


describe('agent status contract', () => {
  it('keeps the BFF-local status mirror in sync with @opengit/shared', () => {
    expect([...AGENT_TASK_STATUS_VALUES]).toEqual([...AGENT_TASK_STATUSES])
  })
})
