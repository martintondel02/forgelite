import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CircleCheck,
  FileDiff,
  GitBranch,
  GitCommit,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  MessageSquare,
  RotateCw,
  X,
} from 'lucide-react';
import type { PullRequest, Repo, ReviewComment, ReviewThread, TimelineItem } from '../types';
import type { PullRequestDetailViewProps } from './contracts';
import { useApp } from '../app-context';
import { getRepoById } from '../data/repos';
import { prPath } from '../lib/router';
import { uid } from '../lib/utils';
import {
  draftThreadsToReviewComments,
  threadReplyAnchor,
} from '../live/thread-adapter';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  RelativeTime,
  Skeleton,
  Tabs,
  UserLink,
} from '../components/ui';
import {
  PRContext,
  resolvePRCapabilities,
  type PRContextValue,
  type ReactionToggle,
  type ReviewVerdict,
} from '../components/pr/context';
import { Conversation } from '../components/pr/conversation';
import { CommitsTab } from '../components/pr/commits';
import { ChecksTab } from '../components/pr/checks';
import { FilesChanged } from '../components/pr/files-changed';
import { PRSidebar } from '../components/pr/review-panel';
import {
  ClosePrModal,
  MergeModal,
  SubmitReviewModal,
} from '../components/pr/modals';
import {
  checksSummary,
  checksSummaryIcon,
  mergeStrategyLabel,
  prStateMeta,
  reviewDecisionFromReviewers,
  reviewDecisionMeta,
} from '../components/pr/meta';
import '../styles/pulls.css';

/* ------------------------------------------------------------------ */
/* Skeleton (first visit to a pull request only)                       */
/* ------------------------------------------------------------------ */

const seenDetails = new Set<string>();

function useDetailSkeleton(key: string) {
  const [loading, setLoading] = useState(() => !seenDetails.has(key));
  useEffect(() => {
    if (!loading) return;
    seenDetails.add(key);
    const timer = window.setTimeout(() => setLoading(false), 380);
    return () => window.clearTimeout(timer);
  }, [loading, key]);
  return loading;
}

export function DetailSkeleton() {
  return (
    <div className="page-wrap pr-detail">
      <div className="pr-detail__skeleton">
        <Skeleton width={180} height={13} />
        <Skeleton width={420} height={26} style={{ marginTop: 12 }} />
        <Skeleton width={300} height={14} style={{ marginTop: 10 }} />
        <div className="pr-detail__skeleton-tabs">
          <Skeleton width={110} height={14} />
          <Skeleton width={90} height={14} />
          <Skeleton width={90} height={14} />
          <Skeleton width={110} height={14} />
        </div>
        <div className="pr-detail__skeleton-layout">
          <div className="stack gap-12">
            <Skeleton height={168} />
            <Skeleton height={96} />
            <Skeleton height={220} />
          </div>
          <div className="stack gap-12">
            <Skeleton height={186} />
            <Skeleton height={240} />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Reaction helpers                                                    */
/* ------------------------------------------------------------------ */

type Reactions = NonNullable<ReviewComment['reactions']>;

function applyReaction(
  current: Reactions | undefined,
  emoji: string,
  remove: boolean,
): Reactions {
  const list = current ?? [];
  if (remove) {
    return list
      .map((reaction) =>
        reaction.emoji === emoji
          ? { ...reaction, count: Math.max(0, reaction.count - 1) }
          : reaction,
      )
      .filter((reaction) => reaction.count > 0);
  }
  if (list.some((reaction) => reaction.emoji === emoji)) {
    return list.map((reaction) =>
      reaction.emoji === emoji ? { ...reaction, count: reaction.count + 1 } : reaction,
    );
  }
  return [...list, { emoji, count: 1 }];
}

const VERDICT_STATES: Record<ReviewVerdict, 'approved' | 'changes_requested' | 'commented'> = {
  approve: 'approved',
  request_changes: 'changes_requested',
  comment: 'commented',
};

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

function PRDetailScreen({
  pr,
  repo,
  tab,
}: {
  pr: PullRequest;
  repo: Repo;
  tab: PullRequestDetailViewProps['tab'];
}) {
  const { setPulls, currentUser, pushToast, navigate, capabilities: appCapabilities, pullActions } =
    useApp();
  const capabilities = resolvePRCapabilities(appCapabilities);
  const skeleton = useDetailSkeleton(pr.id);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeStrategy, setMergeStrategy] = useState<'merge' | 'squash' | 'rebase'>('merge');
  const [closeOpen, setCloseOpen] = useState(false);
  const [draftThreadIds, setDraftThreadIds] = useState<string[]>([]);
  const draftThreads = pr.reviewThreads.filter(
    (thread) => thread.draft === true || draftThreadIds.includes(thread.id),
  );
  const effectiveDraftThreadIds = draftThreads.map((thread) => thread.id);
  const [rerunning, setRerunning] = useState<Set<string>>(() => new Set());
  const [reacted, setReacted] = useState<Set<string>>(() => new Set());
  const timers = useRef<number[]>([]);

  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
    },
    [],
  );

  const updatePr = useCallback(
    (updater: (current: PullRequest) => PullRequest) => {
      setPulls((current) =>
        current.map((entry) => (entry.id === pr.id ? updater(entry) : entry)),
      );
    },
    [pr.id, setPulls],
  );

  const addTimeline = useCallback(
    (item: TimelineItem) => {
      updatePr((current) => ({
        ...current,
        comments: [...current.comments, item],
        updatedAt: new Date().toISOString(),
      }));
    },
    [updatePr],
  );

  const addThread = useCallback(
    (thread: ReviewThread, mode: 'comment' | 'review') => {
      const nextThread: ReviewThread = pullActions ? { ...thread, draft: true } : thread;
      updatePr((current) => ({
        ...current,
        reviewThreads: [nextThread, ...current.reviewThreads],
        updatedAt: new Date().toISOString(),
      }));
      if (mode === 'review' || pullActions) {
        /*
         * Review comments are persisted when the review is submitted. In live
         * mode a standalone inline comment has the same draft lifecycle, so it
         * is queued for the next review instead of pretending to save now.
         */
        setDraftThreadIds((current) => [...current, nextThread.id]);
        if (mode === 'review') {
          setReviewOpen(true);
          pushToast({
            title: 'Comment added to your review',
            description: 'Submit your review to publish it with the rest of your feedback.',
            variant: 'info',
          });
        } else {
          pushToast({
            title: 'Inline comment saved to your review draft',
            description: 'Submit your review to publish it with the rest of your feedback.',
            variant: 'info',
          });
        }
      } else {
        pushToast({
          title: 'Comment added',
          description: `A thread was started on ${nextThread.filePath}.`,
          variant: 'success',
        });
      }
    },
    [updatePr, pushToast, pullActions],
  );

  const updateThread = useCallback(
    (threadId: string, updater: (thread: ReviewThread) => ReviewThread) => {
      updatePr((current) => ({
        ...current,
        reviewThreads: current.reviewThreads.map((thread) =>
          thread.id === threadId ? updater(thread) : thread,
        ),
        updatedAt: new Date().toISOString(),
      }));
    },
    [updatePr],
  );

  const replyToThread = useCallback(
    (threadId: string, comment: ReviewComment) => {
      const thread = pr.reviewThreads.find((entry) => entry.id === threadId);
      updateThread(threadId, (current) => ({
        ...current,
        comments: [...current.comments, comment],
      }));
      if (pullActions && thread) {
        void pullActions.replyToThread(pr, threadReplyAnchor(thread), comment.body);
        return;
      }
      pushToast({ title: 'Reply added', variant: 'success' });
    },
    [updateThread, pullActions, pr, pushToast],
  );

  const resolveThread = useCallback(
    (threadId: string, resolved: boolean) => {
      updateThread(threadId, (thread) => ({
        ...thread,
        resolved,
        resolvedBy: resolved ? currentUser.login : undefined,
        resolvedAt: resolved ? new Date().toISOString() : undefined,
      }));
      if (pullActions) {
        void pullActions.resolveThread(pr, threadId, resolved);
        return;
      }
      pushToast({
        title: resolved ? 'Conversation resolved' : 'Thread reopened',
        variant: resolved ? 'success' : 'info',
      });
    },
    [updateThread, currentUser.login, pullActions, pr, pushToast],
  );

  const editThreadComment = useCallback(
    (threadId: string, commentId: string, body: string) => {
      if (!capabilities.threadEditing) return;
      if (pullActions) {
        const target = pr.reviewThreads
          .find((thread) => thread.id === threadId)
          ?.comments.find((comment) => comment.id === commentId);
        if (target?.persisted !== true) return;
      }
      updateThread(threadId, (thread) => ({
        ...thread,
        comments: thread.comments.map((comment) =>
          comment.id === commentId ? { ...comment, body, edited: true } : comment,
        ),
      }));
      if (pullActions) {
        void pullActions.editThreadComment(pr, threadId, commentId, body);
        return;
      }
      pushToast({ title: 'Comment updated', variant: 'success' });
    },
    [updateThread, capabilities.threadEditing, pullActions, pr, pushToast],
  );

  const deleteThreadComment = useCallback(
    (threadId: string, commentId: string) => {
      if (!capabilities.threadEditing) return;
      if (pullActions) {
        const target = pr.reviewThreads
          .find((thread) => thread.id === threadId)
          ?.comments.find((comment) => comment.id === commentId);
        if (target?.persisted !== true) return;
      }
      updatePr((current) => ({
        ...current,
        reviewThreads: current.reviewThreads
          .map((thread) =>
            thread.id === threadId
              ? { ...thread, comments: thread.comments.filter((comment) => comment.id !== commentId) }
              : thread,
          )
          .filter((thread) => thread.comments.length > 0 || thread.id !== threadId),
        updatedAt: new Date().toISOString(),
      }));
      if (pullActions) {
        void pullActions.deleteThreadComment(pr, threadId, commentId);
        return;
      }
      pushToast({ title: 'Comment deleted', variant: 'info' });
    },
    [updatePr, capabilities.threadEditing, pullActions, pr, pushToast],
  );

  const hasReacted = useCallback((key: string) => reacted.has(key), [reacted]);

  const toggleReaction = useCallback(
    (input: ReactionToggle) => {
      const remove = reacted.has(input.key);
      setReacted((current) => {
        const next = new Set(current);
        if (remove) next.delete(input.key);
        else next.add(input.key);
        return next;
      });
      updatePr((current) => {
        if (input.kind === 'timeline') {
          return {
            ...current,
            comments: current.comments.map((item) =>
              item.id === input.itemId
                ? { ...item, reactions: applyReaction(item.reactions, input.emoji, remove) }
                : item,
            ),
          };
        }
        return {
          ...current,
          reviewThreads: current.reviewThreads.map((thread) =>
            thread.id !== input.threadId
              ? thread
              : {
                  ...thread,
                  comments: thread.comments.map((comment) =>
                    comment.id === input.commentId
                      ? {
                          ...comment,
                          reactions: applyReaction(comment.reactions, input.emoji, remove),
                        }
                      : comment,
                  ),
                },
          ),
        };
      });
    },
    [reacted, updatePr],
  );

  const submitReview = useCallback(
    (verdict: ReviewVerdict, body: string) => {
      const state = VERDICT_STATES[verdict];
      const draftComments = draftThreadsToReviewComments(draftThreads);
      updatePr((current) => {
        const now = new Date().toISOString();
        const exists = current.reviewers.some(
          (reviewer) => reviewer.login === currentUser.login,
        );
        const reviewers = exists
          ? current.reviewers.map((reviewer) =>
              reviewer.login === currentUser.login
                ? { ...reviewer, state, submittedAt: now }
                : reviewer,
            )
          : [
              ...current.reviewers,
              { login: currentUser.login, state, submittedAt: now },
            ];
        const reviewDecision = reviewDecisionFromReviewers(reviewers);
        const checksPass = current.checks.every(
          (check) =>
            check.status === 'completed' &&
            (check.conclusion === 'success' ||
              check.conclusion === 'skipped' ||
              check.conclusion === 'neutral'),
        );
        const timeline: TimelineItem = {
          id: uid('tl'),
          type: 'review',
          author: currentUser.login,
          body: body || undefined,
          createdAt: now,
          reviewState: state,
          reviewSummary:
            verdict === 'approve'
              ? 'Approved these changes'
              : verdict === 'request_changes'
                ? 'Requested changes'
                : 'Left a review comment',
        };
        return {
          ...current,
          reviewers,
          reviewDecision,
          comments: [...current.comments, timeline],
          updatedAt: now,
          mergeableState: reviewDecision === 'approved' && checksPass ? 'clean' : 'blocked',
        };
      });
      setDraftThreadIds([]);
      if (pullActions) {
        /* Persisted by the live workspace; it refreshes the detail on settle. */
        void pullActions.submitReview(pr, verdict, body, draftComments);
        return;
      }
      pushToast({
        title:
          verdict === 'approve'
            ? 'Review submitted — approved'
            : verdict === 'request_changes'
              ? 'Review submitted — changes requested'
              : 'Review comment submitted',
        description:
          verdict === 'approve'
            ? 'The merge requirements have been updated.'
            : 'The author and reviewers have been notified in the timeline.',
        variant: verdict === 'approve' ? 'success' : verdict === 'request_changes' ? 'danger' : 'info',
      });
    },
    [updatePr, currentUser.login, pushToast, pullActions, pr, draftThreads],
  );

  const merge = useCallback(
    (strategy: 'merge' | 'squash' | 'rebase', deleteBranch: boolean) => {
      updatePr((current) => {
        const now = new Date().toISOString();
        return {
          ...current,
          state: 'merged',
          mergedAt: now,
          mergedBy: currentUser.login,
          closedAt: now,
          mergeStrategy: strategy,
          mergeable: false,
          mergeableState: 'clean',
          updatedAt: now,
          comments: [
            ...current.comments,
            {
              id: uid('tl'),
              type: 'merged',
              author: currentUser.login,
              createdAt: now,
              meta: `${mergeStrategyLabel(strategy)} into ${current.baseRef}`,
            },
          ],
        };
      });
      navigate(prPath(repo.owner, repo.name, pr.number, 'conversation'));
      if (pullActions) {
        void pullActions.merge(pr, strategy, deleteBranch);
        return;
      }
      pushToast({
        title: `Pull request #${pr.number} merged`,
        description: `${mergeStrategyLabel(strategy)}${deleteBranch ? ` · ${pr.headRef} deleted` : ''}`,
        variant: 'success',
        action: {
          label: 'View commits',
          href: prPath(repo.owner, repo.name, pr.number, 'commits'),
        },
      });
    },
    [
      updatePr,
      currentUser.login,
      navigate,
      repo.owner,
      repo.name,
      pr.number,
      pr.headRef,
      pushToast,
      pullActions,
      pr,
    ],
  );

  const closePr = useCallback(
    (comment?: string) => {
      updatePr((current) => {
        const now = new Date().toISOString();
        const items: TimelineItem[] = [...current.comments];
        if (comment) {
          items.push({
            id: uid('tl'),
            type: 'comment',
            author: currentUser.login,
            body: comment,
            createdAt: now,
          });
        }
        items.push({
          id: uid('tl'),
          type: 'closed',
          author: currentUser.login,
          createdAt: now,
          meta: 'Closed without merging',
        });
        return {
          ...current,
          state: 'closed',
          closedAt: now,
          mergeable: false,
          mergeableState: 'blocked',
          comments: items,
          updatedAt: now,
        };
      });
      if (pullActions) {
        void pullActions.setState(pr, 'closed', comment);
        return;
      }
      pushToast({
        title: `Pull request #${pr.number} closed`,
        description: 'You can reopen it at any time from the pull request header.',
        variant: 'info',
      });
    },
    [updatePr, currentUser.login, pr.number, pushToast, pullActions, pr],
  );

  const reopenPr = useCallback(() => {
    updatePr((current) => {
      const now = new Date().toISOString();
      return {
        ...current,
        state: 'open',
        closedAt: undefined,
        mergeable: true,
        mergeableState: 'blocked',
        comments: [
          ...current.comments,
          {
            id: uid('tl'),
            type: 'reopened',
            author: currentUser.login,
            createdAt: now,
          },
        ],
        updatedAt: now,
      };
    });
    if (pullActions) {
      void pullActions.setState(pr, 'open');
      return;
    }
    pushToast({ title: `Pull request #${pr.number} reopened`, variant: 'success' });
  }, [updatePr, currentUser.login, pr.number, pushToast, pullActions, pr]);

  const markReady = useCallback(() => {
    if (!capabilities.markReady) return;
    updatePr((current) => {
      const now = new Date().toISOString();
      return {
        ...current,
        draft: false,
        mergeable: true,
        mergeableState: 'blocked',
        comments: [
          ...current.comments,
          {
            id: uid('tl'),
            type: 'event',
            author: currentUser.login,
            createdAt: now,
            meta: 'marked this pull request as ready for review',
          },
        ],
        updatedAt: now,
      };
    });
    pushToast({
      title: 'Pull request marked ready for review',
      description: 'Reviewers can now approve it.',
      variant: 'success',
    });
  }, [updatePr, currentUser.login, pushToast, capabilities.markReady]);

  const rerunChecks = useCallback(
    (ids?: string[]) => {
      if (!capabilities.rerunChecks) return;
      const targets =
        ids ??
        pr.checks
          .filter(
            (check) =>
              check.status === 'completed' &&
              (check.conclusion === 'failure' ||
                check.conclusion === 'cancelled' ||
                check.conclusion === 'action_required'),
          )
          .map((check) => check.id);
      if (targets.length === 0) return;

      setRerunning((current) => new Set([...current, ...targets]));
      updatePr((current) => ({
        ...current,
        checks: current.checks.map((check) =>
          targets.includes(check.id)
            ? {
                ...check,
                status: 'in_progress' as const,
                conclusion: undefined,
                duration: '—',
                description: 'Re-running…',
                startedAt: new Date().toISOString(),
              }
            : check,
        ),
      }));
      pushToast({
        title:
          targets.length === 1
            ? 'Re-running check'
            : `Re-running ${targets.length} failed checks`,
        description: 'The merge requirements update when the runner finishes.',
        variant: 'info',
      });

      const timer = window.setTimeout(() => {
        updatePr((current) => ({
          ...current,
          checks: current.checks.map((check) =>
            targets.includes(check.id)
              ? {
                  ...check,
                  status: 'completed' as const,
                  conclusion: 'success' as const,
                  description: 'Passed on re-run',
                  duration: '3m 12s',
                }
              : check,
          ),
          mergeableState: current.reviewDecision === 'approved' ? 'clean' : 'blocked',
        }));
        setRerunning((current) => {
          const next = new Set(current);
          for (const id of targets) next.delete(id);
          return next;
        });
        pushToast({
          title: 'Checks passed on re-run',
          description: 'The merge requirements have been updated.',
          variant: 'success',
        });
      }, 1900);
      timers.current.push(timer);
    },
    [pr, updatePr, pushToast, capabilities.rerunChecks],
  );

  const submitComment = useCallback(
    (body: string) => {
      if (pullActions) {
        void pullActions.addComment(pr, body);
        return;
      }
      addTimeline({
        id: uid('tl'),
        type: 'comment',
        author: currentUser.login,
        body,
        createdAt: new Date().toISOString(),
      });
      pushToast({
        title: 'Comment added',
        description: `Your comment is now on ${pr.title.length > 44 ? `${pr.title.slice(0, 44)}…` : pr.title}.`,
        variant: 'success',
      });
    },
    [pullActions, pr, addTimeline, currentUser.login, pushToast],
  );

  const navigateTab = useCallback(
    (next: 'conversation' | 'commits' | 'checks' | 'files') => {
      navigate(prPath(repo.owner, repo.name, pr.number, next));
    },
    [navigate, repo.owner, repo.name, pr.number],
  );

  const stateMeta = prStateMeta(pr.state, pr.draft);
  const StateIcon = stateMeta.icon;
  const decision = reviewDecisionMeta(pr.reviewDecision);
  const DecisionIcon = decision.icon;
  const summary = checksSummary(pr.checks);
  const ChecksIcon = checksSummaryIcon(summary.tone);
  const mergeCommitCount = pr.commits.length;
  const commentCount = pr.comments.filter(
    (item) => item.type === 'comment' || item.type === 'review',
  ).length;

  const contextValue: PRContextValue = {
    pr,
    repo,
    currentUser,
    updatePr,
    addTimeline,
    addThread,
    updateThread,
    replyToThread,
    resolveThread,
    editThreadComment,
    deleteThreadComment,
    toggleReaction,
    hasReacted,
    submitComment,
    capabilities,
    submitReview,
    merge,
    closePr,
    reopenPr,
    markReady,
    rerunChecks,
    rerunning,
    openReview: () => setReviewOpen(true),
    openMerge: (strategy) => {
      setMergeStrategy(strategy);
      setMergeOpen(true);
    },
    openClose: () => setCloseOpen(true),
    draftThreadIds: effectiveDraftThreadIds,
    navigateTab,
  };

  if (skeleton) return <DetailSkeleton />;

  function focusComposer() {
    if (tab !== 'conversation') {
      navigate(prPath(repo.owner, repo.name, pr.number, 'conversation'));
      window.setTimeout(() => {
        const input = document.querySelector<HTMLTextAreaElement>(
          '#pr-comment-composer textarea',
        );
        input?.focus();
        input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 140);
      return;
    }
    const input = document.querySelector<HTMLTextAreaElement>('#pr-comment-composer textarea');
    input?.focus();
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  return (
    <PRContext.Provider value={contextValue}>
      <div className="page-wrap pr-detail route-enter">
        <div className="pr-detail__head">
          <div className="pr-detail__title-row">
            <span className={`pr-detail__state-icon ${stateMeta.tone}`}>
              <StateIcon />
            </span>
            <h1 className="pr-detail__title">
              {pr.title}
              <span className="pr-detail__number">#{pr.number}</span>
            </h1>
          </div>

          <div className="pr-detail__meta">
            <Badge variant={stateMeta.badge}>{stateMeta.label}</Badge>
            <Avatar login={pr.author} size="sm" />
            <UserLink login={pr.author} />
            <span className="pr-detail__meta-text">
              wants to merge <strong>{mergeCommitCount}</strong>{' '}
              {mergeCommitCount === 1 ? 'commit' : 'commits'} into
            </span>
            <code className="pr-ref">
              <GitBranch />
              {pr.baseRef}
            </code>
            <span className="pr-detail__meta-text">from</span>
            <code className="pr-ref">
              <GitBranch />
              {pr.headRef}
            </code>
            <span className="pr-detail__dot">·</span>
            <RelativeTime value={pr.createdAt} prefix="opened " />
          </div>

          <div className="pr-detail__actions">
            <Button size="sm" onClick={focusComposer}>
              <MessageSquare />
              Comment
            </Button>
            {pr.state === 'open' && pr.draft && capabilities.markReady && (
              <Button size="sm" variant="primary" onClick={markReady}>
                <GitPullRequestDraft />
                Ready for review
              </Button>
            )}
            {pr.state === 'open' && (
              <Button size="sm" onClick={() => setCloseOpen(true)}>
                <X />
                Close pull request
              </Button>
            )}
            {pr.state === 'closed' && (
              <Button size="sm" onClick={reopenPr}>
                <RotateCw />
                Reopen pull request
              </Button>
            )}
            {pr.state === 'merged' && (
              <span className="pr-detail__merged-note">
                <GitMerge />
                Merged {pr.mergedAt ? <RelativeTime value={pr.mergedAt} /> : 'already'}
              </span>
            )}
          </div>
        </div>

        <div className="pr-detail__pills">
          <button
            type="button"
            className="pr-detail__pill"
            onClick={() => navigateTab('conversation')}
            title="Review decision"
          >
            <DecisionIcon className={decision.tone} />
            {decision.label}
          </button>
          <button
            type="button"
            className="pr-detail__pill"
            onClick={() => navigateTab('checks')}
            title="Checks summary"
          >
            <ChecksIcon className={summary.tone === 'pending' ? 'spin text-info' : undefined} />
            {summary.label}
          </button>
          <button
            type="button"
            className="pr-detail__pill"
            onClick={() => navigateTab('files')}
            title="Files changed"
          >
            <FileDiff />
            {pr.changedFiles} changed {pr.changedFiles === 1 ? 'file' : 'files'}
          </button>
        </div>

        <div className="pr-detail__tabs">
          <Tabs
            value={tab}
            onChange={(next) => navigateTab(next as 'conversation' | 'commits' | 'checks' | 'files')}
            ariaLabel="Pull request"
            items={[
              {
                id: 'conversation',
                label: 'Conversation',
                icon: MessageSquare,
                count: commentCount,
              },
              { id: 'commits', label: 'Commits', icon: GitCommit, count: pr.commits.length },
              { id: 'checks', label: 'Checks', icon: CircleCheck, count: pr.checks.length },
              { id: 'files', label: 'Files changed', icon: FileDiff, count: pr.changedFiles },
            ]}
          />
        </div>

        {tab === 'files' ? (
          <FilesChanged />
        ) : (
          <div className="pr-layout">
            <div className="pr-layout__main">
              {tab === 'conversation' && <Conversation />}
              {tab === 'commits' && <CommitsTab />}
              {tab === 'checks' && <ChecksTab />}
            </div>
            <PRSidebar />
          </div>
        )}

        <SubmitReviewModal open={reviewOpen} onClose={() => setReviewOpen(false)} />
        <MergeModal
          open={mergeOpen}
          onClose={() => setMergeOpen(false)}
          initialStrategy={mergeStrategy}
        />
        <ClosePrModal open={closeOpen} onClose={() => setCloseOpen(false)} />
      </div>
    </PRContext.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Route entry                                                         */
/* ------------------------------------------------------------------ */

export function PullRequestDetailView({ repoId, number, tab }: PullRequestDetailViewProps) {
  const { pulls, navigate, getRepo } = useApp();
  const repo = getRepo ? getRepo(repoId) : getRepoById(repoId);
  const pr = pulls.find((entry) => entry.repoId === repoId && entry.number === number);

  if (!repo) {
    return (
      <div className="page-wrap pr-detail">
        <EmptyState
          icon={GitPullRequest}
          title="Repository not found"
          body={`No repository with id ${repoId} is available in this workspace.`}
          actions={
            <Button onClick={() => navigate('/repos/nimbus-labs/nimbus/pulls')}>
              Back to pull requests
            </Button>
          }
        />
      </div>
    );
  }

  if (!pr) {
    return (
      <div className="page-wrap pr-detail">
        <EmptyState
          icon={GitPullRequest}
          title={`Pull request #${number} not found`}
          body={`There is no pull request #${number} in ${repo.owner}/${repo.name}. It may have been closed and deleted, or the link is out of date.`}
          actions={
            <Button onClick={() => navigate(`/repos/${repo.owner}/${repo.name}/pulls`)}>
              View all pull requests
            </Button>
          }
        />
      </div>
    );
  }

  return <PRDetailScreen key={pr.id} pr={pr} repo={repo} tab={tab} />;
}

