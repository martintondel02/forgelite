import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import {
  git,
  initBareRepo,
  initGitRepo,
  makeTempDir,
  removeDir,
  runCliInProcess,
  startFakeBff,
  testEnv,
  usageRequests,
} from './helpers.ts'
import type { FakeBff, CliResult } from './helpers.ts'
import { readState } from '../src/state.ts'
import type { AgentTask, RawEnv } from '../src/types.ts'

const TOKEN = 'cli-e2e-secret-token'

function serverEnv(bff: FakeBff, overrides: RawEnv = {}): RawEnv {
  return testEnv({
    OPENGIT_URL: bff.url,
    OPENGIT_TOKEN: TOKEN,
    OPENGIT_REPO: 'owner/repo',
    ...overrides,
  })
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  const now = '2026-01-02T03:04:05.000Z'
  return {
    id: 'agt_aaaaaaaaaaaaaaaaaaaaaaaa',
    login: 'alice',
    agent: 'Test Agent',
    repo: 'owner/repo',
    title: 'A seeded task',
    branch: 'feature/seed',
    status: 'running',
    prNumber: null,
    summary: null,
    createdAt: now,
    updatedAt: now,
    events: [{ at: now, message: 'Task started', status: 'running' }],
    ...overrides,
  }
}

function assertNoToken(result: CliResult): void {
  assert.equal(result.stdout.includes(TOKEN), false)
  assert.equal(result.stderr.includes(TOKEN), false)
}

test('status verifies whoami, prints config and reports human usage', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-status-')
  t.after(() => removeDir(dir))

  const result = await runCliInProcess(['status'], {
    cwd: dir,
    env: serverEnv(bff),
  })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.ok(result.stdout.includes(bff.url))
  assert.ok(result.stdout.includes('alice'))
  assert.ok(result.stdout.includes('(verified via whoami)'))
  assert.ok(result.stdout.includes('owner/repo'))
  assert.match(result.stdout, /Agent mode:\s+off/)
  assert.match(result.stdout, /Usage reporting:\s+on/)
  assert.match(result.stdout, /Active task:\s+\(none\)/)
  assertNoToken(result)

  assert.equal(
    bff.requests.filter((request) => request.path === '/api/agent/whoami').length,
    1,
  )
  const usage = bff.commands.find((record) => record.command === 'status')
  assert.ok(usage !== undefined)
  assert.deepEqual(usage.args, [])
  assert.equal(usage.agent, undefined)
  assert.equal(usage.repo, 'owner/repo')
  assert.equal(usage.taskId, undefined)
  assert.equal(usage.exitCode, 0)
  assert.equal(typeof usage.durationMs, 'number')
  assert.ok((usage.durationMs ?? -1) >= 0)
})

test('status --json in agent mode is valid JSON and attributes usage to the agent', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-status-json-')
  t.after(() => removeDir(dir))

  const result = await runCliInProcess(['status', '--json', '--agent', 'Flag Agent'], {
    cwd: dir,
    env: serverEnv(bff, {
      OPENGIT_AGENT: 'Env Agent',
      OPENGIT_GIT_URL: 'https://git.example.com/',
    }),
  })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  const parsed = JSON.parse(result.stdout) as Record<string, unknown>
  assert.equal(parsed.url, bff.url)
  assert.equal(parsed.login, 'alice')
  assert.equal(parsed.agentMode, true)
  assert.equal(parsed.agent, 'Flag Agent')
  assert.equal(parsed.repo, 'owner/repo')
  assert.equal(parsed.gitUrl, 'https://git.example.com')
  assert.equal(parsed.usage, true)
  assert.equal(parsed.taskId, null)
  assert.ok(Object.keys(parsed).length > 5)
  assertNoToken(result)

  const usage = bff.commands.find((record) => record.command === 'status')
  assert.ok(usage !== undefined)
  assert.equal(usage.agent, 'Flag Agent')
  assert.deepEqual(usage.args, ['--json'])
})

test('status rejects a bad token without printing it and without usage reporting', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-status-bad-')
  t.after(() => removeDir(dir))

  const wrong = 'wrong-token-value'
  const result = await runCliInProcess(['status'], {
    cwd: dir,
    env: serverEnv(bff, { OPENGIT_TOKEN: wrong }),
  })
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /A valid agent token is required\./)
  assert.match(result.stderr, /agent_unauthorized/)
  assert.equal(result.stderr.includes(wrong), false)
  assert.equal(result.stderr.includes(TOKEN), false)
  assert.equal(
    bff.requests.filter((request) => request.path === '/api/agent/commands').length,
    0,
  )
})

test('status reports missing env and invalid URLs without sending requests', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-status-env-')
  t.after(() => removeDir(dir))

  const missingToken = await runCliInProcess(['status'], {
    cwd: dir,
    env: testEnv({ OPENGIT_URL: bff.url }),
  })
  assert.equal(missingToken.code, 1)
  assert.equal(missingToken.stdout, '')
  assert.match(missingToken.stderr, /Missing required environment variable: OPENGIT_TOKEN/)
  assert.match(missingToken.stderr, /OPENGIT_URL, OPENGIT_TOKEN|OPENGIT_TOKEN is a Forgejo/)

  const missingBoth = await runCliInProcess(['status'], { cwd: dir, env: testEnv() })
  assert.equal(missingBoth.code, 1)
  assert.match(missingBoth.stderr, /Missing required environment variables: OPENGIT_URL, OPENGIT_TOKEN/)

  const badUrl = await runCliInProcess(['status'], {
    cwd: dir,
    env: testEnv({ OPENGIT_URL: 'https://user:pass@app.example.com', OPENGIT_TOKEN: TOKEN }),
  })
  assert.equal(badUrl.code, 1)
  assert.match(badUrl.stderr, /must not contain credentials/)
  assert.equal(badUrl.stderr.includes('user:pass'), false)
  assert.equal(bff.requests.length, 0)
})

test('status rejects an invalid OPENGIT_AGENT instead of misattributing', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-status-agent-')
  t.after(() => removeDir(dir))

  const result = await runCliInProcess(['status'], {
    cwd: dir,
    env: serverEnv(bff, { OPENGIT_AGENT: 'bad\nagent' }),
  })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /OPENGIT_AGENT/)
  assert.match(result.stderr, /control characters/)
  assert.equal(bff.requests.length, 0)
})

test('help and version never call the server or report usage, even with env set', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, login: 'alice' })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-help-')
  t.after(() => removeDir(dir))
  const env = serverEnv(bff)

  for (const argv of [['--help'], ['--version'], ['task', 'start', '--help'], ['status', '-h']]) {
    const result = await runCliInProcess(argv, { cwd: dir, env })
    assert.equal(result.code, 0, `${argv.join(' ')}: ${result.stderr}`)
    assert.equal(result.stderr, '')
  }
  assert.equal(bff.requests.length, 0)
})

test('task start in a git repo creates a human task, saves state and reports redacted usage', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: false })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-task-start-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const env = serverEnv(bff)

  const result = await runCliInProcess(
    [
      'task',
      'start',
      '--title',
      'Fix the login bug',
      '--branch',
      'feature/login',
      '--message',
      'Started investigation',
    ],
    { cwd: dir, env },
  )
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /Task agt_[a-f0-9]{24} started \(status: running\)/)
  assert.equal(result.stderr, '')

  const taskRequest = bff.requests.find(
    (request) => request.method === 'POST' && request.path === '/api/agent/tasks',
  )
  assert.ok(taskRequest !== undefined)
  assert.deepEqual(taskRequest.body, {
    repo: 'owner/repo',
    title: 'Fix the login bug',
    branch: 'feature/login',
    message: 'Started investigation',
  })

  const state = await readState(dir, env)
  assert.ok(state !== null)
  assert.equal(state.state.repo, 'owner/repo')
  assert.equal(state.state.branch, 'feature/login')
  assert.match(state.state.taskId ?? '', /^agt_[a-f0-9]{24}$/)
  assert.equal(state.state.prNumber, undefined)
  const statResult = await stat(state.file)
  assert.equal(statResult.mode & 0o777, 0o600)

  const usage = bff.commands.find((record) => record.command === 'task start')
  assert.ok(usage !== undefined)
  assert.deepEqual(usage.args, [
    '--title',
    '\u2026',
    '--branch',
    'feature/login',
    '--message',
    '\u2026',
  ])
  assert.equal(usage.agent, undefined)
  assert.equal(usage.taskId, state.state.taskId)
  assert.equal(usage.repo, 'owner/repo')
  assert.equal(usage.branch, 'feature/login')
  assert.equal(usage.exitCode, 0)
  assert.equal(JSON.stringify(usage).includes('Fix the login bug'), false)
  assert.equal(JSON.stringify(usage).includes('Started investigation'), false)
  assertNoToken(result)
})

test('human task start retries with agent "human" when the BFF requires it, but stays human in usage', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-task-human-no-git-')
  t.after(() => removeDir(dir))
  const env = serverEnv(bff)

  const result = await runCliInProcess(['task', 'start', '--title', 'Human task'], {
    cwd: dir,
    env,
  })
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stderr, /not inside a git repository; task state was not saved/)
  assert.match(result.stdout, /Task agt_[a-f0-9]{24} started/)

  const taskRequests = bff.requests.filter(
    (request) => request.method === 'POST' && request.path === '/api/agent/tasks',
  )
  assert.equal(taskRequests.length, 2)
  const firstBody = taskRequests[0]?.body as Record<string, unknown>
  const secondBody = taskRequests[1]?.body as Record<string, unknown>
  assert.equal('agent' in firstBody, false)
  assert.equal(secondBody.agent, 'human')
  assert.equal([...bff.tasks.values()][0]?.agent, 'human')

  const usage = bff.commands.find((record) => record.command === 'task start')
  assert.ok(usage !== undefined)
  assert.equal(usage.agent, undefined)
  assert.equal(usage.repo, 'owner/repo')
  assert.match(usage.taskId ?? '', /^agt_/)
  assertNoToken(result)

  // No state file exists outside git.
  const statAfter = await stat(path.join(dir, '.git')).catch(() => null)
  assert.equal(statAfter, null)
})

test('task start in agent mode sends the agent and attributes usage to the agent', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-task-agent-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const env = serverEnv(bff, { OPENGIT_AGENT: 'DeepSeek Harness' })

  const result = await runCliInProcess(
    ['task', 'start', '--title', 'Agent task', '--branch', 'agent/work'],
    { cwd: dir, env },
  )
  assert.equal(result.code, 0, result.stderr)

  const taskRequest = bff.requests.find(
    (request) => request.method === 'POST' && request.path === '/api/agent/tasks',
  )
  assert.ok(taskRequest !== undefined)
  assert.equal((taskRequest.body as Record<string, unknown>).agent, 'DeepSeek Harness')
  assert.equal(
    bff.requests.filter(
      (request) => request.method === 'POST' && request.path === '/api/agent/tasks',
    ).length,
    1,
  )
  const state = await readState(dir, env)
  assert.equal(state?.state.branch, 'agent/work')
  const usage = bff.commands.find((record) => record.command === 'task start')
  assert.ok(usage !== undefined)
  assert.equal(usage.agent, 'DeepSeek Harness')
})

test('task update and task done use state, patch the task, update/clear state and log safe args', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-task-flow-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const env = serverEnv(bff)

  const start = await runCliInProcess(
    ['task', 'start', '--title', 'Flow task', '--branch', 'feature/a', '--agent', 'Flow Agent'],
    { cwd: dir, env },
  )
  assert.equal(start.code, 0, start.stderr)
  const taskId = [...bff.tasks.keys()][0]
  assert.ok(taskId !== undefined)

  const update = await runCliInProcess(
    [
      'task',
      'update',
      '--status',
      'blocked',
      '--pr',
      '9',
      '--branch',
      'feature/b',
      '--summary',
      'Waiting on review',
      '--message',
      'Blocked by CI',
    ],
    { cwd: dir, env },
  )
  assert.equal(update.code, 0, update.stderr)
  assert.match(update.stdout, new RegExp(`Task ${taskId} updated \\(status: blocked\\)`))

  const patch = bff.requests.find(
    (request) => request.method === 'PATCH' && request.path === `/api/agent/tasks/${taskId}`,
  )
  assert.ok(patch !== undefined)
  assert.deepEqual(patch.body, {
    status: 'blocked',
    prNumber: 9,
    summary: 'Waiting on review',
    message: 'Blocked by CI',
    branch: 'feature/b',
  })

  const stateAfterUpdate = await readState(dir, env)
  assert.equal(stateAfterUpdate?.state.taskId, taskId)
  assert.equal(stateAfterUpdate?.state.repo, 'owner/repo')
  assert.equal(stateAfterUpdate?.state.prNumber, 9)
  assert.equal(stateAfterUpdate?.state.branch, 'feature/b')

  const updateUsage = bff.commands.find((record) => record.command === 'task update')
  assert.ok(updateUsage !== undefined)
  assert.deepEqual(updateUsage.args, [
    '--status',
    'blocked',
    '--pr',
    '9',
    '--branch',
    'feature/b',
    '--summary',
    '\u2026',
    '--message',
    '\u2026',
  ])
  assert.equal(updateUsage.taskId, taskId)
  assert.equal(updateUsage.agent, undefined)
  assert.equal(JSON.stringify(updateUsage).includes('Waiting on review'), false)
  assert.equal(JSON.stringify(updateUsage).includes('Blocked by CI'), false)

  const done = await runCliInProcess(['task', 'done', '--summary', 'Shipped'], {
    cwd: dir,
    env,
  })
  assert.equal(done.code, 0, done.stderr)
  assert.match(done.stdout, new RegExp(`Task ${taskId} completed \\(status: completed\\)`))

  const donePatch = bff.requests.find(
    (request) =>
      request.method === 'PATCH' &&
      request.path === `/api/agent/tasks/${taskId}` &&
      (request.body as Record<string, unknown>).status === 'completed',
  )
  assert.ok(donePatch !== undefined)
  assert.deepEqual(donePatch.body, {
    status: 'completed',
    prNumber: 9,
    summary: 'Shipped',
  })

  // Completing the task clears the local task state file.
  await assert.rejects(stat(stateAfterUpdate!.file))
  const stateAfterDone = await readState(dir, env)
  assert.deepEqual(stateAfterDone?.state, {})
  assert.equal(stateAfterDone?.existed, false)

  const doneUsage = bff.commands.find((record) => record.command === 'task done')
  assert.ok(doneUsage !== undefined)
  assert.deepEqual(doneUsage.args, ['--summary', '\u2026'])
  assert.equal(doneUsage.taskId, taskId)
  assert.equal(doneUsage.exitCode, 0)
  assertNoToken(update)
  assertNoToken(done)
})

test('task list and task show support table, JSON and error paths', async (t) => {
  const bff = await startFakeBff({ token: TOKEN })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-task-read-')
  t.after(() => removeDir(dir))
  const env = serverEnv(bff, { OPENGIT_TASK_ID: 'agt_bbbbbbbbbbbbbbbbbbbbbbbb' })

  const taskA = makeTask({
    id: 'agt_aaaaaaaaaaaaaaaaaaaaaaaa',
    title: 'First seeded task',
    updatedAt: '2026-01-03T03:04:05.000Z',
  })
  const taskB = makeTask({
    id: 'agt_bbbbbbbbbbbbbbbbbbbbbbbb',
    title: 'Second seeded task',
    status: 'blocked',
    branch: 'feature/b',
    updatedAt: '2026-01-02T03:04:05.000Z',
    events: [
      { at: '2026-01-02T03:04:05.000Z', message: 'Task started', status: 'running' },
      { at: '2026-01-02T04:04:05.000Z', message: 'Blocked on review', status: 'blocked' },
    ],
  })
  bff.tasks.set(taskA.id, taskA)
  bff.tasks.set(taskB.id, taskB)

  const listJson = await runCliInProcess(['task', 'list', '--limit', '5', '--json'], {
    cwd: dir,
    env,
  })
  assert.equal(listJson.code, 0, listJson.stderr)
  assert.equal(listJson.stderr, '')
  const listParsed = JSON.parse(listJson.stdout) as {
    items: AgentTask[]
    generatedAt: string
  }
  assert.deepEqual(
    listParsed.items.map((task) => task.id),
    [taskA.id, taskB.id],
  )
  assert.equal(typeof listParsed.generatedAt, 'string')
  const listRequest = bff.requests.find(
    (request) => request.method === 'GET' && request.path === '/api/agent/tasks',
  )
  assert.equal(listRequest?.query.get('limit'), '5')
  const listUsage = bff.commands.find((record) => record.command === 'task list')
  assert.ok(listUsage !== undefined)
  assert.deepEqual(listUsage.args, ['--limit', '5', '--json'])

  const listHuman = await runCliInProcess(['task', 'list'], { cwd: dir, env })
  assert.equal(listHuman.code, 0, listHuman.stderr)
  assert.ok(listHuman.stdout.includes(taskA.id))
  assert.ok(listHuman.stdout.includes(taskB.id))
  assert.ok(listHuman.stdout.includes('First seeded task'))
  assert.ok(listHuman.stdout.includes('2 tasks'))

  const showJson = await runCliInProcess(['task', 'show', '--task', taskA.id, '--json'], {
    cwd: dir,
    env,
  })
  assert.equal(showJson.code, 0, showJson.stderr)
  const showParsed = JSON.parse(showJson.stdout) as AgentTask
  assert.equal(showParsed.id, taskA.id)
  const showUsage = bff.commands.find((record) => record.command === 'task show')
  assert.ok(showUsage !== undefined)
  assert.deepEqual(showUsage.args, ['--task', taskA.id, '--json'])
  assert.equal(showUsage.taskId, taskA.id)
  assert.equal(showUsage.repo, 'owner/repo')

  const showHuman = await runCliInProcess(['task', 'show'], { cwd: dir, env })
  assert.equal(showHuman.code, 0, showHuman.stderr)
  assert.ok(showHuman.stdout.includes(taskB.id))
  assert.ok(showHuman.stdout.includes('Blocked on review'))
  assert.ok(showHuman.stdout.includes('Timeline'))
  const humanShowUsage = bff.commands.filter((record) => record.command === 'task show').at(-1)
  assert.equal(humanShowUsage?.taskId, taskB.id)

  const missingId = 'agt_ffffffffffffffffffffffff'
  const missing = await runCliInProcess(['task', 'show', '--task', missingId], {
    cwd: dir,
    env,
  })
  assert.equal(missing.code, 1)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /The agent task was not found\./)
  assert.match(missing.stderr, /task_not_found/)
  const missingUsage = bff.commands.filter((record) => record.command === 'task show').at(-1)
  assert.equal(missingUsage?.taskId, missingId)
  assert.equal(missingUsage?.exitCode, 1)

  const noActiveEnv = serverEnv(bff)
  const noActive = await runCliInProcess(['task', 'show'], { cwd: dir, env: noActiveEnv })
  assert.equal(noActive.code, 1)
  assert.match(noActive.stderr, /No active task/)
  const noActiveUsage = bff.commands.filter((record) => record.command === 'task show').at(-1)
  assert.equal(noActiveUsage?.exitCode, 1)
  assert.equal(noActiveUsage?.taskId, undefined)
})

test('--no-usage, OPENGIT_NO_USAGE and --no-usage flags skip reporting; failed usage never changes the exit code', async (t) => {
  const bff = await startFakeBff({ token: TOKEN })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-usage-')
  t.after(() => removeDir(dir))

  for (const [argv, extraEnv] of [
    [['status', '--no-usage'], {}],
    [['status'], { OPENGIT_NO_USAGE: '1' }],
    [['status'], { OPENGIT_NO_USAGE: 'true' }],
  ] as const) {
    const result = await runCliInProcess(argv, {
      cwd: dir,
      env: serverEnv(bff, extraEnv),
    })
    assert.equal(result.code, 0, result.stderr)
  }
  assert.equal(
    bff.requests.filter((request) => request.path === '/api/agent/commands').length,
    0,
  )

  bff.commandsFailureMode = 'destroy'
  const noDebug = await runCliInProcess(['status'], { cwd: dir, env: serverEnv(bff) })
  assert.equal(noDebug.code, 0, noDebug.stderr)
  assert.equal(noDebug.stderr, '')
  assert.ok(noDebug.stdout.includes('alice'))

  const withDebug = await runCliInProcess(['status'], {
    cwd: dir,
    env: serverEnv(bff, { OPENGIT_DEBUG: '1' }),
  })
  assert.equal(withDebug.code, 0, withDebug.stderr)
  assert.match(withDebug.stderr, /debug: failed to report command usage:/)
  assert.equal(withDebug.stderr.includes(TOKEN), false)

  bff.commandsFailureMode = 'status500'
  const status500 = await runCliInProcess(['status'], { cwd: dir, env: serverEnv(bff) })
  assert.equal(status500.code, 0, status500.stderr)
  assert.equal(status500.stderr, '')
  assert.ok(usageRequests(bff).length >= 2)
})

test('clone from a local dumb-HTTP git server works without the token in argv/URL', async (t) => {
  const bff = await startFakeBff({ token: TOKEN })
  t.after(() => bff.close())
  const root = await makeTempDir('opengit-cli-clone-')
  t.after(() => removeDir(root))
  const work = path.join(root, 'work')
  const bare = path.join(root, 'owner', 'repo.git')
  await mkdir(path.join(root, 'owner'), { recursive: true })
  await initGitRepo(work)
  await initBareRepo(bare)
  await git(['remote', 'add', 'origin', bare], work)
  await git(['push', '-q', 'origin', 'main'], work)
  await git(['update-server-info'], bare)

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const full = path.resolve(root, relative)
    if (full !== root && !full.startsWith(`${root}${path.sep}`)) {
      res.writeHead(403)
      res.end('forbidden')
      return
    }
    try {
      const data = await readFile(full)
      res.writeHead(200)
      res.end(data)
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address() as AddressInfo
  const gitUrl = `http://127.0.0.1:${address.port}`

  const dest = path.join(root, 'checkouts')
  await mkdir(dest, { recursive: true })
  const env = serverEnv(bff, {
    OPENGIT_GIT_URL: gitUrl,
    OPENGIT_REPO: 'owner/repo',
  })
  const result = await runCliInProcess(['clone', '--dir', 'checkout'], { cwd: dest, env })
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /Cloned owner\/repo into /)
  const clonedReadme = await readFile(path.join(dest, 'checkout', 'README.md'), 'utf8')
  assert.equal(clonedReadme, 'hello\n')
  assertNoToken(result)

  const usage = bff.commands.find((record) => record.command === 'clone')
  assert.ok(usage !== undefined)
  assert.deepEqual(usage.args, ['--dir', 'checkout'])
  assert.equal(usage.repo, 'owner/repo')
  assert.equal(usage.exitCode, 0)
})

test('pr create pushes AGit refs/for through a real git push, parses /pulls/<n>, updates state and task', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const root = await makeTempDir('opengit-cli-pr-')
  t.after(() => removeDir(root))
  const work = path.join(root, 'work')
  const bare = path.join(root, 'repo.git')
  await initGitRepo(work)
  await initBareRepo(bare)
  await git(['remote', 'add', 'origin', bare], work)
  await git(['push', '-q', 'origin', 'main'], work)

  // A pre-receive hook simulates AGit's "PR created" output and lets the push
  // complete. Real Forgejo reports the pull URL in the same git output.
  const hook = path.join(bare, 'hooks', 'pre-receive')
  await writeFile(
    hook,
    '#!/bin/sh\ncat >/dev/null\necho "remote: opened https://forgejo.invalid/owner/repo/pulls/7" >&2\nexit 0\n',
    'utf8',
  )
  await chmod(hook, 0o755)

  const env = serverEnv(bff)
  const start = await runCliInProcess(
    ['task', 'start', '--title', 'PR task', '--agent', 'PR Agent'],
    { cwd: work, env },
  )
  assert.equal(start.code, 0, start.stderr)
  const taskId = [...bff.tasks.keys()][0]
  assert.ok(taskId !== undefined)

  const result = await runCliInProcess(
    [
      'pr',
      'create',
      '--title',
      'Add the feature',
      '--description',
      'Line one\nLine two',
      '--base',
      'main',
      '--topic',
      'feature-x',
      '--remote',
      'origin',
    ],
    { cwd: work, env },
  )
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.equal(
    result.stdout.trim(),
    `Opened pull request #7: ${bff.url}/repos/owner/repo/pull/7`,
  )
  assertNoToken(result)

  // The AGit ref exists in the bare repository.
  const refs = await git(['show-ref', 'refs/for/main/feature-x'], bare)
  assert.match(refs, /refs\/for\/main\/feature-x/)
  const localHead = (await git(['rev-parse', 'HEAD'], work)).trim()
  const pushed = (await git(['rev-parse', 'refs/for/main/feature-x'], bare)).trim()
  assert.equal(pushed, localHead)

  const state = await readState(work, env)
  assert.equal(state?.state.taskId, taskId)
  assert.equal(state?.state.prNumber, 7)
  assert.equal(state?.state.base, 'main')
  assert.equal(state?.state.topic, 'feature-x')
  assert.equal(state?.state.repo, 'owner/repo')

  const patch = bff.requests.find(
    (request) =>
      request.method === 'PATCH' &&
      request.path === `/api/agent/tasks/${taskId}`,
  )
  assert.ok(patch !== undefined)
  assert.deepEqual(patch.body, {
    prNumber: 7,
    message: 'Opened pull request #7',
  })
  assert.equal(bff.tasks.get(taskId)?.prNumber, 7)

  const usage = bff.commands.find((record) => record.command === 'pr create')
  assert.ok(usage !== undefined)
  assert.deepEqual(usage.args, [
    '--title',
    '\u2026',
    '--description',
    '\u2026',
    '--base',
    'main',
    '--topic',
    'feature-x',
    '--remote',
    'origin',
  ])
  assert.equal(usage.taskId, taskId)
  assert.equal(usage.repo, 'owner/repo')
  assert.equal(usage.branch, 'feature-x')
  assert.equal(usage.exitCode, 0)
  assert.equal(JSON.stringify(usage).includes('Add the feature'), false)
  assert.equal(JSON.stringify(usage).includes('Line one'), false)
})

test('pr create failure prints redacted git stderr, logs failure and leaves state alone', async (t) => {
  const bff = await startFakeBff({ token: TOKEN, requireAgent: true })
  t.after(() => bff.close())
  const root = await makeTempDir('opengit-cli-pr-fail-')
  t.after(() => removeDir(root))
  const work = path.join(root, 'work')
  await initGitRepo(work)
  await git(['remote', 'add', 'origin', path.join(root, 'missing.git')], work)

  const env = serverEnv(bff)
  const start = await runCliInProcess(
    ['task', 'start', '--title', 'Failing PR task', '--agent', 'PR Agent'],
    { cwd: work, env },
  )
  assert.equal(start.code, 0, start.stderr)
  const taskId = [...bff.tasks.keys()][0]
  assert.ok(taskId !== undefined)
  const before = await readState(work, env)

  const result = await runCliInProcess(
    ['pr', 'create', '--title', 'Will fail', '--base', 'main', '--topic', 'fail-topic'],
    { cwd: work, env },
  )
  assert.notEqual(result.code, 0)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /not a git repository|does not appear to be a git repository|fatal:/i)
  assert.equal(result.stderr.includes(TOKEN), false)

  const stateAfter = await readState(work, env)
  assert.deepEqual(stateAfter?.state, before?.state)
  assert.equal(
    bff.requests.some(
      (request) => request.method === 'PATCH' && request.path.startsWith('/api/agent/tasks/'),
    ),
    false,
  )
  const usage = bff.commands.find((record) => record.command === 'pr create')
  assert.ok(usage !== undefined)
  assert.notEqual(usage.exitCode, 0)
  assert.equal(usage.taskId, taskId)
  assert.deepEqual(usage.args, [
    '--title',
    '\u2026',
    '--base',
    'main',
    '--topic',
    'fail-topic',
  ])
})

test("only the active task's state is updated or cleared", async (t) => {
  const bff = await startFakeBff({ token: TOKEN })
  t.after(() => bff.close())
  const dir = await makeTempDir('opengit-cli-active-state-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const env = serverEnv(bff, { OPENGIT_AGENT: 'State Agent' })

  const start = await runCliInProcess(['task', 'start', '--title', 'Active task'], { cwd: dir, env })
  assert.equal(start.code, 0, start.stderr)
  const activeId = [...bff.tasks.keys()][0]
  assert.ok(activeId !== undefined)
  const initialState = await readState(dir, env)
  assert.equal(initialState?.state.taskId, activeId)

  const other = makeTask({
    id: 'agt_bbbbbbbbbbbbbbbbbbbbbbbb',
    title: 'Other task',
    agent: 'State Agent',
    repo: 'owner/repo',
  })
  bff.tasks.set(other.id, other)

  const updateOther = await runCliInProcess(
    ['task', 'update', '--task', other.id, '--pr', '4', '--summary', 'Other summary'],
    { cwd: dir, env },
  )
  assert.equal(updateOther.code, 0, updateOther.stderr)
  const afterUpdate = await readState(dir, env)
  assert.equal(afterUpdate?.state.taskId, activeId)
  assert.equal(afterUpdate?.state.prNumber, undefined)
  assert.equal(bff.tasks.get(other.id)?.prNumber, 4)

  const doneOther = await runCliInProcess(
    ['task', 'done', '--task', other.id, '--summary', 'Other done'],
    { cwd: dir, env },
  )
  assert.equal(doneOther.code, 0, doneOther.stderr)
  const afterDoneOther = await readState(dir, env)
  assert.equal(afterDoneOther?.existed, true)
  assert.equal(afterDoneOther?.state.taskId, activeId)
  assert.equal(bff.tasks.get(other.id)?.status, 'completed')

  const doneActive = await runCliInProcess(['task', 'done', '--summary', 'Active done'], {
    cwd: dir,
    env,
  })
  assert.equal(doneActive.code, 0, doneActive.stderr)
  const afterDoneActive = await readState(dir, env)
  assert.equal(afterDoneActive?.existed, false)
  assert.equal(bff.tasks.get(activeId)?.status, 'completed')
})
