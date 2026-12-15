/** Inline pull-request review threads, comments and resolve contracts. */

import type { PullActor } from './pulls.js'

export type PullThreadSide = 'new' | 'old'
export type PullThreadState = 'open' | 'resolved'

export interface PullReviewComment {
  id: number
  reviewId: number | null
  author: PullActor
  body: string
  createdAt: string
  path: string
  side: PullThreadSide
  line: number | null
  startLine: number | null
  diffHunk: string | null
  resolved: boolean
  resolvedBy?: PullActor
  resolvedAt?: string
}

export interface PullReviewThread {
  id: string
  path: string
  side: PullThreadSide
  line: number
  startLine?: number
  hunkHeader?: string
  fileLevel: boolean
  state: PullThreadState
  resolved: boolean
  resolvedBy?: PullActor
  resolvedAt?: string
  comments: PullReviewComment[]
}

export interface CreatePullReviewComment {
  path: string
  body: string
  side: PullThreadSide
  line: number
  startLine?: number
}

export interface CreatePullReviewRequestWithComments {
  event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'
  body: string
  commitId?: string
  comments?: CreatePullReviewComment[]
}

export interface PullThreadReplyRequest {
  body: string
  path: string
  side: PullThreadSide
  line: number
  startLine?: number
}

export interface ResolvePullThreadRequest {
  resolved: boolean
}

export interface ResolvePullThreadResponse {
  threadId: string
  resolved: boolean
  resolvedBy?: PullActor
  resolvedAt?: string
}

export interface EditPullThreadCommentRequest {
  body: string
}

export interface DeletePullThreadCommentResponse {
  threadId: string
  commentId: number
  deleted: boolean
}
