import type {
  PullActor,
  PullCheck,
  PullCheckConclusion,
  PullCheckStatus,
  PullCommit,
  PullLabel,
  PullRequestState,
  PullRequestSummary,
  PullReview,
  PullReviewDecision,
  PullReviewer,
  PullReviewState,
  PullTimelineItem,
} from '@forgelite/shared'
import type {
  ForgejoCommitListItem,
  ForgejoCommitStatus,
  ForgejoIssueComment,
  ForgejoLabel,
  ForgejoPullRequest,
  ForgejoPullReview,
  ForgejoUser,
} from './types.js'
import { nonEmptyString } from './mappers.js'

/** Map a Forgejo user to the stable, transport-safe actor shape. */
export function toPullActor(user: ForgejoUser | null | undefined): PullActor {
  const login = nonEmptyString(user?.login) ?? 'unknown'
  return {
    login,
    name: nonEmptyString(user?.full_name) ?? login,
    avatarUrl: nonEmptyString(user?.avatar_url) ?? '',
  }
}

export function mapPullRequestState(raw: ForgejoPullRequest): PullRequestState {
  if (raw.merged === true || nonEmptyString(raw.merged_at) !== null) return 'merged'
  return (nonEmptyString(raw.state) ?? 'open').toLowerCase() === 'closed' ? 'closed' : 'open'
}

export function mapReviewState(
  state: string | null | undefined,
): PullReview['state'] {
  switch ((state ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'approved'
    case 'REQUEST_CHANGES':
      return 'changes_requested'
    case 'COMMENT':
      return 'commented'
    case 'DISMISSED':
      return 'dismissed'
    case 'PENDING':
    case 'REQUEST_REVIEW':
    default:
      return 'pending'
  }
}

/** Reviewer state (no dismissed state in `PullReviewer`). */
function toReviewerState(state: PullReview['state']): PullReviewState {
  if (state === 'approved' || state === 'changes_requested' || state === 'commented') return state
  return 'pending'
}

type TimelineReviewState = 'approved' | 'changes_requested' | 'commented'

function toTimelineReviewState(state: PullReview['state']): TimelineReviewState | null {
  if (state === 'approved' || state === 'changes_requested' || state === 'commented') return state
  return null
}

function reviewSummaryLabel(state: PullReview['state']): string | undefined {
  if (state === 'approved') return 'Approved these changes'
  if (state === 'changes_requested') return 'Requested changes'
  if (state === 'commented') return 'Reviewed and commented'
  return undefined
}

export function toPullLabel(raw: ForgejoLabel): PullLabel | null {
  const name = nonEmptyString(raw.name)
  if (!name) return null
  return { name, color: nonEmptyString(raw.color) ?? 'd8dee9' }
}

function requestedReviewers(raw: ForgejoPullRequest): PullReviewer[] {
  const reviewers: PullReviewer[] = []
  for (const user of raw.requested_reviewers ?? []) {
    const login = nonEmptyString(user.login)
    if (login) reviewers.push({ login, state: 'pending' })
  }
  return reviewers
}

function assignees(raw: ForgejoPullRequest): string[] {
  const logins = new Set<string>()
  for (const user of raw.assignees ?? []) {
    const login = nonEmptyString(user.login)
    if (login) logins.add(login)
  }
  const single = nonEmptyString(raw.assignee?.login)
  if (single) logins.add(single)
  return [...logins]
}

export interface SummaryOverrides {
  reviewers?: PullReviewer[]
  reviewDecision?: PullReviewDecision
}

/** Map a Forgejo pull request to `PullRequestSummary`. */
export function toPullRequestSummary(
  raw: ForgejoPullRequest,
  overrides: SummaryOverrides = {},
): PullRequestSummary {
  const summary: PullRequestSummary = {
    id: typeof raw.id === 'number' ? raw.id : 0,
    number: typeof raw.number === 'number' ? raw.number : 0,
    title: nonEmptyString(raw.title) ?? 'Untitled pull request',
    state: mapPullRequestState(raw),
    draft: raw.draft === true,
    author: toPullActor(raw.user),
    createdAt: nonEmptyString(raw.created_at) ?? new Date(0).toISOString(),
    updatedAt:
      nonEmptyString(raw.updated_at) ??
      nonEmptyString(raw.created_at) ??
      new Date(0).toISOString(),
    baseRef: nonEmptyString(raw.base?.ref) ?? '',
    headRef: nonEmptyString(raw.head?.ref) ?? '',
    baseSha: nonEmptyString(raw.base?.sha) ?? '',
    headSha: nonEmptyString(raw.head?.sha) ?? '',
    labels: (raw.labels ?? [])
      .map((label) => toPullLabel(label))
      .filter((label): label is PullLabel => label !== null),
    reviewers: overrides.reviewers ?? requestedReviewers(raw),
    assignees: assignees(raw),
    additions: typeof raw.additions === 'number' ? raw.additions : 0,
    deletions: typeof raw.deletions === 'number' ? raw.deletions : 0,
    changedFiles: typeof raw.changed_files === 'number' ? raw.changed_files : 0,
    commentsCount: typeof raw.comments === 'number' ? raw.comments : 0,
    mergeable: raw.mergeable === true,
    mergeableState: nonEmptyString(raw.mergeable_state),
    reviewDecision: overrides.reviewDecision ?? null,
  }

  const closedAt = nonEmptyString(raw.closed_at)
  if (closedAt) summary.closedAt = closedAt
  const mergedAt = nonEmptyString(raw.merged_at)
  if (mergedAt) summary.mergedAt = mergedAt
  return summary
}

export function toPullReview(raw: ForgejoPullReview): PullReview {
  return {
    id: typeof raw.id === 'number' ? raw.id : 0,
    author: toPullActor(raw.user ?? raw.reviewer ?? null),
    state: mapReviewState(raw.state),
    body: nonEmptyString(raw.body) ?? '',
    submittedAt: nonEmptyString(raw.submitted_at) ?? '',
    commentsCount: typeof raw.comments_count === 'number' ? raw.comments_count : 0,
  }
}

export function toPullCommit(raw: ForgejoCommitListItem): PullCommit | null {
  const sha = nonEmptyString(raw.sha)
  if (!sha) return null
  const message = nonEmptyString(raw.commit?.message) ?? ''
  const lines = message.split('\n')
  const firstLine = lines[0] ?? ''
  const body = lines.slice(1).join('\n').trim()
  const commit: PullCommit = {
    sha,
    shortSha: sha.slice(0, 7),
    message: firstLine,
    author:
      nonEmptyString(raw.commit?.author?.name) ??
      nonEmptyString(raw.author?.login) ??
      'unknown',
    createdAt:
      nonEmptyString(raw.commit?.author?.date) ??
      nonEmptyString(raw.commit?.committer?.date) ??
      new Date(0).toISOString(),
    verified: raw.commit?.verification?.verified === true,
    parents: (raw.parents ?? [])
      .map((parent) => nonEmptyString(parent.sha))
      .filter((parentSha): parentSha is string => parentSha !== null),
  }
  if (body.length > 0) commit.body = body
  const authorLogin = nonEmptyString(raw.author?.login)
  if (authorLogin) commit.authorLogin = authorLogin
  const avatarUrl = nonEmptyString(raw.author?.avatar_url)
  if (avatarUrl) commit.avatarUrl = avatarUrl
  return commit
}

/**
 * Commit-status `target_url` is repository-writer-controlled and is rendered as
 * a link. Only HTTP(S) and single-slash app paths are safe link targets; drop
 * `javascript:`, `data:`, protocol-relative and malformed values instead of
 * handing an active scheme to the browser.
 */
export function safeStatusDetailsUrl(value: unknown): string | null {
  const raw = nonEmptyString(value)
  if (raw === null) return null
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null
  if (raw.startsWith('/')) {
    return raw.startsWith('//') || raw.startsWith('/\\') ? null : raw
  }
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? raw : null
  } catch {
    return null
  }
}

/** Map Forgejo commit statuses (the `combined status` payload) to `PullCheck[]`. */
export function toPullChecks(statuses: readonly ForgejoCommitStatus[]): PullCheck[] {
  const checks: PullCheck[] = []
  statuses.forEach((status, index) => {
    const upstream = (nonEmptyString(status.status) ?? '').toLowerCase()
    const checkStatus: PullCheckStatus =
      upstream === 'pending' ? 'in_progress' : 'completed'
    let conclusion: PullCheckConclusion | undefined
    if (upstream === 'success') conclusion = 'success'
    else if (upstream === 'failure' || upstream === 'error') conclusion = 'failure'
    else if (upstream === 'warning') conclusion = 'neutral'
    else if (upstream !== 'pending') conclusion = 'neutral'

    const name = nonEmptyString(status.context) ?? `status-${status.id ?? index}`
    const check: PullCheck = {
      id: `commit-status:${status.id ?? name}`,
      name,
      workflow: 'Forgejo commit status',
      status: checkStatus,
    }
    if (conclusion) check.conclusion = conclusion
    const description = nonEmptyString(status.description)
    if (description) check.description = description
    const startedAt = nonEmptyString(status.created_at) ?? nonEmptyString(status.updated_at)
    if (startedAt) check.startedAt = startedAt
    const detailsUrl = safeStatusDetailsUrl(status.target_url)
    if (detailsUrl) check.detailsUrl = detailsUrl
    checks.push(check)
  })
  return checks
}

/** Latest review state per reviewer, merged with pending requested reviewers. */
export function deriveReviewers(
  raw: ForgejoPullRequest,
  reviews: readonly PullReview[],
): PullReviewer[] {
  const byLogin = new Map<string, PullReviewer>()
  for (const reviewer of requestedReviewers(raw)) {
    byLogin.set(reviewer.login.toLowerCase(), reviewer)
  }
  for (const review of reviews) {
    const login = review.author.login
    if (login === 'unknown') continue
    if (!review.submittedAt) continue
    byLogin.set(login.toLowerCase(), {
      login,
      state: toReviewerState(review.state),
      submittedAt: review.submittedAt,
    })
  }
  return [...byLogin.values()]
}

/** Merge the latest review per author into the contract's review decision. */
export function deriveReviewDecision(
  raw: ForgejoPullRequest,
  reviews: readonly PullReview[],
): PullReviewDecision {
  const latestByAuthor = new Map<string, PullReview>()
  for (const review of reviews) {
    const key = review.author.login.toLowerCase()
    if (!review.submittedAt) continue
    const previous = latestByAuthor.get(key)
    if (!previous || previous.submittedAt < review.submittedAt) {
      latestByAuthor.set(key, review)
    }
  }

  let approved = false
  let changesRequested = false
  for (const review of latestByAuthor.values()) {
    if (review.state === 'changes_requested') changesRequested = true
    else if (review.state === 'approved') approved = true
  }
  if (changesRequested) return 'changes_requested'
  if (approved) return 'approved'
  const requested = requestedReviewers(raw).length
  return requested > 0 ? 'review_required' : null
}

/** Combine opened/comments/reviews/commits/merged/closed into conversation order. */
export function buildPullTimeline(
  raw: ForgejoPullRequest,
  reviews: readonly PullReview[],
  comments: readonly ForgejoIssueComment[],
  commits: readonly PullCommit[],
): PullTimelineItem[] {
  const items: PullTimelineItem[] = []
  const author = toPullActor(raw.user)
  const createdAt = nonEmptyString(raw.created_at)

  if (createdAt) {
    items.push({
      id: 'opened',
      kind: 'opened',
      author,
      createdAt,
      meta: `${nonEmptyString(raw.head?.ref) ?? '?'} → ${nonEmptyString(raw.base?.ref) ?? '?'}`,
    })
  }

  for (const comment of comments) {
    const body = nonEmptyString(comment.body)
    const commentCreatedAt = nonEmptyString(comment.created_at)
    if (!body || !commentCreatedAt) continue
    const item: PullTimelineItem = {
      id: `comment:${comment.id ?? items.length}`,
      kind: 'comment',
      author: toPullActor(comment.user),
      body,
      createdAt: commentCreatedAt,
    }
    items.push(item)
  }

  for (const review of reviews) {
    if (!review.submittedAt) continue
    const timelineState = toTimelineReviewState(review.state)
    if (!timelineState) continue
    const item: PullTimelineItem = {
      id: `review:${review.id}`,
      kind: 'review',
      author: review.author,
      createdAt: review.submittedAt,
      reviewState: timelineState,
    }
    if (review.body.length > 0) item.body = review.body
    const summaryLabel = reviewSummaryLabel(review.state)
    if (summaryLabel) item.reviewSummary = summaryLabel
    if (review.commitId) item.commitSha = review.commitId
    items.push(item)
  }

  for (const commit of commits) {
    items.push({
      id: `commit:${commit.sha}`,
      kind: 'commit',
      author: {
        login: commit.authorLogin ?? commit.author,
        name: commit.author,
        avatarUrl: commit.avatarUrl ?? '',
      },
      createdAt: commit.createdAt,
      commitSha: commit.sha,
      commitMessage: commit.message,
    })
  }

  const mergedAt = nonEmptyString(raw.merged_at)
  if (mergedAt) {
    items.push({
      id: 'merged',
      kind: 'merged',
      author: toPullActor(raw.merged_by ?? raw.user),
      createdAt: mergedAt,
      meta: nonEmptyString(raw.merge_commit_sha) ?? undefined,
    })
  } else {
    const closedAt = nonEmptyString(raw.closed_at)
    if (closedAt) {
      items.push({
        id: 'closed',
        kind: 'closed',
        author,
        createdAt: closedAt,
      })
    }
  }

  items.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  return items
}

/** Why the current user cannot merge this PR from the BFF's point of view. */
export function deriveMergeBlockers(
  raw: ForgejoPullRequest,
  checks: readonly PullCheck[],
  reviewDecision: PullReviewDecision,
): string[] {
  const blockers: string[] = []
  const merged = raw.merged === true || nonEmptyString(raw.merged_at) !== null
  if (merged) {
    blockers.push('already_merged')
    return blockers
  }
  if ((nonEmptyString(raw.state) ?? 'open').toLowerCase() !== 'open') blockers.push('not_open')
  if (raw.draft === true) blockers.push('draft')
  if (raw.mergeable !== true) blockers.push('not_mergeable')
  if (reviewDecision === 'changes_requested') blockers.push('changes_requested')
  if (checks.some((check) => check.conclusion === 'failure')) blockers.push('checks_failed')
  return blockers
}
