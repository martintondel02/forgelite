import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiClient } from '../src/api.ts'
import { ApiError } from '../src/errors.ts'
import { startFakeBff } from './helpers.ts'

const TOKEN = 'api-test-token-secret'

test('ApiClient uses Bearer auth and the documented routes/bodies', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const normalized = new ApiClient({ baseUrl: bff.url, token: TOKEN })

  assert.deepEqual(await normalized.whoami(), { login: 'alice' })
  const whoami = bff.requests[0]
  assert.equal(whoami?.method, 'GET')
  assert.equal(whoami?.url, '/api/agent/whoami')
  assert.equal(whoami?.headers.authorization, `Bearer ${TOKEN}`)
  assert.equal(whoami?.body, undefined)

  const list = await normalized.listTasks(5)
  assert.equal(list.items.length, 0)
  const listRequest = bff.requests.at(-1)
  assert.equal(listRequest?.url, '/api/agent/tasks?limit=5')
  assert.equal(listRequest?.method, 'GET')

  const created = await normalized.createTask({
    agent: 'Test Agent',
    repo: 'owner/repo',
    title: 'Fix the bug',
    branch: 'feature/fix',
    message: 'Started',
  })
  assert.match(created.id, /^agt_[a-f0-9]{24}$/)
  const createRequest = bff.requests.at(-1)
  assert.equal(createRequest?.method, 'POST')
  assert.equal(createRequest?.url, '/api/agent/tasks')
  assert.equal(createRequest?.headers['content-type'], 'application/json')
  assert.deepEqual(createRequest?.body, {
    agent: 'Test Agent',
    repo: 'owner/repo',
    title: 'Fix the bug',
    branch: 'feature/fix',
    message: 'Started',
  })

  const fetched = await normalized.getTask(created.id)
  assert.equal(fetched.id, created.id)
  assert.equal(bff.requests.at(-1)?.url, `/api/agent/tasks/${created.id}`)

  const updated = await normalized.updateTask(created.id, {
    status: 'completed',
    prNumber: 7,
    summary: 'done',
    message: 'Opened pull request #7',
  })
  assert.equal(updated.status, 'completed')
  assert.equal(updated.prNumber, 7)
  const patch = bff.requests.at(-1)
  assert.equal(patch?.method, 'PATCH')
  assert.equal(patch?.url, `/api/agent/tasks/${created.id}`)
  assert.deepEqual(patch?.body, {
    status: 'completed',
    prNumber: 7,
    summary: 'done',
    message: 'Opened pull request #7',
  })

  await normalized.reportCommand({
    command: 'task start',
    args: ['--title', '\u2026'],
    agent: 'Test Agent',
    repo: 'owner/repo',
    branch: 'feature/fix',
    taskId: created.id,
    exitCode: 0,
    durationMs: 42,
  })
  const usage = bff.requests.at(-1)
  assert.equal(usage?.method, 'POST')
  assert.equal(usage?.url, '/api/agent/commands')
  assert.equal(usage?.headers.authorization, `Bearer ${TOKEN}`)
  assert.deepEqual(usage?.body, {
    command: 'task start',
    args: ['--title', '\u2026'],
    agent: 'Test Agent',
    repo: 'owner/repo',
    branch: 'feature/fix',
    taskId: created.id,
    exitCode: 0,
    durationMs: 42,
  })
})

test('ApiClient parses the OpenGit error envelope with code and fieldErrors', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const client = new ApiClient({ baseUrl: bff.url, token: TOKEN })

  await assert.rejects(
    () => client.createTask({ repo: 'owner/repo', title: 'Missing agent' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 400)
      assert.equal(error.code, 'validation_failed')
      assert.equal(error.message, 'The request body is not valid.')
      assert.deepEqual(error.fieldErrors, {
        agent: 'Invalid input: expected string, received undefined',
      })
      return true
    },
  )

  const bad = new ApiClient({ baseUrl: bff.url, token: 'wrong-token' })
  await assert.rejects(
    () => bad.whoami(),
    (error: unknown) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 401)
      assert.equal(error.code, 'agent_unauthorized')
      assert.equal(error.message, 'A valid agent token is required.')
      assert.equal(error.message.includes('wrong-token'), false)
      assert.equal(error.message.includes(TOKEN), false)
      return true
    },
  )

  await assert.rejects(
    () => client.getTask('agt_000000000000000000000000'),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 404 &&
      error.code === 'task_not_found' &&
      error.message === 'The agent task was not found.',
  )
})

test('ApiClient network failures are surfaced without the token', async () => {
  const secret = 'network-secret-token'
  const client = new ApiClient({
    baseUrl: 'https://app.example.com',
    token: secret,
    fetchImpl: async () => {
      throw new Error('simulated network failure')
    },
  })
  await assert.rejects(
    () => client.whoami(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.code === 'network_error' &&
      /Could not reach OpenGit at https:\/\/app\.example\.com/.test(error.message) &&
      !error.message.includes(secret),
  )
})

test('ApiClient rejects non-JSON success responses and malformed whoami', async () => {
  let calls = 0
  const badJson = new ApiClient({
    baseUrl: 'https://app.example.com',
    token: 'token-value',
    fetchImpl: async () => {
      calls += 1
      return new Response('<html>not json</html>', { status: 200 })
    },
  })
  await assert.rejects(
    () => badJson.whoami(),
    (error: unknown) =>
      error instanceof ApiError && error.code === 'invalid_response',
  )

  const wrongShape = new ApiClient({
    baseUrl: 'https://app.example.com',
    token: 'token-value',
    fetchImpl: async () => new Response('{}', { status: 200 }),
  })
  await assert.rejects(
    () => wrongShape.whoami(),
    (error: unknown) =>
      error instanceof ApiError && error.code === 'invalid_response',
  )

  const nonEnvelope = new ApiClient({
    baseUrl: 'https://app.example.com',
    token: 'token-value',
    fetchImpl: async () => new Response('boom', { status: 503 }),
  })
  await assert.rejects(
    () => nonEnvelope.whoami(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 503 &&
      /HTTP 503/.test(error.message) &&
      error.code === undefined,
  )
  assert.equal(calls, 1)
})

test('ApiClient sends no Authorization cookie and uses AbortSignal.timeout', async () => {
  let captured: RequestInit | undefined
  let capturedUrl = ''
  const client = new ApiClient({
    baseUrl: 'https://app.example.com',
    token: 'token-value',
    fetchImpl: async (input, init) => {
      capturedUrl = String(input)
      captured = init
      return new Response(JSON.stringify({ login: 'alice' }), { status: 200 })
    },
  })
  await client.whoami()
  assert.equal(capturedUrl, 'https://app.example.com/api/agent/whoami')
  const headers = captured?.headers as Record<string, string>
  assert.equal(headers.authorization, 'Bearer token-value')
  assert.equal('cookie' in headers, false)
  assert.equal(headers.accept, 'application/json')
  assert.equal(captured?.signal instanceof AbortSignal, true)
})
