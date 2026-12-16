import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  reportUsage,
  toUsageRequest,
  usageDisabled,
} from '../src/usage.ts'
import { redactSecrets } from '../src/errors.ts'

const TOKEN = 'usage-secret-token'

test('usage opt-out covers --no-usage and OPENGIT_NO_USAGE', () => {
  assert.equal(usageDisabled({}, false), false)
  assert.equal(usageDisabled({}, true), true)
  assert.equal(usageDisabled({ OPENGIT_NO_USAGE: '1' }, false), true)
  assert.equal(usageDisabled({ OPENGIT_NO_USAGE: 'true' }, false), true)
  assert.equal(usageDisabled({ OPENGIT_NO_USAGE: 'TRUE' }, false), true)
  assert.equal(usageDisabled({ OPENGIT_NO_USAGE: '0' }, false), false)
  assert.equal(usageDisabled({ OPENGIT_NO_USAGE: 'false' }, false), false)
})

test('toUsageRequest attributes agent only when present and omits unknown optionals', () => {
  const human = toUsageRequest({
    command: 'status',
    args: [],
    exitCode: 0,
    durationMs: 12,
  })
  assert.deepEqual(human, {
    command: 'status',
    args: [],
    exitCode: 0,
    durationMs: 12,
  })
  assert.equal('agent' in human, false)

  const agent = toUsageRequest({
    command: 'task start',
    args: ['--title', '\u2026'],
    agent: 'DeepSeek Harness',
    repo: 'owner/repo',
    branch: 'feature/x',
    taskId: 'agt_abc',
    exitCode: 1,
    durationMs: 99,
  })
  assert.deepEqual(agent, {
    command: 'task start',
    args: ['--title', '\u2026'],
    agent: 'DeepSeek Harness',
    repo: 'owner/repo',
    branch: 'feature/x',
    taskId: 'agt_abc',
    exitCode: 1,
    durationMs: 99,
  })
})

test('reportUsage sends the redacted payload with Bearer auth to /api/agent/commands', async () => {
  let captured: { url: string; init: RequestInit } | undefined
  const fetchImpl: typeof fetch = async (input, init) => {
    captured = { url: String(input), init: init ?? {} }
    return new Response(JSON.stringify({ id: 'cmd_1' }), { status: 201 })
  }
  await reportUsage({
    connection: { url: 'https://app.example.com', token: TOKEN },
    record: {
      command: 'task start',
      args: ['--title', '\u2026'],
      agent: 'Test Agent',
      repo: 'owner/repo',
      branch: 'feature/x',
      taskId: 'agt_abc',
      exitCode: 0,
      durationMs: 5,
    },
    fetchImpl,
  })
  assert.ok(captured !== undefined)
  assert.equal(captured.url, 'https://app.example.com/api/agent/commands')
  assert.equal(captured.init.method, 'POST')
  const headers = captured.init.headers as Record<string, string>
  assert.equal(headers.authorization, `Bearer ${TOKEN}`)
  assert.equal(headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(String(captured.init.body)), {
    command: 'task start',
    args: ['--title', '\u2026'],
    agent: 'Test Agent',
    repo: 'owner/repo',
    branch: 'feature/x',
    taskId: 'agt_abc',
    exitCode: 0,
    durationMs: 5,
  })
})

test('reportUsage swallows network and API failures; debug notes are optional and redacted', async () => {
  const failingFetch: typeof fetch = async () => {
    throw new Error(`connection reset for ${TOKEN}`)
  }
  const record = {
    command: 'status',
    args: [],
    exitCode: 0,
    durationMs: 3,
  }

  // No debug: no output, no throw.
  await reportUsage({
    connection: { url: 'https://app.example.com', token: TOKEN },
    record,
    fetchImpl: failingFetch,
  })

  let debugOutput = ''
  await reportUsage({
    connection: { url: 'https://app.example.com', token: TOKEN },
    record,
    fetchImpl: failingFetch,
    debug: true,
    stderr: (text) => {
      debugOutput += text
    },
  })
  assert.match(debugOutput, /debug: failed to report command usage:/)
  assert.equal(debugOutput.includes(TOKEN), false)

  // A server error envelope is also swallowed.
  const serverError: typeof fetch = async () =>
    new Response(
      JSON.stringify({ error: { code: 'internal_error', message: 'boom' } }),
      { status: 500 },
    )
  await reportUsage({
    connection: { url: 'https://app.example.com', token: TOKEN },
    record,
    fetchImpl: serverError,
    debug: false,
    stderr: () => {
      throw new Error('stderr should not be called without debug')
    },
  })
})

test('the configured token is scrubbed from every reported field; URL userinfo is redacted', () => {
  const body = toUsageRequest(
    {
      command: 'clone',
      args: ['--dir', `checkout-${TOKEN}`],
      agent: `agent-${TOKEN}`,
      repo: `owner/${TOKEN}`,
      branch: `branch-${TOKEN}`,
      taskId: `task-${TOKEN}`,
      exitCode: 0,
      durationMs: 5,
    },
    TOKEN,
  )
  assert.equal(JSON.stringify(body).includes(TOKEN), false)
  assert.deepEqual(body.args, ['--dir', 'checkout-***'])
  assert.equal(body.agent, 'agent-***')
  assert.equal(redactSecrets(`fatal: https://${TOKEN}@git.example.test/o/r.git`, [TOKEN]), 'fatal: https://***@git.example.test/o/r.git')
  assert.equal(redactSecrets('fatal: https://token-as-username@git.example.test/o/r.git', []), 'fatal: https://***@git.example.test/o/r.git')
  assert.equal(redactSecrets('fatal: https://user:pass@git.example.test/o/r.git', []), 'fatal: https://***@git.example.test/o/r.git')
})
