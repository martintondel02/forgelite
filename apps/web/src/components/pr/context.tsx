import { createContext, useContext } from 'react';
import type { AppCapabilities } from '../../app-context';
import type {
  PullRequest,
  Repo,
  ReviewComment,
  ReviewThread,
  TimelineItem,
  User,
} from '../../types';

/**
 * Live-mode control switches resolved from `AppContext.capabilities`.
 * Undefined/absent capabilities in demo mode resolve to everything enabled.
 */
export interface PRCapabilities {
  inlineComments: boolean;
  rerunChecks: boolean;
  editPullMetadata: boolean;
  markReady: boolean;
  reactions: boolean;
  mergeCli: boolean;
  /** Edit/delete thread comments; false in live until the BFF supports it. */
  threadEditing: boolean;
  /** Draft threads are published with the review; hide live-only actions. */
  pendingDraftThreads: boolean;
  /** Upstream comment edits are recreated (delete + create); show the caveat. */
  threadEditRecreates: boolean;
}

export const DEFAULT_PR_CAPABILITIES: PRCapabilities = {
  inlineComments: true,
  rerunChecks: true,
  editPullMetadata: true,
  markReady: true,
  reactions: true,
  mergeCli: true,
  threadEditing: true,
  pendingDraftThreads: false,
  threadEditRecreates: false,
};

export function resolvePRCapabilities(
  capabilities?: AppCapabilities,
): PRCapabilities {
  return {
    inlineComments: capabilities?.inlineComments !== false,
    rerunChecks: capabilities?.rerunChecks !== false,
    editPullMetadata: capabilities?.editPullMetadata !== false,
    markReady: capabilities?.markReady !== false,
    reactions: capabilities?.reactions !== false,
    mergeCli: capabilities?.mergeCli !== false,
    threadEditing: capabilities?.threadEditing !== false,
    pendingDraftThreads: capabilities?.pendingDraftThreads === true,
    threadEditRecreates: capabilities?.threadEditRecreates === true,
  };
}

/** Review actions that change the pull request and persist through context. */
export type ReviewVerdict = 'approve' | 'request_changes' | 'comment';

export interface ReactionToggle {
  key: string;
  kind: 'timeline' | 'thread';
  emoji: string;
  /** Timeline item id when kind is `timeline`. */
  itemId?: string;
  /** Thread + comment ids when kind is `thread`. */
  threadId?: string;
  commentId?: string;
}

export interface PRContextValue {
  pr: PullRequest;
  repo: Repo;
  currentUser: User;
  updatePr: (updater: (current: PullRequest) => PullRequest) => void;
  addTimeline: (item: TimelineItem) => void;
  addThread: (thread: ReviewThread, mode: 'comment' | 'review') => void;
  updateThread: (threadId: string, updater: (thread: ReviewThread) => ReviewThread) => void;
  replyToThread: (threadId: string, comment: ReviewComment) => void;
  resolveThread: (threadId: string, resolved: boolean) => void;
  editThreadComment: (threadId: string, commentId: string, body: string) => void;
  deleteThreadComment: (threadId: string, commentId: string) => void;
  toggleReaction: (input: ReactionToggle) => void;
  hasReacted: (key: string) => boolean;
  /** Posts a general conversation comment (live: POST …/comments). */
  submitComment: (body: string) => void;
  /** Which prototype-only controls are backed by the current backend. */
  capabilities: PRCapabilities;
  submitReview: (verdict: ReviewVerdict, body: string) => void;
  merge: (strategy: 'merge' | 'squash' | 'rebase', deleteBranch: boolean) => void;
  closePr: (comment?: string) => void;
  reopenPr: () => void;
  markReady: () => void;
  rerunChecks: (ids?: string[]) => void;
  rerunning: Set<string>;
  openReview: () => void;
  openMerge: (strategy: 'merge' | 'squash' | 'rebase') => void;
  openClose: () => void;
  draftThreadIds: string[];
  navigateTab: (tab: 'conversation' | 'commits' | 'checks' | 'files') => void;
}

export const PRContext = createContext<PRContextValue | null>(null);

export function usePR(): PRContextValue {
  const value = useContext(PRContext);
  if (!value) throw new Error('usePR must be used inside a PRContext provider');
  return value;
}
