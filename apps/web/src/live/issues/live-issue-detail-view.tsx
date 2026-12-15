import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CircleDot,
  CircleSlash,
  Clock3,
  Copy,
  RefreshCw,
  RotateCcw,
  Send,
  Tag,
  Users,
  WifiOff,
} from 'lucide-react';
import type { IssueDetail, IssueState } from '@forgelite/shared';
import {
  Avatar,
  AvatarStack,
  Button,
  CopyButton,
  LabelPill,
  Markdown,
  Modal,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { cn } from '../../lib/utils';
import { clearLiveUsers, registerLiveUsers } from '../../data/users';
import { ApiError, errorMessage } from '../api';
import { useLiveSession } from '../session';
import { createIssueComment, fetchIssueDetail, updateIssueState } from './issues-api';
import {
  closedEventLabel,
  collectIssueUsersFromDetail,
  issueHref,
  issuesHref,
  mapIssueComment,
  mapIssueDetail,
  mapViewer,
  type IssueDetailModel,
} from './issue-adapter';
import '../../styles/issues.css';
import './live-issues.css';

/**
 * Live issue detail backed by `GET /api/repos/:owner/:repo/issues/:number`.
 *
 * Supported mutations are exactly the ones the BFF exposes here: comment,
 * close and reopen. Metadata editing (labels, assignees, milestone, projects)
 * is deliberately read-only instead of simulated — the sidebar renders what
 * the API returned and offers no controls that would be lies.
 *
 * The component must be rendered inside `LiveSessionProvider` (it displays the
 * signed-in composer identity); the live shell already guarantees that.
 */
export interface LiveIssueDetailViewProps {
  owner: string;
  repo: string;
  number: number;
  /**
   * Return to the issue list. When omitted the view performs a full-page
   * navigation to `/repos/:owner/:repo/issues`.
   */
  onBackToList?: () => void;
}

type DetailState =
  | { status: 'loading' }
  | { status: 'ready'; issue: IssueDetailModel }
  | { status: 'error'; error: unknown };

interface IssueDetailQuery {
  state: DetailState;
  isRefreshing: boolean;
  refreshError: unknown;
  reload: () => void;
  applyIssue: (update: (current: IssueDetailModel) => IssueDetailModel) => void;
}

function useIssueDetail(owner: string, repo: string, number: number): IssueDetailQuery {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  const hasIssueRef = useRef(false);

  useEffect(() => {
    hasIssueRef.current = false;
    setState({ status: 'loading' });
    setRefreshError(null);
  }, [owner, repo, number]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (hasIssueRef.current) setIsRefreshing(true);

    fetchIssueDetail(owner, repo, number, controller.signal)
      .then((detail) => {
        if (!active) return;
        registerLiveUsers(collectIssueUsersFromDetail(detail));
        setState({ status: 'ready', issue: mapIssueDetail(detail) });
        setRefreshError(null);
        hasIssueRef.current = true;
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (hasIssueRef.current) setRefreshError(cause);
        else setState({ status: 'error', error: cause });
      })
      .finally(() => {
        if (active) setIsRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, number, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  const applyIssue = useCallback((update: (current: IssueDetailModel) => IssueDetailModel) => {
    setState((current) =>
      current.status === 'ready' ? { status: 'ready', issue: update(current.issue) } : current,
    );
  }, []);

  return { state, isRefreshing, refreshError, reload, applyIssue };
}

export function LiveIssueDetailView({
  owner,
  repo,
  number,
  onBackToList,
}: LiveIssueDetailViewProps) {
  const session = useLiveSession();
  const viewer = useMemo(() => (session.user ? mapViewer(session.user) : null), [session.user]);
  const { state, isRefreshing, refreshError, reload, applyIssue } = useIssueDetail(
    owner,
    repo,
    number,
  );
  const issue = state.status === 'ready' ? state.issue : null;

  const [comment, setComment] = useState('');
  const [composerTab, setComposerTab] = useState<'write' | 'preview'>('write');
  const [commentPending, setCommentPending] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [statePending, setStatePending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (viewer) registerLiveUsers([viewer]);
    return () => clearLiveUsers();
  }, [viewer]);

  /* A new issue URL is a new conversation: drop the composer draft. */
  useEffect(() => {
    setComment('');
    setComposerTab('write');
    setCommentError(null);
    setActionError(null);
    setConfirmClose(false);
  }, [owner, repo, number]);

  const backToList = useCallback(() => {
    if (onBackToList) {
      onBackToList();
      return;
    }
    window.location.assign(issuesHref(owner, repo));
  }, [onBackToList, owner, repo]);

  async function submitComment() {
    const body = comment.trim();
    if (!body || commentPending) return;
    setCommentPending(true);
    setCommentError(null);
    try {
      const created = await createIssueComment(owner, repo, number, { body });
      const mapped = mapIssueComment(created);
      applyIssue((current) => ({
        ...current,
        comments: [...current.comments, mapped],
        commentsCount: current.comments.length + 1,
        updatedAt: new Date().toISOString(),
      }));
      setComment('');
      setComposerTab('write');
    } catch (cause) {
      setCommentError(errorMessage(cause));
    } finally {
      setCommentPending(false);
    }
  }

  async function changeState(next: IssueState) {
    if (statePending) return;
    setStatePending(true);
    setActionError(null);
    try {
      const detail: IssueDetail | undefined = await updateIssueState(
        owner,
        repo,
        number,
        next,
      );
      if (detail && typeof detail.number === 'number') {
        registerLiveUsers(collectIssueUsersFromDetail(detail));
        const mapped = mapIssueDetail(detail);
        applyIssue(() => mapped);
      } else {
        /* Defensive: the contract says detail, but never leave the button
         * doing nothing if a BFF build returns 204. Re-fetch for truth. */
        applyIssue((current) => ({
          ...current,
          state: next,
          stateReason: next === 'closed' ? 'completed' : null,
          closedAt: next === 'closed' ? new Date().toISOString() : undefined,
        }));
        reload();
      }
      setConfirmClose(false);
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setStatePending(false);
    }
  }

  const backLink = (
    <a
      className="issue-back"
      href={issuesHref(owner, repo)}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        backToList();
      }}
    >
      <ArrowLeft />
      Back to issues
    </a>
  );

  if (state.status === 'loading') {
    return <IssueDetailSkeleton backLink={backLink} />;
  }

  if (state.status === 'error') {
    const missing = state.error instanceof ApiError && state.error.status === 404;
    const code =
      state.error instanceof ApiError
        ? `${state.error.status > 0 ? `HTTP ${state.error.status} · ` : ''}${state.error.code}`
        : null;
    return (
      <div className="page-wrap issue-detail-page route-enter">
        {backLink}
        <div className="panel live-state live-state--compact li-state-card">
          <span className="live-state__icon live-state__icon--danger">
            {missing ? <CircleSlash /> : <WifiOff />}
          </span>
          <h1 className="live-state__title">
            {missing ? `Issue #${number} not found` : `Can’t load issue #${number}`}
          </h1>
          <p className="live-state__body">
            {missing
              ? `Issue #${number} isn’t visible to your Forgejo account in ${owner}/${repo}. It may have been deleted, or the link is out of date.`
              : errorMessage(state.error)}
          </p>
          {code && <p className="live-state__meta mono">{code}</p>}
          <div className="live-state__actions">
            {!missing && (
              <Button variant="primary" onClick={reload}>
                <RefreshCw />
                Try again
              </Button>
            )}
            <Button onClick={backToList}>
              <ArrowLeft />
              Back to issues
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!issue) return null;

  const author = issue.author;
  const participants = dedupeParticipants(issue);
  const permalink = `${window.location.origin}${issueHref(owner, repo, number)}`;

  return (
    <div className="page-wrap issue-detail-page route-enter">
      {backLink}

      <header className="issue-detail-head">
        <div className="issue-detail-head__main">
          <h1 className="issue-detail-title">{issue.title}</h1>
          <div className="issue-detail-meta">
            <span
              className={cn(
                'issue-state-pill',
                issue.state === 'open' ? 'issue-state-pill--open' : 'issue-state-pill--closed',
              )}
            >
              {issue.state === 'open' ? <CircleDot /> : <CheckCircle2 />}
              {issue.state === 'open' ? 'Open' : 'Closed'}
            </span>
            <span className="issue-detail-number">#{issue.number}</span>
            <span>·</span>
            <span>
              {author.login} opened this issue <RelativeTime value={issue.createdAt} />
            </span>
            <span>·</span>
            <span>
              {issue.commentsCount} {issue.commentsCount === 1 ? 'comment' : 'comments'}
            </span>
            {isRefreshing && (
              <span className="li-refreshing">
                <RefreshCw />
                Updating
              </span>
            )}
          </div>
        </div>
        <div className="issue-detail-head__actions">
          <Button
            size="sm"
            onClick={reload}
            loading={isRefreshing}
            aria-label="Refresh issue"
            title="Refresh issue"
          >
            <RefreshCw />
            Refresh
          </Button>
          {issue.state === 'open' ? (
            <Button
              size="sm"
              variant="danger"
              loading={statePending}
              onClick={() => setConfirmClose(true)}
            >
              <CircleSlash />
              Close issue
            </Button>
          ) : (
            <Button
              size="sm"
              variant="success"
              loading={statePending}
              onClick={() => void changeState('open')}
            >
              <RotateCcw />
              Reopen issue
            </Button>
          )}
        </div>
      </header>

      {actionError !== null && (
        <div className="li-banner" role="alert">
          <AlertTriangle />
          <span className="grow">{actionError}</span>
          <button type="button" className="li-banner__action" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {refreshError !== null && (
        <div className="li-banner" role="alert">
          <AlertTriangle />
          <span className="grow">Couldn’t refresh this issue. {errorMessage(refreshError)}</span>
          <button type="button" className="li-banner__action" onClick={reload}>
            Retry
          </button>
        </div>
      )}

      <div className="issue-detail-grid">
        <div className="issue-detail-main">
          <article className="issue-comment-card">
            <header className="issue-comment-card__head">
              <Avatar login={author.login} size="sm" />
              <span className="issue-comment-card__author">{author.name}</span>
              <span className="issue-comment-card__time">
                opened this issue <RelativeTime value={issue.createdAt} />
              </span>
              <span className="spacer" />
              <CopyButton value={permalink} label="Copy issue link" />
            </header>
            <div className="issue-comment-card__body">
              {issue.body ? (
                <Markdown content={issue.body} />
              ) : (
                <p className="text-tertiary">No description provided.</p>
              )}
            </div>
            <footer className="issue-comment-card__foot">
              <span className="issue-comment-card__edited">Author</span>
              <span className="spacer" />
              <span className="issue-comment-card__edited">
                <RelativeTime value={issue.updatedAt} prefix="Updated " />
              </span>
            </footer>
          </article>

          {(issue.comments.length > 0 || issue.closedAt) && (
            <div className="issue-timeline">
              <div className="issue-timeline__label">
                <span>Activity</span>
              </div>
              {issue.comments.map((entry) => (
                <article className="issue-comment-card" key={entry.id}>
                  <header className="issue-comment-card__head">
                    <Avatar login={entry.author.login} size="sm" />
                    <span className="issue-comment-card__author">{entry.author.name}</span>
                    <span className="issue-comment-card__time">
                      commented <RelativeTime value={entry.createdAt} />
                    </span>
                  </header>
                  <div className="issue-comment-card__body">
                    <Markdown content={entry.body} />
                  </div>
                </article>
              ))}
              {issue.state === 'closed' && issue.closedAt && (
                <div className="li-event">
                  <span className="li-event__icon">
                    <CircleSlash />
                  </span>
                  <span className="li-event__text">
                    <strong>{closedEventLabel(issue.stateReason)}</strong>{' '}
                    <RelativeTime value={issue.closedAt} />
                  </span>
                </div>
              )}
            </div>
          )}

          <section className="issue-composer">
            <div className="issue-composer__head">
              <Avatar login={viewer?.login ?? 'unknown'} size="sm" />
              <span>
                Comment as <strong>{viewer?.login ?? 'this session'}</strong>
              </span>
              <span className="spacer" />
              <div className="issue-composer__tabs">
                <button
                  type="button"
                  className={cn(composerTab === 'write' && 'active')}
                  onClick={() => setComposerTab('write')}
                >
                  Write
                </button>
                <button
                  type="button"
                  className={cn(composerTab === 'preview' && 'active')}
                  onClick={() => setComposerTab('preview')}
                >
                  Preview
                </button>
              </div>
            </div>
            {commentError && (
              <div className="li-composer-error" role="alert">
                <AlertTriangle />
                {commentError}
              </div>
            )}
            {composerTab === 'write' ? (
              <textarea
                ref={commentRef}
                className="textarea issue-composer__body"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void submitComment();
                  }
                }}
                placeholder="Leave a comment. Markdown is supported."
                rows={5}
                disabled={commentPending}
              />
            ) : (
              <div className="issue-composer__preview">
                {comment.trim() ? (
                  <Markdown content={comment} />
                ) : (
                  <span className="text-quaternary">Nothing to preview yet.</span>
                )}
              </div>
            )}
            <div className="issue-composer__foot">
              <span className="issue-composer__hint">
                <kbd className="kbd">⌘</kbd>
                <kbd className="kbd">↵</kbd> to submit
              </span>
              <span className="spacer" />
              <Button
                size="sm"
                onClick={() => setComment('')}
                disabled={!comment || commentPending}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void submitComment()}
                disabled={!comment.trim()}
                loading={commentPending}
              >
                <Send />
                Comment
              </Button>
            </div>
          </section>
        </div>

        <aside className="issue-side">
          <section className="issue-side__card">
            <div className="issue-side__title">
              <Tag /> Labels
            </div>
            <div className="issue-side__labels">
              {issue.labels.length > 0 ? (
                issue.labels.map((label) => (
                  <LabelPill key={label.name} name={label.name} color={label.color} dot />
                ))
              ) : (
                <span className="text-quaternary">No labels</span>
              )}
            </div>
          </section>

          <section className="issue-side__card">
            <div className="issue-side__title">
              <Users /> Assignees
            </div>
            {issue.assignees.length > 0 ? (
              <div className="issue-side__people">
                {issue.assignees.map((assignee) => (
                  <span className="issue-side__person li-side-person" key={assignee.login}>
                    <Avatar login={assignee.login} size="xs" />
                    <span>{assignee.name}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span className="text-quaternary">No one assigned</span>
            )}
          </section>

          <section className="issue-side__card">
            <div className="issue-side__title">
              <Clock3 /> Milestone
            </div>
            {issue.milestone ? (
              <span className="issue-milestone">
                <CheckCircle2 />
                {issue.milestone}
              </span>
            ) : (
              <span className="text-quaternary">No milestone</span>
            )}
          </section>

          <section className="issue-side__card">
            <div className="issue-side__title">
              <Users /> Participants
            </div>
            <AvatarStack
              logins={participants.map((participant) => participant.login)}
              max={5}
              size="sm"
            />
          </section>

          <div className="issue-side__copy">
            <Copy />
            <span>Reference in a comment</span>
            <CopyButton value={`#${issue.number}`} label="Copy reference" />
          </div>
        </aside>
      </div>

      <Modal
        open={confirmClose}
        onClose={() => setConfirmClose(false)}
        title={`Close issue #${issue.number}?`}
        description="You can reopen this issue at any time. Closing marks it as completed but keeps the conversation."
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmClose(false)} disabled={statePending}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={statePending}
              onClick={() => void changeState('closed')}
            >
              <CircleSlash />
              Close issue
            </Button>
          </>
        }
      >
        <div className="issue-close-summary">
          <CircleDot />
          <div>
            <div>{issue.title}</div>
            <p>
              Opened by {author.login} · {issue.commentsCount}{' '}
              {issue.commentsCount === 1 ? 'comment' : 'comments'}
            </p>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function dedupeParticipants(issue: IssueDetailModel) {
  const map = new Map<string, IssueDetailModel['author']>();
  map.set(issue.author.login, issue.author);
  for (const entry of issue.comments) {
    if (!map.has(entry.author.login)) map.set(entry.author.login, entry.author);
  }
  return [...map.values()];
}

function IssueDetailSkeleton({ backLink }: { backLink: ReactNode }) {
  return (
    <div className="page-wrap issue-detail-page route-enter" aria-busy="true" aria-label="Loading issue">
      {backLink}
      <div className="issue-detail-head li-skeleton-head">
        <div className="grow">
          <Skeleton width="52%" height={26} />
          <Skeleton width="34%" height={11} style={{ marginTop: 12 }} />
        </div>
        <Skeleton width={112} height={28} />
      </div>
      <div className="issue-detail-grid">
        <div className="issue-detail-main">
          {[0, 1, 2].map((index) => (
            <div className="issue-comment-card" key={index}>
              <div className="issue-comment-card__head">
                <Skeleton width={22} height={22} circle />
                <Skeleton width={132} height={10} />
              </div>
              <div className="issue-comment-card__body">
                <Skeleton height={12} />
                <Skeleton width="82%" height={12} style={{ marginTop: 9 }} />
                <Skeleton width="64%" height={12} style={{ marginTop: 9 }} />
              </div>
            </div>
          ))}
          <div className="issue-composer">
            <div className="issue-composer__head">
              <Skeleton width={22} height={22} circle />
              <Skeleton width={150} height={10} />
            </div>
            <div className="li-skeleton-composer">
              <Skeleton height={58} />
            </div>
          </div>
        </div>
        <aside className="issue-side">
          {[0, 1, 2].map((index) => (
            <div className="issue-side__card" key={index}>
              <Skeleton width={82} height={10} />
              <Skeleton width="70%" height={22} style={{ marginTop: 12 }} />
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
