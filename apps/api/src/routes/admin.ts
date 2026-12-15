import type { FastifyInstance, FastifyRequest } from 'fastify'
import type {
  AdminOverview,
  AdminRunnerListResponse,
  AdminRunnerSummary,
  AdminUserListResponse,
  AdminUserSummary,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import { readBoundedQueryString } from '../lib/request.js'
import { readPositiveIntQuery } from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient, type ForgejoResponse } from '../forgejo/client.js'
import { asArray } from '../forgejo/mappers.js'
import {
  isOnlineRunnerStatus,
  toAdminRunnerSummary,
  toAdminUserSummary,
} from '../forgejo/admin.js'

/**
 * Read-only admin surfaces.
 *
 * Authorisation is re-verified against Forgejo on every cache miss instead of
 * trusting the login-time `session.record.isAdmin` flag: a demoted admin would
 * otherwise keep access until the session expires. The flow is:
 *   1. `session.record.isAdmin` must be true (cheap fail-closed short circuit);
 *   2. `GET /user` as the session identity must still report `is_admin: true`;
 *      positive results are cached for 20 s per login, negatives are never
 *      cached, and upstream errors fail closed (no admin data is served).
 *
 * Counts are whatever Forgejo reports (X-Total-Count / the pending-jobs list);
 * nothing is fabricated. Bounds:
 *  - `users`, `repositories`, `issues`, `pullRequests` are upstream totals
 *    (`limit=1` reads); the repository/issue/PR search endpoints report what
 *    the acting admin can see (admins can see all repositories in Forgejo).
 *  - `activeRunners` counts online (`active`/`idle`) runners among at most
 *    {@link MAX_RUNNER_SCAN_PAGES} × {@link RUNNER_SCAN_PAGE_SIZE} returned
 *    runners; Forgejo has no "online count" endpoint.
 *  - `queuedJobs` counts `waiting` jobs in Forgejo's pending/running job list
 *    (that endpoint is unpaginated by design).
 *
 * Responses set `Cache-Control: no-store` explicitly (the global security hook
 * also does). `AdminUserSummary.email` is always empty: bulk PII is not needed
 * by the admin UI and must not become an export surface.
 */

const ADMIN_VERIFICATION_TTL_MS = 20_000
const ADMIN_VERIFICATION_CACHE_MAX = 2_000
const RUNNER_SCAN_PAGE_SIZE = 50
const MAX_RUNNER_SCAN_PAGES = 5
const MAX_ADMIN_USER_QUERY_LENGTH = 100

interface AdminAccess {
  client: ForgejoClient
}

export function registerAdminRoutes(app: FastifyInstance, services: Services): void {
  const verifiedAdmins = new TimedCache<true>(
    ADMIN_VERIFICATION_TTL_MS,
    ADMIN_VERIFICATION_CACHE_MAX,
  )

  /**
   * Fail-closed admin guard: the session must carry the admin flag *and*
   * Forgejo must still confirm it. Upstream errors propagate (502/504) instead
   * of being treated as authorisation, and no negative result is cached.
   */
  async function requireVerifiedAdmin(request: FastifyRequest): Promise<AdminAccess> {
    const session = requireSession(request)
    if (session.record.isAdmin !== true) {
      throw new ApiError(403, 'forbidden', 'Administrator access is required.')
    }
    const client = services.forgejo({ login: session.record.login })
    if (verifiedAdmins.get(session.record.login) === true) {
      return { client }
    }

    let live: unknown
    try {
      live = await client.get<unknown>('/user')
    } catch (error) {
      if (error instanceof ForgejoHttpError && (error.status === 401 || error.status === 403)) {
        // The session identity is no longer accepted upstream: deny.
        throw new ApiError(403, 'forbidden', 'Administrator access is required.')
      }
      throw error
    }
    if (typeof live !== 'object' || live === null || (live as { is_admin?: unknown }).is_admin !== true) {
      throw new ApiError(403, 'forbidden', 'Administrator access is required.')
    }
    verifiedAdmins.set(session.record.login, true)
    return { client }
  }

  // ── GET /api/admin/overview ───────────────────────────────────────────────
  app.get('/api/admin/overview', async (request, reply) => {
    const { client } = await requireVerifiedAdmin(request)
    reply.header('cache-control', 'no-store')

    const [users, repositories, issues, pullRequests, queuedJobs, activeRunners] =
      await Promise.all([
        totalFrom(client.getWithMeta<unknown>('/admin/users', { limit: 1, page: 1 })),
        totalFrom(client.getWithMeta<unknown>('/repos/search', { limit: 1, page: 1 })),
        totalFrom(
          client.getWithMeta<unknown>('/repos/issues/search', {
            state: 'open',
            type: 'issues',
            limit: 1,
            page: 1,
          }),
        ),
        totalFrom(
          client.getWithMeta<unknown>('/repos/issues/search', {
            state: 'open',
            type: 'pulls',
            limit: 1,
            page: 1,
          }),
        ),
        countQueuedJobs(client),
        countOnlineRunners(client),
      ])

    const body: AdminOverview = {
      users,
      repositories,
      issues,
      pullRequests,
      activeRunners,
      queuedJobs,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/admin/users ─────────────────────────────────────────────────
  app.get('/api/admin/users', async (request, reply) => {
    const { client } = await requireVerifiedAdmin(request)
    reply.header('cache-control', 'no-store')

    const query = readBoundedQueryString(request.query, 'query', MAX_ADMIN_USER_QUERY_LENGTH)
    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: 100 })
    const limit = readPositiveIntQuery(request.query, 'limit', { fallback: 20, max: 50 })

    // `/admin/users` only filters exact login_name values; a free-text query
    // uses the user search endpoint (login/full name/email substring) instead
    // and reports the same X-Total-Count pagination header.
    const result: ForgejoResponse<unknown> =
      query === undefined
        ? await client.getWithMeta<unknown>('/admin/users', { page, limit })
        : await client.getWithMeta<unknown>('/users/search', { q: query, page, limit })

    const rawItems =
      query === undefined
        ? asArray<unknown>(result.data)
        : isRecord(result.data)
          ? asArray<unknown>(result.data.data)
          : []
    const items: AdminUserSummary[] = []
    for (const entry of rawItems) {
      const user = toAdminUserSummary(entry)
      if (user !== null) items.push(user)
    }
    const total =
      typeof result.totalCount === 'number' && result.totalCount >= 0
        ? result.totalCount
        : items.length

    const body: AdminUserListResponse = { items, total, generatedAt: new Date().toISOString() }
    return body
  })

  // ── GET /api/admin/runners ────────────────────────────────────────────────
  app.get('/api/admin/runners', async (request, reply) => {
    const { client } = await requireVerifiedAdmin(request)
    reply.header('cache-control', 'no-store')

    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: 100 })
    const limit = readPositiveIntQuery(request.query, 'limit', { fallback: 50, max: 50 })

    const result = await client.getWithMeta<unknown>('/admin/actions/runners', {
      page,
      limit,
      visible: true,
    })
    const items: AdminRunnerSummary[] = []
    for (const entry of asArray<unknown>(result.data)) {
      const runner = toAdminRunnerSummary(entry)
      if (runner !== null) items.push(runner)
    }

    const body: AdminRunnerListResponse = { items, generatedAt: new Date().toISOString() }
    return body
  })
}

/** Upstream total from `X-Total-Count`, falling back to the returned page. */
async function totalFrom(promise: Promise<ForgejoResponse<unknown>>): Promise<number> {
  const result = await promise
  if (typeof result.totalCount === 'number' && result.totalCount >= 0) return result.totalCount
  return Array.isArray(result.data) ? result.data.length : 0
}

/**
 * Count online runners across a bounded number of pages. Once the cap is hit
 * this is an online-among-scanned count, which the route JSDoc documents.
 */
async function countOnlineRunners(client: ForgejoClient): Promise<number> {
  let online = 0
  let total: number | null = null
  for (let page = 1; page <= MAX_RUNNER_SCAN_PAGES; page += 1) {
    const result = await client.getWithMeta<unknown>('/admin/actions/runners', {
      page,
      limit: RUNNER_SCAN_PAGE_SIZE,
      visible: true,
    })
    const runners = asArray<unknown>(result.data)
    for (const runner of runners) {
      if (isRecord(runner) && isOnlineRunnerStatus(runner.status)) online += 1
    }
    if (total === null && typeof result.totalCount === 'number') total = result.totalCount
    if (runners.length < RUNNER_SCAN_PAGE_SIZE) break
    if (total !== null && page * RUNNER_SCAN_PAGE_SIZE >= total) break
  }
  return online
}

/**
 * Waiting jobs across the instance. Forgejo's admin job list intentionally
 * returns every pending/running job and has no pagination, so this is an exact
 * count of `waiting` jobs in that list.
 */
async function countQueuedJobs(client: ForgejoClient): Promise<number> {
  const raw = await client.get<unknown>('/admin/actions/runners/jobs')
  let waiting = 0
  for (const job of asArray<unknown>(raw)) {
    if (isRecord(job) && job.status === 'waiting') waiting += 1
  }
  return waiting
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
