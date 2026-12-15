import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Link as LinkIcon,
  MessageSquareReply,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { ReviewThread } from '../../types';
import {
  Avatar,
  Button,
  Dropdown,
  RelativeTime,
  Markdown,
  UserLink,
} from '../ui';
import { useApp } from '../../app-context';
import { uid } from '../../lib/utils';
import { CommentComposer } from './comment-composer';
import { ReactionBar } from './reactions';
import { usePR } from './context';

interface ReviewThreadCardProps {
  thread: ReviewThread;
  /** Show "file · line" context, used for threads rendered outside their hunk. */
  showLocation?: boolean;
  className?: string;
}

export function ReviewThreadCard({ thread, showLocation, className }: ReviewThreadCardProps) {
  const {
    pr,
    repo,
    currentUser,
    replyToThread,
    resolveThread,
    editThreadComment,
    deleteThreadComment,
    toggleReaction,
    hasReacted,
    capabilities,
    draftThreadIds,
  } = usePR();
  const { pushToast } = useApp();
  const [showResolved, setShowResolved] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const resolved = thread.resolved;
  const comments = thread.comments;
  const commentsVisible = resolved ? showResolved : !collapsed;
  /* Draft inline comments only exist locally until the review is submitted. */
  const isDraft =
    capabilities.pendingDraftThreads && (thread.draft === true || draftThreadIds.includes(thread.id));

  function handleCopyLink() {
    const url = `${window.location.origin}${window.location.pathname}#discussion-${thread.id}`;
    void navigator.clipboard?.writeText(url);
    pushToast({ title: 'Link copied', description: 'Thread link copied to the clipboard.', variant: 'info' });
  }

  return (
    <div
      id={`discussion-${thread.id}`}
      className={`pr-thread${resolved ? ' pr-thread--resolved' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="pr-thread__head">
        {resolved ? (
          <span className="pr-thread__status pr-thread__status--resolved">
            <CheckCircle2 /> Resolved
            {thread.resolvedBy && (
              <span className="pr-thread__status-meta">by {thread.resolvedBy}</span>
            )}
          </span>
        ) : (
          <span className="pr-thread__status">
            {showLocation ? (
              <span className="pr-thread__location mono">
                {thread.filePath}
                {thread.fileLevel ? '' : ` · L${thread.line}`}
              </span>
            ) : (
              <span>Review thread</span>
            )}
            {showLocation && !thread.fileLevel && (
              <span className="pr-thread__hunk mono">{thread.hunkHeader.replace(/^@@[^@]*@@\s?/, '')}</span>
            )}
          </span>
        )}
        <div className="pr-thread__actions">
          {isDraft && (
            <span
              className="live-mode-chip live-mode-chip--inline"
              title="This inline comment is part of your review draft and will be published when you submit the review."
            >
              Draft
            </span>
          )}
          {!resolved && !isDraft && (
            <button
              type="button"
              className="pr-thread__menu-trigger"
              aria-label={collapsed ? 'Expand thread' : 'Collapse thread'}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <ChevronRight /> : <ChevronDown />}
            </button>
          )}
          <Dropdown
            align="end"
            width={216}
            trigger={({ toggle }) => (
              <button
                type="button"
                className="pr-thread__menu-trigger"
                aria-label="Thread actions"
                onClick={toggle}
              >
                <Ellipsis />
              </button>
            )}
          >
            <button type="button" className="menu-item" onClick={handleCopyLink}>
              <LinkIcon /> Copy link
            </button>
            {!isDraft &&
              (resolved ? (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => resolveThread(thread.id, false)}
                >
                  <MessageSquareReply /> Unresolve conversation
                </button>
              ) : (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => resolveThread(thread.id, true)}
                >
                  <Check /> Resolve conversation
                </button>
              ))}
          </Dropdown>
        </div>
      </div>

      {!commentsVisible ? (
        <div className="pr-thread__collapsed">
          <span className="text-sm text-tertiary">
            {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
            {resolved ? ' in a resolved discussion' : ''} on{' '}
            <span className="mono">{thread.filePath}</span>.
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => (resolved ? setShowResolved(true) : setCollapsed(false))}
          >
            Show comments
          </Button>
        </div>
      ) : (
        <>
          {resolved && showResolved && (
            <button
              type="button"
              className="pr-thread__hide"
              onClick={() => setShowResolved(false)}
            >
              Hide resolved discussion
            </button>
          )}
          <div className="pr-thread__comments">
            {comments.map((comment) => {
              const own = comment.author === currentUser.login;
              const reactionKey = `th:${thread.id}:${comment.id}`;
              return (
                <div className="pr-comment" key={comment.id}>
                  <Avatar login={comment.author} size="sm" />
                  <div className="pr-comment__body">
                    <div className="pr-comment__head">
                      <UserLink login={comment.author} />
                      <RelativeTime value={comment.createdAt} />
                      {comment.edited && <span className="text-xs text-tertiary">edited</span>}
                      {comment.author === pr.author && (
                        <span className="pr-comment__author-flag">Author</span>
                      )}
                    </div>
                    {editingId === comment.id ? (
                      <CommentComposer
                        compact
                        autoFocus
                        submitLabel="Save changes"
                        initialValue={comment.body}
                        hint={
                          capabilities.threadEditRecreates
                            ? 'Edits are recreated upstream; the thread and replies are kept'
                            : 'Press Escape to cancel'
                        }
                        onSubmit={(body) => {
                          editThreadComment(thread.id, comment.id, body);
                          setEditingId(null);
                        }}
                        onCancel={() => setEditingId(null)}
                      />
                    ) : (
                      <>
                        <Markdown content={comment.body} compact />
                        <div className="pr-comment__foot">
                          {capabilities.reactions && !isDraft && (
                            <ReactionBar
                              reactions={comment.reactions}
                              hasReacted={(emoji) => hasReacted(`${reactionKey}:${emoji}`)}
                              onToggle={(emoji) =>
                                toggleReaction({
                                  key: `${reactionKey}:${emoji}`,
                                  kind: 'thread',
                                  threadId: thread.id,
                                  commentId: comment.id,
                                  emoji,
                                })
                              }
                            />
                          )}
                          {own &&
                            capabilities.threadEditing &&
                            !isDraft &&
                            (comment.persisted === true ||
                              !capabilities.pendingDraftThreads) && (
                            <div className="pr-comment__actions">
                              <button
                                type="button"
                                className="pr-comment__action"
                                onClick={() => setEditingId(comment.id)}
                              >
                                <Pencil /> Edit
                              </button>
                              <button
                                type="button"
                                className="pr-comment__action pr-comment__action--danger"
                                onClick={() => {
                                  deleteThreadComment(thread.id, comment.id);
                                }}
                              >
                                <Trash2 /> Delete
                              </button>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {!resolved && !isDraft && (
            <div className="pr-thread__reply">
              {replyOpen ? (
                <CommentComposer
                  compact
                  autoFocus
                  submitLabel="Reply"
                  placeholder="Reply to this thread"
                  hint={`Replying on ${repo.name} · Markdown supported`}
                  onSubmit={(body) => {
                    replyToThread(thread.id, {
                      id: uid('c'),
                      author: currentUser.login,
                      body,
                      createdAt: new Date().toISOString(),
                      persisted: false,
                    });
                    setReplyOpen(false);
                  }}
                  onCancel={() => setReplyOpen(false)}
                />
              ) : (
                <button
                  type="button"
                  className="pr-thread__reply-btn"
                  onClick={() => setReplyOpen(true)}
                >
                  <MessageSquareReply /> Reply
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
