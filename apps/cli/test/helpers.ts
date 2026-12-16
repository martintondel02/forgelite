/**
 * Shared test helpers: in-process CLI runner, a tiny fake BFF over
 * `node:http`, temp directories and git helpers. No real Forgejo is required.
 */

import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { runCli } from '../src/runner.ts'
import type { AgentTask, CreateCliCommandRequest, RawEnv } from '../src/types.ts'

const execFileAsync = promisify(execFile)

export interface CliResult {
  code: number
  stdout: string
  stderr: string
}

export interface InProcessOptions {
  env?: RawEnv
  cwd?: string
  fetchImpl?: typeof fetch
  usageTimeoutMs?: number
}

export async function runCliInProcess(
  argv: readonly string[],
  options: InProcessOptions = {},
): Promise<CliResult> {
  let stdout = ''
  let stderr = ''
  const code = await runCli(argv, {
    env: options.env ?? {},
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    stdout: (text) => {
      stdout += text
    },
    stderr: (text) => {
      stderr += text
    },
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.usageTimeoutMs !== undefined ? { usageTimeoutMs: options.usageTimeoutMs } : {}),
  })
  return { code, stdout, stderr }
}

/** Basic environment for spawned/in-process CLI calls (PATH is needed for git). */
export function testEnv(overrides: RawEnv = {}): RawEnv {
  const base: RawEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: process.env.LANG,
    GIT_TERMINAL_PROMPT: '0',
  }
  return { ...base, ...overrides }
}

export async function makeTempDir(prefix = 'opengit-cli-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix))
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

export async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args.slice(), { cwd, encoding: 'utf8' })
  return stdout
}

export async function initGitRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await git(['init', '-q', '-b', 'main'], dir)
  await git(['config', 'user.email', 'cli-test@example.test'], dir)
  await git(['config', 'user.name', 'CLI Test'], dir)
  await writeFile(path.join(dir, 'README.md'), 'hello\n', 'utf8')
  await git(['add', 'README.md'], dir)
  await git(['commit', '-q', '-m', 'initial commit'], dir)
}

export async function initBareRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await git(['init', '-q', '--bare', '-b', 'main'], dir)
  await git(['config', 'receive.advertisePushOptions', 'true'], dir)
}

export function spawnCli(
  argv: readonly string[],
  options: { cwd?: string; env: RawEnv },
): Promise<CliResult> {
  const entry = path.join(import.meta.dirname, '..', 'src', 'cli.ts')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.env)) {
    if (value !== undefined) env[key] = value
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...argv], {
      cwd: options.cwd ?? process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

export interface FakeRequest {
  method: string
  /** Path plus query string. */
  url: string
  path: string
  query: URLSearchParams
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

export type CommandsFailureMode = 'none' | 'status500' | 'destroy'

export interface FakeBffOptions {
  token?: string
  login?: string
  /** Mimic the current BFF create-task schema (agent is required). */
  requireAgent?: boolean
}

export interface FakeBff {
  url: string
  requests: FakeRequest[]
  commands: CreateCliCommandRequest[]
  tasks: Map<string, AgentTask>
  requireAgent: boolean
  commandsFailureMode: CommandsFailureMode
  close(): Promise<void>
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function errorEnvelope(code: string, message: string, fieldErrors?: Record<string, string>): unknown {
  return {
    error: {
      code,
      message,
      ...(fieldErrors !== undefined ? { fieldErrors } : {}),
    },
  }
}

/**
 * A tiny fake OpenGit BFF. It implements only the agent Bearer routes the CLI
 * uses and records every request for assertions. It deliberately behaves like
 * the real BFF where useful (Bearer auth, error envelopes, createTask agent
 * requirement, task ownership by login).
 */
export async function startFakeBff(options: FakeBffOptions = {}): Promise<FakeBff> {
  const validToken = options.token ?? 'test-token'
  const login = options.login ?? 'alice'
  const requests: FakeRequest[] = []
  const commands: CreateCliCommandRequest[] = []
  const tasks = new Map<string, AgentTask>()
  let taskCounter = 0
  let commandCounter = 0

  const state = {
    requireAgent: options.requireAgent ?? true,
    commandsFailureMode: 'none' as CommandsFailureMode,
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const rawBody = Buffer.concat(chunks).toString('utf8')
    let body: unknown
    if (rawBody.trim() !== '') {
      try {
        body = JSON.parse(rawBody) as unknown
      } catch {
        body = undefined
      }
    }
    const method = req.method ?? 'GET'
    requests.push({
      method,
      url: `${url.pathname}${url.search}`,
      path: url.pathname,
      query: url.searchParams,
      headers: req.headers,
      body,
    })

    if (!url.pathname.startsWith('/api/agent/')) {
      json(res, 404, errorEnvelope('not_found', 'The requested route was not found.'))
      return
    }
    if (req.headers.authorization !== `Bearer ${validToken}`) {
      json(res, 401, errorEnvelope('agent_unauthorized', 'A valid agent token is required.'))
      return
    }

    if (method === 'GET' && url.pathname === '/api/agent/whoami') {
      json(res, 200, { login })
      return
    }

    if (method === 'GET' && url.pathname === '/api/agent/tasks') {
      const rawLimit = url.searchParams.get('limit')
      const parsed = rawLimit === null ? 50 : Number(rawLimit)
      const limit = Number.isFinite(parsed) ? Math.min(Math.max(Math.trunc(parsed), 1), 100) : 50
      const items = [...tasks.values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
      json(res, 200, { items, generatedAt: new Date().toISOString() })
      return
    }

    if (method === 'POST' && url.pathname === '/api/agent/tasks') {
      const record = (body ?? {}) as Record<string, unknown>
      if (state.requireAgent && (typeof record.agent !== 'string' || record.agent.trim() === '')) {
        json(
          res,
          400,
          errorEnvelope('validation_failed', 'The request body is not valid.', {
            agent: 'Invalid input: expected string, received undefined',
          }),
        )
        return
      }
      if (typeof record.repo !== 'string' || typeof record.title !== 'string') {
        json(res, 400, errorEnvelope('validation_failed', 'The request body is not valid.', {
          repo: 'Required',
        }))
        return
      }
      taskCounter += 1
      const id = `agt_${taskCounter.toString(16).padStart(24, '0')}`
      const now = new Date().toISOString()
      const status = (record.status as AgentTask['status'] | undefined) ?? 'running'
      const task: AgentTask = {
        id,
        login,
        agent: typeof record.agent === 'string' ? record.agent : 'human',
        repo: record.repo,
        title: record.title,
        branch: typeof record.branch === 'string' ? record.branch : null,
        status,
        prNumber: typeof record.prNumber === 'number' ? record.prNumber : null,
        summary: typeof record.summary === 'string' ? record.summary : null,
        createdAt: now,
        updatedAt: now,
        events: [
          {
            at: now,
            message: typeof record.message === 'string' ? record.message : 'Task started',
            status,
          },
        ],
      }
      tasks.set(id, task)
      json(res, 201, task)
      return
    }

    const taskMatch = /^\/api\/agent\/tasks\/([^/]+)$/.exec(url.pathname)
    if (taskMatch !== null) {
      const id = decodeURIComponent(taskMatch[1] ?? '')
      const task = tasks.get(id)
      if (task === undefined) {
        json(res, 404, errorEnvelope('task_not_found', 'The agent task was not found.'))
        return
      }
      if (method === 'GET') {
        json(res, 200, task)
        return
      }
      if (method === 'PATCH') {
        const record = (body ?? {}) as Record<string, unknown>
        const now = new Date().toISOString()
        const next: AgentTask = { ...task, updatedAt: now, events: task.events.slice() }
        if (typeof record.status === 'string') next.status = record.status as AgentTask['status']
        if (typeof record.branch === 'string') next.branch = record.branch
        if (typeof record.prNumber === 'number') next.prNumber = record.prNumber
        if (record.prNumber === null) next.prNumber = null
        if (typeof record.summary === 'string') next.summary = record.summary === '' ? null : record.summary
        if (typeof record.message === 'string' || typeof record.status === 'string') {
          next.events.push({
            at: now,
            message:
              typeof record.message === 'string'
                ? record.message
                : `Status: ${next.status}`,
            status: (typeof record.status === 'string' ? record.status : null) as AgentTask['status'] | null,
          })
        }
        tasks.set(id, next)
        json(res, 200, next)
        return
      }
      json(res, 405, errorEnvelope('method_not_allowed', 'Method not allowed.'))
      return
    }

    if (method === 'POST' && url.pathname === '/api/agent/commands') {
      if (state.commandsFailureMode === 'destroy') {
        req.socket.destroy()
        return
      }
      if (state.commandsFailureMode === 'status500') {
        json(res, 500, errorEnvelope('internal_error', 'An unexpected error occurred.'))
        return
      }
      commandCounter += 1
      const record = (body ?? {}) as CreateCliCommandRequest
      commands.push(record)
      json(res, 201, {
        id: `cmd_${commandCounter.toString(16).padStart(24, '0')}`,
        login,
        actor: typeof record.agent === 'string' ? 'agent' : 'human',
        agent: typeof record.agent === 'string' ? record.agent : null,
        command: record.command,
        args: record.args ?? [],
        repo: record.repo ?? null,
        branch: record.branch ?? null,
        taskId: record.taskId ?? null,
        exitCode: record.exitCode ?? null,
        durationMs: record.durationMs ?? null,
        createdAt: new Date().toISOString(),
      })
      return
    }

    json(res, 404, errorEnvelope('not_found', 'The requested resource was not found.'))
  }

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, errorEnvelope('internal_error', 'Fake BFF failed.'))
      else res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  const url = `http://127.0.0.1:${address.port}`

  return {
    url,
    requests,
    commands,
    tasks,
    get requireAgent() {
      return state.requireAgent
    },
    set requireAgent(value: boolean) {
      state.requireAgent = value
    },
    get commandsFailureMode() {
      return state.commandsFailureMode
    },
    set commandsFailureMode(value: CommandsFailureMode) {
      state.commandsFailureMode = value
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export function usageRequests(bff: FakeBff): FakeRequest[] {
  return bff.requests.filter(
    (request) => request.method === 'POST' && request.path === '/api/agent/commands',
  )
}

export async function readTextFile(file: string): Promise<string> {
  return readFile(file, 'utf8')
}
