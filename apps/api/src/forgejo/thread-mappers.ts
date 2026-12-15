import { createHash } from 'node:crypto'
import type {
  PullReviewComment,
  PullReviewThread,
  PullThreadSide,
} from '@forgelite/shared'
import type { ForgejoReviewComment } from './types.js'
import type { ThreadResolutionRecord } from '../auth/thread-resolution-store.js'
import { nonEmptyString } from './mappers.js'
import { toPullActor } from './pulls-mappers.js'

/**
 * Inline review comment / thread mapping.
 *
 * Forgejo has no explicit thread parent id (spec Gap H), so threads are grouped
 * by `path + side + line`. The thread id is a stable, URL-safe opaque hash of
 * that grouping key (never a comment id), so it survives re-fetches and is safe
 * in URLs. The BFF resolve overlay always wins over any upstream `resolver`
 * field, because Forgejo 17 has no resolve API and the overlay is authoritative.
 */

export const THREAD_ID_PREFIX = 'th_'
const THREAD_ID_VERSION = 'v1'

function positiveLine(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

/** Stable opaque thread id derived from the comment grouping key. */
export function threadIdFor(
  repoFullName: string,
  pullNumber: number,
  path: string,
  side: PullThreadSide,
  line: number | null,
): string {
  const key = `${repoFullName.trim().toLowerCase()}#${pullNumber}:${path}|${side}|${line ?? 'file'}`
  const digest = createHash('sha256')
    .update(`forgelite:thread:${THREAD_ID_VERSION}:${key}`)
    .digest('base64url')
  return `${THREAD_ID_PREFIX}${digest}`
}

/**
 * Map one Forgejo review comment to the shared contract. `side` prefers an
 * explicit `side` field, then derives from the new-side position fields
 * (`line`/`new_position`/`position`) versus old-side fields
 * (`original_line`/`old_position`/`original_position`).
 */
export function toPullReviewComment(
  raw: ForgejoReviewComment,
  fallbackReviewId: number | null = null,
): PullReviewComment | null {
  const id = typeof raw.id === 'number' ? raw.id : null
  if (id === null) return null

  const newLine =
    positiveLine(raw.line) ??
    positiveLine(raw.new_position) ??
    positiveLine(raw.position)
  const oldLine =
    positiveLine(raw.original_line) ??
    positiveLine(raw.old_position) ??
    positiveLine(raw.original_position)

  const explicitSide = (nonEmptyString(raw.side) ?? '').toLowerCase()
  let side: PullThreadSide
  let line: number | null
  if (explicitSide === 'old' || explicitSide === 'left') {
    side = 'old'
    line = oldLine ?? newLine
  } else if (explicitSide === 'new' || explicitSide === 'right') {
    side = 'new'
    line = newLine ?? oldLine
  } else if (newLine !== null) {
    side = 'new'
    line = newLine
  } else if (oldLine !== null) {
    side = 'old'
    line = oldLine
  } else {
    side = 'new'
    line = null
  }

  const startCandidate =
    side === 'old' ? positiveLine(raw.start_original_line) : positiveLine(raw.start_line)
  const startLine =
    startCandidate !== null && line !== null && startCandidate < line ? startCandidate : null

  const rawReviewId =
    typeof raw.pull_request_review_id === 'number'
      ? raw.pull_request_review_id
      : typeof raw.review_id === 'number'
        ? raw.review_id
        : null

  const rawResolver = raw.resolver ? toPullActor(raw.resolver) : null
  const comment: PullReviewComment = {
    id,
    reviewId: rawReviewId ?? fallbackReviewId,
    author: toPullActor(raw.user),
    body: nonEmptyString(raw.body) ?? '',
    createdAt: nonEmptyString(raw.created_at) ?? new Date(0).toISOString(),
    path: nonEmptyString(raw.path) ?? '',
    side,
    line,
    startLine,
    diffHunk: nonEmptyString(raw.diff_hunk),
    resolved: rawResolver !== null,
  }
  if (rawResolver) comment.resolvedBy = rawResolver
  return comment
}

/**
 * Group mapped comments into threads by `path + side + line`, apply the BFF
 * resolve overlay (overlay always wins), and sort replies chronologically.
 */
export function buildReviewThreads(
  comments: readonly PullReviewComment[],
  overlays: ReadonlyMap<string, ThreadResolutionRecord>,
  repoFullName: string,
  pullNumber: number,
): PullReviewThread[] {
  const groups = new Map<string, PullReviewComment[]>()
  const groupKey = new Map<string, { path: string; side: PullThreadSide; line: number | null }>()

  for (const comment of comments) {
    const threadId = threadIdFor(repoFullName, pullNumber, comment.path, comment.side, comment.line)
    let group = groups.get(threadId)
    if (!group) {
      group = []
      groups.set(threadId, group)
      groupKey.set(threadId, {
        path: comment.path,
        side: comment.side,
        line: comment.line,
      })
    }
    group.push(comment)
  }

  const threads: PullReviewThread[] = []
  for (const [threadId, groupComments] of groups) {
    const key = groupKey.get(threadId)
    if (!key) continue
    groupComments.sort((left, right) => {
      const byDate = left.createdAt.localeCompare(right.createdAt)
      return byDate !== 0 ? byDate : left.id - right.id
    })
    const root = groupComments[0]
    if (!root) continue

    const overlay = overlays.get(threadId)
    const resolved = overlay ? overlay.resolved : root.resolved
    const resolvedBy = overlay ? overlay.resolvedBy : root.resolvedBy
    const resolvedAt = overlay ? overlay.resolvedAt : root.resolvedAt

    // The overlay is authoritative for every comment in the thread too.
    for (const comment of groupComments) {
      comment.resolved = resolved
      if (resolved && resolvedBy) comment.resolvedBy = resolvedBy
      else delete comment.resolvedBy
      if (resolved && resolvedAt) comment.resolvedAt = resolvedAt
      else delete comment.resolvedAt
    }

    const hunkHeader = extractHunkHeader(root.diffHunk)
    const thread: PullReviewThread = {
      id: threadId,
      path: key.path,
      side: key.side,
      line: key.line ?? 0,
      fileLevel: key.path.length === 0 || key.line === null,
      state: resolved ? 'resolved' : 'open',
      resolved,
      comments: groupComments,
    }
    if (root.startLine !== null && root.startLine !== undefined) thread.startLine = root.startLine
    if (hunkHeader) thread.hunkHeader = hunkHeader
    if (resolved && resolvedBy) thread.resolvedBy = resolvedBy
    if (resolved && resolvedAt) thread.resolvedAt = resolvedAt
    threads.push(thread)
  }

  threads.sort((left, right) => {
    const byPath = left.path.localeCompare(right.path)
    if (byPath !== 0) return byPath
    const byLine = left.line - right.line
    if (byLine !== 0) return byLine
    const bySide = left.side.localeCompare(right.side)
    if (bySide !== 0) return bySide
    return left.id.localeCompare(right.id)
  })
  return threads
}

function extractHunkHeader(diffHunk: string | null): string | null {
  if (!diffHunk) return null
  const firstLine = diffHunk.split('\n')[0] ?? ''
  return firstLine.startsWith('@@') ? firstLine : null
}
