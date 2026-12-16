/**
 * Command implementations.
 *
 * Handlers receive a prepared context (parsed options, env, API client) and
 * return a process exit code. Expected git failures are reported here because
 * they have command-specific output and exit codes; API/config/validation
 * failures throw and the runner prints them (and still reports usage).
 */

import path from 'node:path'
import { ApiClient } from './api.ts'
import type { CommandName, CommandOptions } from './args.ts'
import {
  isSafeBranchName,
  isSafeRepoName,
  resolveGitAuth,
  resolveGitUrl,
  resolveRepoEnv,
  resolveTaskIdEnv,
} from './config.ts'
import {
  ApiError,
  ConfigError,
  UsageError,
  redactSecrets,
} from './errors.ts'
import {
  formatStatus,
  formatTaskDetails,
  formatTaskList,
} from './format.ts'
import {
  buildAgitPushArgs,
  buildCloneArgs,
  buildCommitArgs,
  buildCommitMessages,
  buildGitEnv,
  encodeAgitDescription,
  ensureLocalGitIdentity,
  fallbackGitIdentity,
  generateTopic,
  getCurrentBranch,
  getDefaultBase,
  getGitConfigValue,
  inferRepoFromRemote,
  parsePrNumber,
  runGit,
  sanitizeTopic,
} from './git.ts'
import {
  deleteState,
  readState,
  writeState,
} from './state.ts'
import type { StateRead } from './state.ts'
import type {
  AgentTask,
  Connection,
  CreateAgentTaskRequest,
  OpengitState,
  RawEnv,
  UpdateAgentTaskRequest,
} from './types.ts'

export interface UsageMeta {
  taskId?: string
  repo?: string
  branch?: string
  /** False when the command must not be reported (e.g. unauthenticated status). */
  report: boolean
}

export interface CommandContext {
  command: CommandName
  options: CommandOptions
  env: RawEnv
  cwd: string
  out: (text: string) => void
  err: (text: string) => void
  api: ApiClient | undefined
  connection: Connection | undefined
  agent: string | undefined
  noUsage: boolean
  debug: boolean
  fetchImpl: typeof fetch | undefined
  usage: UsageMeta
  usageTimeoutMs: number
}

function printLine(ctx: CommandContext, text: string): void {
  ctx.out(`${text}\n`)
}

function printJson(ctx: CommandContext, value: unknown): void {
  ctx.out(`${JSON.stringify(value)}\n`)
}

function withTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function redactForContext(ctx: CommandContext, text: string): string {
  return redactSecrets(text, [ctx.connection?.token, ctx.env.OPENGIT_TOKEN])
}

function noteUsage(
  ctx: CommandContext,
  meta: { taskId?: string; repo?: string; branch?: string },
): void {
  if (meta.taskId !== undefined) ctx.usage.taskId = meta.taskId
  if (meta.repo !== undefined) ctx.usage.repo = meta.repo
  if (meta.branch !== undefined) ctx.usage.branch = meta.branch
}

function requireApi(ctx: CommandContext): ApiClient {
  if (ctx.api === undefined) {
    throw new ConfigError('This command requires OPENGIT_URL and OPENGIT_TOKEN to be set.')
  }
  return ctx.api
}

function requireConnection(ctx: CommandContext): Connection {
  if (ctx.connection === undefined) {
    throw new ConfigError('This command requires OPENGIT_URL and OPENGIT_TOKEN to be set.')
  }
  return ctx.connection
}

async function loadState(ctx: CommandContext): Promise<StateRead | null> {
  const state = await readState(ctx.cwd, ctx.env)
  if (state?.warning !== undefined) ctx.err(`warning: ${state.warning}\n`)
  return state
}

/** Env repo for usage metadata only; a bad optional value must not fail the command. */
function usageRepoFromEnv(ctx: CommandContext): string | undefined {
  try {
    return resolveRepoEnv(ctx.env)
  } catch {
    return undefined
  }
}

/** Env task id for usage metadata only; validation errors are ignored. */
function usageTaskIdFromEnv(ctx: CommandContext): string | undefined {
  try {
    return resolveTaskIdEnv(ctx.env)
  } catch {
    return undefined
  }
}

function reportGitFailure(
  ctx: CommandContext,
  result: { stdout: string; stderr: string; exitCode: number },
  label: string,
): void {
  const text = result.stderr.trim().length > 0 ? result.stderr : result.stdout
  if (text.trim().length > 0) {
    ctx.err(withTrailingNewline(redactForContext(ctx, text)))
  } else {
    ctx.err(`error: git ${label} failed with exit code ${result.exitCode}.\n`)
  }
}

function printTaskOutcome(
  ctx: CommandContext,
  verb: string,
  task: AgentTask,
  fallbackId: string,
): void {
  if (ctx.options.json) {
    printJson(ctx, task)
    return
  }
  const id = typeof task.id === 'string' && task.id.length > 0 ? task.id : fallbackId
  const status = typeof task.status === 'string' ? task.status : 'unknown'
  const lines = [`Task ${id} ${verb} (status: ${status})`]
  if (typeof task.repo === 'string' && task.repo.length > 0) lines.push(`  Repo:    ${task.repo}`)
  if (typeof task.branch === 'string' && task.branch.length > 0) lines.push(`  Branch:  ${task.branch}`)
  if (typeof task.prNumber === 'number') lines.push(`  PR:      #${task.prNumber}`)
  if (typeof task.summary === 'string' && task.summary.length > 0) {
    lines.push(`  Summary: ${task.summary}`)
  }
  printLine(ctx, lines.join('\n'))
}

function isAgentRequiredError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.status !== 400 || error.code !== 'validation_failed') return false
  const fieldErrors = error.fieldErrors
  return (
    fieldErrors !== null &&
    typeof fieldErrors === 'object' &&
    Object.prototype.hasOwnProperty.call(fieldErrors, 'agent')
  )
}

async function handleStatus(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const connection = requireConnection(ctx)

  let login: string
  try {
    const whoami = await api.whoami()
    login = whoami.login
  } catch (error) {
    // "Log status when authenticated": do not report a failed whoami.
    ctx.usage.report = false
    throw error
  }

  const gitUrl = resolveGitUrl(ctx.env, { require: false })
  const state = await loadState(ctx)
  const envRepo = resolveRepoEnv(ctx.env)
  const repo =
    envRepo ?? state?.state.repo ?? (await inferRepoFromRemote(ctx.cwd, ctx.env))
  const envTask = resolveTaskIdEnv(ctx.env)
  const taskId = envTask ?? state?.state.taskId
  const taskSource =
    envTask !== undefined ? 'env' : state?.state.taskId !== undefined ? 'state' : undefined
  noteUsage(ctx, { repo, branch: state?.state.branch, taskId })

  if (ctx.options.json) {
    printJson(ctx, {
      url: connection.url,
      login,
      agentMode: ctx.agent !== undefined,
      agent: ctx.agent ?? null,
      repo: repo ?? null,
      gitUrl: gitUrl ?? null,
      taskId: taskId ?? null,
      taskSource: taskSource ?? null,
      usage: !ctx.noUsage,
    })
    return 0
  }

  printLine(
    ctx,
    formatStatus({
      url: connection.url,
      login,
      ...(ctx.agent !== undefined ? { agent: ctx.agent } : {}),
      ...(repo !== undefined ? { repo } : {}),
      ...(gitUrl !== undefined ? { gitUrl } : {}),
      ...(taskId !== undefined ? { taskId } : {}),
      ...(taskSource !== undefined ? { taskSource } : {}),
      usage: !ctx.noUsage,
    }),
  )
  return 0
}

async function handleClone(ctx: CommandContext): Promise<number> {
  const gitUrl = resolveGitUrl(ctx.env, { require: true })
  if (gitUrl === undefined) throw new ConfigError('OPENGIT_GIT_URL is required for clone.')

  let repo: string | undefined
  if (ctx.options.repoArg !== undefined) {
    if (!isSafeRepoName(ctx.options.repoArg)) {
      throw new UsageError('Repository must be "owner/name" using safe repository name characters.')
    }
    repo = ctx.options.repoArg
  } else {
    repo = resolveRepoEnv(ctx.env)
  }
  if (repo === undefined) {
    throw new ConfigError(
      'Missing repository. Pass owner/repo or set OPENGIT_REPO=owner/name.',
    )
  }
  const repoName = repo.split('/')[1] ?? repo
  const dir = ctx.options.dir ?? repoName
  const target = path.resolve(ctx.cwd, dir)
  const url = `${gitUrl}/${repo}.git`
  noteUsage(ctx, { repo })

  const auth = resolveGitAuth(ctx.env)
  const useCredentials = auth.token !== undefined
  const args = buildCloneArgs({ url, dir, useCredentials })
  const env = buildGitEnv(ctx.env, auth)
  const result = await runGit(args, { cwd: ctx.cwd, env })
  if (result.exitCode !== 0) {
    reportGitFailure(ctx, result, 'clone')
    return result.exitCode !== 0 ? result.exitCode : 1
  }
  // Agents on fresh machines often lack a git identity; configure the missing
  // fields locally so plain `git commit` works too. Existing config wins.
  await ensureLocalGitIdentity(target, ctx.env)

  if (ctx.options.json) {
    printJson(ctx, { cloned: true, repo, dir: target, url })
  } else {
    printLine(ctx, `Cloned ${repo} into ${target}`)
  }
  return 0
}

async function handleTaskStart(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const title = ctx.options.title
  if (title === undefined) throw new UsageError('Missing required option --title.')
  const branch = ctx.options.branch
  const message = ctx.options.message

  let repo = resolveRepoEnv(ctx.env)
  if (repo === undefined) repo = await inferRepoFromRemote(ctx.cwd, ctx.env)
  if (repo === undefined) {
    throw new ConfigError(
      "Could not determine the repository. Set OPENGIT_REPO=owner/name or run inside a git checkout with an 'origin' remote.",
    )
  }
  noteUsage(ctx, { repo, ...(branch !== undefined ? { branch } : {}) })

  const baseBody: CreateAgentTaskRequest = { repo, title }
  if (branch !== undefined) baseBody.branch = branch
  if (message !== undefined) baseBody.message = message

  let task: AgentTask
  try {
    task = await api.createTask(
      ctx.agent !== undefined ? { ...baseBody, agent: ctx.agent } : baseBody,
    )
  } catch (error) {
    // The brief says to send `agent` only in agent mode, while the current BFF
    // schema requires it. Keep human mode working: if the server complains
    // specifically about a missing agent, retry once with the display name
    // "human". Usage attribution remains human (no agent field) either way.
    if (ctx.agent === undefined && isAgentRequiredError(error)) {
      task = await api.createTask({ ...baseBody, agent: 'human' })
    } else {
      throw error
    }
  }

  const taskRepo = typeof task.repo === 'string' && task.repo.length > 0 ? task.repo : repo
  noteUsage(ctx, {
    taskId: task.id,
    repo: taskRepo,
    ...(typeof task.branch === 'string' ? { branch: task.branch } : {}),
  })

  const state = await loadState(ctx)
  if (state === null) {
    ctx.err('note: not inside a git repository; task state was not saved.\n')
  } else {
    try {
      const next: OpengitState = { taskId: task.id, repo: taskRepo }
      if (typeof task.branch === 'string' && task.branch.length > 0) next.branch = task.branch
      else if (branch !== undefined) next.branch = branch
      if (typeof task.prNumber === 'number') next.prNumber = task.prNumber
      await writeState(state, next)
    } catch (error) {
      ctx.err(
        `warning: could not save task state: ${redactForContext(ctx, errorMessage(error))}\n`,
      )
    }
  }

  printTaskOutcome(ctx, 'started', task, task.id)
  return 0
}

interface TaskResolution {
  taskId: string
  state: StateRead | null
  source: 'flag' | 'env' | 'state'
}

async function resolveTaskId(
  ctx: CommandContext,
  explicitFlag: string | undefined,
): Promise<TaskResolution> {
  const state = await loadState(ctx)
  if (explicitFlag !== undefined) return { taskId: explicitFlag, state, source: 'flag' }
  const envTask = resolveTaskIdEnv(ctx.env)
  if (envTask !== undefined) return { taskId: envTask, state, source: 'env' }
  if (state?.state.taskId !== undefined) {
    return { taskId: state.state.taskId, state, source: 'state' }
  }
  throw new ConfigError(
    "No active task. Pass --task <id>, set OPENGIT_TASK_ID, or start a task with 'opengit task start' inside the repository.",
  )
}

async function handleTaskUpdate(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const resolution = await resolveTaskId(ctx, ctx.options.task)
  const { taskId, state } = resolution
  // State belongs to the active task only. Updating some other task via
  // --task/OPENGIT_TASK_ID must never rewrite the active task's id, PR or
  // branch in .git/opengit/state.json.
  const activeState = state !== null && state.state.taskId === taskId ? state : null
  const envRepo = usageRepoFromEnv(ctx)
  noteUsage(ctx, {
    taskId,
    ...(envRepo !== undefined ? { repo: envRepo } : activeState?.state.repo !== undefined ? { repo: activeState.state.repo } : {}),
    ...(ctx.options.branch !== undefined
      ? { branch: ctx.options.branch }
      : activeState?.state.branch !== undefined
        ? { branch: activeState.state.branch }
        : {}),
  })

  const body: UpdateAgentTaskRequest = {}
  if (ctx.options.status !== undefined) body.status = ctx.options.status
  if (ctx.options.pr !== undefined) body.prNumber = ctx.options.pr
  if (ctx.options.summary !== undefined) body.summary = ctx.options.summary
  if (ctx.options.message !== undefined) body.message = ctx.options.message
  if (ctx.options.branch !== undefined) body.branch = ctx.options.branch

  const task = await api.updateTask(taskId, body)
  noteUsage(ctx, {
    taskId: task.id !== undefined && task.id.length > 0 ? task.id : taskId,
    ...(typeof task.repo === 'string' && task.repo.length > 0 ? { repo: task.repo } : {}),
    ...(typeof task.branch === 'string' && task.branch.length > 0 ? { branch: task.branch } : {}),
  })

  if (activeState !== null && (body.prNumber !== undefined || body.branch !== undefined)) {
    try {
      const next: OpengitState = { ...activeState.state, taskId }
      const repo = envRepo ?? activeState.state.repo ?? (typeof task.repo === 'string' ? task.repo : undefined)
      if (repo !== undefined) next.repo = repo
      if (typeof body.prNumber === 'number') next.prNumber = body.prNumber
      if (body.branch !== undefined) next.branch = body.branch
      await writeState(activeState, next)
    } catch (error) {
      ctx.err(
        `warning: could not update task state: ${redactForContext(ctx, errorMessage(error))}\n`,
      )
    }
  }

  printTaskOutcome(ctx, 'updated', task, taskId)
  return 0
}

async function handleTaskDone(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const resolution = await resolveTaskId(ctx, ctx.options.task)
  const { taskId, state } = resolution
  // Only the active task's state is eligible to supply the default PR or be
  // cleared. Completing some other task (--task B / OPENGIT_TASK_ID=B) must
  // leave the active task's state untouched.
  const activeState = state !== null && state.state.taskId === taskId ? state : null
  const envRepo = usageRepoFromEnv(ctx)
  noteUsage(ctx, {
    taskId,
    ...(envRepo !== undefined ? { repo: envRepo } : activeState?.state.repo !== undefined ? { repo: activeState.state.repo } : {}),
    ...(activeState?.state.branch !== undefined ? { branch: activeState.state.branch } : {}),
  })

  const body: UpdateAgentTaskRequest = { status: 'completed' }
  if (ctx.options.pr !== undefined) {
    body.prNumber = ctx.options.pr
  } else if (activeState?.state.prNumber !== undefined) {
    // As documented, --pr defaults to the PR number saved for the active task.
    body.prNumber = activeState.state.prNumber
  }
  if (ctx.options.summary !== undefined) body.summary = ctx.options.summary
  if (ctx.options.message !== undefined) body.message = ctx.options.message

  const task = await api.updateTask(taskId, body)
  noteUsage(ctx, {
    taskId: task.id !== undefined && task.id.length > 0 ? task.id : taskId,
    ...(typeof task.repo === 'string' && task.repo.length > 0 ? { repo: task.repo } : {}),
    ...(typeof task.branch === 'string' && task.branch.length > 0 ? { branch: task.branch } : {}),
  })

  // Completing the active task clears the local task state (the file is removed).
  if (activeState !== null) {
    try {
      await deleteState(activeState)
    } catch (error) {
      ctx.err(
        `warning: task completed but local task state could not be cleared: ${redactForContext(ctx, errorMessage(error))}\n`,
      )
    }
  }

  printTaskOutcome(ctx, 'completed', task, taskId)
  return 0
}

async function handleTaskList(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const limit = ctx.options.limit ?? 50
  const response = await api.listTasks(limit)
  if (ctx.options.json) {
    printJson(ctx, response)
  } else {
    printLine(ctx, formatTaskList(response))
  }
  return 0
}

async function handleTaskShow(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const resolution = await resolveTaskId(ctx, ctx.options.task)
  const { taskId, state } = resolution
  noteUsage(ctx, {
    taskId,
    ...(state?.state.repo !== undefined ? { repo: state.state.repo } : {}),
    ...(state?.state.branch !== undefined ? { branch: state.state.branch } : {}),
  })
  const task = await api.getTask(taskId)
  noteUsage(ctx, {
    taskId: task.id !== undefined && task.id.length > 0 ? task.id : taskId,
    ...(typeof task.repo === 'string' && task.repo.length > 0 ? { repo: task.repo } : {}),
    ...(typeof task.branch === 'string' && task.branch.length > 0 ? { branch: task.branch } : {}),
  })
  if (ctx.options.json) printJson(ctx, task)
  else printLine(ctx, formatTaskDetails(task))
  return 0
}

async function handlePrCreate(ctx: CommandContext): Promise<number> {
  const api = requireApi(ctx)
  const connection = requireConnection(ctx)
  const state = await loadState(ctx)
  if (state === null) {
    throw new ConfigError("Not a git repository. Run 'opengit pr create' inside a checkout.")
  }
  const remote = ctx.options.remote ?? 'origin'
  const envRepo = resolveRepoEnv(ctx.env)
  const repo =
    envRepo ?? state.state.repo ?? (await inferRepoFromRemote(ctx.cwd, ctx.env, remote))
  if (repo === undefined) {
    throw new ConfigError(
      "Could not determine the repository. Set OPENGIT_REPO=owner/name or configure an 'origin' remote.",
    )
  }
  if (!isSafeRepoName(repo)) {
    throw new ConfigError('The repository must be owner/name using safe repository name characters.')
  }

  let base: string
  if (ctx.options.base !== undefined) base = ctx.options.base
  else if (state.state.base !== undefined) base = state.state.base
  else base = (await getDefaultBase(ctx.cwd, ctx.env, remote)) ?? 'main'
  if (!isSafeBranchName(base)) {
    throw new ConfigError(`The base branch is not a safe Git ref: ${base}`)
  }

  const baseTopic = sanitizeTopic(base)
  let topic: string
  if (ctx.options.topic !== undefined) {
    topic = sanitizeTopic(ctx.options.topic)
    if (topic === '') {
      throw new UsageError(
        '--topic must contain at least one safe character ([A-Za-z0-9._-]); max 80 characters.',
      )
    }
    if (topic === baseTopic) {
      throw new UsageError(`--topic must not be the same as the base branch (${base}).`)
    }
  } else if (state.state.topic !== undefined) {
    const savedTopic = sanitizeTopic(state.state.topic)
    // A saved topic equal to the base (for example from an older CLI or a
    // branch reused as the base) is never reused as `refs/for/<base>/<base>`.
    topic = savedTopic !== '' && savedTopic !== baseTopic ? savedTopic : generateTopic()
  } else {
    const branch = await getCurrentBranch(ctx.cwd, ctx.env)
    const branchTopic = branch !== undefined ? sanitizeTopic(branch) : ''
    // Never reuse the base branch name as an AGit topic: an agent that commits
    // locally on `main` should still open a distinct PR topic rather than
    // `refs/for/main/main`.
    topic = branchTopic !== '' && branchTopic !== baseTopic ? branchTopic : generateTopic()
  }

  const activeTaskId = usageTaskIdFromEnv(ctx) ?? state.state.taskId
  noteUsage(ctx, {
    repo,
    branch: topic,
    ...(activeTaskId !== undefined ? { taskId: activeTaskId } : {}),
  })

  const auth = resolveGitAuth(ctx.env, { requireToken: true })
  const token = auth.token ?? connection.token
  const title = ctx.options.title
  if (title === undefined) throw new UsageError('Missing required option --title.')
  const description =
    ctx.options.description !== undefined && ctx.options.description.trim() !== ''
      ? ctx.options.description
      : undefined

  const args = buildAgitPushArgs({
    remote,
    base,
    topic,
    title,
    ...(description !== undefined ? { description } : {}),
    force: ctx.options.force,
    useCredentials: token !== undefined,
  })
  const gitEnv = buildGitEnv(ctx.env, {
    ...(token !== undefined ? { token } : {}),
    ...(auth.user !== undefined ? { user: auth.user } : {}),
  })
  const result = await runGit(args, { cwd: ctx.cwd, env: gitEnv })
  if (result.exitCode !== 0) {
    reportGitFailure(ctx, result, 'push')
    return result.exitCode !== 0 ? result.exitCode : 1
  }

  const combined = `${result.stdout}\n${result.stderr}`
  const prNumber = parsePrNumber(combined)

  try {
    const next: OpengitState = { ...state.state, repo, base, topic }
    if (activeTaskId !== undefined) next.taskId = activeTaskId
    if (prNumber !== null) next.prNumber = prNumber
    else delete next.prNumber
    await writeState(state, next)
  } catch (error) {
    ctx.err(
      `warning: could not save PR state: ${redactForContext(ctx, errorMessage(error))}\n`,
    )
  }

  let taskUpdated = false
  if (prNumber !== null && activeTaskId !== undefined) {
    try {
      await api.updateTask(activeTaskId, {
        prNumber,
        message: `Opened pull request #${prNumber}`,
      })
      taskUpdated = true
    } catch (error) {
      ctx.err(
        `warning: pull request #${prNumber} was created, but task ${activeTaskId} could not be updated: ${redactForContext(ctx, errorMessage(error))}\n`,
      )
    }
  }

  const prUrl =
    prNumber !== null
      ? `${connection.url}/repos/${repo}/pull/${prNumber}`
      : null

  if (ctx.options.json) {
    printJson(ctx, {
      repo,
      base,
      topic,
      prNumber,
      url: prUrl,
      taskId: activeTaskId ?? null,
      taskUpdated,
    })
  } else if (prNumber !== null && prUrl !== null) {
    printLine(ctx, `Opened pull request #${prNumber}: ${prUrl}`)
  } else {
    ctx.err(
      `warning: pushed to refs/for/${base}/${topic} but no pull request number was found in the git output.\n`,
    )
    const output = combined.trim()
    if (output.length > 0) ctx.err(withTrailingNewline(redactForContext(ctx, output)))
  }
  return 0
}

async function handleCommit(ctx: CommandContext): Promise<number> {
  const state = await loadState(ctx)
  const envRepo = usageRepoFromEnv(ctx)
  const repo =
    envRepo ??
    state?.state.repo ??
    (await inferRepoFromRemote(ctx.cwd, ctx.env))
  const branch = await getCurrentBranch(ctx.cwd, ctx.env)
  const activeTaskId = usageTaskIdFromEnv(ctx) ?? state?.state.taskId
  noteUsage(ctx, {
    ...(repo !== undefined ? { repo } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(activeTaskId !== undefined ? { taskId: activeTaskId } : {}),
  })

  const messages = buildCommitMessages(ctx.options.messages, ctx.agent)
  const identityArgs: string[] = []
  const configuredName = await getGitConfigValue(ctx.cwd, ctx.env, 'user.name')
  const configuredEmail = await getGitConfigValue(ctx.cwd, ctx.env, 'user.email')
  if (configuredName === undefined || configuredEmail === undefined) {
    const fallback = fallbackGitIdentity(ctx.env)
    if (configuredName === undefined) identityArgs.push('-c', `user.name=${fallback.name}`)
    if (configuredEmail === undefined) identityArgs.push('-c', `user.email=${fallback.email}`)
  }
  const args = [
    ...identityArgs,
    ...buildCommitArgs({
      messages,
      all: ctx.options.all,
      paths: ctx.options.paths,
    }),
  ]
  const result = await runGit(args, { cwd: ctx.cwd, env: buildGitEnv(ctx.env) })
  if (result.exitCode !== 0) {
    reportGitFailure(ctx, result, 'commit')
    return result.exitCode !== 0 ? result.exitCode : 1
  }

  if (ctx.options.json) {
    printJson(ctx, { committed: true })
  } else {
    if (result.stdout.length > 0) {
      ctx.out(withTrailingNewline(redactForContext(ctx, result.stdout)))
    }
    if (result.stderr.length > 0) {
      ctx.err(withTrailingNewline(redactForContext(ctx, result.stderr)))
    }
  }
  return 0
}

export async function executeCommand(ctx: CommandContext): Promise<number> {
  switch (ctx.command) {
    case 'status':
      return handleStatus(ctx)
    case 'clone':
      return handleClone(ctx)
    case 'task start':
      return handleTaskStart(ctx)
    case 'task update':
      return handleTaskUpdate(ctx)
    case 'task done':
      return handleTaskDone(ctx)
    case 'task list':
      return handleTaskList(ctx)
    case 'task show':
      return handleTaskShow(ctx)
    case 'pr create':
      return handlePrCreate(ctx)
    case 'commit':
      return handleCommit(ctx)
  }
}
