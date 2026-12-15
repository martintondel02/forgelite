import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type {
  MergePullRequestResponse,
  PullCheck,
  PullCommentResponse,
  PullDiffFile,
  PullRequestDetail,
  PullRequestListResponse,
  PullRequestSummary,
  RepoSummary,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import { mapWithConcurrency } from '../lib/concurrency.js'
import { parseUnifiedDiff } from '../lib/diff.js'
import {
  readPositiveIntQuery,
  readPullNumber,
  readQueryString,
  readRepoParams,
  repoApiPath,
} from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient } from '../forgejo/client.js'
import type {
  ForgejoCommitListItem,
  ForgejoCombinedCommitStatus,
  ForgejoCommitStatus,
  ForgejoCreatePullReview,
  ForgejoIssueComment,
  ForgejoMergePullRequestOption,
  ForgejoPullRequest,
  ForgejoPullReview,
  ForgejoRepository,
} from '../forgejo/types.js'
import {
  asArray,
  nonEmptyString,
  toRepoSummary,
} from '../forgejo/mappers.js'
import {
  buildPullTimeline,
  deriveMergeBlockers,
  deriveReviewDecision,
  deriveReviewers,
  toPullActor,
  toPullChecks,
  toPullCommit,
  toPullRequestSummary,
  toPullReview,
} from '../forgejo/pulls-mappers.js'
import type { RepoListResponse } from '../types.js'

/**
 * Pull request review / merge API (phase 1).
 *
 * Everything here runs as the signed-in user's Forgejo identity (reverse-proxy
 * header); no OAuth token participates. Upstream diffs are parsed into the
 * shared JSON contract and never forwarded as HTML. Mutations are POST/PATCH,
 * so the global CSRF + Origin hooks apply.
 */

const LIST_PAGE_SIZE = 50
const DETAIL_SUBRESOURCE_LIMIT = 100
/** Bounded scan used to derive the merged count from closed PRs. */
const COUNT_SCAN_MAX_PAGES = 10
const COUNTS_CACHE_TTL_MS = 20_000
/** Diffs above this size are parsed as a prefix; the BFF never proxies the raw text. */
const MAX_DIFF_TEXT_BYTES = 2 * 1024 * 1024
const MAX_BODY_LENGTH = 20_000

const LIST_STATES = new Set(['open', 'closed', 'all'])

const reviewRequestSchema = z
  .object({
    event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
    body: z.string().max(MAX_BODY_LENGTH).default(''),
    commitId: z.string().trim().max(100).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.event !== 'APPROVE' && value.body.trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'A review body is required when commenting or requesting changes.',
      })
    }
  })

const mergeRequestSchema = z.object({
  strategy: z.enum(['merge', 'squash', 'rebase']),
  deleteBranch: z.boolean().default(false),
  title: z.string().trim().max(256).optional(),
  message: z.string().max(MAX_BODY_LENGTH).optional(),
  headCommitId: z.string().trim().max(100).optional(),
})

const commentRequestSchema = z.object({
  body: z.string().trim().min(1, 'A comment body is required.').max(MAX_BODY_LENGTH),
})

const stateRequestSchema = z.object({
  state: z.enum(['open', 'closed']),
})

type ReviewRequestBody = z.infer<typeof reviewRequestSchema>
type MergeRequestBody = z.infer<typeof mergeRequestSchema>
type CommentRequestBody = z.infer<typeof commentRequestSchema>
type StateRequestBody = z.infer<typeof stateRequestSchema>

interface PullCounts {
  open: number
  closed: number
  merged: number
}

export function registerPullRoutes(app: FastifyInstance, services: Services): void {
  const countsCache = new TimedCache<PullCounts>(COUNTS_CACHE_TTL_MS, 500)

  function clientFor(request: FastifyRequest): ForgejoClient {
    const session = requireSession(request)
    return services.forgejo({ login: session.record.login })
  }

  // ── GET /api/repos ────────────────────────────────────────────────────────
  app.get('/api/repos', async (request) => {
    const client = clientFor(request)
    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: 100 })

    const raw = await client.get<ForgejoRepository[]>('/user/repos', {
      page,
      limit: LIST_PAGE_SIZE,
      sort: 'updated',
      order: 'desc',
    })
    const repos = asArray<ForgejoRepository>(raw).filter(
      (repo) => nonEmptyString(repo.owner?.login) !== null && nonEmptyString(repo.name) !== null,
    )

    const items = await mapWithConcurrency(repos, 4, async (repo): Promise<RepoSummary | null> => {
      const owner = nonEmptyString(repo.owner?.login) ?? ''
      const ownerType = await services.ownerTypes.resolve(client, owner)
      return toRepoSummary(repo, services.config, ownerType)
    })

    const body: RepoListResponse = {
      items: items.filter((item): item is RepoSummary => item !== null),
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/repos/:owner/:repo/pulls ─────────────────────────────────────
  app.get('/api/repos/:owner/:repo/pulls', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const state = readListState(request.query)
    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: 100 })
    const base = repoApiPath(owner, repo)

    const [list, counts] = await Promise.all([
      client.getWithMeta<ForgejoPullRequest[]>(`${base}/pulls`, {
        state,
        limit: LIST_PAGE_SIZE,
        page,
      }),
      loadPullCounts(client, base, owner, repo, countsCache),
    ])

    const items: PullRequestSummary[] = []
    for (const raw of asArray<ForgejoPullRequest>(list.data)) {
      const summary = toPullRequestSummary(raw)
      if (summary.number > 0) items.push(summary)
    }

    const body: PullRequestListResponse = {
      items,
      counts,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/repos/:owner/:repo/pulls/:number ─────────────────────────────
  app.get('/api/repos/:owner/:repo/pulls/:number', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const number = readPullNumber(request.params)
    return loadPullDetail(client, owner, repo, number)
  })

  // ── POST /api/repos/:owner/:repo/pulls/:number/reviews ────────────────────
  app.post('/api/repos/:owner/:repo/pulls/:number/reviews', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const number = readPullNumber(request.params)
    const body = parseJsonBody<ReviewRequestBody>(request, reviewRequestSchema)

    const payload: ForgejoCreatePullReview = {
      event: body.event,
      body: body.body,
    }
    if (body.commitId) payload.commit_id = body.commitId

    try {
      await client.post<unknown>(`${repoApiPath(owner, repo)}/pulls/${number}/reviews`, payload)
    } catch (error) {
      throw mapPullWriteError(error, 'The review could not be submitted.')
    }

    return loadPullDetail(client, owner, repo, number)
  })

  // ── POST /api/repos/:owner/:repo/pulls/:number/merge ──────────────────────
  app.post('/api/repos/:owner/:repo/pulls/:number/merge', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const number = readPullNumber(request.params)
    const body = parseJsonBody<MergeRequestBody>(request, mergeRequestSchema)
    const base = repoApiPath(owner, repo)

    const payload: ForgejoMergePullRequestOption = {
      Do: body.strategy,
      delete_branch_after_merge: body.deleteBranch,
    }
    if (body.title) payload.MergeTitleField = body.title
    if (body.message) payload.MergeMessageField = body.message
    if (body.headCommitId) payload.head_commit_id = body.headCommitId

    try {
      await client.post<unknown>(`${base}/pulls/${number}/merge`, payload)
    } catch (error) {
      throw mapMergeError(error)
    }

    // Forgejo's merge endpoint returns an empty 200; read the merged PR back to
    // report the merge commit when it is exposed.
    const merged = await client.get<ForgejoPullRequest>(`${base}/pulls/${number}`).catch(() => null)
    const sha =
      nonEmptyString(merged?.merge_commit_sha) ?? nonEmptyString(merged?.merged_commit_sha)
    const response: MergePullRequestResponse = {
      merged: true,
      message: 'Pull request merged successfully.',
    }
    if (sha) response.sha = sha
    return response
  })

  // ── POST /api/repos/:owner/:repo/pulls/:number/comments ───────────────────
  app.post('/api/repos/:owner/:repo/pulls/:number/comments', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const number = readPullNumber(request.params)
    const body = parseJsonBody<CommentRequestBody>(request, commentRequestSchema)

    let created: ForgejoIssueComment | null = null
    try {
      created = await client.post<ForgejoIssueComment>(
        `${repoApiPath(owner, repo)}/issues/${number}/comments`,
        { body: body.body },
      )
    } catch (error) {
      throw mapPullWriteError(error, 'The comment could not be posted.')
    }

    const response: PullCommentResponse = {
      id: typeof created?.id === 'number' ? created.id : 0,
      author: toPullActor(created?.user ?? null),
      body: nonEmptyString(created?.body) ?? body.body,
      createdAt: nonEmptyString(created?.created_at) ?? new Date().toISOString(),
    }
    return response
  })

  // ── PATCH /api/repos/:owner/:repo/pulls/:number ───────────────────────────
  app.patch('/api/repos/:owner/:repo/pulls/:number', async (request) => {
    const client = clientFor(request)
    const { owner, repo } = readRepoParams(request.params)
    const number = readPullNumber(request.params)
    const body = parseJsonBody<StateRequestBody>(request, stateRequestSchema)

    try {
      await client.patch<unknown>(`${repoApiPath(owner, repo)}/pulls/${number}`, {
        state: body.state,
      })
    } catch (error) {
      throw mapPullWriteError(error, 'The pull request state could not be changed.')
    }

    return loadPullDetail(client, owner, repo, number)
  })
}

// ── Detail assembly ─────────────────────────────────────────────────────────

export async function loadPullDetail(
  client: ForgejoClient,
  owner: string,
  repo: string,
  number: number,
): Promise<PullRequestDetail> {
  const base = repoApiPath(owner, repo)
  const raw = await client.get<ForgejoPullRequest>(`${base}/pulls/${number}`)
  if (typeof raw !== 'object' || raw === null) {
    throw new ApiError(404, 'not_found', 'The requested pull request was not found.')
  }

  const [reviewsRaw, commentsRaw, commitsRaw, files, checks] = await Promise.all([
    client
      .get<ForgejoPullReview[]>(`${base}/pulls/${number}/reviews`, {
        limit: DETAIL_SUBRESOURCE_LIMIT,
      })
      .catch(() => [] as ForgejoPullReview[]),
    client
      .get<ForgejoIssueComment[]>(`${base}/issues/${number}/comments`, {
        limit: DETAIL_SUBRESOURCE_LIMIT,
      })
      .catch(() => [] as ForgejoIssueComment[]),
    client
      .get<ForgejoCommitListItem[]>(`${base}/pulls/${number}/commits`, {
        limit: DETAIL_SUBRESOURCE_LIMIT,
      })
      .catch(() => [] as ForgejoCommitListItem[]),
    loadPullDiff(client, base, number),
    loadPullChecks(client, base, nonEmptyString(raw.head?.sha)),
  ])

  const reviews = asArray<ForgejoPullReview>(reviewsRaw).map(toPullReview)
  const comments = asArray<ForgejoIssueComment>(commentsRaw)
  const commits = asArray<ForgejoCommitListItem>(commitsRaw)
    .map(toPullCommit)
    .filter((commit): commit is NonNullable<ReturnType<typeof toPullCommit>> => commit !== null)

  const reviewers = deriveReviewers(raw, reviews)
  const reviewDecision = deriveReviewDecision(raw, reviews)
  const summary = toPullRequestSummary(raw, { reviewers, reviewDecision })
  const mergeBlockers = deriveMergeBlockers(raw, checks, reviewDecision)

  const detail: PullRequestDetail = {
    ...summary,
    body: nonEmptyString(raw.body) ?? '',
    commits,
    files,
    reviews,
    timeline: buildPullTimeline(raw, reviews, comments, commits),
    checks,
    canMerge: mergeBlockers.length === 0,
    mergeBlockers,
  }
  return detail
}

async function loadPullDiff(
  client: ForgejoClient,
  base: string,
  number: number,
): Promise<PullDiffFile[]> {
  try {
    const response = await client.getText(`${base}/pulls/${number}.diff`)
    let text = response.text
    if (Buffer.byteLength(text, 'utf8') > MAX_DIFF_TEXT_BYTES) {
      text = Buffer.from(text, 'utf8').subarray(0, MAX_DIFF_TEXT_BYTES).toString('utf8')
    }
    return parseUnifiedDiff(text).files
  } catch {
    // Diff rendering is a degraded path: the detail still renders metadata.
    return []
  }
}

async function loadPullChecks(
  client: ForgejoClient,
  base: string,
  headSha: string | null,
): Promise<PullCheck[]> {
  if (!headSha) return []
  try {
    const combined = await client.get<ForgejoCombinedCommitStatus>(
      `${base}/commits/${encodeURIComponent(headSha)}/status`,
    )
    return toPullChecks(asArray<ForgejoCommitStatus>(combined?.statuses))
  } catch {
    // Status APIs are optional across Forgejo versions; degrade to no checks.
    return []
  }
}

async function loadPullCounts(
  client: ForgejoClient,
  base: string,
  owner: string,
  repo: string,
  cache: TimedCache<PullCounts>,
): Promise<PullCounts> {
  const cacheKey = `${owner}/${repo}`.toLowerCase()
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const [open, closed] = await Promise.all([
    client.getWithMeta<ForgejoPullRequest[]>(`${base}/pulls`, {
      state: 'open',
      limit: 1,
      page: 1,
    }),
    client.getWithMeta<ForgejoPullRequest[]>(`${base}/pulls`, {
      state: 'closed',
      limit: 1,
      page: 1,
    }),
  ])

  const openCount = open.totalCount ?? asArray<ForgejoPullRequest>(open.data).length
  const closedCount = closed.totalCount ?? asArray<ForgejoPullRequest>(closed.data).length

  // Forgejo's list API has no `state=merged` filter, so count merged PRs from
  // closed pages. The scan is bounded; for repositories with more than
  // COUNT_SCAN_MAX_PAGES * LIST_PAGE_SIZE closed PRs this is a lower bound.
  let merged = 0
  if (closedCount > 0) {
    let scanned = 0
    for (let page = 1; page <= COUNT_SCAN_MAX_PAGES; page += 1) {
      let batch: ForgejoPullRequest[]
      try {
        const result = await client.get<ForgejoPullRequest[]>(`${base}/pulls`, {
          state: 'closed',
          limit: LIST_PAGE_SIZE,
          page,
        })
        batch = asArray<ForgejoPullRequest>(result)
      } catch {
        break
      }
      scanned += batch.length
      merged += batch.filter(
        (pull) => pull.merged === true || nonEmptyString(pull.merged_at) !== null,
      ).length
      if (batch.length < LIST_PAGE_SIZE || scanned >= closedCount) break
    }
  }

  const counts: PullCounts = { open: openCount, closed: closedCount, merged }
  cache.set(cacheKey, counts)
  return counts
}

// ── Input helpers ──────────────────────────────────────────────────────────

function readListState(query: unknown): 'open' | 'closed' | 'all' {
  const raw = readQueryString(query, 'state')
  if (raw === undefined || raw.length === 0) return 'open'
  const state = raw.toLowerCase()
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

function parseJsonBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const result = schema.safeParse(request.body)
  if (result.success) return result.data

  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body'
    if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message
  }
  throw new ApiError(
    400,
    'validation_failed',
    'The request body is not valid.',
    fieldErrors,
  )
}

function mapPullWriteError(error: unknown, fallbackMessage: string): ApiError {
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
  }
  return toApiError(error)
}

function mapMergeError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    const upstreamMessage = error.upstreamMessage.trim()
    if (error.status === 405 || error.status === 409) {
      return new ApiError(
        409,
        'merge_blocked',
        upstreamMessage.length > 0
          ? upstreamMessage
          : 'The pull request cannot be merged in its current state.',
        undefined,
        error.status,
      )
    }
    if (error.status === 422 || error.status === 400) {
      return new ApiError(
        error.status,
        'validation_failed',
        upstreamMessage.length > 0 ? upstreamMessage : 'Forgejo rejected the merge request.',
        undefined,
        error.status,
      )
    }
  }
  return toApiError(error)
}
