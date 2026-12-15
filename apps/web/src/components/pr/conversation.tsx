import { useMemo, type ReactNode } from 'react';
import {
  CircleDot,
  Eye,
  GitCommit,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  RefreshCw,
  Tag,
  UserPlus,
} from 'lucide-react';
import type { TimelineItem } from '../../types';
import {
  Avatar,
  CircleCheck,
  CircleX,
  Markdown,
  RelativeTime,
  UserLink,
} from '../ui';
import { useApp } from '../../app-context';
import { label } from '../../data/labels';
import { uid } from '../../lib/utils';
import { CommentComposer } from './comment-composer';
import { ReactionBar } from './reactions';
import { usePR } from './context';
import { mergeStrategyLabel } from './meta';

/* ------------------------------------------------------------------ */

function ReviewBanner({ item }: { item: TimelineItem }) {
  if (item.reviewState === 'approved') {
    return (
      <span className="pr-review-banner pr-review-banner--approved">
        <CircleCheck /> approved these changes
      </span>
    );
  }
  if (item.reviewState === 'changes_requested') {
    return (
      <span className="pr-review-banner pr-review-banner--changes">
        <CircleX /> requested changes
      </span>
    );
  }
  return (
    <span className="pr-review-banner">
      <MessageSquare /> left a review comment
    </span>
  );
}

function TimelineIcon({ item }: { item: TimelineItem }) {
  if (item.type === 'commit') return <GitCommit />;
  if (item.type === 'merged') return <GitMerge />;
  if (item.type === 'closed') return <GitPullRequestClosed />;
  if (item.type === 'opened' || item.type === 'reopened') return <GitPullRequest />;
  if (item.type === 'labeled') return <Tag />;
  if (item.type === 'assigned') return <UserPlus />;
  if (item.type === 'review_requested') return <Eye />;
  if (item.type === 'head_ref_force_pushed') return <RefreshCw />;
  if (item.type === 'review') {
    return item.reviewState === 'approved' ? (
      <CircleCheck className="text-success" />
    ) : item.reviewState === 'changes_requested' ? (
      <CircleX className="text-danger" />
    ) : (
      <MessageSquare />
    );
  }
  return <CircleDot />;
}

function eventSentence(item: TimelineItem): ReactNode {
  switch (item.type) {
    case 'labeled':
      return (
        <>
          added the{' '}
          <span
            className="label-pill pr-inline-label"
            style={{ '--label-color': label(item.meta ?? '').color } as React.CSSProperties}
          >
            {item.meta}
          </span>{' '}
          label
        </>
      );
    case 'assigned':
      return <>assigned {item.meta ? <UserLink login={item.meta} /> : 'a reviewer'}</>;
    case 'review_requested':
      return <>requested a review from {item.meta ? <UserLink login={item.meta} /> : 'a teammate'}</>;
    case 'head_ref_force_pushed':
      return (
        <>
          force-pushed the head branch
          {item.meta && <span className="pr-timeline__meta mono">{item.meta}</span>}
        </>
      );
    case 'merged':
      return (
        <>
          {mergeStrategyLabel(
            (item.meta?.toLowerCase().includes('squash')
              ? 'squash'
              : item.meta?.toLowerCase().includes('rebase')
                ? 'rebase'
                : 'merge') as 'merge' | 'squash' | 'rebase',
          )}{' '}
          into <span className="mono">{item.meta?.split(' into ')[1] ?? 'the base branch'}</span>
        </>
      );
    case 'closed':
      return <>closed this pull request{item.meta ? ` · ${item.meta}` : ''}</>;
    case 'reopened':
      return <>reopened this pull request</>;
    case 'event':
      return <>{item.meta ?? 'updated this pull request'}</>;
    default:
      return <>{item.event ?? 'updated this pull request'}</>;
  }
}

/* ------------------------------------------------------------------ */

export function Conversation() {
  const {
    pr,
    currentUser,
    addTimeline,
    closePr,
    toggleReaction,
    hasReacted,
  } = usePR();
  const { pushToast } = useApp();

  const items = useMemo(
    () =>
      [...pr.comments].sort(
        (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
      ),
    [pr.comments],
  );

  const openedItem = items.find((item) => item.type === 'opened');
  const bodyAuthor = openedItem?.author ?? pr.author;
  const bodyTime = openedItem?.createdAt ?? pr.createdAt;

  function commentCard(item: TimelineItem): ReactNode {
    const reactionKey = `tl:${item.id}`;
    return (
      <article className="pr-comment-card" key={item.id}>
        <header className="pr-comment-card__head">
          <Avatar login={item.author ?? pr.author} size="md" />
          <div className="pr-comment-card__meta">
            <UserLink login={item.author ?? pr.author} />
            {item.type === 'review' ? (
              <ReviewBanner item={item} />
            ) : (
              <span className="pr-comment-card__action">commented</span>
            )}
            <RelativeTime value={item.createdAt} />
            {item.author === pr.author && (
              <span className="pr-comment-card__flag">Author</span>
            )}
          </div>
        </header>
        <div className="pr-comment-card__body">
          {item.body ? (
            <Markdown content={item.body} />
          ) : item.reviewSummary ? (
            <span className="text-sm text-tertiary">{item.reviewSummary}</span>
          ) : null}
        </div>
        <footer className="pr-comment-card__foot">
          <ReactionBar
            reactions={item.reactions}
            hasReacted={(emoji) => hasReacted(`${reactionKey}:${emoji}`)}
            onToggle={(emoji) =>
              toggleReaction({
                key: `${reactionKey}:${emoji}`,
                kind: 'timeline',
                itemId: item.id,
                emoji,
              })
            }
          />
        </footer>
      </article>
    );
  }

  function timelineEntry(item: TimelineItem): ReactNode {
    if (item.type === 'opened') {
      return (
        <article className="pr-comment-card pr-comment-card--body" key={item.id}>
          <header className="pr-comment-card__head">
            <Avatar login={bodyAuthor} size="md" />
            <div className="pr-comment-card__meta">
              <UserLink login={bodyAuthor} />
              <span className="pr-comment-card__action">
                opened this pull request · <RelativeTime value={bodyTime} />
              </span>
            </div>
          </header>
          <div className="pr-comment-card__body">
            <Markdown content={pr.body} />
          </div>
        </article>
      );
    }

    if (item.type === 'comment' || item.type === 'review') {
      return commentCard(item);
    }

    if (item.type === 'commit') {
      return (
        <div className="pr-timeline__event pr-timeline__event--commit" key={item.id}>
          <span className="pr-timeline__icon">
            <GitCommit />
          </span>
          <div className="pr-timeline__event-body">
            <div>
              <UserLink login={item.author ?? pr.author} /> committed{' '}
              {item.commitSha && <span className="hash">{item.commitSha.slice(0, 7)}</span>}
            </div>
            <div className="pr-timeline__commit-message">{item.commitMessage}</div>
          </div>
          <RelativeTime value={item.createdAt} className="pr-timeline__time" />
        </div>
      );
    }

    return (
      <div
        className={`pr-timeline__event pr-timeline__event--${item.type}`}
        key={item.id}
      >
        <span className="pr-timeline__icon">
          <TimelineIcon item={item} />
        </span>
        <div className="pr-timeline__event-body">
          <span>
            {item.author && <UserLink login={item.author} />} {eventSentence(item)}
          </span>
        </div>
        <RelativeTime value={item.createdAt} className="pr-timeline__time" />
      </div>
    );
  }

  return (
    <div className="pr-conversation">
      <div className="pr-conversation__body">
        <div className="pr-timeline">
          {items.length === 0 ? (
            <article className="pr-comment-card pr-comment-card--body">
              <header className="pr-comment-card__head">
                <Avatar login={bodyAuthor} size="md" />
                <div className="pr-comment-card__meta">
                  <UserLink login={bodyAuthor} />
                  <span className="pr-comment-card__action">
                    opened this pull request · <RelativeTime value={bodyTime} />
                  </span>
                </div>
              </header>
              <div className="pr-comment-card__body">
                <Markdown content={pr.body} />
              </div>
            </article>
          ) : (
            items.map(timelineEntry)
          )}
        </div>

        {pr.state === 'open' ? (
          <div className="pr-conversation__composer" id="pr-comment-composer">
            <CommentComposer
              submitLabel="Comment"
              placeholder="Leave a comment"
              hint="Markdown is supported · Ctrl+Enter to submit"
              onSubmit={(body) => {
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
              }}
              secondaryLabel="Close with comment"
              onSecondary={(body) => {
                closePr(body);
              }}
            />
          </div>
        ) : (
          <div className="pr-conversation__closed">
            <TimelineIcon item={{ id: '', type: pr.state === 'merged' ? 'merged' : 'closed', createdAt: '' } as TimelineItem} />
            <span>
              {pr.state === 'merged'
                ? 'This pull request was merged and is locked to new comments in this prototype.'
                : 'This pull request was closed. Reopen it to comment.'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
