import type { PullReviewThread } from './threads.js'

/**
 * Pull request review/merge contracts shared by the ForgeLite BFF and SPA.
 *
 * These are transport shapes, not Forgejo DTOs. The BFF owns the Forgejo
 * mapping and diff parsing; the web app can render them without knowing which
 * upstream endpoint produced each field.
 */

export type PullRequestState = 'open' | 'closed' | 'merged'
export type PullReviewState = 'pending' | 'approved' | 'changes_requested' | 'commented'
export type PullReviewDecision = 'approved' | 'changes_requested' | 'review_required' | null

export interface PullActor {
  login: string
  name: string
  avatarUrl: string
}

export interface PullLabel {
  name: string
  color: string
}

export interface PullReviewer {
  login: string
  state: PullReviewState
  submittedAt?: string
}

export interface PullRequestSummary {
  id: number
  number: number
  title: string
  state: PullRequestState
  draft: boolean
  author: PullActor
  createdAt: string
  updatedAt: string
  closedAt?: string
  mergedAt?: string
  baseRef: string
  headRef: string
  baseSha: string
  headSha: string
  labels: PullLabel[]
  reviewers: PullReviewer[]
  assignees: string[]
  additions: number
  deletions: number
  changedFiles: number
  commentsCount: number
  mergeable: boolean
  mergeableState: string | null
  reviewDecision: PullReviewDecision
  checklist?: {
    hasReviewers: boolean
    hasChecks: boolean
  }
}

export interface PullRequestListResponse {
  items: PullRequestSummary[]
  counts: {
    open: number
    closed: number
    merged: number
  }
  generatedAt: string
}

export type PullDiffLineType = 'context' | 'add' | 'del'

export interface PullDiffLine {
  type: PullDiffLineType
  content: string
  oldLine?: number
  newLine?: number
}

export interface PullDiffHunk {
  header: string
  oldStart: number
  newStart: number
  lines: PullDiffLine[]
}

export interface PullDiffFile {
  path: string
  oldPath?: string
  status: 'modified' | 'added' | 'deleted' | 'renamed'
  additions: number
  deletions: number
  binary: boolean
  hunks: PullDiffHunk[]
  language?: string
}

export interface PullCommit {
  sha: string
  shortSha: string
  message: string
  body?: string
  author: string
  authorLogin?: string
  avatarUrl?: string
  createdAt: string
  verified: boolean
  parents: string[]
}

export type PullTimelineKind =
  | 'opened'
  | 'comment'
  | 'review'
  | 'commit'
  | 'event'
  | 'merged'
  | 'closed'
  | 'reopened'
  | 'review_requested'
  | 'head_ref_force_pushed'

export interface PullTimelineItem {
  id: string
  kind: PullTimelineKind
  author?: PullActor
  body?: string
  createdAt: string
  reviewState?: 'approved' | 'changes_requested' | 'commented'
  reviewSummary?: string
  commitSha?: string
  commitMessage?: string
  event?: string
  meta?: string
}

export interface PullReview {
  id: number
  author: PullActor
  state: 'approved' | 'changes_requested' | 'commented' | 'pending' | 'dismissed'
  body: string
  submittedAt: string
  commitId?: string
  commentsCount: number
}

export type PullCheckStatus = 'queued' | 'in_progress' | 'completed'
export type PullCheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'skipped'
  | 'cancelled'
  | 'action_required'

export interface PullCheck {
  id: string
  name: string
  workflow: string
  status: PullCheckStatus
  conclusion?: PullCheckConclusion
  description?: string
  startedAt?: string
  detailsUrl?: string
}

export interface PullRequestDetail extends PullRequestSummary {
  body: string
  commits: PullCommit[]
  files: PullDiffFile[]
  reviews: PullReview[]
  timeline: PullTimelineItem[]
  checks: PullCheck[]
  /** Inline review threads loaded from review comments plus the BFF resolve overlay. */
  threads: PullReviewThread[]
  canMerge: boolean
  mergeBlockers: string[]
}

export type PullReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'

export interface CreatePullReviewRequest {
  event: PullReviewEvent
  body: string
  commitId?: string
}

export type PullMergeStrategy = 'merge' | 'squash' | 'rebase'

export interface MergePullRequestRequest {
  strategy: PullMergeStrategy
  deleteBranch: boolean
  title?: string
  message?: string
  headCommitId?: string
}

export interface MergePullRequestResponse {
  merged: boolean
  message: string
  sha?: string
}

export interface CreatePullCommentRequest {
  body: string
}

export interface PullCommentResponse {
  id: number
  author: PullActor
  body: string
  createdAt: string
}
