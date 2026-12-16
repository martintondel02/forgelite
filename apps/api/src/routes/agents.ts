import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type {
  AgentTask,
  AgentTaskListResponse,
  AgentTaskStatus,
  AgentWhoAmIResponse,
  CliActor,
  CliCommandListResponse,
  CliCommandRecord,
} from '@opengit/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { ForgejoHttpError } from '../forgejo/client.js'
import { parseJsonBody } from '../lib/request.js'
import {
  readParam,
  readQueryString,
  repoApiPath,
} from '../lib/validation.js'
import {
  AGENT_TASK_STATUS_VALUES,
  DEFAULT_AGENT_TASK_LIST_LIMIT,
  MAX_AGENT_TASK_EVENTS,
  MAX_AGENT_TASK_LIST_LIMIT,
} from '../auth/agent-task-store.js'
import {
  CLI_COMMAND_PATTERN,
  DEFAULT_CLI_COMMAND_LIST_LIMIT,
  MAX_CLI_COMMAND_ARG_LENGTH,
  MAX_CLI_COMMAND_ARGS,
  MAX_CLI_COMMAND_LENGTH,
  MAX_CLI_COMMAND_LIST_LIMIT,
  hasCliCommandControlCharacters,
} from '../auth/cli-command-store.js'

/**
 * Coding-agent task reporting (`/agents`).
 *
 * Two very different auth models share this file:
 *  - Browser routes under `/api/agents/*` use the normal session cookie and
 *    the global CSRF hook. A session only ever sees/removes tasks owned by its
 *    own verified Forgejo login.
 *  - Agent routes under `/api/agent/*` authenticate exclusively with a Forgejo
 *    personal access token in `Authorization: Bearer <pat>` and deliberately
 *    ignore session cookies. The token is verified live against Forgejo
 *    `GET /api/v1/user` on each cache miss; it is never stored, logged or
 *    echoed, and is not forwarded to the identity-scoped Forgejo calls used for
 *    repository access checks. The agent mutation routes (`/api/agent/tasks`,
 *    `/api/agent/tasks/:id` for PATCH and `/api/agent/commands`) are the only
 *    CSRF/session exemptions (see `lib/agent-paths.ts` and
 *    `plugins/security.ts`) because agents have no session or CSRF token; the
 *    routes themselves enforce the Bearer token. Session-only browser routes
 *    under `/api/agents/*` remain session + CSRF protected.
 *
 * Git/PR work happens outside the BFF (plain git + Forgejo AGit
 * `refs/for/<base>/<topic>`); the BFF only stores and reports task progress
 * and CLI usage. CLI usage attribution (actor/agent) is self-declared by the
 * caller; the token authenticates only the owning login. The CLI redacts
 * secrets before reporting, and the BFF never receives the PAT in a record.
 */

const TASK_ID_PATTERN = /^agt_[a-f0-9]{24}$/
/** `owner/name`, one safe path segment each (same bounds as repository routes). */
const REPO_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** Printable ASCII token shape for a Bearer credential (whitespace excluded). */
const BEARER_PATTERN = /^Bearer ([\x21-\x7e]+)$/i
/** Conservative safe branch/topic characters plus git ref shape checks. */
const BRANCH_CHARACTERS = /^[A-Za-z0-9._/@+-]+$/

const MAX_PR_NUMBER = 9_999_999
const MAX_SUMMARY_LENGTH = 2_000
const MAX_MESSAGE_LENGTH = 500
const MAX_BRANCH_LENGTH = 200

const statusSchema = z.enum(AGENT_TASK_STATUS_VALUES)
const repoSchema = z
  .string()
  .min(1)
  .max(201)
  .regex(REPO_PATTERN, 'Expected "owner/name" with safe repository names.')

function isSafeBranch(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= MAX_BRANCH_LENGTH &&
    BRANCH_CHARACTERS.test(value) &&
    !value.startsWith('-') &&
    !value.startsWith('.') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.endsWith('.') &&
    !value.endsWith('.lock') &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.includes('@{') &&
    value !== '@'
  )
}

const branchSchema = z
  .string()
  .min(1)
  .max(MAX_BRANCH_LENGTH)
  .refine(isSafeBranch, 'The branch/topic is not a safe Git ref.')

const messageSchema = z.string().trim().min(1).max(MAX_MESSAGE_LENGTH)
const summarySchema = z
  .string()
  .trim()
  .max(MAX_SUMMARY_LENGTH)
  .transform((value) => (value.length > 0 ? value : null))
const prNumberSchema = z.number().int().min(1).max(MAX_PR_NUMBER)

const createTaskSchema = z
  .object({
    agent: z.string().trim().min(1).max(60),
    repo: repoSchema,
    title: z.string().trim().min(1).max(160),
    branch: branchSchema.optional(),
    status: statusSchema.default('running'),
    prNumber: prNumberSchema.optional(),
    summary: summarySchema.optional(),
    message: messageSchema.optional(),
  })
  .strict()

const updateTaskSchema = z
  .object({
    status: statusSchema.optional(),
    branch: branchSchema.optional(),
    prNumber: prNumberSchema.nullable().optional(),
    summary: summarySchema.optional(),
    message: messageSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.status !== undefined ||
      value.branch !== undefined ||
      value.prNumber !== undefined ||
      value.summary !== undefined ||
      value.message !== undefined,
    { message: 'At least one task field is required.' },
  )

type CreateTaskBody = z.infer<typeof createTaskSchema>
type UpdateTaskBody = z.infer<typeof updateTaskSchema>

const commandArgSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_CLI_COMMAND_ARG_LENGTH)
  .refine(
    (value) => !hasCliCommandControlCharacters(value),
    'Arguments must contain only printable characters.',
  )

const commandSchema = z
  .string()
  .min(1)
  .max(MAX_CLI_COMMAND_LENGTH)
  .regex(
    CLI_COMMAND_PATTERN,
    'Expected a safe command path such as "task start" or "pr create".',
  )
  .refine(
    (value) => value === value.trim(),
    'The command must not start or end with whitespace.',
  )

const createCommandSchema = z
  .object({
    command: commandSchema,
    args: z.array(commandArgSchema).max(MAX_CLI_COMMAND_ARGS).optional(),
    agent: z.string().trim().min(1).max(60).optional(),
    repo: repoSchema.optional(),
    branch: branchSchema.optional(),
    taskId: z
      .string()
      .regex(TASK_ID_PATTERN, 'Expected a valid agent task id.')
      .optional(),
    exitCode: z.number().int().min(-128).max(255).optional(),
    durationMs: z.number().int().min(0).max(86_400_000).optional(),
  })
  .strict()

type CreateCommandBody = z.infer<typeof createCommandSchema>

function readAgentTaskId(params: unknown): string {
  const raw = readParam(params, 'id')
  if (raw === undefined || !TASK_ID_PATTERN.test(raw)) {
    throw new ApiError(400, 'invalid_task_id', 'The agent task id is not valid.')
  }
  return raw
}

/** Clamp `limit` to 1..100; absent/invalid values use the default 50. */
function readTaskLimit(query: unknown): number {
  const raw = readQueryString(query, 'limit')
  if (raw === undefined || raw.trim() === '') return DEFAULT_AGENT_TASK_LIST_LIMIT
  const parsed = Number(raw.trim())
  if (!Number.isFinite(parsed)) return DEFAULT_AGENT_TASK_LIST_LIMIT
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_AGENT_TASK_LIST_LIMIT)
}

/** Clamp the CLI command list limit to 1..200; default 100. */
function readCliCommandLimit(query: unknown): number {
  const raw = readQueryString(query, 'limit')
  if (raw === undefined || raw.trim() === '') return DEFAULT_CLI_COMMAND_LIST_LIMIT
  const parsed = Number(raw.trim())
  if (!Number.isFinite(parsed)) return DEFAULT_CLI_COMMAND_LIST_LIMIT
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_CLI_COMMAND_LIST_LIMIT)
}

function readCliCommandQuery(query: unknown): {
  limit: number
  taskId?: string
  actor?: CliActor
} {
  const taskId = readQueryString(query, 'taskId')
  if (taskId !== undefined && !TASK_ID_PATTERN.test(taskId)) {
    throw new ApiError(400, 'validation_failed', 'The request query is not valid.', {
      taskId: 'Expected a valid agent task id.',
    })
  }
  const actor = readQueryString(query, 'actor')
  if (actor !== undefined && actor !== 'agent' && actor !== 'human') {
    throw new ApiError(400, 'validation_failed', 'The request query is not valid.', {
      actor: 'Expected "agent" or "human".',
    })
  }
  return {
    limit: readCliCommandLimit(query),
    ...(taskId === undefined ? {} : { taskId }),
    ...(actor === undefined ? {} : { actor }),
  }
}

function readBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization
  if (typeof header !== 'string') return null
  const match = BEARER_PATTERN.exec(header)
  return match?.[1] ?? null
}

/**
 * Bearer-only agent authentication. Session cookies are intentionally ignored
 * here; a browser session alone is never enough for `/api/agent/*`.
 */
async function requireAgentLogin(
  services: Services,
  request: FastifyRequest,
  options: { fresh?: boolean } = {},
): Promise<string> {
  const token = readBearerToken(request)
  if (token === null) {
    throw new ApiError(401, 'agent_unauthorized', 'A valid agent token is required.')
  }
  const verified = await services.agentTokens.verify(token, options)
  if (verified === null) {
    throw new ApiError(401, 'agent_unauthorized', 'A valid agent token is required.')
  }
  return verified.login
}

/**
 * Verify repository access as the token's verified login (identity-scoped
 * Forgejo call using X-WEBAUTH-USER, never the inbound Authorization header).
 * 403/404 fail closed as a non-enumerating `404 repo_not_found`; any other
 * upstream failure is a 502. Forgejo remains the permission authority.
 */
async function assertRepoAccess(services: Services, login: string, repo: string): Promise<void> {
  const separator = repo.indexOf('/')
  const owner = repo.slice(0, separator)
  const name = repo.slice(separator + 1)
  try {
    await services.forgejo({ login }).get<unknown>(repoApiPath(owner, name))
  } catch (error) {
    if (error instanceof ForgejoHttpError && (error.status === 403 || error.status === 404)) {
      throw new ApiError(
        404,
        'repo_not_found',
        'The repository was not found or is not accessible to this token.',
      )
    }
    throw new ApiError(
      502,
      'upstream_unavailable',
      'Could not verify repository access with Forgejo.',
      undefined,
      error instanceof ForgejoHttpError ? error.status : undefined,
    )
  }
}

/** Always advance `updatedAt` by at least 1 ms so a PATCH is observable. */
function nextUpdatedAt(previous: string): string {
  const previousMs = Date.parse(previous)
  const now = Date.now()
  const next = Number.isFinite(previousMs) && now <= previousMs ? previousMs + 1 : now
  return new Date(next).toISOString()
}

export function registerAgentRoutes(app: FastifyInstance, services: Services): void {
  // ── GET /api/agents/tasks (browser session) ──────────────────────────────
  app.get('/api/agents/tasks', async (request, reply) => {
    const session = requireSession(request)
    const limit = readTaskLimit(request.query)
    const items = await services.agentTasks.list(session.record.login, limit)
    reply.header('cache-control', 'no-store')
    const body: AgentTaskListResponse = {
      items,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── DELETE /api/agents/tasks/:id (browser session + CSRF) ────────────────
  app.delete('/api/agents/tasks/:id', async (request, reply) => {
    const session = requireSession(request)
    const id = readAgentTaskId(request.params)
    const removed = await services.agentTasks.remove(session.record.login, id)
    if (!removed) {
      throw new ApiError(404, 'task_not_found', 'The agent task was not found.')
    }
    return reply.code(204).send()
  })

  // ── POST /api/agent/tasks (agent Bearer token) ───────────────────────────
  app.post('/api/agent/tasks', async (request, reply) => {
    const login = await requireAgentLogin(services, request, { fresh: true })
    const body = parseJsonBody<CreateTaskBody>(request, createTaskSchema)
    await assertRepoAccess(services, login, body.repo)

    const now = new Date().toISOString()
    const status: AgentTaskStatus = body.status
    const task: AgentTask = {
      id: `agt_${randomBytes(12).toString('hex')}`,
      login,
      agent: body.agent,
      repo: body.repo,
      title: body.title,
      branch: body.branch ?? null,
      status,
      prNumber: body.prNumber ?? null,
      summary: body.summary ?? null,
      createdAt: now,
      updatedAt: now,
      events: [
        {
          at: now,
          message: body.message ?? 'Task started',
          status,
        },
      ],
    }
    await services.agentTasks.save(task)
    reply.header('cache-control', 'no-store')
    return reply.code(201).send(task)
  })

  // ── GET /api/agent/tasks/:id (agent Bearer token, own task only) ────────
  app.get('/api/agent/tasks/:id', async (request, reply) => {
    const login = await requireAgentLogin(services, request)
    const id = readAgentTaskId(request.params)
    const task = await services.agentTasks.get(login, id)
    if (!task) {
      throw new ApiError(404, 'task_not_found', 'The agent task was not found.')
    }
    reply.header('cache-control', 'no-store')
    return task
  })

  // ── POST /api/agent/commands (agent Bearer token) ────────────────────────
  app.post('/api/agent/commands', async (request, reply) => {
    const login = await requireAgentLogin(services, request, { fresh: true })
    const body = parseJsonBody<CreateCommandBody>(request, createCommandSchema)

    // A reported task id must belong to the verified login. No Forgejo
    // repository call is needed for usage records.
    if (body.taskId !== undefined) {
      const task = await services.agentTasks.get(login, body.taskId)
      if (!task) {
        throw new ApiError(404, 'task_not_found', 'The agent task was not found.')
      }
    }

    const actor: CliActor = body.agent !== undefined ? 'agent' : 'human'
    const record: CliCommandRecord = {
      id: `cmd_${randomBytes(12).toString('hex')}`,
      login,
      actor,
      agent: body.agent ?? null,
      command: body.command,
      args: body.args ?? [],
      repo: body.repo ?? null,
      branch: body.branch ?? null,
      taskId: body.taskId ?? null,
      exitCode: body.exitCode ?? null,
      durationMs: body.durationMs ?? null,
      createdAt: new Date().toISOString(),
    }
    await services.cliCommands.save(record)
    reply.header('cache-control', 'no-store')
    return reply.code(201).send(record)
  })

  // ── PATCH /api/agent/tasks/:id (agent Bearer token, own task only) ───────
  app.patch('/api/agent/tasks/:id', async (request, reply) => {
    const login = await requireAgentLogin(services, request, { fresh: true })
    const id = readAgentTaskId(request.params)
    const body = parseJsonBody<UpdateTaskBody>(request, updateTaskSchema)

    const existing = await services.agentTasks.get(login, id)
    if (!existing) {
      throw new ApiError(404, 'task_not_found', 'The agent task was not found.')
    }
    await assertRepoAccess(services, login, existing.repo)

    const updatedAt = nextUpdatedAt(existing.updatedAt)
    const events = [...existing.events]
    const next: AgentTask = {
      ...existing,
      updatedAt,
      events,
    }
    if (body.status !== undefined) next.status = body.status
    if (body.branch !== undefined) next.branch = body.branch
    if (body.prNumber !== undefined) next.prNumber = body.prNumber
    if (body.summary !== undefined) next.summary = body.summary

    if (body.message !== undefined || body.status !== undefined) {
      const message =
        body.message ?? `Status: ${body.status ?? next.status}`
      events.push({ at: updatedAt, message, status: body.status ?? null })
      if (events.length > MAX_AGENT_TASK_EVENTS) {
        next.events = events.slice(events.length - MAX_AGENT_TASK_EVENTS)
      }
    }

    await services.agentTasks.save(next)
    reply.header('cache-control', 'no-store')
    return next
  })

  // ── GET /api/agent/tasks (agent Bearer token) ────────────────────────────
  app.get('/api/agent/tasks', async (request, reply) => {
    const login = await requireAgentLogin(services, request)
    const limit = readTaskLimit(request.query)
    const items = await services.agentTasks.list(login, limit)
    reply.header('cache-control', 'no-store')
    const body: AgentTaskListResponse = {
      items,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/agent/whoami (agent Bearer token) ───────────────────────────
  app.get('/api/agent/whoami', async (request, reply) => {
    const login = await requireAgentLogin(services, request)
    reply.header('cache-control', 'no-store')
    const body: AgentWhoAmIResponse = { login }
    return body
  })

  // ── GET /api/agents/commands (browser session) ───────────────────────────
  app.get('/api/agents/commands', async (request, reply) => {
    const session = requireSession(request)
    const query = readCliCommandQuery(request.query)
    const items = await services.cliCommands.list(session.record.login, query)
    reply.header('cache-control', 'no-store')
    const body: CliCommandListResponse = {
      items,
      generatedAt: new Date().toISOString(),
    }
    return body
  })
}
