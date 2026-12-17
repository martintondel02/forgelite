import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { GitPullRequest, RefreshCw, WifiOff } from 'lucide-react';
import type { OpenGitUser } from '@opengit/shared';
import type {
  FileOverride,
  Issue,
  Notification,
  Org,
  PullRequest,
  Repo,
  Route,
  Runner,
  Theme,
  Toast,
  User,
  Webhook,
  WorkflowRun,
} from '../types';
import {
  AppContext,
  type AppCapabilities,
  type AppContextValue,
  type PullActionMergeStrategy,
  type PullActionVerdict,
  type PullActions,
  type PullReviewInlineComment,
  type PullThreadAnchor,
} from '../app-context';
import { clearLiveUsers, registerLiveUsers } from '../data/users';
import { Button, EmptyState, Skeleton, ToastViewport } from '../components/ui';
import { PullRequestsView } from '../views/PullRequestsView';
import { DetailSkeleton, PullRequestDetailView } from '../views/PullRequestDetailView';
import { ApiError, errorMessage } from './api';
import {
  createPullComment,
  createPullThreadReply,
  deletePullThreadComment,
  editPullThreadComment,
  fetchPullDetail,
  fetchPullList,
  fetchRepos,
  mergePullRequest,
  resolvePullThread,
  submitPullReview,
  updatePullState,
} from './pulls-api';
import {
  collectUsersFromDetail,
  collectUsersFromSummaries,
  mapOpenGitUser,
  mapPullDetail,
  mapPullSummary,
  mapRepoSummary,
} from './pr-adapter';
import { hueFor, initialsFor } from './names';
import { uid } from '../lib/utils';

/**
 * Live workspace for the reused pull-request screens.
 *
 * It owns the live store (repositories, PR list/detail), provides the
 * prototype `AppContext` backed by BFF data, and exposes the mutation bridge
 * (`pullActions`) the views call for review/merge/close/comment persistence.
 * Inline review threads and prototype-only metadata editing are switched off
 * via `capabilities`.
 */

const LIVE_CAPABILITIES: AppCapabilities = {
  createPullRequest: false,
  /* Inline threads are now backed by the BFF: draft comments persist with the
   * review, replies/resolve go through the thread endpoints. */
  inlineComments: true,
  rerunChecks: false,
  editPullMetadata: false,
  markReady: false,
  reactions: false,
  mergeCli: false,
  threadEditing: true,
  /* Forgejo comment edits are modelled as delete + create upstream. */
  threadEditRecreates: true,
  /* Draft inline threads are local until the review is submitted. */
  pendingDraftThreads: true,
};

const REVIEW_EVENTS: Record<PullActionVerdict, 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'> = {
  approve: 'APPROVE',
  request_changes: 'REQUEST_CHANGES',
  comment: 'COMMENT',
};

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

const MAX_TOASTS = 3;

function upsertPull(current: PullRequest[], next: PullRequest): PullRequest[] {
  const index = current.findIndex(
    (entry) => entry.repoId === next.repoId && entry.number === next.number,
  );
  if (index === -1) return [...current, next];
  const copy = [...current];
  copy[index] = next;
  return copy;
}

function PullListSkeleton() {
  return (
    <div className="page-wrap pr-list" aria-busy="true" aria-label="Loading pull requests">
      <header className="pr-list__head">
        <div>
          <Skeleton width={220} height={13} />
          <Skeleton width={380} height={10} style={{ marginTop: 9 }} />
        </div>
        <Skeleton width={138} height={32} />
      </header>
      <div className="pr-list__panel">
        <div className="pr-list__tabs-row">
          <Skeleton width={230} height={26} />
        </div>
        <div className="pr-list__filters">
          <Skeleton width={270} height={30} />
          <Skeleton width={120} height={30} />
          <Skeleton width={110} height={30} />
        </div>
      </div>
      <div className="pr-list__rows">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div className="pr-row pr-row--skeleton" key={index}>
            <Skeleton width={18} height={18} circle />
            <div className="pr-row__main">
              <Skeleton width={index % 3 === 0 ? '62%' : '48%'} height={14} />
              <Skeleton width="30%" height={10} style={{ marginTop: 8 }} />
            </div>
            <Skeleton width={110} height={12} />
          </div>
        ))}
      </div>
    </div>
  );
}

function PullRouteError({
  title,
  error,
  onRetry,
  retrying,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const code =
    error instanceof ApiError
      ? `${error.status > 0 ? `HTTP ${error.status} · ` : ''}${error.code}`
      : null;
  return (
    <div className="page-wrap pr-list route-enter">
      <div className="panel live-state">
        <span className="live-state__icon live-state__icon--danger">
          <WifiOff />
        </span>
        <h1 className="live-state__title">{title}</h1>
        <p className="live-state__body">{errorMessage(error)}</p>
        {code && <p className="live-state__meta mono">{code}</p>}
        <div className="live-state__actions">
          <Button variant="primary" loading={retrying} onClick={onRetry}>
            <RefreshCw />
            Try again
          </Button>
        </div>
      </div>
    </div>
  );
}

function MissingRepoState({ owner, repo, onBack }: { owner: string; repo: string; onBack: () => void }) {
  return (
    <div className="page-wrap pr-list route-enter">
      <div className="panel live-state">
        <span className="live-state__icon">
          <GitPullRequest />
        </span>
        <h1 className="live-state__title">Repository not found</h1>
        <p className="live-state__body">
          <span className="mono">{owner}/{repo}</span> isn’t visible to your Forgejo account on
          this instance, or it doesn’t exist.
        </p>
        <div className="live-state__actions">
          <Button onClick={onBack}>Back to dashboard</Button>
        </div>
      </div>
    </div>
  );
}

function MissingPullState({
  number,
  owner,
  repo,
  onBack,
}: {
  number: number | undefined;
  owner: string;
  repo: string;
  onBack: () => void;
}) {
  return (
    <div className="page-wrap pr-detail route-enter">
      <div className="panel live-state live-state--wide">
        <EmptyState
          icon={GitPullRequest}
          title={number ? `Pull request #${number} not found` : 'Pull request not found'}
          body={
            number
              ? `There is no pull request #${number} in ${owner}/${repo}. It may have been deleted, or the link is out of date.`
              : `That pull request URL isn’t valid for ${owner}/${repo}. Pick a pull request from the list instead.`
          }
          actions={<Button onClick={onBack}>View all pull requests</Button>}
        />
      </div>
    </div>
  );
}

export function LivePullWorkspace({
  route,
  navigate,
  theme,
  onToggleTheme,
  user,
}: {
  route: Route;
  navigate: AppContextValue['navigate'];
  theme: Theme;
  onToggleTheme: () => void;
  user: OpenGitUser;
}) {
  const currentUser = useMemo(() => mapOpenGitUser(user), [user]);

  /* ------------------------------- store ------------------------------- */
  const [repos, setRepos] = useState<Repo[]>([]);
  const [pulls, setPulls] = useState<PullRequest[]>([]);
  const [reposStatus, setReposStatus] = useState<LoadStatus>('loading');
  const [reposError, setReposError] = useState<unknown>(null);
  const [listStatus, setListStatus] = useState<LoadStatus>('idle');
  const [listLoadedRepo, setListLoadedRepo] = useState<string | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [detailStatus, setDetailStatus] = useState<LoadStatus>('idle');
  const [detailLoadedKey, setDetailLoadedKey] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<unknown>(null);
  const [reposTick, setReposTick] = useState(0);
  const [listTick, setListTick] = useState(0);
  const [detailTick, setDetailTick] = useState(0);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastTimers = useRef(new Map<string, number>());

  /* ------------------------------ toasts ------------------------------- */
  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback<AppContextValue['pushToast']>(
    (input) => {
      const toast: Toast = {
        ...input,
        id: 'id' in input && input.id ? input.id : uid('toast'),
      };
      setToasts((current) => [...current.slice(-(MAX_TOASTS - 1)), toast]);
      const timer = window.setTimeout(() => dismissToast(toast.id), 4600);
      toastTimers.current.set(toast.id, timer);
      return toast.id;
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    registerLiveUsers([currentUser]);
    return () => clearLiveUsers();
  }, [currentUser]);

  /* --------------------------- repositories ---------------------------- */
  useEffect(() => {
    const controller = new AbortController();
    setReposStatus('loading');
    fetchRepos(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setRepos(items.map(mapRepoSummary));
        setReposStatus('ready');
        setReposError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setReposError(error);
        setReposStatus('error');
      });
    return () => controller.abort();
  }, [reposTick]);

  const repo = useMemo(
    () =>
      route.owner && route.repo
        ? repos.find((entry) => entry.owner === route.owner && entry.name === route.repo)
        : undefined,
    [repos, route.owner, route.repo],
  );
  const routeRepoKey = repo ? `${repo.id}` : '';
  const prNumber = route.view === 'repo-pull' ? route.prNumber : undefined;

  /* ------------------------------ PR list ------------------------------ */
  useEffect(() => {
    if (route.view !== 'repo-pulls' || !repo) return;
    const controller = new AbortController();
    setListStatus('loading');
    fetchPullList(repo.owner, repo.name, 'all', controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        registerLiveUsers(collectUsersFromSummaries(response.items));
        const mapped = response.items.map((item) => mapPullSummary(item, repo.id));
        setPulls((current) => [
          ...current.filter((entry) => entry.repoId !== repo.id),
          ...mapped,
        ]);
        setListStatus('ready');
        setListLoadedRepo(repo.id);
        setListError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setListError(error);
        setListStatus('error');
      });
    return () => controller.abort();
  }, [route.view, repo, routeRepoKey, listTick]);

  /* ---------------------------- PR detail ----------------------------- */
  useEffect(() => {
    if (route.view !== 'repo-pull' || !repo || !prNumber) return;
    const controller = new AbortController();
    setDetailStatus('loading');
    fetchPullDetail(repo.owner, repo.name, prNumber, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        registerLiveUsers(collectUsersFromDetail(detail));
        setPulls((current) => upsertPull(current, mapPullDetail(detail, repo.id)));
        setDetailStatus('ready');
        setDetailLoadedKey(`${repo.id}:${prNumber}`);
        setDetailError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setDetailError(error);
        setDetailStatus('error');
      });
    return () => controller.abort();
  }, [route.view, repo, routeRepoKey, prNumber, detailTick]);

  /* --------------------------- mutations ------------------------------ */
  const refreshDetail = useCallback(
    async (
      target: Repo,
      number: number,
      options: { preserveDrafts?: boolean } = {},
    ): Promise<void> => {
      const detail = await fetchPullDetail(target.owner, target.name, number);
      registerLiveUsers(collectUsersFromDetail(detail));
      const mapped = mapPullDetail(detail, target.id);
      setPulls((current) => {
        const previous = current.find(
          (entry) => entry.repoId === target.id && entry.number === number,
        );
        const drafts =
          options.preserveDrafts === false
            ? []
            : (previous?.reviewThreads.filter((thread) => thread.draft === true) ?? []);
        const withDrafts =
          drafts.length > 0
            ? {
                ...mapped,
                reviewThreads: [...drafts, ...mapped.reviewThreads],
              }
            : mapped;
        return upsertPull(current, withDrafts);
      });
    },
    [],
  );

  const repoForPull = useCallback(
    (pull: PullRequest): Repo | undefined => repos.find((entry) => entry.id === pull.repoId),
    [repos],
  );

  const pullActions = useMemo<PullActions>(
    () => ({
      async submitReview(pull, verdict, body, comments?: PullReviewInlineComment[]) {
        const target = repoForPull(pull);
        if (!target) return;
        let submitted = false;
        try {
          await submitPullReview(target.owner, target.name, pull.number, {
            event: REVIEW_EVENTS[verdict],
            body,
            ...(comments && comments.length > 0 ? { comments } : {}),
          });
          submitted = true;
          pushToast({
            title:
              verdict === 'approve'
                ? 'Review submitted — approved'
                : verdict === 'request_changes'
                  ? 'Review submitted — changes requested'
                  : 'Review comment submitted',
            description: 'Saved to Forgejo and refreshed from the live API.',
            variant:
              verdict === 'approve'
                ? 'success'
                : verdict === 'request_changes'
                  ? 'danger'
                  : 'info',
          });
        } catch (error) {
          pushToast({
            title: 'Your review wasn’t submitted',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            /* On success the server now owns the threads (drafts are gone);
             * on failure keep the unsubmitted draft threads on screen. */
            await refreshDetail(target, pull.number, { preserveDrafts: !submitted });
          } catch {
            /* The toast above already explained the failure. */
          }
        }
      },

      async merge(pull, strategy: PullActionMergeStrategy, deleteBranch) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          const result = await mergePullRequest(target.owner, target.name, pull.number, {
            strategy,
            deleteBranch,
          });
          if (result.merged) {
            pushToast({
              title: `Pull request #${pull.number} merged`,
              description: result.sha
                ? `Merge commit ${result.sha.slice(0, 7)} — live from Forgejo.`
                : result.message,
              variant: 'success',
            });
          } else {
            pushToast({
              title: `Pull request #${pull.number} wasn’t merged`,
              description: result.message,
              variant: 'danger',
            });
          }
        } catch (error) {
          pushToast({
            title: 'Merge failed',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async setState(pull, state, comment) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          if (comment) {
            await createPullComment(target.owner, target.name, pull.number, comment);
          }
          await updatePullState(target.owner, target.name, pull.number, state);
          pushToast({
            title:
              state === 'closed'
                ? `Pull request #${pull.number} closed`
                : `Pull request #${pull.number} reopened`,
            description: 'Saved to Forgejo.',
            variant: state === 'closed' ? 'info' : 'success',
          });
        } catch (error) {
          pushToast({
            title: state === 'closed' ? 'Close failed' : 'Reopen failed',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async addComment(pull, body) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          await createPullComment(target.owner, target.name, pull.number, body);
          pushToast({ title: 'Comment added', variant: 'success' });
        } catch (error) {
          pushToast({
            title: 'Your comment wasn’t posted',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async replyToThread(pull, thread: PullThreadAnchor, body) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          await createPullThreadReply(target.owner, target.name, pull.number, thread.id, {
            body,
            path: thread.path,
            side: thread.side,
            line: thread.line,
            startLine: thread.startLine,
          });
          pushToast({ title: 'Reply added', variant: 'success' });
        } catch (error) {
          pushToast({
            title: 'Your reply wasn’t posted',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async editThreadComment(pull, threadId, commentId, body) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          await editPullThreadComment(
            target.owner,
            target.name,
            pull.number,
            threadId,
            commentId,
            body,
          );
          pushToast({
            title: 'Comment updated',
            description: 'Saved to Forgejo (edits are recreated upstream).',
            variant: 'success',
          });
        } catch (error) {
          pushToast({
            title: 'Your edit wasn’t saved',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async deleteThreadComment(pull, threadId, commentId) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          await deletePullThreadComment(
            target.owner,
            target.name,
            pull.number,
            threadId,
            commentId,
          );
          pushToast({ title: 'Comment deleted', variant: 'info' });
        } catch (error) {
          pushToast({
            title: 'Your comment wasn’t deleted',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },

      async resolveThread(pull, threadId, resolved) {
        const target = repoForPull(pull);
        if (!target) return;
        try {
          await resolvePullThread(target.owner, target.name, pull.number, threadId, resolved);
          pushToast({
            title: resolved ? 'Conversation resolved' : 'Conversation reopened',
            description: 'Saved to Forgejo.',
            variant: resolved ? 'success' : 'info',
          });
        } catch (error) {
          pushToast({
            title: resolved
              ? 'Couldn’t resolve the conversation'
              : 'Couldn’t reopen the conversation',
            description: errorMessage(error),
            variant: 'danger',
          });
        } finally {
          try {
            await refreshDetail(target, pull.number);
          } catch {
            /* keep the toast */
          }
        }
      },
    }),
    [repoForPull, pushToast, refreshDetail],
  );

  /* ---------------------------- app context --------------------------- */
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [tokens, setTokens] = useState<AppContextValue['tokens']>([]);
  const [runners, setRunners] = useState<Runner[]>([]);
  const [fileOverrides, setFileOverrides] = useState<FileOverride[]>([]);
  const [activeOrgLogin, setActiveOrgLogin] = useState<string>(currentUser.login);

  const activeOrg: Org = useMemo(
    () => ({
      login: activeOrgLogin,
      name: currentUser.name,
      description: '',
      initials: initialsFor(currentUser.name, currentUser.login),
      hue: hueFor(currentUser.login),
      plan: 'Personal',
      memberCount: 1,
      repoCount: repos.length,
    }),
    [activeOrgLogin, currentUser, repos.length],
  );

  const orgs = useMemo(() => [activeOrg], [activeOrg]);
  const getRepo = useCallback(
    (repoId: string) => repos.find((entry) => entry.id === repoId),
    [repos],
  );

  const noop = useCallback(() => undefined, []);
  const setNoop = useCallback<Dispatch<SetStateAction<boolean>>>(() => undefined, []);

  const contextValue: AppContextValue = {
    route,
    navigate,
    currentUser,
    activeOrg,
    orgs,
    setActiveOrg: setActiveOrgLogin,
    repos,
    addRepo: noop,
    getRepo,
    capabilities: LIVE_CAPABILITIES,
    pullActions,
    theme,
    setTheme: noop,
    toggleTheme: onToggleTheme,
    commandOpen: false,
    commandMode: 'global',
    openCommand: noop,
    closeCommand: noop,
    notificationsOpen: false,
    setNotificationsOpen: setNoop,
    shortcutsOpen: false,
    setShortcutsOpen: setNoop,
    createRepoOpen: false,
    setCreateRepoOpen: setNoop,
    newIssueOpen: false,
    newIssueRepoId: null,
    openNewIssue: noop,
    setNewIssueOpen: setNoop,
    toasts,
    pushToast,
    dismissToast,
    notifications,
    setNotifications,
    pulls,
    setPulls,
    issues,
    setIssues,
    runs,
    setRuns,
    webhooks,
    setWebhooks,
    tokens,
    setTokens,
    runners,
    setRunners,
    fileOverrides,
    setFileOverrides,
  };

  /* ------------------------------ rendering --------------------------- */
  function renderRoute() {
    if (!route.owner || !route.repo) {
      return (
        <MissingRepoState
          owner={route.owner ?? 'unknown'}
          repo={route.repo ?? 'repository'}
          onBack={() => navigate('/')}
        />
      );
    }

    if (reposStatus === 'error') {
      return (
        <PullRouteError
          title="Couldn’t load repositories"
          error={reposError}
          onRetry={() => setReposTick((value) => value + 1)}
        />
      );
    }

    if (reposStatus !== 'ready') {
      return route.view === 'repo-pull' ? <DetailSkeleton /> : <PullListSkeleton />;
    }

    if (!repo) {
      return (
        <MissingRepoState owner={route.owner} repo={route.repo} onBack={() => navigate('/')} />
      );
    }

    if (route.view === 'repo-pulls') {
      if (listStatus === 'error') {
        return (
          <PullRouteError
            title="Couldn’t load pull requests"
            error={listError}
            onRetry={() => setListTick((value) => value + 1)}
          />
        );
      }
      if (listStatus !== 'ready' || listLoadedRepo !== repo.id) {
        return <PullListSkeleton />;
      }
      return (
        <PullRequestsView
          repoId={repo.id}
          onNewPullRequest={() =>
            navigate(
              `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/compare`,
            )
          }
        />
      );
    }

    if (route.view === 'repo-pull') {
      if (!prNumber) {
        return (
          <MissingPullState
            number={undefined}
            owner={repo.owner}
            repo={repo.name}
            onBack={() => navigate(`/repos/${repo.owner}/${repo.name}/pulls`)}
          />
        );
      }
      if (detailStatus === 'error') {
        if (detailError instanceof ApiError && detailError.status === 404) {
          return (
            <MissingPullState
              number={prNumber}
              owner={repo.owner}
              repo={repo.name}
              onBack={() => navigate(`/repos/${repo.owner}/${repo.name}/pulls`)}
            />
          );
        }
        return (
          <PullRouteError
            title="Couldn’t load this pull request"
            error={detailError}
            onRetry={() => setDetailTick((value) => value + 1)}
          />
        );
      }
      if (detailStatus !== 'ready' || detailLoadedKey !== `${repo.id}:${prNumber}`) {
        return <DetailSkeleton />;
      }
      return (
        <PullRequestDetailView
          repoId={repo.id}
          number={prNumber}
          tab={route.prTab ?? 'conversation'}
        />
      );
    }

    return (
      <PullRouteError
        title="This route isn’t wired to the live API"
        error={new Error('Only the pull request list and detail are available in this live slice.')}
        onRetry={() => navigate('/')}
      />
    );
  }

  return (
    <AppContext.Provider value={contextValue}>
      {renderRoute()}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </AppContext.Provider>
  );
}
