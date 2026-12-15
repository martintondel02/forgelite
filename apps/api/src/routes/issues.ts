import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type {
  IssueComment,
  IssueDetail,
  IssueListResponse,
  IssueSummary,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import {
  readParam,
  readPositiveIntQuery,
  readQueryString,
  readRepoParams,
  repoApiPath,
} from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient, type ForgejoQueryValue } from '../forgejo/client.js'
import {
  asIssueArray,
  isPullRequestIssue,
  toIssueComment,
  toIssueDetail,
  toIssueSummary,
  type ForgejoIssue,
} from '../forgejo/issue-mappers.js'
import type { ForgejoIssueComment } from '../forgejo/types.js'

/**
 * Issue routes (phase 3).
 *
 * Everything runs as the signed-in user's Forgejo identity through the BFF's
 * reverse-proxy client; no browser cookie, inbound header or OAuth token is
 * ever forwarded. Forgejo stays the permission authority: its 401/403/404 are
 * normalized by the shared error contract instead of being second-guessed.
 *
 * List counts are the exact `X-Total-Count` values for the (optionally filtered)
 * open/closed issue sets and are cached per repository + filter for a few
 * seconds to absorb tab switching. Issue-list responses may include pull
 * requests (Forgejo's endpoint is shared); those are filtered out so the shared
 * `IssueSummary` contract stays truthful.
 */

const DEFAULT_LIST_LIMIT = 30
const MAX_LIST_LIMIT = 100
const MAX_LIST_PAGE = 1_000
const DETAIL_COMMENTS_LIMIT = 100
const COUNTS_CACHE_TTL_MS = 20_000
const COUNTS_CACHE_MAX_REPOS = 500

const MAX_TITLE_LENGTH = 255
const MAX_BODY_LENGTH = 20_000
const MAX_QUERY_FILTER_LENGTH = 200
const MAX_LABELS_FILTER_LENGTH = 500
const MAX_LABEL_NAME_LENGTH = 100

const LIST_STATES = new Set(['open', 'closed', 'all'])

const createIssueSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'An issue title is required.')
    .max(MAX_TITLE_LENGTH, `The issue title must be at most ${MAX_TITLE_LENGTH} characters.`),
  body: z
    .string()
    .max(MAX_BODY_LENGTH, `The issue body must be at most ${MAX_BODY_LENGTH} characters.`)
    .default(''),
})

const createCommentSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'A comment body is required.')
    .max(MAX_BODY_LENGTH, `The comment must be at most ${MAX_BODY_LENGTH} characters.`),
})

const editStateSchema = z.object({
  state: z.enum(['open', 'closed']),
})

type CreateIssueBody = z.infer<typeof createIssueSchema>
type CreateCommentBody = z.infer<typeof createCommentSchema>
type EditStateBody = z.infer<typeof editStateSchema>

interface IssueCounts {
  open: number
  closed: number
}

export function registerIssueRoutes(app: FastifyInstance, services: Services): void {
  const countsCache = new TimedCache<IssueCounts>(COUNTS_CACHE_TTL_MS, COUNTS_CACHE_MAX_REPOS)

  // ── GET /api/repos/:owner/:repo/issues ─────────────────────────────────────
  app.get('/api/repos/:owner/:repo/issues', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const state = readListState(request.query)
    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: MAX_LIST_PAGE })
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: DEFAULT_LIST_LIMIT,
      max: MAX_LIST_LIMIT,
    })
    const q = readSearchFilter(request.query)
    const labels = readLabelsFilter(request.query)
    const base = repoApiPath(owner, repo)

    const listQuery: Record<string, ForgejoQueryValue> = {
      state,
      // Forgejo's issue endpoint doubles as an issue+PR list; restrict it.
      type: 'issues',
      page,
      limit,
    }
    if (q !== undefined) listQuery.q = q
    if (labels !== undefined) listQuery.labels = labels

    const [list, counts] = await Promise.all([
      client.getWithMeta<unknown>(`${base}/issues`, listQuery),
      loadIssueCounts(client, base, owner, repo, q, labels, countsCache, session.record.login),
    ])

    const items: IssueSummary[] = []
    for (const raw of asIssueArray(list.data)) {
      if (isPullRequestIssue(raw)) continue
      const summary = toIssueSummary(raw)
      if (summary.number > 0) items.push(summary)
    }

    const body: IssueListResponse = {
      items,
      counts,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/repos/:owner/:repo/issues/:number ─────────────────────────────
  app.get('/api/repos/:owner/:repo/issues/:number', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    return loadIssueDetail(client, owner, repo, number)
  })

  // ── POST /api/repos/:owner/:repo/issues ────────────────────────────────────
  app.post('/api/repos/:owner/:repo/issues', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const body = parseJsonBody<CreateIssueBody>(request, createIssueSchema)

    let created: unknown
    try {
      created = await client.post<ForgejoIssue>(`${repoApiPath(owner, repo)}/issues`, {
        title: body.title,
        body: body.body,
      })
    } catch (error) {
      throw mapIssueWriteError(error, 'The issue could not be created.')
    }

    // The create response is already the full issue resource; comments cannot
    // exist yet, so there is nothing extra to read back.
    const detail = toIssueDetail(created, [])
    if (detail === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo created the issue but returned an unreadable response. Reload the issue list.',
      )
    }
    return detail
  })

  // ── POST /api/repos/:owner/:repo/issues/:number/comments ──────────────────
  app.post('/api/repos/:owner/:repo/issues/:number/comments', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    const body = parseJsonBody<CreateCommentBody>(request, createCommentSchema)

    let created: ForgejoIssueComment | null = null
    try {
      created = await client.post<ForgejoIssueComment>(
        `${repoApiPath(owner, repo)}/issues/${number}/comments`,
        { body: body.body },
      )
    } catch (error) {
      throw mapIssueWriteError(error, 'The comment could not be posted.')
    }

    // Real author metadata comes from Forgejo's response; if a build omits the
    // body, fall back to the verified session identity instead of inventing one.
    if (typeof created === 'object' && created !== null) {
      return toIssueComment(created)
    }
    const response: IssueComment = {
      id: 0,
      author: {
        login: session.record.login,
        name: session.record.name,
        avatarUrl: session.record.avatarUrl,
      },
      body: body.body,
      createdAt: new Date().toISOString(),
    }
    return response
  })

  // ── PATCH /api/repos/:owner/:repo/issues/:number ──────────────────────────
  app.patch('/api/repos/:owner/:repo/issues/:number', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    const body = parseJsonBody<EditStateBody>(request, editStateSchema)

    try {
      await client.patch<unknown>(`${repoApiPath(owner, repo)}/issues/${number}`, {
        state: body.state,
      })
    } catch (error) {
      throw mapIssueWriteError(error, 'The issue state could not be changed.')
    }

    // Return the refreshed detail so the SPA can reconcile comments, state and
    // the state reason without a second round trip.
    return loadIssueDetail(client, owner, repo, number)
  })
}

// ── Detail assembly ────────────────────────────────────────────────────────

/**
 * Read one issue plus its comments. The issue resource is a hard dependency;
 * the comment list is best-effort so a restricted/failing comments API never
 * blanks the issue detail (only the conversation degrades).
 */
export async function loadIssueDetail(
  client: ForgejoClient,
  owner: string,
  repo: string,
  number: number,
): Promise<IssueDetail> {
  const base = repoApiPath(owner, repo)
  const raw = await client.get<unknown>(`${base}/issues/${number}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ApiError(404, 'not_found', 'The requested issue was not found.')
  }

  const commentsRaw = await client
    .get<unknown>(`${base}/issues/${number}/comments`, { limit: DETAIL_COMMENTS_LIMIT })
    .catch(() => [] as unknown[])

  const detail = toIssueDetail(raw, commentsRaw)
  if (detail === null || detail.number <= 0) {
    throw new ApiError(404, 'not_found', 'The requested issue was not found.')
  }
  return detail
}

async function loadIssueCounts(
  client: ForgejoClient,
  base: string,
  owner: string,
  repo: string,
  q: string | undefined,
  labels: string | undefined,
  cache: TimedCache<IssueCounts>,
  viewerLogin: string,
): Promise<IssueCounts> {
  // Counts can depend on the viewer's repository permissions; never share a
  // cache entry across identities even when the path and filters match.
  const cacheKey = `${viewerLogin.toLowerCase()}|${owner}/${repo}|${q ?? ''}|${labels ?? ''}`.toLowerCase()
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const baseQuery: Record<string, ForgejoQueryValue> = { type: 'issues', limit: 1, page: 1 }
  if (q !== undefined) baseQuery.q = q
  if (labels !== undefined) baseQuery.labels = labels

  const [open, closed] = await Promise.all([
    client.getWithMeta<unknown>(`${base}/issues`, { ...baseQuery, state: 'open' }),
    client.getWithMeta<unknown>(`${base}/issues`, { ...baseQuery, state: 'closed' }),
  ])

  // `X-Total-Count` is the exact server-side total; the 1-item payload is only
  // a fallback for proxies that strip the header.
  const counts: IssueCounts = {
    open: open.totalCount ?? asIssueArray(open.data).length,
    closed: closed.totalCount ?? asIssueArray(closed.data).length,
  }
  cache.set(cacheKey, counts)
  return counts
}

// ── Input helpers ───────────────────────────────────────────────────────────

function readListState(query: unknown): 'open' | 'closed' | 'all' {
  const raw = readQueryString(query, 'state')
  if (raw === undefined || raw.trim().length === 0) return 'open'
  const state = raw.trim().toLowerCase()
  if (!LIST_STATES.has(state)) {
    throw new ApiError(
      400,
      'invalid_state',
      'The "state" query parameter must be one of: open, closed, all.',
      { state: 'Expected one of: open, closed, all.' },
    )
  }
  return state as 'open' | 'closed' | 'all'
}

function readIssueNumber(params: unknown): number {
  const raw = readParam(params, 'number')
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) {
    throw new ApiError(400, 'invalid_issue_number', 'The issue number is not valid.')
  }
  const number = Number(raw)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new ApiError(400, 'invalid_issue_number', 'The issue number is not valid.')
  }
  return number
}

/** Free-text issue filter (`q`); empty is treated as absent, never as error. */
function readSearchFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'q')
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value.length === 0) return undefined
  if (value.length > MAX_QUERY_FILTER_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "q" query parameter must be at most ${MAX_QUERY_FILTER_LENGTH} characters.`,
      { q: 'The search text is too long.' },
    )
  }
  return value
}

/** Comma-separated label names; normalized and bounded before reaching upstream. */
function readLabelsFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'labels')
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value.length === 0) return undefined
  if (value.length > MAX_LABELS_FILTER_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(
      400,
      'invalid_labels',
      `The "labels" query parameter must be at most ${MAX_LABELS_FILTER_LENGTH} characters.`,
      { labels: 'The label filter is too long.' },
    )
  }
  const names: string[] = []
  const seen = new Set<string>()
  for (const part of value.split(',')) {
    const name = part.trim()
    if (name.length === 0) continue
    if (name.length > MAX_LABEL_NAME_LENGTH) {
      throw new ApiError(
        400,
        'invalid_labels',
        `Each label name must be at most ${MAX_LABEL_NAME_LENGTH} characters.`,
        { labels: 'A label name is too long.' },
      )
    }
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names.length > 0 ? names.join(',') : undefined
}

function parseJsonBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const result = schema.safeParse(request.body)
  if (result.success) return result.data

  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body'
    if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message
  }
  throw new ApiError(400, 'validation_failed', 'The request body is not valid.', fieldErrors)
}

function mapIssueWriteError(error: unknown, fallbackMessage: string): ApiError {
  if (error instanceof ForgejoHttpError) {
    const upstreamMessage = error.upstreamMessage.trim()
    if (error.status === 422 || error.status === 400) {
      return new ApiError(
        error.status,
        'validation_failed',
        upstreamMessage.length > 0 ? upstreamMessage : fallbackMessage,
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(404, 'not_found', 'The requested issue was not found.', undefined, 404)
    }
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        'You do not have permission to change this issue.',
        undefined,
        403,
      )
    }
  }
  return toApiError(error)
}
