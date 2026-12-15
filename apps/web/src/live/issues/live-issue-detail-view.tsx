import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CircleDot,
  CircleSlash,
  Clock3,
  Copy,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Tag,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  IssueDetail,
  IssueLabelOption,
  IssueMilestoneOption,
  IssueState,
} from '@forgelite/shared';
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
  ToastViewport,
} from '../../components/ui';
import { cn, uid } from '../../lib/utils';
import type { Toast } from '../../types';
import { clearLiveUsers, registerLiveUsers } from '../../data/users';
import { ApiError, errorMessage } from '../api';
import { useLiveSession } from '../session';
import {
  createIssueComment,
  fetchIssueDetail,
  fetchLabels,
  fetchMilestones,
  updateIssueMetadata,
  updateIssueState,
} from './issues-api';
import {
  addMetadataAssignee,
  buildMetadataPatch,
  collectAssigneeOptions,
  createMetadataBaseline,
  createMetadataDraft,
  formatMilestoneOption,
  isMetadataDirty,
  normalizeAssigneeInput,
  pickMetadataFieldErrors,
  removeMetadataAssignee,
  setMetadataMilestone,
  summarizeMetadataPatch,
  toggleMetadataAssignee,
  toggleMetadataLabel,
  type MetadataBaseline,
  type MetadataDraft,
  type MetadataField,
  type MetadataFieldErrors,
} from './issue-metadata';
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
 * Supported mutations are exactly the ones the BFF exposes: comment, close,
 * reopen, and issue metadata (labels, assignees, milestone). The metadata
 * editor is gated behind an explicit "Edit metadata" action, loads the real
 * repository label/milestone catalogues, PATCHes only the fields that changed
 * and reconciles with the refreshed `IssueDetail` the BFF returns.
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

interface MetadataOptionsState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  labels: IssueLabelOption[];
  milestones: IssueMilestoneOption[];
  error: unknown;
}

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

  /* ---- Metadata editor ------------------------------------------------ */
  const [editingMetadata, setEditingMetadata] = useState(false);
  const [metadataOptions, setMetadataOptions] = useState<MetadataOptionsState>({
    status: 'idle',
    labels: [],
    milestones: [],
    error: null,
  });
  const [metadataOptionsTick, setMetadataOptionsTick] = useState(0);
  const [metadataDraft, setMetadataDraft] = useState<MetadataDraft | null>(null);
  const [metadataBaseline, setMetadataBaseline] = useState<MetadataBaseline | null>(null);
  const [metadataSaving, setMetadataSaving] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [metadataFieldErrors, setMetadataFieldErrors] = useState<MetadataFieldErrors>({});
  const [assigneeInput, setAssigneeInput] = useState('');
  const [assigneeInputError, setAssigneeInputError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastTimers = useRef<number[]>([]);
  const routeKey = `${owner}/${repo}/${number}`;
  const routeKeyRef = useRef(routeKey);
  routeKeyRef.current = routeKey;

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
    setEditingMetadata(false);
    setMetadataOptions({ status: 'idle', labels: [], milestones: [], error: null });
    setMetadataDraft(null);
    setMetadataBaseline(null);
    setMetadataSaving(false);
    setMetadataError(null);
    setMetadataFieldErrors({});
    setAssigneeInput('');
    setAssigneeInputError(null);
  }, [owner, repo, number]);

  /* Clear pending toast timers if the view unmounts. */
  useEffect(
    () => () => {
      for (const timer of toastTimers.current) window.clearTimeout(timer);
    },
    [],
  );

  /* Load the repository catalogues lazily, only while the editor is open. */
  useEffect(() => {
    if (!editingMetadata) return;
    const controller = new AbortController();
    setMetadataOptions((previous) => ({ ...previous, status: 'loading', error: null }));

    Promise.all([
      fetchLabels(owner, repo, controller.signal),
      fetchMilestones(owner, repo, { state: 'all', signal: controller.signal }),
    ])
      .then(([labels, milestones]) => {
        if (controller.signal.aborted) return;
        setMetadataOptions({ status: 'ready', labels, milestones, error: null });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setMetadataOptions((previous) => ({ ...previous, status: 'error', error: cause }));
      });

    return () => controller.abort();
  }, [editingMetadata, owner, repo, metadataOptionsTick]);

  /*
   * Initialise the draft only once the catalogues are available: the milestone
   * title has to resolve to an id before the baseline can be diffed. While the
   * editor is open a draft is never re-seeded, so a background detail refresh
   * cannot wipe the user's in-progress edits.
   */
  useEffect(() => {
    if (
      !editingMetadata ||
      !issue ||
      metadataOptions.status !== 'ready' ||
      metadataDraft !== null
    ) {
      return;
    }
    const baseline = createMetadataBaseline(issue, metadataOptions.milestones);
    setMetadataBaseline(baseline);
    setMetadataDraft(createMetadataDraft(issue, metadataOptions.milestones));
  }, [editingMetadata, issue, metadataOptions.status, metadataOptions.milestones, metadataDraft]);

  const metadataAssigneeOptions = useMemo(
    () =>
      issue
        ? collectAssigneeOptions(issue, {
            viewer: viewer ? { login: viewer.login, name: viewer.name } : null,
            selected: metadataDraft?.assignees,
          })
        : [],
    [issue, viewer, metadataDraft?.assignees],
  );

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

  /* ---- Metadata editor handlers -------------------------------------- */

  function pushToast(input: Omit<Toast, 'id'>) {
    const id = uid('toast');
    setToasts((current) => [...current, { id, ...input }]);
    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 4200);
    toastTimers.current.push(timer);
  }

  function dismissToast(id: string) {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }

  function clearMetadataFieldError(field: MetadataField) {
    setMetadataFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    /* Any fresh edit invalidates the "could not be saved" summary, too. */
    setMetadataError(null);
  }

  function updateMetadataDraft(update: (draft: MetadataDraft) => MetadataDraft) {
    setMetadataDraft((current) => (current ? update(current) : current));
  }

  function startEditingMetadata() {
    if (!issue) return;
    setEditingMetadata(true);
    setMetadataOptions({ status: 'loading', labels: [], milestones: [], error: null });
    setMetadataDraft(null);
    setMetadataBaseline(null);
    setMetadataError(null);
    setMetadataFieldErrors({});
    setAssigneeInput('');
    setAssigneeInputError(null);
  }

  function cancelMetadataEdit() {
    if (metadataSaving) return;
    setEditingMetadata(false);
    setMetadataDraft(null);
    setMetadataBaseline(null);
    setMetadataError(null);
    setMetadataFieldErrors({});
    setAssigneeInput('');
    setAssigneeInputError(null);
  }

  function toggleLabelInDraft(name: string) {
    updateMetadataDraft((draft) => toggleMetadataLabel(draft, name));
    clearMetadataFieldError('labels');
  }

  function toggleAssigneeInDraft(login: string) {
    updateMetadataDraft((draft) => toggleMetadataAssignee(draft, login));
    clearMetadataFieldError('assignees');
  }

  function removeAssigneeInDraft(login: string) {
    updateMetadataDraft((draft) => removeMetadataAssignee(draft, login));
    clearMetadataFieldError('assignees');
  }

  function submitAssignee() {
    const login = normalizeAssigneeInput(assigneeInput);
    if (!login) {
      setAssigneeInputError('Use a valid login: letters, numbers, dots, hyphens or underscores.');
      return;
    }
    updateMetadataDraft((draft) => addMetadataAssignee(draft, login));
    setAssigneeInput('');
    setAssigneeInputError(null);
    clearMetadataFieldError('assignees');
  }

  function chooseMilestone(raw: string) {
    const id = raw === '' ? null : Number(raw);
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) return;
    updateMetadataDraft((draft) => setMetadataMilestone(draft, id));
    clearMetadataFieldError('milestone');
  }

  function assigneeDisplayName(login: string): string {
    return (
      metadataAssigneeOptions.find((option) => option.login === login)?.name ??
      login.replace(/[-_]/g, ' ')
    );
  }

  async function saveMetadata() {
    if (!issue || !metadataDraft || !metadataBaseline || metadataSaving) return;
    const patch = buildMetadataPatch(metadataBaseline, metadataDraft);
    if (!patch) {
      cancelMetadataEdit();
      return;
    }

    const requestRouteKey = routeKeyRef.current;
    setMetadataSaving(true);
    setMetadataError(null);
    setMetadataFieldErrors({});
    try {
      /*
       * The BFF returns the refreshed detail, which stays the source of truth:
       * label colours, the milestone title and assignee casing are all upstream
       * decisions, so the sidebar reconciles from the response instead of
       * guessing optimistically.
       */
      const detail = await updateIssueMetadata(owner, repo, number, patch);
      /* The user may have navigated to another issue while saving. */
      if (routeKeyRef.current !== requestRouteKey) return;
      registerLiveUsers(collectIssueUsersFromDetail(detail));
      applyIssue(() => mapIssueDetail(detail));
      pushToast({
        title: 'Issue metadata updated',
        description: summarizeMetadataPatch(patch),
        variant: 'success',
      });
      setEditingMetadata(false);
      setMetadataDraft(null);
      setMetadataBaseline(null);
    } catch (cause) {
      if (cause instanceof ApiError) {
        const fieldErrors = pickMetadataFieldErrors(cause.fieldErrors);
        setMetadataFieldErrors(fieldErrors);
        setMetadataError(
          Object.keys(fieldErrors).length > 0
            ? 'Some fields could not be saved. Review the highlighted fields.'
            : errorMessage(cause),
        );
      } else {
        setMetadataError(errorMessage(cause));
      }
    } finally {
      setMetadataSaving(false);
    }
  }

  function handleMetadataKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void saveMetadata();
    }
  }

  /* Escape cancels the editor even when focus left the form (e.g. after the
   * "Edit metadata" button unmounted); saving is never interrupted. */
  useEffect(() => {
    if (!editingMetadata) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || metadataSaving) return;
      event.preventDefault();
      cancelMetadataEdit();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [editingMetadata, metadataSaving]);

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
  const metadataDirty =
    metadataBaseline !== null && metadataDraft !== null
      ? isMetadataDirty(metadataBaseline, metadataDraft)
      : false;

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
          {!editingMetadata && (
            <div className="li-meta-actions">
              <span className="li-meta-actions__label">Metadata</span>
              <Button size="sm" variant="ghost" onClick={startEditingMetadata}>
                <Pencil />
                Edit metadata
              </Button>
            </div>
          )}

          {editingMetadata ? (
            <section
              className="issue-side__card li-meta-edit"
              aria-label="Edit issue metadata"
              onKeyDown={handleMetadataKeyDown}
            >
              <div className="issue-side__title">
                <Tag /> Edit metadata
              </div>

              {metadataOptions.status === 'loading' && (
                <div className="li-meta-loading" aria-busy="true">
                  <Skeleton width="52%" height={11} />
                  <Skeleton width="88%" height={30} style={{ marginTop: 8 }} />
                  <Skeleton width="48%" height={11} style={{ marginTop: 12 }} />
                  <Skeleton width="76%" height={30} style={{ marginTop: 8 }} />
                  <span className="li-meta-loading__text">
                    Loading labels and milestones…
                  </span>
                </div>
              )}

              {metadataOptions.status === 'error' && (
                <div className="li-form-error" role="alert">
                  <AlertTriangle />
                  <span className="grow">
                    Couldn’t load the label and milestone catalogues.{' '}
                    {errorMessage(metadataOptions.error)}
                  </span>
                  <button
                    type="button"
                    className="li-banner__action"
                    onClick={() => setMetadataOptionsTick((value) => value + 1)}
                  >
                    Retry
                  </button>
                </div>
              )}

              {metadataOptions.status === 'ready' && metadataDraft && metadataBaseline && (
                <>
                  <div className="li-meta-field">
                    <div className="field-label">Labels</div>
                    {metadataOptions.labels.length === 0 ? (
                      <p className="field-hint">This repository has no labels yet.</p>
                    ) : (
                      <div className="li-meta-options" role="group" aria-label="Labels">
                        {metadataOptions.labels.map((option) => (
                          <label
                            className={cn(
                              'li-meta-option',
                              metadataDraft.labels.includes(option.name) &&
                                'li-meta-option--selected',
                            )}
                            key={option.id}
                          >
                            <input
                              type="checkbox"
                              checked={metadataDraft.labels.includes(option.name)}
                              onChange={() => toggleLabelInDraft(option.name)}
                              disabled={metadataSaving}
                            />
                            <LabelPill name={option.name} color={option.color} dot />
                            {option.description && (
                              <span className="li-meta-option__desc" title={option.description}>
                                {option.description}
                              </span>
                            )}
                          </label>
                        ))}
                      </div>
                    )}
                    {metadataFieldErrors.labels && (
                      <p className="li-meta-field__error" role="alert">
                        {metadataFieldErrors.labels}
                      </p>
                    )}
                  </div>

                  <div className="li-meta-field">
                    <div className="field-label">Assignees</div>
                    {metadataDraft.assignees.length === 0 ? (
                      <p className="field-hint">No one is assigned.</p>
                    ) : (
                      <div className="li-meta-chips">
                        {metadataDraft.assignees.map((login) => (
                          <span className="li-meta-chip" key={login}>
                            <Avatar login={login} size="xs" />
                            <span className="truncate">{assigneeDisplayName(login)}</span>
                            <button
                              type="button"
                              className="li-meta-chip__remove"
                              aria-label={`Remove ${login}`}
                              onClick={() => removeAssigneeInDraft(login)}
                              disabled={metadataSaving}
                            >
                              <X />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="li-meta-options" role="group" aria-label="Assignee suggestions">
                      {metadataAssigneeOptions.map((option) => (
                        <label
                          className={cn(
                            'li-meta-option',
                            metadataDraft.assignees.includes(option.login) &&
                              'li-meta-option--selected',
                          )}
                          key={option.login}
                        >
                          <input
                            type="checkbox"
                            checked={metadataDraft.assignees.includes(option.login)}
                            onChange={() => toggleAssigneeInDraft(option.login)}
                            disabled={metadataSaving}
                          />
                          <Avatar login={option.login} size="xs" />
                          <span className="li-meta-option__person">
                            <span className="truncate">{option.name}</span>
                            <span className="li-meta-option__login">@{option.login}</span>
                          </span>
                        </label>
                      ))}
                    </div>

                    <div className="li-meta-add">
                      <input
                        className="input input--sm"
                        value={assigneeInput}
                        placeholder="Add assignee by login"
                        aria-label="Add assignee by login"
                        onChange={(event) => {
                          setAssigneeInput(event.target.value);
                          setAssigneeInputError(null);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            submitAssignee();
                          }
                        }}
                        disabled={metadataSaving}
                      />
                      <Button
                        size="sm"
                        onClick={submitAssignee}
                        disabled={!assigneeInput.trim() || metadataSaving}
                      >
                        <Plus />
                        Add
                      </Button>
                    </div>
                    {assigneeInputError && (
                      <p className="li-meta-field__error" role="alert">
                        {assigneeInputError}
                      </p>
                    )}
                    {metadataFieldErrors.assignees && (
                      <p className="li-meta-field__error" role="alert">
                        {metadataFieldErrors.assignees}
                      </p>
                    )}
                  </div>

                  <div className="li-meta-field">
                    <div className="field-label">Milestone</div>
                    <select
                      className="input li-meta-select"
                      value={metadataDraft.milestone ?? ''}
                      aria-label="Milestone"
                      onChange={(event) => chooseMilestone(event.target.value)}
                      disabled={metadataSaving}
                    >
                      <option value="">No milestone</option>
                      {metadataOptions.milestones.map((option) => (
                        <option value={option.id} key={option.id}>
                          {formatMilestoneOption(option)}
                        </option>
                      ))}
                    </select>
                    {metadataBaseline.milestone === null &&
                      metadataBaseline.milestoneTitle !== null && (
                        <p className="field-hint">
                          Current milestone “{metadataBaseline.milestoneTitle}” isn’t in the
                          repository catalogue; saving without choosing a milestone leaves it
                          unchanged.
                        </p>
                      )}
                    {metadataFieldErrors.milestone && (
                      <p className="li-meta-field__error" role="alert">
                        {metadataFieldErrors.milestone}
                      </p>
                    )}
                  </div>

                  {metadataError && (
                    <div className="li-form-error" role="alert">
                      <AlertTriangle />
                      <span>{metadataError}</span>
                    </div>
                  )}

                  <div className="li-meta-edit__actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={cancelMetadataEdit}
                      disabled={metadataSaving}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={metadataSaving}
                      disabled={!metadataDirty}
                      onClick={() => void saveMetadata()}
                      title={metadataDirty ? 'Save issue metadata' : 'No changes to save'}
                    >
                      <CheckCircle2 />
                      Save changes
                    </Button>
                  </div>
                </>
              )}
            </section>
          ) : (
            <>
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
            </>
          )}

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

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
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
