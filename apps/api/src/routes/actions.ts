import type { FastifyInstance } from 'fastify'
import type {
  WorkflowLogResponse,
  WorkflowRunDetail,
  WorkflowRunListResponse,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { mapWithConcurrency } from '../lib/concurrency.js'
import { prepareLogText } from '../lib/logs.js'
import {
  readParam,
  readQueryString,
  readRepoParams,
  repoApiPath,
} from '../lib/validation.js'
import {
  ForgejoHttpError,
  type ForgejoQueryValue,
  type ForgejoTextResponse,
} from '../forgejo/client.js'
import {
  toWorkflowJob,
  toWorkflowJobs,
  toWorkflowRunList,
  toWorkflowRunSummary,
} from '../forgejo/actions.js'
import type { ForgejoActionRunDto, ForgejoActionRunJobDto } from '../forgejo/actions.js'

/**
 * Forgejo Actions read routes (run list, run detail with jobs/steps, job logs).
 *
 * Every upstream call runs as the session's Forgejo login through the
 * reverse-proxy identity header; the BFF never forwards browser cookies,
 * OAuth tokens or inbound headers. Forgejo remains the authority on
 * repository/run permissions, so its 403/404 responses flow through the shared
 * error contract instead of being guessed.
 */

/** Page size defaults and bounds for the run list (Forgejo caps `limit` at 50). */
const DEFAULT_RUN_LIMIT = 20
const MAX_RUN_LIMIT = 50
/** Defensive upper bound for `page`; larger values are client errors. */
const MAX_PAGE = 10_000
/** Steps need one single-job lookup each; bound the fan-out to 20 jobs. */
const MAX_JOBS_WITH_STEPS = 20
/** Bounded upstream concurrency while enriching job steps (spec 5.11). */
const JOB_DETAIL_CONCURRENCY = 4
/** `attempt` is 1-based; `step` is 0-based (0 = Forgejo's "Set up job" entry). */
const MAX_ATTEMPT = 100
const MAX_STEP_NUMBER = 10_000

/**
 * Forgejo's `status` filter enum (Forgejo swagger for
 * `GET /repos/{owner}/{repo}/actions/runs`). The upstream parameter is an
 * array, but the BFF accepts exactly one value per request.
 */
const RUN_STATUS_VALUES = [
  'unknown',
  'waiting',
  'running',
  'success',
  'failure',
  'cancelled',
  'skipped',
  'blocked',
] as const
const RUN_STATUS_SET: ReadonlySet<string> = new Set(RUN_STATUS_VALUES)
/** Forgejo event names are lowercase identifiers: push, pull_request, ... */
const EVENT_PATTERN = /^[a-z][a-z0-9_.:-]{0,63}$/

export function registerActionRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/repos/:owner/:repo/actions/runs', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const limit = readBoundedQueryInt(
      request.query,
      'limit',
      DEFAULT_RUN_LIMIT,
      1,
      MAX_RUN_LIMIT,
      'invalid_limit',
      `The limit must be a whole number between 1 and ${MAX_RUN_LIMIT}.`,
    )
    const page = readBoundedQueryInt(
      request.query,
      'page',
      1,
      1,
      MAX_PAGE,
      'invalid_page',
      `The page must be a whole number between 1 and ${MAX_PAGE}.`,
    )
    const status = readStatusFilter(request.query)
    const event = readEventFilter(request.query)

    const client = services.forgejo({ login: session.record.login })
    const query: Record<string, ForgejoQueryValue> = { limit, page }
    if (status !== undefined) query.status = status
    if (event !== undefined) query.event = event

    const raw = await client.get<unknown>(`${repoApiPath(owner, repo)}/actions/runs`, query)
    const { items, total } = toWorkflowRunList(raw)
    const body: WorkflowRunListResponse = {
      items,
      total,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  app.get('/api/repos/:owner/:repo/actions/runs/:runId', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const runId = readPositiveIdParam(
      request.params,
      'runId',
      'invalid_run_id',
      'The workflow run id must be a positive integer.',
    )
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    // The run summary and its job list are independent lookups.
    const [rawRun, rawJobs] = await Promise.all([
      client.get<ForgejoActionRunDto>(`${base}/actions/runs/${runId}`),
      client.get<unknown>(`${base}/actions/runs/${runId}/jobs`),
    ])

    const summary = toWorkflowRunSummary(rawRun)
    if (summary === null) {
      throw new ApiError(404, 'not_found', 'The requested workflow run was not found.')
    }

    const listedJobs = toWorkflowJobs(rawJobs, runId)
    const jobs = await mapWithConcurrency(
      listedJobs,
      JOB_DETAIL_CONCURRENCY,
      async (job, index) => {
        if (index >= MAX_JOBS_WITH_STEPS) return job
        try {
          const rawJob = await client.get<ForgejoActionRunJobDto>(
            `${base}/actions/jobs/${job.id}`,
          )
          return toWorkflowJob(rawJob, runId) ?? job
        } catch (error) {
          // Step metadata is best-effort per job (spec: a deleted/failed job
          // must not blank the run detail). Fall back to the real list
          // metadata with an explicitly empty step list.
          request.log.debug(
            { err: error, jobId: job.id },
            'action job detail unavailable; returning the job without steps',
          )
          return { ...job, steps: [] }
        }
      },
    )

    const body: WorkflowRunDetail = { ...summary, jobs }
    return body
  })

  app.get(
    '/api/repos/:owner/:repo/actions/runs/:runId/jobs/:jobId/logs',
    async (request, reply) => {
      const session = requireSession(request)
      const { owner, repo } = readRepoParams(request.params)
      const runId = readPositiveIdParam(
        request.params,
        'runId',
        'invalid_run_id',
        'The workflow run id must be a positive integer.',
      )
      const jobId = readPositiveIdParam(
        request.params,
        'jobId',
        'invalid_job_id',
        'The workflow job id must be a positive integer.',
      )
      const attempt = readOptionalBoundedQueryInt(
        request.query,
        'attempt',
        1,
        MAX_ATTEMPT,
        'invalid_attempt',
        `The attempt must be a whole number between 1 and ${MAX_ATTEMPT}.`,
      )
      const step = readOptionalBoundedQueryInt(
        request.query,
        'step',
        0,
        MAX_STEP_NUMBER,
        'invalid_step',
        `The step must be a whole number between 0 and ${MAX_STEP_NUMBER}.`,
      )

      const query: Record<string, ForgejoQueryValue> = {}
      if (attempt !== undefined) query.attempt = attempt
      if (step !== undefined) query.step = step

      const client = services.forgejo({ login: session.record.login })
      let rawLog: ForgejoTextResponse
      try {
        rawLog = await client.getText(
          `${repoApiPath(owner, repo)}/actions/jobs/${jobId}/logs`,
          query,
        )
      } catch (error) {
        // Forgejo returns 404 for a job that has never run, expired logs and an
        // out-of-range `step`. Translate it into an actionable message instead
        // of the generic "resource not found".
        if (error instanceof ForgejoHttpError && error.status === 404) {
          throw new ApiError(
            404,
            'logs_not_found',
            step === undefined
              ? 'No logs are available for this job yet. The job may still be waiting to run, or its logs may have expired.'
              : 'No logs are available for this job step. The step number may be out of range, or the logs may have expired.',
            undefined,
            404,
          )
        }
        throw error
      }

      const { text, truncated } = prepareLogText(rawLog.text)
      const body: WorkflowLogResponse = {
        runId,
        jobId,
        step,
        text,
        truncated,
        fetchedAt: new Date().toISOString(),
      }
      // SECURITY: runner logs are untrusted text. They leave the BFF only as an
      // escaped JSON string in a JSON response (never as HTML); `nosniff` comes
      // from the global security hook. ANSI SGR sequences are preserved for the
      // client-side terminal renderer.
      reply.type('application/json; charset=utf-8')
      return body
    },
  )
}

function readPositiveIdParam(
  params: unknown,
  key: string,
  code: string,
  message: string,
): number {
  const raw = readParam(params, key)
  if (raw === undefined) throw new ApiError(400, code, message)
  const value = parseBoundedInteger(raw, 1, Number.MAX_SAFE_INTEGER)
  if (value === null) throw new ApiError(400, code, message)
  return value
}

function readBoundedQueryInt(
  query: unknown,
  key: string,
  fallback: number,
  min: number,
  max: number,
  code: string,
  message: string,
): number {
  const value = readOptionalBoundedQueryInt(query, key, min, max, code, message)
  return value ?? fallback
}

function readOptionalBoundedQueryInt(
  query: unknown,
  key: string,
  min: number,
  max: number,
  code: string,
  message: string,
): number | undefined {
  const raw = readQueryString(query, key)
  if (raw === undefined || raw.trim().length === 0) return undefined
  const value = parseBoundedInteger(raw, min, max)
  if (value === null) throw new ApiError(400, code, message)
  return value
}

/**
 * Plain decimal integers only: signs, decimals, exponents and hex are rejected
 * rather than coerced, which also keeps path values safe for URL building.
 */
function parseBoundedInteger(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (!/^\d{1,16}$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < min || value > max) return null
  return value
}

function readStatusFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'status')
  if (raw === undefined || raw.trim().length === 0) return undefined
  const status = raw.trim().toLowerCase()
  if (!RUN_STATUS_SET.has(status)) {
    throw new ApiError(
      400,
      'invalid_status',
      `The status filter must be one of: ${RUN_STATUS_VALUES.join(', ')}.`,
    )
  }
  return status
}

function readEventFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'event')
  if (raw === undefined || raw.trim().length === 0) return undefined
  const event = raw.trim().toLowerCase()
  if (!EVENT_PATTERN.test(event)) {
    throw new ApiError(
      400,
      'invalid_event',
      'The event filter must be a Forgejo event name such as "push" or "pull_request".',
    )
  }
  return event
}
