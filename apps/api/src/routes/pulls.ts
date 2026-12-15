import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type {
  DeletePullThreadCommentResponse,
  MergePullRequestResponse,
  PullActor,
  PullCheck,
  PullCommentResponse,
  PullDiffFile,
  PullRequestDetail,
  PullRequestListResponse,
  PullRequestSummary,
  PullReviewComment,
  PullReviewThread,
  ResolvePullThreadResponse,
  RepoSummary,
} from '@opengit/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import { mapWithConcurrency } from '../lib/concurrency.js'
import { parseUnifiedDiff } from '../lib/diff.js'
import {
  readCommentId,
  readPositiveIntQuery,
  readPullNumber,
  readQueryString,
  readRepoParams,
  readThreadId,
  repoApiPath,
} from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient } from '../forgejo/client.js'
import type {
  ForgejoCommitListItem,
  ForgejoCombinedCommitStatus,
  ForgejoCommitStatus,
  ForgejoCreatePullReview,
  ForgejoCreateReviewComment,
  ForgejoIssueComment,
  ForgejoMergePullRequestOption,
  ForgejoPullRequest,
  ForgejoPullReview,
  ForgejoRepository,
  ForgejoReviewComment,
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
import { buildReviewThreads, toPullReviewComment } from '../forgejo/thread-mappers.js'
import type { AuthenticatedSession } from '../auth/sessions.js'
import type { ThreadResolutionRecord } from '../auth/thread-resolution-store.js'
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
/** Caps for inline review comment hydration (detail payload stays bounded). */
const MAX_REVIEW_COMMENTS = 100
const MAX_REVIEWS_WITH_COMMENTS = 50
const MAX_TOTAL_REVIEW_COMMENTS = 500

const LIST_STATES = new Set(['open', 'closed', 'all'])

const reviewCommentSchema = z
  .object({
    path: z.string().trim().min(1).max(4096),
    body: z.string().trim().min(1).max(MAX_BODY_LENGTH),
    side: z.enum(['new', 'old']),
    line: z.number().int().min(1).max(1_000_000),
    startLine: z.number().int().min(1).max(1_000_000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.startLine !== undefined && value.startLine >= value.line) {
      ctx.addIssue({
        code: 'custom',
        path: ['startLine'],
        message: 'startLine must be smaller than line.',
      })
    }
  })

const reviewRequestSchema = z
  .object({
    event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
    body: z.string().max(MAX_BODY_LENGTH).default(''),
    commitId: z.string().trim().max(100).optional(),
    comments: z.array(reviewCommentSchema).max(MAX_REVIEW_COMMENTS).optional(),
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

const resolveThreadSchema = z.object({
  resolved: z.boolean(),
})

const editThreadCommentSchema = z.object({
  body: z.string().trim().min(1, 'A comment body is required.').max(MAX_BODY_LENGTH),
})

const replyThreadSchema = z.object({
  body: z.string().trim().min(1, 'A reply body is required.').max(MAX_BODY_LENGTH),
  path: z.string().trim().max(4096).default(''),
  side: z.enum(['new', 'old']),
  line: z.number().int().min(0).max(1_000_000),
  startLine: z.number().int().min(1).max(1_000_000).optional(),
})

type ReviewRequestBody = z.infer<typeof reviewRequestSchema>
type MergeRequestBody = z.infer<typeof mergeRequestSchema>
type CommentRequestBody = z.infer<typeof commentRequestSchema>
type StateRequestBody = z.infer<typeof stateRequestSchema>
type ResolveThreadBody = z.infer<typeof resolveThreadSchema>
type ReplyThreadBody = z.infer<typeof replyThreadSchema>
type EditThreadCommentBody = z.infer<typeof editThreadCommentSchema>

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
    return loadPullDetail(services, client, owner, repo, number)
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
    if (body.comments && body.comments.length > 0) {
      payload.comments = toForgejoReviewComments(body.comments)
    }

    try {
      await client.post<unknown>(`${repoApiPath(owner, repo)}/pulls/${number}/reviews`, payload)
    } catch (error) {
      throw mapPullWriteError(error, 'The review could not be submitted.')
    }

    return loadPullDetail(services, client, owner, repo, number)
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

    return loadPullDetail(services, client, owner, repo, number)
  })

  // ── POST .../pulls/:number/threads/:threadId/resolve ───────────────────────
  app.post(
    '/api/repos/:owner/:repo/pulls/:number/threads/:threadId/resolve',
    async (request) => {
      const session = requireSession(request)
      const { owner, repo } = readRepoParams(request.params)
      const number = readPullNumber(request.params)
      const threadId = readThreadId(request.params)
      const body = parseJsonBody<ResolveThreadBody>(request, resolveThreadSchema)
      const client = services.forgejo({ login: session.record.login })

      // The thread must exist in the current upstream comment set; the overlay
      // never invents threads and always wins over any upstream resolver field.
      const detail = await loadPullDetail(services, client, owner, repo, number)
      const thread = detail.threads.find((candidate) => candidate.id === threadId)
      if (!thread) {
        throw new ApiError(404, 'thread_not_found', 'The review thread was not found on this pull request.')
      }

      // Forgejo 17 has no resolve API, so the BFF overlay is the authority.
      // Enforce the same class of permission Forgejo's web conversation action
      // uses before writing it: the PR author, a participant in the thread, or
      // a repository collaborator with push/admin permission may resolve.
      if (!(await hasRepoWriteAccess(client, owner, repo, session.record.login))) {
        throw new ApiError(
          403,
          'forbidden',
          'You do not have permission to resolve this review conversation.',
        )
      }

      const actor: PullActor = {
        login: session.record.login,
        name: session.record.name,
        avatarUrl: session.record.avatarUrl,
      }
      const resolvedAt = new Date().toISOString()
      await services.threadResolutions.set(`${owner}/${repo}`, number, {
        threadId,
        resolved: body.resolved,
        resolvedBy: actor,
        resolvedAt,
      })

      const response: ResolvePullThreadResponse = body.resolved
        ? { threadId, resolved: true, resolvedBy: actor, resolvedAt }
        : { threadId, resolved: false }
      return response
    },
  )

  // ── POST .../pulls/:number/threads/:threadId/replies ───────────────────────
  app.post(
    '/api/repos/:owner/:repo/pulls/:number/threads/:threadId/replies',
    async (request) => {
      const session = requireSession(request)
      const { owner, repo } = readRepoParams(request.params)
      const number = readPullNumber(request.params)
      const threadId = readThreadId(request.params)
      const body = parseJsonBody<ReplyThreadBody>(request, replyThreadSchema)
      const client = services.forgejo({ login: session.record.login })
      const base = repoApiPath(owner, repo)

      const detail = await loadPullDetail(services, client, owner, repo, number)
      const thread = detail.threads.find((candidate) => candidate.id === threadId)
      if (!thread) {
        throw new ApiError(404, 'thread_not_found', 'The review thread was not found on this pull request.')
      }

      // The request must target the thread's own anchor so the reply lands in
      // the same conversation (Forgejo has no parent-comment API).
      const targetPath = thread.path.length > 0 ? thread.path : body.path
      const geometryMismatch =
        (thread.path.length > 0 && body.path.length > 0 && body.path !== thread.path) ||
        body.side !== thread.side ||
        (thread.line > 0 && body.line !== thread.line)
      if (geometryMismatch) {
        throw new ApiError(
          400,
          'validation_failed',
          'The reply target does not match the review thread.',
          { path: 'Reply path must match the thread.', side: 'Reply side must match the thread.', line: 'Reply line must match the thread.' },
        )
      }
      if (targetPath.length === 0) {
        throw new ApiError(
          400,
          'validation_failed',
          'A file path is required to reply to a file-level review thread.',
          { path: 'A path is required.' },
        )
      }

      // Forgejo 17's COMMENT-review API does not consistently enforce write
      // access. Require it in the BFF so a read-only participant cannot create
      // review comments or mutate the conversation.
      if (!(await hasRepoWriteAccess(client, owner, repo, session.record.login))) {
        throw new ApiError(
          403,
          'forbidden',
          'You do not have permission to reply in this review conversation.',
        )
      }

      const comment: ForgejoCreateReviewComment = { path: targetPath, body: body.body }
      if (thread.line > 0) {
        if (thread.side === 'new') comment.new_position = thread.line
        else comment.old_position = thread.line
      }
      if (thread.startLine !== undefined && thread.line > thread.startLine) {
        comment.extra_lines_count = thread.line - thread.startLine
      }

      try {
        // Forgejo has no reply endpoint: a one-comment COMMENT review on the
        // same path/side/line lands in the same conversation thread.
        await client.post<unknown>(`${base}/pulls/${number}/reviews`, {
          event: 'COMMENT',
          body: body.body,
          comments: [comment],
        })
      } catch (error) {
        throw mapPullWriteError(error, 'The reply could not be created.')
      }

      return loadPullDetail(services, client, owner, repo, number)
    },
  )
  // ── DELETE .../threads/:threadId/comments/:commentId ───────────────────────
  app.delete(
    '/api/repos/:owner/:repo/pulls/:number/threads/:threadId/comments/:commentId',
    async (request) => {
      const session = requireSession(request)
      const { owner, repo } = readRepoParams(request.params)
      const number = readPullNumber(request.params)
      const threadId = readThreadId(request.params)
      const commentId = readCommentId(request.params)
      const client = services.forgejo({ login: session.record.login })

      const detail = await loadPullDetail(services, client, owner, repo, number)
      const located = requireThreadComment(detail, threadId, commentId)
      await assertCanManageReviewComment(client, owner, repo, session, located.comment)

      const reviewId = located.comment.reviewId
      if (typeof reviewId !== 'number') {
        throw new ApiError(
          409,
          'comment_not_deletable',
          'Forgejo did not expose the review id for this comment, so it cannot be deleted.',
        )
      }

      try {
        await client.delete<unknown>(
          `${repoApiPath(owner, repo)}/pulls/${number}/reviews/${reviewId}/comments/${commentId}`,
        )
      } catch (error) {
        throw mapPullWriteError(error, 'The review comment could not be deleted.')
      }

      const response: DeletePullThreadCommentResponse = { threadId, commentId, deleted: true }
      return response
    },
  )

  // ── PATCH .../threads/:threadId/comments/:commentId ────────────────────────
  app.patch(
    '/api/repos/:owner/:repo/pulls/:number/threads/:threadId/comments/:commentId',
    async (request) => {
      const session = requireSession(request)
      const { owner, repo } = readRepoParams(request.params)
      const number = readPullNumber(request.params)
      const threadId = readThreadId(request.params)
      const commentId = readCommentId(request.params)
      const body = parseJsonBody<EditThreadCommentBody>(request, editThreadCommentSchema)
      const client = services.forgejo({ login: session.record.login })
      const base = repoApiPath(owner, repo)

      const detail = await loadPullDetail(services, client, owner, repo, number)
      const located = requireThreadComment(detail, threadId, commentId)
      await assertCanManageReviewComment(client, owner, repo, session, located.comment)

      const reviewId = located.comment.reviewId
      if (typeof reviewId !== 'number') {
        throw new ApiError(
          409,
          'comment_not_editable',
          'Forgejo did not expose the review id for this comment, so it cannot be edited.',
        )
      }

      const targetPath = located.comment.path.length > 0
        ? located.comment.path
        : located.thread.path
      if (targetPath.length === 0) {
        throw new ApiError(
          409,
          'comment_not_editable',
          'This review comment has no file path and cannot be recreated.',
        )
      }
      const targetSide = located.comment.side
      const targetLine = located.comment.line ?? (located.thread.line > 0 ? located.thread.line : null)
      const targetStartLine = located.comment.startLine

      // Forgejo 17 has no review-comment edit API. Delete the old comment and
      // recreate it at the same path/side/line as a one-comment COMMENT review
      // (same approach as thread replies). Caveat: the recreated comment gets a
      // NEW id/review id and the edit history is lost upstream; this is
      // documented in README and must be treated as a BFF-side approximation.
      try {
        await client.delete<unknown>(
          `${base}/pulls/${number}/reviews/${reviewId}/comments/${commentId}`,
        )
      } catch (error) {
        throw mapPullWriteError(error, 'The review comment could not be removed for editing.')
      }

      const replacement: ForgejoCreateReviewComment = {
        path: targetPath,
        body: body.body,
      }
      if (targetLine !== null && targetLine > 0) {
        if (targetSide === 'new') replacement.new_position = targetLine
        else replacement.old_position = targetLine
      }
      if (targetStartLine !== null && targetLine !== null && targetLine > targetStartLine) {
        replacement.extra_lines_count = targetLine - targetStartLine
      }

      try {
        await client.post<unknown>(`${base}/pulls/${number}/reviews`, {
          event: 'COMMENT',
          body: body.body,
          comments: [replacement],
        })
      } catch (error) {
        request.log.error(
          { err: error },
          'review comment was deleted but its edited replacement could not be created',
        )
        throw mapPullWriteError(
          error,
          'The review comment was removed but the edited replacement could not be created.',
        )
      }

      return loadPullDetail(services, client, owner, repo, number)
    },
  )

}

/**
 * Write authorization for BFF-owned mutations that Forgejo 17 cannot enforce
 * through an API call (thread resolve overlay) and for thread replies. Resolve
 * is not a "comment author" action: allowing a read-only participant to resolve
 * would let a reader hide maintainers' conversations. Require push/admin on the
 * repository; fail closed on permission-probe errors.
 */
async function hasRepoWriteAccess(
  client: ForgejoClient,
  owner: string,
  repo: string,
  login: string,
): Promise<boolean> {
  try {
    const permission = await client.get<{ push?: boolean; admin?: boolean }>(
      `${repoApiPath(owner, repo)}/collaborators/${encodeURIComponent(login)}/permission`,
    )
    return permission?.push === true || permission?.admin === true
  } catch {
    return false
  }
}

/** Find a comment inside the requested thread; 404s distinguish thread/comment. */
function requireThreadComment(
  detail: PullRequestDetail,
  threadId: string,
  commentId: number,
): { thread: PullReviewThread; comment: PullReviewComment } {
  const thread = detail.threads.find((candidate) => candidate.id === threadId)
  if (!thread) {
    throw new ApiError(404, 'thread_not_found', 'The review thread was not found on this pull request.')
  }
  const comment = thread.comments.find((candidate) => candidate.id === commentId)
  if (!comment) {
    throw new ApiError(
      404,
      'comment_not_found',
      'The review comment was not found in this review thread.',
    )
  }
  return { thread, comment }
}

/**
 * Authors may manage their own comments; site admins and repository
 * push/admin collaborators may manage any comment in the repository.
 */
async function assertCanManageReviewComment(
  client: ForgejoClient,
  owner: string,
  repo: string,
  session: AuthenticatedSession,
  comment: PullReviewComment,
): Promise<void> {
  const login = session.record.login
  if (comment.author.login.toLowerCase() === login.toLowerCase()) return
  if (session.record.isAdmin) return
  if (await hasRepoWriteAccess(client, owner, repo, login)) return
  throw new ApiError(
    403,
    'forbidden',
    'You do not have permission to edit or delete this review comment.',
  )
}

/** Map shared inline-comment targets to Forgejo's review-comment payload. */
function toForgejoReviewComments(
  comments: ReadonlyArray<{
    path: string
    body: string
    side: 'new' | 'old'
    line: number
    startLine?: number
  }>,
): ForgejoCreateReviewComment[] {
  return comments.map((comment) => {
    const mapped: ForgejoCreateReviewComment = { path: comment.path, body: comment.body }
    if (comment.side === 'new') mapped.new_position = comment.line
    else mapped.old_position = comment.line
    if (comment.startLine !== undefined && comment.line > comment.startLine) {
      mapped.extra_lines_count = comment.line - comment.startLine
    }
    return mapped
  })
}

// ── Detail assembly ─────────────────────────────────────────────────────────

export async function loadPullDetail(
  services: Services,
  client: ForgejoClient,
  owner: string,
  repo: string,
  number: number,
): Promise<PullRequestDetail> {
  const base = repoApiPath(owner, repo)
  const repoFullName = `${owner}/${repo}`
  const raw = await client.get<ForgejoPullRequest>(`${base}/pulls/${number}`)
  if (typeof raw !== 'object' || raw === null) {
    throw new ApiError(404, 'not_found', 'The requested pull request was not found.')
  }

  const [reviewsRaw, commentsRaw, commitsRaw, diff, checks, overlays] = await Promise.all([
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
    services.threadResolutions
      .list(repoFullName, number)
      .catch(() => new Map<string, ThreadResolutionRecord>()),
  ])

  const files = diff.files
  const rawReviews = asArray<ForgejoPullReview>(reviewsRaw)
  const reviews = rawReviews.map(toPullReview)
  const comments = asArray<ForgejoIssueComment>(commentsRaw)
  const commits = asArray<ForgejoCommitListItem>(commitsRaw)
    .map(toPullCommit)
    .filter((commit): commit is NonNullable<ReturnType<typeof toPullCommit>> => commit !== null)

  // Review comments are fetched per review (Forgejo has no repo-wide review
  // comment endpoint) and grouped into stable threads with the resolve overlay.
  const reviewComments = await loadReviewComments(client, base, number, rawReviews)
  const threads = buildReviewThreads(reviewComments, overlays, repoFullName, number)

  const reviewers = deriveReviewers(raw, reviews)
  const reviewDecision = deriveReviewDecision(raw, reviews)
  const summary = toPullRequestSummary(raw, { reviewers, reviewDecision })
  // Forgejo can report stale zero stats for AGit-created pull requests
  // (`refs/for/<base>/<topic>`) even while the diff endpoint has the changes.
  // When upstream claims zero changed files but the parsed diff is non-empty,
  // the diff is authoritative; non-zero upstream stats are kept as-is because
  // a truncated diff would otherwise undercount a large PR.
  const rawChangedFiles = typeof raw.changed_files === 'number' ? raw.changed_files : 0
  if (rawChangedFiles === 0 && files.length > 0 && !diff.truncated) {
    summary.changedFiles = files.length
    summary.additions = files.reduce((total, file) => total + file.additions, 0)
    summary.deletions = files.reduce((total, file) => total + file.deletions, 0)
  }
  const mergeBlockers = deriveMergeBlockers(raw, checks, reviewDecision)

  const detail: PullRequestDetail = {
    ...summary,
    body: nonEmptyString(raw.body) ?? '',
    commits,
    files,
    reviews,
    timeline: buildPullTimeline(raw, reviews, comments, commits),
    checks,
    threads,
    canMerge: mergeBlockers.length === 0,
    mergeBlockers,
  }
  return detail
}

async function loadReviewComments(
  client: ForgejoClient,
  base: string,
  number: number,
  reviews: readonly ForgejoPullReview[],
): Promise<PullReviewComment[]> {
  const reviewIds: number[] = []
  for (const review of reviews) {
    if (typeof review.id === 'number' && Number.isSafeInteger(review.id) && review.id > 0) {
      reviewIds.push(review.id)
    }
    if (reviewIds.length >= MAX_REVIEWS_WITH_COMMENTS) break
  }

  const batches = await mapWithConcurrency(reviewIds, 3, async (reviewId) => {
    try {
      const raw = await client.get<ForgejoReviewComment[]>(
        `${base}/pulls/${number}/reviews/${reviewId}/comments`,
        { limit: MAX_REVIEW_COMMENTS },
      )
      return { reviewId, comments: asArray<ForgejoReviewComment>(raw) }
    } catch {
      // Inline comments are a degraded path; the review list still renders.
      return { reviewId, comments: [] as ForgejoReviewComment[] }
    }
  })

  const mapped: PullReviewComment[] = []
  for (const batch of batches) {
    for (const rawComment of batch.comments) {
      if (mapped.length >= MAX_TOTAL_REVIEW_COMMENTS) return mapped
      const comment = toPullReviewComment(rawComment, batch.reviewId)
      if (comment) mapped.push(comment)
    }
  }
  return mapped
}

async function loadPullDiff(
  client: ForgejoClient,
  base: string,
  number: number,
): Promise<{ files: PullDiffFile[]; truncated: boolean }> {
  try {
    const response = await client.getText(`${base}/pulls/${number}.diff`)
    let text = response.text
    let truncated = false
    if (Buffer.byteLength(text, 'utf8') > MAX_DIFF_TEXT_BYTES) {
      truncated = true
      text = Buffer.from(text, 'utf8').subarray(0, MAX_DIFF_TEXT_BYTES).toString('utf8')
    }
    return { files: parseUnifiedDiff(text).files, truncated }
  } catch {
    // Diff rendering is a degraded path: the detail still renders metadata.
    return { files: [], truncated: false }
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
