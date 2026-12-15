/**
 * Forgejo Actions DTOs and mappers for the ForgeLite BFF read slice.
 *
 * Forgejo's action API (verified against Forgejo 17.0.3; unchanged on the 18
 * development line) exposes a single `status` string on runs, jobs and steps
 * that mixes lifecycle states (`unknown`, `waiting`, `running`, `blocked`) with
 * terminal conclusions (`success`, `failure`, `cancelled`, `skipped`). There is
 * no separate `conclusion` field. The shared ForgeLite contract splits the two
 * concepts, so every mapper funnels through {@link splitWorkflowStatus}.
 *
 * Field names here follow the native Forgejo DTOs (`title`, `workflow_id`,
 * `index_in_repo`, `prettyref`, `commit_sha`, `started`, `stopped`, `duration`
 * in nanoseconds). A few Gitea/older-payload fallbacks (`display_title`,
 * `head_branch`, `conclusion`, `run_attempt`, `*_at`, `runner_name`) are accepted
 * defensively so the BFF tolerates API drift, but the native fields win.
 */

import type {
  WorkflowActor,
  WorkflowJob,
  WorkflowRunConclusion,
  WorkflowRunStatus,
  WorkflowRunSummary,
  WorkflowStep,
} from '@forgelite/shared'
import { nonEmptyString } from './mappers.js'
import type { ForgejoUser } from './types.js'

/** Raw `ActionRun` from `GET /repos/{owner}/{repo}/actions/runs[/{run_id}]`. */
export interface ForgejoActionRunDto {
  id?: number
  title?: string
  workflow_id?: string
  /** Native field name for Forgejo's per-repository run number. */
  index_in_repo?: number
  trigger_user?: ForgejoUser | null
  /** Branch, tag or `#<pull-number>` shorthand the run executed on. */
  prettyref?: string
  commit_sha?: string
  event?: string
  trigger_event?: string
  /** Forgejo mixes lifecycle states and terminal conclusions in this field. */
  status?: string
  started?: string | null
  stopped?: string | null
  created?: string
  updated?: string
  /** Go `time.Duration`: nanoseconds, omitted by the upstream encoder when 0. */
  duration?: number
  html_url?: string

  // Defensive fallbacks for Gitea-style / drifted payloads.
  name?: string
  display_title?: string
  conclusion?: string | null
  head_branch?: string
  head_sha?: string
  run_number?: number
  run_attempt?: number
  attempt?: number
  run_started_at?: string
  started_at?: string
  stopped_at?: string
  created_at?: string
  updated_at?: string
  actor?: ForgejoUser | null
}

/** Raw `ListActionRunResponse` returned by the runs list endpoint. */
export interface ForgejoListActionRunResponse {
  total_count?: number
  workflow_runs?: ForgejoActionRunDto[] | null
}

/** Raw `ActionRunJobStep` (populated only by the single-job endpoint). */
export interface ForgejoActionRunJobStepDto {
  /** 0 is Forgejo's synthetic "Set up job" entry; real steps are 1..N. */
  number?: number
  name?: string
  status?: string
  conclusion?: string | null
  started?: string | null
  stopped?: string | null
  started_at?: string | null
  stopped_at?: string | null
}

/** Raw `ActionRunJob` from the jobs list / single-job endpoints. */
export interface ForgejoActionRunJobDto {
  id?: number
  run_id?: number
  attempt?: number
  name?: string
  status?: string
  conclusion?: string | null
  /** Local job identifiers this job depends on (`needs:`). */
  needs?: unknown
  runs_on?: unknown
  task_id?: number
  html_url?: string
  started?: string | null
  stopped?: string | null
  /** Only the single-job endpoint populates this array. */
  steps?: ForgejoActionRunJobStepDto[] | null

  // Defensive fallbacks for Gitea-style / drifted payloads.
  runner_name?: string | null
  started_at?: string | null
  stopped_at?: string | null
}

export interface SplitWorkflowStatus {
  status: WorkflowRunStatus
  conclusion: WorkflowRunConclusion
}

/** Forgejo `actions.Status` names that represent a final result. */
const CONCLUSION_BY_NAME: Readonly<Record<string, WorkflowRunConclusion>> = {
  success: 'success',
  failure: 'failure',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  skipped: 'skipped',
  timed_out: 'timed_out',
  action_required: 'action_required',
}

/**
 * Forgejo lifecycle states, plus GitHub-style names that some Forgejo versions
 * and compatible proxies use (`queued`, `pending`, `requested`, `in_progress`,
 * `completed`). Only Forgejo's real states are produced by a stock server.
 */
const STATUS_BY_NAME: Readonly<Record<string, WorkflowRunStatus>> = {
  unknown: 'unknown',
  waiting: 'waiting',
  queued: 'queued',
  pending: 'queued',
  requested: 'queued',
  running: 'running',
  in_progress: 'in_progress',
  blocked: 'blocked',
  completed: 'completed',
  done: 'completed',
  finished: 'completed',
}

/** Terminal outcomes the ForgeLite contract cannot express; still "completed". */
const CONCLUSIONLESS_TERMINAL = new Set(['neutral', 'stale'])

function normalizeToken(value: unknown): string | null {
  const text = nonEmptyString(value)
  return text === null ? null : text.toLowerCase().replace(/[\s-]+/g, '_')
}

function toRunConclusion(value: unknown): WorkflowRunConclusion {
  const name = normalizeToken(value)
  return name === null ? null : (CONCLUSION_BY_NAME[name] ?? null)
}

/**
 * Split a Forgejo status string into the contract's `status` + `conclusion`
 * pair. Terminal Forgejo results (`success`, `failure`, `cancelled`, `skipped`)
 * become `status: 'completed'` with the matching conclusion; active states keep
 * their own status and a null conclusion. When an explicit `conclusion` field
 * is present (drifted/GitHub-style payload), it is authoritative for the
 * conclusion and `status` is still derived from the state field.
 */
export function splitWorkflowStatus(status: unknown, conclusion?: unknown): SplitWorkflowStatus {
  const statusName = normalizeToken(status)
  const explicitConclusion = toRunConclusion(conclusion)

  if (statusName !== null) {
    const terminalConclusion = CONCLUSION_BY_NAME[statusName]
    if (terminalConclusion !== undefined) {
      return { status: 'completed', conclusion: explicitConclusion ?? terminalConclusion }
    }
    if (CONCLUSIONLESS_TERMINAL.has(statusName)) {
      return { status: 'completed', conclusion: explicitConclusion }
    }
    const mappedStatus = STATUS_BY_NAME[statusName]
    if (mappedStatus !== undefined) {
      // `completed` carries its outcome in the separate conclusion field, so a
      // bare `completed` with no conclusion is still valid.
      return {
        status: mappedStatus,
        conclusion: mappedStatus === 'completed' ? explicitConclusion : null,
      }
    }
  }

  // Unrecognised state name but a recognised outcome: the outcome is the
  // meaningful state (defensive against API drift).
  if (explicitConclusion !== null) return { status: 'completed', conclusion: explicitConclusion }
  return { status: 'unknown', conclusion: null }
}

/** Map a Forgejo user into the transport-safe workflow actor. */
export function toWorkflowActor(user: ForgejoUser | null | undefined): WorkflowActor | null {
  const login = nonEmptyString(user?.login)
  if (login === null) return null
  return {
    login,
    name: nonEmptyString(user?.full_name) ?? login,
    avatarUrl: nonEmptyString(user?.avatar_url) ?? '',
  }
}

/**
 * Map one Forgejo action run to a `WorkflowRunSummary`. Returns null when the
 * run has no usable numeric id, matching the other read mappers' skip-invalid
 * behaviour.
 */
export function toWorkflowRunSummary(raw: unknown): WorkflowRunSummary | null {
  // The client types the response, but upstream JSON is untrusted: a 200 with
  // `null`/a primitive must map to "no run", not throw.
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  if (id === null) return null

  const split = splitWorkflowStatus(raw.status, raw.conclusion)
  const sha = nonEmptyString(raw.commit_sha) ?? nonEmptyString(raw.head_sha) ?? ''
  const startedAt =
    toTimestamp(raw.started) ?? toTimestamp(raw.started_at) ?? toTimestamp(raw.run_started_at)
  const stoppedAt =
    toTimestamp(raw.stopped) ??
    toTimestamp(raw.stopped_at) ??
    (split.status === 'completed'
      ? (toTimestamp(raw.updated) ?? toTimestamp(raw.updated_at))
      : undefined)
  const workflow = nonEmptyString(raw.workflow_id) ?? nonEmptyString(raw.name) ?? ''
  const attempt = toPositiveInteger(raw.attempt) ?? toPositiveInteger(raw.run_attempt) ?? 1

  return {
    id,
    number: toPositiveInteger(raw.index_in_repo) ?? toPositiveInteger(raw.run_number) ?? id,
    workflow,
    title:
      nonEmptyString(raw.title) ??
      nonEmptyString(raw.display_title) ??
      nonEmptyString(raw.name) ??
      `Run #${id}`,
    branch: nonEmptyString(raw.prettyref) ?? nonEmptyString(raw.head_branch) ?? '',
    sha,
    shortSha: sha.slice(0, 7),
    event: nonEmptyString(raw.event) ?? nonEmptyString(raw.trigger_event) ?? '',
    actor: toWorkflowActor(raw.trigger_user ?? raw.actor ?? null),
    status: split.status,
    conclusion: split.conclusion,
    createdAt:
      toTimestamp(raw.created) ??
      toTimestamp(raw.created_at) ??
      toTimestamp(raw.run_started_at) ??
      stoppedAt ??
      '',
    startedAt,
    stoppedAt,
    durationMs: runDurationMs(raw.duration, split.status, startedAt, stoppedAt),
    attempt,
    htmlUrl: nonEmptyString(raw.html_url) ?? '',
  }
}

export interface WorkflowRunListMapping {
  items: WorkflowRunSummary[]
  total: number
}

/**
 * Map a `ListActionRunResponse`. `total_count` is the upstream total across
 * pages; it falls back to the mapped page length only when absent/invalid.
 */
export function toWorkflowRunList(raw: unknown): WorkflowRunListMapping {
  const rawRuns = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.workflow_runs)
      ? raw.workflow_runs
      : []
  const items: WorkflowRunSummary[] = []
  for (const entry of rawRuns) {
    if (!isRecord(entry)) continue
    const summary = toWorkflowRunSummary(entry)
    if (summary !== null) items.push(summary)
  }
  const total = isRecord(raw) ? toNonNegativeInteger(raw.total_count) : null
  return { items, total: total ?? items.length }
}

/**
 * Map the jobs array from `GET .../actions/runs/{run_id}/jobs`. List entries do
 * not include steps; the route enriches the first jobs through the single-job
 * endpoint.
 */
export function toWorkflowJobs(rawJobs: unknown, fallbackRunId: number): WorkflowJob[] {
  if (!Array.isArray(rawJobs)) return []
  const jobs: WorkflowJob[] = []
  for (const entry of rawJobs) {
    if (!isRecord(entry)) continue
    const job = toWorkflowJob(entry, fallbackRunId)
    if (job !== null) jobs.push(job)
  }
  return jobs
}

/**
 * Map one Forgejo action job. `runId` is the run whose jobs endpoint produced
 * the entry and is only used when the payload does not carry `run_id`.
 */
export function toWorkflowJob(raw: unknown, fallbackRunId: number): WorkflowJob | null {
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  if (id === null) return null

  const split = splitWorkflowStatus(raw.status, raw.conclusion)
  return {
    id,
    runId: toPositiveInteger(raw.run_id) ?? fallbackRunId,
    name: nonEmptyString(raw.name) ?? `Job ${id}`,
    status: split.status,
    conclusion: split.conclusion,
    attempt: toPositiveInteger(raw.attempt) ?? 1,
    runner: nonEmptyString(raw.runner_name),
    needs: toNonEmptyStringArray(raw.needs),
    startedAt: toTimestamp(raw.started) ?? toTimestamp(raw.started_at),
    stoppedAt: toTimestamp(raw.stopped) ?? toTimestamp(raw.stopped_at),
    htmlUrl: nonEmptyString(raw.html_url) ?? '',
    steps: toWorkflowSteps(raw.steps),
  }
}

/**
 * Map a job's `steps` array. Forgejo's single-job endpoint returns the ordered
 * list including its synthetic head ("Set up job", number 0) and tail
 * ("Complete job"); both are passed through unchanged so the UI can decide
 * whether to show them.
 */
export function toWorkflowSteps(rawSteps: unknown): WorkflowStep[] {
  if (!Array.isArray(rawSteps)) return []
  const steps: WorkflowStep[] = []
  rawSteps.forEach((entry, index) => {
    if (!isRecord(entry)) return
    steps.push(toWorkflowStep(entry as ForgejoActionRunJobStepDto, index))
  })
  return steps
}

function toWorkflowStep(raw: ForgejoActionRunJobStepDto, fallbackNumber: number): WorkflowStep {
  const split = splitWorkflowStatus(raw.status, raw.conclusion)
  const number = toNonNegativeInteger(raw.number) ?? fallbackNumber
  return {
    number,
    name: nonEmptyString(raw.name) ?? `Step ${number}`,
    status: split.status,
    conclusion: split.conclusion,
    startedAt: toTimestamp(raw.started) ?? toTimestamp(raw.started_at),
    stoppedAt: toTimestamp(raw.stopped) ?? toTimestamp(raw.stopped_at),
  }
}

function runDurationMs(
  durationNs: unknown,
  status: WorkflowRunStatus,
  startedAt: string | undefined,
  stoppedAt: string | undefined,
): number | null {
  // Forgejo reports Go time.Duration as integer nanoseconds. Running runs use
  // this field for elapsed-so-far; pass it through when present.
  if (typeof durationNs === 'number' && Number.isFinite(durationNs) && durationNs >= 0) {
    return Math.round(durationNs / 1_000_000)
  }
  const start = parseInstant(startedAt)
  const stop = parseInstant(stoppedAt)
  if (status !== 'completed' || start === null || stop === null || stop < start) return null
  return stop - start
}

function toTimestamp(value: unknown): string | undefined {
  return nonEmptyString(value) ?? undefined
}

function parseInstant(value: string | undefined): number | null {
  if (value === undefined) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function toPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function toNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null
  return value
}

function toNonEmptyStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const strings: string[] = []
  for (const entry of value) {
    const text = nonEmptyString(entry)
    if (text !== null) strings.push(text)
  }
  return strings
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
