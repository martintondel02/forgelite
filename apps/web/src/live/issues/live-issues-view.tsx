import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tag,
  WifiOff,
} from 'lucide-react';
import type { IssueDetail, IssueListResponse } from '@forgelite/shared';
import {
  Avatar,
  AvatarStack,
  Button,
  EmptyState,
  LabelPill,
  RelativeTime,
  Skeleton,
  Tabs,
} from '../../components/ui';
import { cn, isTypingTarget, plural } from '../../lib/utils';
import { clearLiveUsers, registerLiveUsers } from '../../data/users';
import { ApiError, errorMessage } from '../api';
import { useLiveSession } from '../session';
import { fetchIssueList } from './issues-api';
import { LiveNewIssueModal } from './live-new-issue-modal';
import {
  collectIssueUsersFromSummaries,
  issueHref,
  sortIssueRows,
  mapIssueSummary,
  mergeIssuePages,
  type IssueListSort,
  type IssueRowModel,
  type LabelOption,
} from './issue-adapter';
import '../../styles/issues.css';
import './live-issues.css';

/**
 * Live issue list backed by `GET /api/repos/:owner/:repo/issues`.
 *
 * The BFF performs state/search/label filtering; this view keeps loaded pages
 * in memory so the three sort orders are stable across "Load more". Everything
 * rendered comes from the API response — there is no fixture data and no
 * metadata editing affordance for capabilities the BFF does not expose here.
 */
export interface LiveIssuesViewProps {
  owner: string;
  repo: string;
  /**
   * Open an issue. When omitted the view performs a full-page navigation to
   * `/repos/:owner/:repo/issues/:number` (the live shell intercepts internal
   * anchor clicks when it is mounted, so rows keep working in both setups).
   */
  onOpenIssue?: (number: number) => void;
  /**
   * Called with the number of a freshly created issue (after the API accepted
   * it and the list started refreshing). The live shell can route to the
   * detail page here; when omitted the new issue simply appears at the top of
   * the refreshed open list.
   */
  onIssueCreated?: (number: number) => void;
  /** Page size requested from the BFF. Defaults to 30. */
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 30;
const SEARCH_DEBOUNCE_MS = 280;

type IssueStateTab = 'open' | 'closed';

interface ListFilters {
  state: IssueStateTab;
  query: string;
  /** Empty string means "all labels". */
  label: string;
}

type ListStatus = 'loading' | 'ready' | 'error';

interface IssueListState {
  rows: IssueRowModel[];
  labels: LabelOption[];
  counts: { open: number; closed: number };
  status: ListStatus;
  error: unknown;
  refreshError: unknown;
  isRefreshing: boolean;
  isLoadingMore: boolean;
  reachedEnd: boolean;
  reload: () => void;
}

function useIssueList(
  owner: string,
  repo: string,
  filters: ListFilters,
  page: number,
  limit: number,
): IssueListState {
  const [rows, setRows] = useState<IssueRowModel[]>([]);
  const [labels, setLabels] = useState<LabelOption[]>([]);
  const [counts, setCounts] = useState<IssueListResponse['counts']>({ open: 0, closed: 0 });
  const [status, setStatus] = useState<ListStatus>('loading');
  const [error, setError] = useState<unknown>(null);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [tick, setTick] = useState(0);
  const hasRowsRef = useRef(false);

  /* A new repository or a different tab/label is a different result set: drop
   * the previous snapshot and show the row skeleton instead of a mixed list. */
  useEffect(() => {
    hasRowsRef.current = false;
    setRows([]);
    setStatus('loading');
    setError(null);
    setRefreshError(null);
    setReachedEnd(false);
    setCounts({ open: 0, closed: 0 });
  }, [owner, repo, filters.state, filters.label]);

  /* Keep the label palette across label/search changes; it only belongs to the
   * repository + state tab it was observed in. */
  useEffect(() => {
    setLabels([]);
  }, [owner, repo, filters.state]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const append = page > 1;

    if (append) setIsLoadingMore(true);
    else if (hasRowsRef.current) setIsRefreshing(true);

    fetchIssueList(owner, repo, {
      state: filters.state,
      page,
      limit,
      q: filters.query || undefined,
      labels: filters.label || undefined,
      signal: controller.signal,
    })
      .then((response) => {
        if (!active) return;
        const items = Array.isArray(response?.items) ? response.items : [];
        const incoming = items.map(mapIssueSummary);
        registerLiveUsers(collectIssueUsersFromSummaries(items));
        setRows((current) => (append ? mergeIssuePages(current, incoming) : incoming));
        /* The list contract has no repository label catalogue; keep every label
         * observed while paging/filtering so the filter does not lose options
         * when a page or a search narrows the current rows. */
        setLabels((current) => {
          const map = new Map(current.map((label) => [label.name, label] as const));
          for (const issue of incoming) {
            for (const label of issue.labels) {
              if (!map.has(label.name)) map.set(label.name, label);
            }
          }
          return [...map.values()].sort((left, right) => left.name.localeCompare(right.name));
        });
        setCounts(response?.counts ?? { open: 0, closed: 0 });
        setReachedEnd(items.length < limit);
        setStatus('ready');
        setError(null);
        setRefreshError(null);
        hasRowsRef.current = true;
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (hasRowsRef.current) {
          /* Keep the last good page visible and surface a retry banner. */
          setRefreshError(cause);
        } else {
          setError(cause);
          setStatus('error');
        }
      })
      .finally(() => {
        if (!active) return;
        setIsRefreshing(false);
        setIsLoadingMore(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, filters.state, filters.query, filters.label, page, limit, tick]);

  useEffect(() => () => clearLiveUsers(), []);

  const reload = useCallback(() => {
    setStatus((current) => (current === 'error' ? 'loading' : current));
    setTick((value) => value + 1);
  }, []);
  return {
    rows,
    labels,
    counts,
    status,
    error,
    refreshError,
    isRefreshing,
    isLoadingMore,
    reachedEnd,
    reload,
  };
}

export function LiveIssuesView({
  owner,
  repo,
  onOpenIssue,
  onIssueCreated,
  pageSize = DEFAULT_PAGE_SIZE,
}: LiveIssuesViewProps) {
  const session = useLiveSession();
  const [stateFilter, setStateFilter] = useState<IssueStateTab>('open');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [labelFilter, setLabelFilter] = useState('all');
  const [sort, setSort] = useState<IssueListSort>('newest');
  const [page, setPage] = useState(1);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLAnchorElement | null>>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(queryInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const { rows, labels, counts, status, error, refreshError, isRefreshing, isLoadingMore, reachedEnd, reload } =
    useIssueList(
      owner,
      repo,
      { state: stateFilter, query, label: labelFilter === 'all' ? '' : labelFilter },
      page,
      pageSize,
    );

  const sortedRows = useMemo(() => sortIssueRows(rows, sort), [rows, sort]);
  const labelOptions = useMemo<LabelOption[]>(() => {
    if (labelFilter === 'all' || labels.some((label) => label.name === labelFilter)) {
      return labels;
    }
    return [{ name: labelFilter, color: '#8b949e' }, ...labels];
  }, [labels, labelFilter]);
  const hasFilters = Boolean(query) || labelFilter !== 'all';
  const totalForTab = counts[stateFilter];
  const showLoadMore =
    !hasFilters && !reachedEnd && sortedRows.length < totalForTab && status === 'ready';

  useEffect(() => {
    setSelectedIndex(0);
  }, [owner, repo, stateFilter, query, labelFilter, sort]);

  useEffect(() => {
    setSelectedIndex((index) => Math.min(index, Math.max(0, sortedRows.length - 1)));
  }, [sortedRows.length]);

  useEffect(() => {
    if (sortedRows.length === 0) return;
    rowRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, sortedRows.length]);

  const openIssue = useCallback(
    (number: number) => {
      if (onOpenIssue) {
        onOpenIssue(number);
        return;
      }
      window.location.assign(issueHref(owner, repo, number));
    },
    [onOpenIssue, owner, repo],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (sortedRows.length === 0) return;
      if (event.key === 'j') {
        event.preventDefault();
        setSelectedIndex((index) => Math.min(sortedRows.length - 1, index + 1));
      } else if (event.key === 'k') {
        event.preventDefault();
        setSelectedIndex((index) => Math.max(0, index - 1));
      } else if (event.key === 'Enter') {
        const issue = sortedRows[selectedIndex];
        if (!issue) return;
        event.preventDefault();
        openIssue(issue.number);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [openIssue, selectedIndex, sortedRows]);

  function clearFilters() {
    setQueryInput('');
    setQuery('');
    setLabelFilter('all');
    setPage(1);
  }

  function changeTab(next: IssueStateTab) {
    setStateFilter(next);
    setPage(1);
  }

  function changeLabel(next: string) {
    setLabelFilter(next);
    setPage(1);
  }

  function refresh() {
    setPage(1);
    reload();
  }

  function loadMore() {
    setPage((current) => current + 1);
  }

  /**
   * The create flow is server-authoritative: after the POST succeeds we reset
   * to the unfiltered Open tab, reload page 1 and let the BFF provide the row.
   * Nothing is inserted optimistically or fabricated client-side.
   */
  function handleIssueCreated(issue: IssueDetail) {
    setNewIssueOpen(false);
    if (stateFilter !== 'open') setStateFilter('open');
    if (queryInput) setQueryInput('');
    if (query) setQuery('');
    if (labelFilter !== 'all') setLabelFilter('all');
    setPage(1);
    reload();
    onIssueCreated?.(issue.number);
  }

  const isInitialLoading = status === 'loading' && rows.length === 0;
  const errorCard =
    status === 'error' && rows.length === 0 ? (
      <div className="panel live-state live-state--compact li-state-card">
        <span className="live-state__icon live-state__icon--danger">
          <WifiOff />
        </span>
        <h2 className="live-state__title">Can’t load issues</h2>
        <p className="live-state__body">{errorMessage(error)}</p>
        {error instanceof ApiError && (
          <p className="live-state__meta mono">
            {error.status > 0 ? `HTTP ${error.status} · ` : ''}
            {error.code}
          </p>
        )}
        <div className="live-state__actions">
          <Button variant="primary" onClick={refresh}>
            <RefreshCw />
            Try again
          </Button>
        </div>
      </div>
    ) : null;

  return (
    <div className="page-wrap issues-page route-enter">
      <header className="issues-head">
        <div>
          <h1 className="page-title">Issues</h1>
          <p className="page-subtitle">
            Bugs, tasks and decisions across{' '}
            <span className="mono">
              {owner}/{repo}
            </span>
            , straight from this ForgeLite instance.
          </p>
        </div>
        <div className="issues-head__actions">
          <button
            type="button"
            className="issues-shortcuts"
            onClick={() => searchRef.current?.focus()}
          >
            <Search />
            <span>Filter issues</span>
            <span className="issues-shortcuts__slash">/</span>
          </button>
          <Button size="sm" onClick={refresh} loading={isRefreshing && rows.length > 0}>
            <RefreshCw />
            Refresh
          </Button>
          <Button size="sm" variant="primary" onClick={() => setNewIssueOpen(true)}>
            <Plus />
            New issue
          </Button>
        </div>
      </header>

      {errorCard ?? (
        <>
          {refreshError !== null && (
            <div className="li-banner" role="alert">
              <AlertTriangle />
              <span className="grow">
                Couldn’t refresh the issue list. {errorMessage(refreshError)}
              </span>
              <button type="button" className="li-banner__action" onClick={refresh}>
                Retry
              </button>
            </div>
          )}

          <div className="issues-panel panel">
            <div className="issues-toolbar">
              <Tabs
                value={stateFilter}
                onChange={(value) => changeTab(value as IssueStateTab)}
                items={[
                  { id: 'open', label: 'Open', icon: CircleDot, count: counts.open },
                  { id: 'closed', label: 'Closed', icon: CheckCircle2, count: counts.closed },
                ]}
                ariaLabel="Filter issues by state"
                className="issues-state-tabs"
              />
              <div className="issues-toolbar__right">
                <div className="search-shell issues-search">
                  <Search />
                  <input
                    ref={searchRef}
                    className="input input--sm"
                    value={queryInput}
                    onChange={(event) => setQueryInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        setQueryInput('');
                      }
                    }}
                    placeholder="Search issues…"
                    aria-label="Search issues"
                  />
                </div>
                <div className="issues-filters">
                  {labelOptions.length > 0 && (
                    <label className="issues-filter">
                      <span>Label</span>
                      <select
                        value={labelFilter}
                        onChange={(event) => changeLabel(event.target.value)}
                        aria-label="Filter by label"
                      >
                        <option value="all">All labels</option>
                        {labelOptions.map((label) => (
                          <option key={label.name} value={label.name}>
                            {label.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown />
                    </label>
                  )}
                  <label className="issues-filter">
                    <span>Sort</span>
                    <select
                      value={sort}
                      onChange={(event) => setSort(event.target.value as IssueListSort)}
                      aria-label="Sort issues"
                    >
                      <option value="newest">Newest</option>
                      <option value="oldest">Oldest</option>
                      <option value="comments">Most commented</option>
                    </select>
                    <ChevronDown />
                  </label>
                </div>
              </div>
            </div>

            <div className="issues-summary">
              <span>
                <CircleDot />
                {isInitialLoading
                  ? 'Loading issues…'
                  : `${sortedRows.length} ${
                      hasFilters
                        ? 'matching'
                        : stateFilter === 'open'
                          ? 'open'
                          : 'closed'
                    } ${plural(sortedRows.length, 'issue')}`}
              </span>
              {isRefreshing && rows.length > 0 && (
                <span className="li-refreshing">
                  <RefreshCw />
                  Updating
                </span>
              )}
              {hasFilters && (
                <button type="button" onClick={clearFilters}>
                  <SlidersHorizontal />
                  Clear filters
                </button>
              )}
              <span className="spacer" />
              <span className="issues-summary__hint">
                <kbd className="kbd">J</kbd>
                <kbd className="kbd">K</kbd> navigate
                <span>·</span>
                <kbd className="kbd">↵</kbd> open
                <span>·</span>
                <kbd className="kbd">/</kbd> search
              </span>
            </div>

            {isInitialLoading ? (
              <div className="issue-rows li-rows-skeleton" aria-busy="true" aria-label="Loading issues">
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <div className="issue-row li-skeleton-row" key={index}>
                    <Skeleton width={24} height={24} />
                    <div className="issue-row__main">
                      <Skeleton width={`${62 - index * 5}%`} height={13} />
                      <Skeleton width={`${34 - index * 3}%`} height={10} />
                    </div>
                    <Skeleton width={44} height={12} />
                  </div>
                ))}
              </div>
            ) : sortedRows.length === 0 ? (
              <EmptyState
                icon={stateFilter === 'open' ? CircleDot : CheckCircle2}
                title={
                  hasFilters
                    ? 'No issues match these filters'
                    : stateFilter === 'open'
                      ? 'No open issues'
                      : 'No closed issues yet'
                }
                body={
                  hasFilters
                    ? 'Try a different search term or label. Clear the filters to see every issue in this state.'
                    : stateFilter === 'open'
                      ? 'Nothing is open in this repository right now. New issues created in Forgejo will appear here.'
                      : 'Issues appear here once they have been closed.'
                }
                actions={
                  hasFilters ? (
                    <Button size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  ) : (
                    <Button size="sm" onClick={refresh}>
                      <RefreshCw />
                      Reload
                    </Button>
                  )
                }
              />
            ) : (
              <div className="issue-rows" role="list">
                {sortedRows.map((issue, index) => (
                  <IssueRow
                    key={issue.id}
                    issue={issue}
                    selected={index === selectedIndex}
                    rowRef={(node) => {
                      rowRefs.current[index] = node;
                    }}
                    onSelect={() => setSelectedIndex(index)}
                    onOpen={() => openIssue(issue.number)}
                    href={issueHref(owner, repo, issue.number)}
                  />
                ))}
              </div>
            )}

            {showLoadMore && (
              <div className="li-load-more">
                <Button size="sm" loading={isLoadingMore} onClick={loadMore}>
                  Load more issues
                </Button>
                <span className="li-load-more__count">
                  {sortedRows.length} of {totalForTab} loaded
                </span>
              </div>
            )}
          </div>

          <div className="issues-footer-note">
            <CircleDot />
            <span>
              Live issues from Forgejo ·{' '}
              {session.user ? (
                <>
                  signed in as <span className="mono">@{session.user.login}</span>
                </>
              ) : (
                'read-only session'
              )}
            </span>
          </div>
        </>
      )}

      <LiveNewIssueModal
        open={newIssueOpen}
        owner={owner}
        repo={repo}
        onClose={() => setNewIssueOpen(false)}
        onCreated={handleIssueCreated}
      />
    </div>
  );
}

function IssueRow({
  issue,
  selected,
  href,
  rowRef,
  onSelect,
  onOpen,
}: {
  issue: IssueRowModel;
  selected: boolean;
  href: string;
  rowRef: (node: HTMLAnchorElement | null) => void;
  onSelect: () => void;
  onOpen: () => void;
}) {
  return (
    <a
      ref={rowRef}
      href={href}
      className={cn('issue-row', selected && 'issue-row--selected')}
      onMouseEnter={onSelect}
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
        onOpen();
      }}
    >
      <span
        className={cn(
          'issue-row__state',
          issue.state === 'open' ? 'issue-row__state--open' : 'issue-row__state--closed',
        )}
      >
        {issue.state === 'open' ? <CircleDot /> : <CheckCircle2 />}
      </span>
      <span className="issue-row__main">
        <span className="issue-row__title-line">
          <span className="issue-row__title">{issue.title}</span>
          {issue.labels.map((label) => (
            <LabelPill key={label.name} name={label.name} color={label.color} />
          ))}
        </span>
        <span className="issue-row__meta">
          <span>#{issue.number}</span>
          <span>opened by</span>
          <span className="issue-row__author">
            <Avatar login={issue.author.login} size="xs" />
            {issue.author.login}
          </span>
          <span>
            <RelativeTime value={issue.createdAt} />
          </span>
          {issue.milestone && (
            <>
              <span>·</span>
              <span className="issue-row__milestone">
                <Tag />
                {issue.milestone}
              </span>
            </>
          )}
        </span>
      </span>
      <span className="issue-row__side">
        {issue.commentsCount > 0 && (
          <span className="issue-row__comments">
            <MessageSquare />
            {issue.commentsCount}
          </span>
        )}
        {issue.assignees.length > 0 && (
          <AvatarStack logins={issue.assignees.map((user) => user.login)} max={2} size="xs" />
        )}
      </span>
    </a>
  );
}
