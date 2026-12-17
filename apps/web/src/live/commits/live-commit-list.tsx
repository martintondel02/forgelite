import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  GitBranch,
  GitCommit,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type { RepoCommitSummary } from '@opengit/shared';
import {
  Avatar,
  Badge,
  Button,
  CopyButton,
  EmptyState,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { registerLiveUsers } from '../../data/users';
import { ApiError, errorMessage } from '../api';
import type { RepoOverviewResponse } from '../code/live-code-api.ts';
import { DEFAULT_COMMIT_PAGE_SIZE, fetchCommitList } from './commits-api.ts';
import {
  bodyPreview,
  collectCommitUsers,
  commitAuthorUser,
  commitHref,
  commitListSummary,
  commitRefOptions,
  defaultCommitRef,
  formatCommitStats,
  mergeCommitPages,
  messageCleanup,
  nextCommitPage,
  repoHref,
  shortSha,
} from './commits-format.ts';
import { CommitErrorState, handleAppLink, type LiveNavigation } from './commits-ui.tsx';

/**
 * Commit history for one repository ref. The first page is owned by the
 * `useCommitList` hook; "Load older commits" requests the next page and merges
 * it with dedupe-by-sha so a force-push between pages cannot duplicate rows.
 */
export interface LiveCommitListProps {
  owner: string;
  repo: string;
  overview: RepoOverviewResponse;
  selectedRef: string;
  onSelectRef: (ref: string) => void;
  onRefreshOverview: () => void;
  onNavigate: LiveNavigation;
  onBackToRepo: () => void;
}

interface CommitListState {
  /** Request key that produced this snapshot (owner + repo + ref). */
  key: string;
  status: 'loading' | 'ready' | 'error';
  items: RepoCommitSummary[];
  error: unknown;
  refreshError: unknown;
  isRefreshing: boolean;
  isLoadingMore: boolean;
  loadMoreError: unknown;
  hasMore: boolean;
  total: number | null;
  page: number;
  perPage: number;
  resolvedRef: string;
}

function emptyListState(ref: string, key = ''): CommitListState {
  return {
    key,
    status: 'loading',
    items: [],
    error: null,
    refreshError: null,
    isRefreshing: false,
    isLoadingMore: false,
    loadMoreError: null,
    hasMore: false,
    total: null,
    page: 1,
    perPage: DEFAULT_COMMIT_PAGE_SIZE,
    resolvedRef: ref,
  };
}

function useCommitList(owner: string, repo: string, ref: string) {
  const requestKey = ref ? `${owner}\u0000${repo}\u0000${ref}` : '';
  const [state, setState] = useState<CommitListState>(() =>
    emptyListState(ref, requestKey),
  );
  const [tick, setTick] = useState(0);
  const stateRef = useRef(state);
  const keyRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  stateRef.current = state;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!ref) return;
    const key = `${owner}\u0000${repo}\u0000${ref}`;
    const sameKey = keyRef.current === key;
    keyRef.current = key;
    const generation = ++generationRef.current;
    const controller = new AbortController();
    let active = true;

    setState((previous) => {
      const keepSnapshot =
        sameKey && previous.status === 'ready' && previous.items.length > 0;
      if (keepSnapshot) {
        return {
          ...previous,
          isRefreshing: true,
          refreshError: null,
          isLoadingMore: false,
          loadMoreError: null,
        };
      }
      return {
        ...emptyListState(ref, key),
        perPage: DEFAULT_COMMIT_PAGE_SIZE,
        status: 'loading',
      };
    });

    fetchCommitList(owner, repo, {
      ref,
      page: 1,
      limit: DEFAULT_COMMIT_PAGE_SIZE,
      signal: controller.signal,
    })
      .then((response) => {
        if (!active || !mountedRef.current || generation !== generationRef.current) return;
        registerLiveUsers(collectCommitUsers(response.items));
        setState({
          key,
          status: 'ready',
          items: response.items,
          error: null,
          refreshError: null,
          isRefreshing: false,
          isLoadingMore: false,
          loadMoreError: null,
          hasMore: response.hasMore,
          total: response.total,
          page: response.page,
          perPage: response.perPage,
          resolvedRef: response.ref || ref,
        });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted || generation !== generationRef.current) return;
        if (!mountedRef.current) return;
        setState((previous) => {
          const expired = error instanceof ApiError && error.isUnauthorized;
          const keepSnapshot =
            !expired &&
            sameKey &&
            previous.status === 'ready' &&
            previous.items.length > 0;
          if (keepSnapshot) {
            return {
              ...previous,
              isRefreshing: false,
              isLoadingMore: false,
              refreshError: error,
            };
          }
          return {
            ...previous,
            key,
            status: 'error',
            items: [],
            error,
            refreshError: null,
            isRefreshing: false,
            isLoadingMore: false,
            loadMoreError: null,
            hasMore: false,
            total: null,
            page: 1,
            resolvedRef: ref,
          };
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, ref, tick]);

  const reload = useCallback(() => {
    setTick((value) => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (
      !ref ||
      current.status !== 'ready' ||
      current.isLoadingMore ||
      current.isRefreshing ||
      !current.hasMore
    ) {
      return;
    }
    const nextPage = nextCommitPage({ page: current.page, hasMore: current.hasMore });
    if (nextPage === null) return;
    const generation = generationRef.current;
    setState((previous) => ({
      ...previous,
      isLoadingMore: true,
      loadMoreError: null,
    }));

    fetchCommitList(owner, repo, { ref, page: nextPage, limit: DEFAULT_COMMIT_PAGE_SIZE })
      .then((response) => {
        if (!mountedRef.current || generation !== generationRef.current) return;
        registerLiveUsers(collectCommitUsers(response.items));
        setState((previous) => {
          if (generation !== generationRef.current) return previous;
          return {
            ...previous,
            items: mergeCommitPages(previous.items, response.items),
            hasMore: response.hasMore,
            total: response.total ?? previous.total,
            page: response.page,
            perPage: response.perPage,
            resolvedRef: response.ref || previous.resolvedRef,
            isLoadingMore: false,
            loadMoreError: null,
          };
        });
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || generation !== generationRef.current) return;
        setState((previous) => ({
          ...previous,
          isLoadingMore: false,
          loadMoreError: error,
        }));
      });
  }, [owner, repo, ref]);

  /* The effect that starts a new ref's request runs after paint. Gate the
   * snapshot on the key that produced it so a new ref never paints the
   * previous branch's commits under the new selector. */
  const current = state.key === requestKey;
  return {
    ...state,
    status: current ? state.status : 'loading',
    items: current ? state.items : [],
    error: current ? state.error : null,
    refreshError: current ? state.refreshError : null,
    isRefreshing: current ? state.isRefreshing : false,
    isLoadingMore: current ? state.isLoadingMore : false,
    loadMoreError: current ? state.loadMoreError : null,
    hasMore: current ? state.hasMore : false,
    total: current ? state.total : null,
    page: current ? state.page : 1,
    perPage: current ? state.perPage : DEFAULT_COMMIT_PAGE_SIZE,
    resolvedRef: current ? state.resolvedRef : ref,
    reload,
    loadMore,
  };
}

export function LiveCommitList({
  owner,
  repo,
  overview,
  selectedRef,
  onSelectRef,
  onRefreshOverview,
  onNavigate,
  onBackToRepo,
}: LiveCommitListProps) {
  const list = useCommitList(owner, repo, selectedRef);
  const options = commitRefOptions(overview, selectedRef);
  const branchOptions = options.filter((option) => option.group === 'branch');
  const tagOptions = options.filter((option) => option.group === 'tag');
  const isInitialLoading = list.status === 'loading' && list.items.length === 0;
  const hasListError = list.status === 'error' && list.items.length === 0;
  const isEmpty = list.status === 'ready' && list.items.length === 0;
  const activeRef = selectedRef || defaultCommitRef(overview);

  function refresh() {
    onRefreshOverview();
    list.reload();
  }

  function selectRef(next: string) {
    if (!next || next === selectedRef) return;
    onSelectRef(next);
  }

  return (
    <div className="page-wrap lcm-content">
      <h1 className="sr-only">Commit history</h1>
      <div className="lcm-toolbar">
        <div className="lcm-toolbar__main">
          <label className="lcm-ref">
            <GitBranch aria-hidden="true" />
            <span className="lcm-ref__label">Ref</span>
            <select
              className="lcm-ref__select"
              value={selectedRef}
              onChange={(event) => selectRef(event.target.value)}
              aria-label="Choose a branch or tag to view commits"
              disabled={options.length === 0}
            >
              {options.length === 0 && <option value={selectedRef}>{selectedRef}</option>}
              {branchOptions.length > 0 && (
                <optgroup label="Branches">
                  {branchOptions.map((option) => (
                    <option key={`branch:${option.value}`} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {tagOptions.length > 0 && (
                <optgroup label="Tags">
                  {tagOptions.map((option) => (
                    <option key={`tag:${option.value}`} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <ChevronDown className="lcm-ref__chevron" aria-hidden="true" />
          </label>
          {activeRef && (
            <span className="lcm-chip" title={`Commits on ${activeRef}`}>
              <GitCommit aria-hidden="true" />
              <span className="mono truncate">{activeRef}</span>
            </span>
          )}
          {list.status === 'ready' && (
            <span className="lcm-toolbar__summary">
              {commitListSummary(list.items.length, list.total)}
            </span>
          )}
        </div>
        <div className="lcm-toolbar__actions">
          {list.isRefreshing && (
            <span className="lcm-updating">
              <RefreshCw aria-hidden="true" />
              Updating
            </span>
          )}
          <Button
            size="sm"
            onClick={refresh}
            loading={list.isRefreshing}
            disabled={isInitialLoading}
            title="Refresh commits"
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {list.refreshError != null && (
        <div className="lcm-banner lcm-banner--warning" role="alert">
          <WifiOff aria-hidden="true" />
          <span className="grow">
            Couldn’t refresh the commit list. {errorMessage(list.refreshError)}
          </span>
          <button type="button" className="lcm-banner__action" onClick={refresh}>
            Retry
          </button>
        </div>
      )}

      <div className="panel lcm-panel">
        {isInitialLoading ? (
          <CommitListSkeleton />
        ) : hasListError ? (
          <CommitErrorState
            title="Couldn’t load commits"
            error={list.error}
            onRetry={list.reload}
            retrying={list.isRefreshing}
          />
        ) : isEmpty ? (
          <div className="lcm-empty">
            <EmptyState
              icon={GitCommit}
              title="No commits here yet"
              body={`Nothing has been committed to ${activeRef}. Pick another branch or tag, or push a commit to Forgejo and refresh.`}
              actions={
                <>
                  <Button size="sm" onClick={refresh}>
                    <RefreshCw aria-hidden="true" />
                    Refresh
                  </Button>
                  {selectedRef !== overview.defaultBranch && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => selectRef(overview.defaultBranch)}
                    >
                      Back to {overview.defaultBranch}
                    </Button>
                  )}
                </>
              }
            />
          </div>
        ) : (
          <>
            <ul className="lcm-commits" role="list" aria-label="Commit history">
              {list.items.map((commit) => (
                <CommitRow
                  key={commit.sha}
                  commit={commit}
                  owner={owner}
                  repo={repo}
                  onNavigate={onNavigate}
                />
              ))}
            </ul>

            {list.hasMore && (
              <div className="lcm-load-more">
                <Button
                  size="sm"
                  loading={list.isLoadingMore}
                  disabled={list.isLoadingMore}
                  onClick={list.loadMore}
                >
                  Load older commits
                </Button>
                <span className="lcm-load-more__count">
                  {commitListSummary(list.items.length, list.total)}
                </span>
              </div>
            )}

            {list.loadMoreError != null && (
              <div className="lcm-banner lcm-banner--danger lcm-banner--inline" role="alert">
                <WifiOff aria-hidden="true" />
                <span className="grow">
                  Couldn’t load the next page. {errorMessage(list.loadMoreError)}
                </span>
                <button
                  type="button"
                  className="lcm-banner__action"
                  onClick={list.loadMore}
                  disabled={list.isLoadingMore}
                >
                  Retry
                </button>
              </div>
            )}

            {!list.hasMore && list.items.length > 0 && (
              <div className="lcm-list-end">
                <span>
                  {list.total !== null && list.items.length >= list.total
                    ? `All ${list.items.length} ${list.items.length === 1 ? 'commit' : 'commits'} loaded`
                    : 'No more commits'}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      <div className="lcm-footer-note">
        <GitCommit aria-hidden="true" />
        <span>
          Commit history from Forgejo ·{' '}
          <a
            href={repoHref(owner, repo)}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              event.preventDefault();
              onBackToRepo();
            }}
          >
            Back to repository
          </a>
        </span>
      </div>
    </div>
  );
}

function CommitRow({
  commit,
  owner,
  repo,
  onNavigate,
}: {
  commit: RepoCommitSummary;
  owner: string;
  repo: string;
  onNavigate: LiveNavigation;
}) {
  const href = commitHref(owner, repo, commit.sha);
  const author = commitAuthorUser(commit);
  const subject = messageCleanup(commit.message);
  const preview = bodyPreview(commit.body, 150);
  const stats = formatCommitStats(commit.stats);
  const displaySha = commit.shortSha || shortSha(commit.sha);

  return (
    <li className="lcm-commit">
      <a
        className="lcm-commit__link"
        href={href}
        onClick={(event) => handleAppLink(event, href, onNavigate)}
        title={`Open commit ${displaySha}`}
      >
        <Avatar
          login={author.login}
          name={author.name}
          initials={author.initials}
          hue={author.hue}
          size="sm"
        />
        <span className="lcm-commit__main">
          <span className="lcm-commit__title-line">
            <span className="lcm-commit__subject">{subject}</span>
            {commit.verified && (
              <Badge
                variant="success"
                outline
                className="lcm-verified"
                title="Verified commit signature"
              >
                <ShieldCheck aria-hidden="true" />
                Verified
              </Badge>
            )}
          </span>
          {preview && <span className="lcm-commit__body">{preview}</span>}
          <span className="lcm-commit__meta">
            <span className="lcm-commit__author">{commit.authorName || author.name}</span>
            {commit.authorLogin && (
              <span className="lcm-commit__login mono">@{commit.authorLogin}</span>
            )}
            {commit.committedAt ? (
              <RelativeTime value={commit.committedAt} />
            ) : (
              <span>Unknown date</span>
            )}
            <span className="lcm-commit__sha mono" title={commit.sha}>
              {displaySha}
            </span>
          </span>
        </span>
        {stats && (
          <span
            className="lcm-commit__side"
            aria-label={`${stats.additions} additions, ${stats.deletions} deletions`}
          >
            <span className="lcm-stat lcm-stat--add">{stats.additions}</span>
            <span className="lcm-stat lcm-stat--del">{stats.deletions}</span>
          </span>
        )}
      </a>
      <span className="lcm-commit__copy">
        <CopyButton value={commit.sha} label={`Copy commit SHA ${displaySha}`} />
      </span>
    </li>
  );
}

function CommitListSkeleton() {
  return (
    <div className="lcm-skeleton" aria-busy="true" aria-label="Loading commits">
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div className="lcm-skeleton__row" key={index}>
          <Skeleton width={26} height={26} circle />
          <div className="lcm-skeleton__main">
            <Skeleton width={`${58 - index * 4}%`} height={13} />
            <Skeleton width={`${34 - index * 2}%`} height={10} />
          </div>
          <Skeleton width={54} height={12} />
        </div>
      ))}
    </div>
  );
}
