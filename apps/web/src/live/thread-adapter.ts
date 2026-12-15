import type { PullReviewThread } from '@forgelite/shared';
import type { ReviewComment, ReviewThread } from '../types';

/**
 * Mapping between the BFF inline-thread contracts (`@forgelite/shared`) and
 * the prototype's `ReviewThread` model. Pure and unit-tested with Node's
 * native runner.
 */

function mapThreadComment(comment: PullReviewThread['comments'][number]): ReviewComment {
  return {
    id: String(comment.id),
    author: comment.author.login,
    body: comment.body,
    createdAt: comment.createdAt,
    edited: false,
    persisted: true,
    /* Reactions are not part of the phase-3 BFF contract. */
  };
}

export function mapPullThread(thread: PullReviewThread): ReviewThread {
  return {
    id: String(thread.id),
    filePath: thread.path,
    side: thread.side,
    line: typeof thread.line === 'number' ? thread.line : 1,
    startLine: thread.startLine,
    hunkHeader: thread.hunkHeader ?? '',
    comments: Array.isArray(thread.comments) ? thread.comments.map(mapThreadComment) : [],
    resolved: thread.resolved || thread.state === 'resolved',
    resolvedBy: thread.resolvedBy?.login,
    resolvedAt: thread.resolvedAt,
    fileLevel: thread.fileLevel,
  };
}

export function mapPullThreads(
  threads: PullReviewThread[] | undefined | null,
): ReviewThread[] {
  return Array.isArray(threads) ? threads.map(mapPullThread) : [];
}

/** Minimal anchor echoed back when replying to a persisted thread. */
export interface ThreadReplyAnchor {
  id: string;
  path: string;
  side: 'new' | 'old';
  line: number;
  startLine?: number;
}

export function threadReplyAnchor(thread: ReviewThread): ThreadReplyAnchor {
  return {
    id: thread.id,
    path: thread.filePath,
    side: thread.side,
    line: thread.line,
    startLine: thread.startLine,
  };
}

/** Draft threads become `comments` on the create-review request. */
export interface DraftReviewInlineComment {
  path: string;
  body: string;
  side: 'new' | 'old';
  line: number;
  startLine?: number;
}

export function draftThreadsToReviewComments(
  threads: ReviewThread[],
): DraftReviewInlineComment[] {
  return threads
    .map((thread) => ({
      path: thread.filePath,
      body: (thread.comments[0]?.body ?? '').trim(),
      side: thread.side,
      line: thread.line,
      startLine: thread.startLine,
    }))
    .filter((comment) => comment.body.length > 0);
}
