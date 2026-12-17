import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  GitPullRequest,
  MessageSquare,
  Search,
  SearchX,
  X,
} from 'lucide-react';
import type { PRState, PullRequest } from '../types';
import type { PullRequestsViewProps } from './contracts';
import { useApp } from '../app-context';
import { getRepoById } from '../data/repos';
import { user } from '../data/users';
import { prPath } from '../lib/router';
import { cn, isTypingTarget } from '../lib/utils';
import {
  Badge,
  Button,
  Dropdown,
  EmptyState,
  Kbd,
  LabelPill,
  RelativeTime,
  Skeleton,
  Tabs,
} from '../components/ui';
import {
  checksSummary,
  checksSummaryIcon,
  prStateMeta,
  reviewDecisionMeta,
} from '../components/pr/meta';
import { NewPullRequestModal } from '../components/pr/new-pr-modal';
import '../styles/pulls.css';

type SortKey = 'newest' | 'oldest' | 'commented';

const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'commented', label: 'Most commented' },
];

const shownLists = new Set<string>();

function useListSkeleton(repoId: string) {
  const [loading, setLoading] = useState(() => !shownLists.has(repoId));
  useEffect(() => {
    if (!loading) return;
    shownLists.add(repoId);
    const timer = window.setTimeout(() => setLoading(false), 380);
    return () => window.clearTimeout(timer);
  }, [loading, repoId]);
  return loading;
}

function commentCount(pr: PullRequest): number {
  /* Live list payloads provide an aggregate count without a full timeline. */
  if (pr.commentCount !== undefined) return pr.commentCount;
  return pr.comments.filter(
    (item) => item.type === 'comment' || item.type === 'review',
  ).length;
}

function readState(value: string | null): PRState {
  if (value === 'closed') return 'closed';
  if (value === 'merged') return 'merged';
  return 'open';
}

/* ------------------------------------------------------------------ */

export function PullRequestsView({ repoId, onNewPullRequest }: PullRequestsViewProps) {
  const { pulls, route, navigate, getRepo, capabilities } = useApp();
  const repo = getRepo ? getRepo(repoId) : getRepoById(repoId);
  const canCreatePullRequest = capabilities?.createPullRequest !== false;
  /* In the live app the prototype modal is disabled, but the live shell passes
   * `onNewPullRequest` so the button still leads to the compare screen. */
  const showNewPullRequest = Boolean(onNewPullRequest) || canCreatePullRequest;
  const skeleton = useListSkeleton(repoId);

  const [search, setSearch] = useState('');
  const [author, setAuthor] = useState<string | null>(null);
  const [labelName, setLabelName] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>('newest');
  const [selected, setSelected] = useState<number | null>(null);
  const [newPrOpen, setNewPrOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);

  const state = readState(route.query.get('state'));

  const repoPulls = useMemo(
    () => pulls.filter((pull) => pull.repoId === repoId),
    [pulls, repoId],
  );

  const counts = useMemo(
    () => ({
      open: repoPulls.filter((pull) => pull.state === 'open').length,
      closed: repoPulls.filter((pull) => pull.state === 'closed').length,
      merged: repoPulls.filter((pull) => pull.state === 'merged').length,
    }),
    [repoPulls],
  );

  const authors = useMemo(() => {
    const set = new Set(repoPulls.map((pull) => pull.author));
    return Array.from(set).sort((left, right) => user(left).name.localeCompare(user(right).name));
  }, [repoPulls]);

  const labelOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const pull of repoPulls) {
      for (const entry of pull.labels) map.set(entry.name, entry.color);
    }
    return Array.from(map.entries())
      .map(([name, color]) => ({ name, color }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [repoPulls]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = repoPulls.filter((pull) => {
      if (pull.state !== state) return false;
      if (author && pull.author !== author) return false;
      if (labelName && !pull.labels.some((entry) => entry.name === labelName)) return false;
      if (!needle) return true;
      const haystack = [
        pull.title,
        `#${pull.number}`,
        String(pull.number),
        pull.author,
        user(pull.author).name,
        pull.headRef,
        ...pull.labels.map((entry) => entry.name),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });

    return list.sort((left, right) => {
      if (sort === 'commented') {
        const delta = commentCount(right) - commentCount(left);
        if (delta !== 0) return delta;
      }
      const leftTime = new Date(left.createdAt).getTime();
      const rightTime = new Date(right.createdAt).getTime();
      return sort === 'oldest' ? leftTime - rightTime : rightTime - leftTime;
    });
  }, [repoPulls, state, author, labelName, search, sort]);

  const activeFilters =
    (search.trim() ? 1 : 0) + (author ? 1 : 0) + (labelName ? 1 : 0);

  useEffect(() => {
    setSelected(null);
  }, [state, author, labelName, search, sort]);

  useEffect(() => {
    setSelected((current) => {
      if (current === null) return null;
      if (filtered.length === 0) return null;
      return Math.min(current, filtered.length - 1);
    });
  }, [filtered.length]);

  useEffect(() => {
    if (selected === null) return;
    const row = rowsRef.current?.querySelector<HTMLElement>(
      `[data-row-index="${selected}"]`,
    );
    row?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) {
        if (event.key === 'Escape' && event.target === searchRef.current) {
          setSearch('');
          searchRef.current?.blur();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        setSelected((current) =>
          filtered.length === 0
            ? null
            : current === null
              ? 0
              : Math.min(filtered.length - 1, current + 1),
        );
        return;
      }
      if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        setSelected((current) =>
          filtered.length === 0 ? null : current === null ? 0 : Math.max(0, current - 1),
        );
        return;
      }
      if (event.key === 'Enter' && selected !== null) {
        const target = filtered[selected];
        if (target && repo) {
          event.preventDefault();
          navigate(prPath(repo.owner, repo.name, target.number));
        }
        return;
      }
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === 'Escape') {
        if (activeFilters > 0) {
          setSearch('');
          setAuthor(null);
          setLabelName(null);
        } else {
          setSelected(null);
        }
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [filtered, selected, navigate, repo, activeFilters]);

  if (!repo) {
    return (
      <div className="page-wrap pr-list">
        <EmptyState
          icon={GitPullRequest}
          title="Repository not found"
          body={`No repository with id ${repoId} is available in this workspace.`}
          actions={<Button onClick={() => navigate('/repos/nimbus-labs/nimbus/pulls')}>Back</Button>}
        />
      </div>
    );
  }

  const repoOwner = repo.owner;
  const repoName = repo.name;

  function changeState(next: PRState) {
    navigate(
      `/repos/${repoOwner}/${repoName}/pulls${next === 'open' ? '' : `?state=${next}`}`,
      { replace: true },
    );
  }

  function clearFilters() {
    setSearch('');
    setAuthor(null);
    setLabelName(null);
  }

  function openNewPullRequest() {
    if (onNewPullRequest) {
      onNewPullRequest();
      return;
    }
    setNewPrOpen(true);
  }

  const stateLabel = state === 'open' ? 'open' : state;

  return (
    <div className="page-wrap pr-list route-enter">
      <header className="pr-list__head">
        <div>
          <h1 className="page-title">Pull requests</h1>
          <p className="page-subtitle">
            Review, discuss, and ship changes to{' '}
            <span className="mono">
              {repo.owner}/{repo.name}
            </span>
            .
          </p>
        </div>
        {showNewPullRequest && (
          <Button variant="primary" onClick={openNewPullRequest}>
            <GitPullRequest />
            New pull request
          </Button>
        )}
      </header>

      <div className="pr-list__panel">
        <div className="pr-list__tabs-row">
          <Tabs
            value={state}
            onChange={(next) => changeState(next as PRState)}
            ariaLabel="Pull request state"
            items={[
              { id: 'open', label: 'Open', count: counts.open },
              { id: 'closed', label: 'Closed', count: counts.closed },
              { id: 'merged', label: 'Merged', count: counts.merged },
            ]}
          />
        </div>

        <div className="pr-list__filters">
          <div className="search-shell pr-list__search">
            <Search />
            <input
              ref={searchRef}
              className="input"
              type="search"
              placeholder="Search pull requests"
              aria-label="Search pull requests"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search ? (
              <button
                type="button"
                className="pr-list__search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearch('');
                  searchRef.current?.focus();
                }}
              >
                <X />
              </button>
            ) : (
              <span className="pr-list__search-kbd">
                <Kbd>/</Kbd>
              </span>
            )}
          </div>

          <Dropdown
            align="start"
            width={230}
            trigger={({ toggle }) => (
              <button
                type="button"
                className={cn('pr-filter-btn', author && 'pr-filter-btn--active')}
                onClick={toggle}
              >
                {author ? `Author: ${author}` : 'Author'}
                <ChevronDown />
              </button>
            )}
          >
            <div className="menu-label">Filter by author</div>
            <button
              type="button"
              className="menu-item"
              onClick={() => setAuthor(null)}
            >
              <span className="grow">All authors</span>
              {!author && <Check className="menu-check" />}
            </button>
            {authors.map((login) => (
              <button
                type="button"
                className="menu-item"
                key={login}
                onClick={() => setAuthor(login)}
              >
                <span className="grow truncate">{user(login).name}</span>
                <span className="menu-item__meta">@{login}</span>
                {author === login && <Check className="menu-check" />}
              </button>
            ))}
          </Dropdown>

          <Dropdown
            align="start"
            width={248}
            trigger={({ toggle }) => (
              <button
                type="button"
                className={cn('pr-filter-btn', labelName && 'pr-filter-btn--active')}
                onClick={toggle}
              >
                {labelName ? `Label: ${labelName}` : 'Label'}
                <ChevronDown />
              </button>
            )}
          >
            <div className="menu-label">Filter by label</div>
            <button type="button" className="menu-item" onClick={() => setLabelName(null)}>
              <span className="grow">All labels</span>
              {!labelName && <Check className="menu-check" />}
            </button>
            {labelOptions.map((option) => (
              <button
                type="button"
                className="menu-item"
                key={option.name}
                onClick={() => setLabelName(option.name)}
              >
                <LabelPill name={option.name} color={option.color} dot />
                {labelName === option.name && <Check className="menu-check" />}
              </button>
            ))}
            {labelOptions.length === 0 && (
              <div className="pr-menu-empty">No labels on this repository yet.</div>
            )}
          </Dropdown>

          <Dropdown
            align="start"
            width={196}
            trigger={({ toggle }) => (
              <button type="button" className="pr-filter-btn" onClick={toggle}>
                Sort: {SORTS.find((entry) => entry.value === sort)?.label}
                <ChevronDown />
              </button>
            )}
          >
            <div className="menu-label">Sort pull requests</div>
            {SORTS.map((option) => (
              <button
                type="button"
                className="menu-item"
                key={option.value}
                onClick={() => setSort(option.value)}
              >
                <span className="grow">{option.label}</span>
                {sort === option.value && <Check className="menu-check" />}
              </button>
            ))}
          </Dropdown>

          {activeFilters > 0 && (
            <button type="button" className="pr-filter-clear" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>

        {activeFilters > 0 && (
          <div className="pr-list__chips">
            {search.trim() && (
              <button
                type="button"
                className="pr-chip"
                onClick={() => setSearch('')}
              >
                Search: “{search.trim()}” <X />
              </button>
            )}
            {author && (
              <button type="button" className="pr-chip" onClick={() => setAuthor(null)}>
                Author: {user(author).name} <X />
              </button>
            )}
            {labelName && (
              <button type="button" className="pr-chip" onClick={() => setLabelName(null)}>
                Label: {labelName} <X />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="pr-list__summary">
        <span>
          {filtered.length} {stateLabel} {filtered.length === 1 ? 'pull request' : 'pull requests'}
        </span>
        {filtered.length > 0 && (
          <span className="pr-list__kbd-hint">
            <Kbd>j</Kbd>
            <Kbd>k</Kbd>
            to navigate · <Kbd>Enter</Kbd> to open · <Kbd>/</Kbd> to search
          </span>
        )}
      </div>

      {skeleton ? (
        <div className="pr-list__rows">
          {Array.from({ length: 6 }, (_, index) => (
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
      ) : repoPulls.length === 0 ? (
        <div className="pr-list__empty">
          <EmptyState
            icon={GitPullRequest}
            title="No pull requests yet"
            body={
              onNewPullRequest
                ? `Pull requests are where changes to ${repo.name} are reviewed before they land in ${repo.defaultBranch}. Compare branches to open one.`
                : `Pull requests are where changes to ${repo.name} are reviewed before they land in ${repo.defaultBranch}. Open one from a branch to get started.`
            }
            actions={
              showNewPullRequest ? (
                <Button variant="primary" onClick={openNewPullRequest}>
                  <GitPullRequest /> New pull request
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="pr-list__empty">
          <EmptyState
            icon={SearchX}
            title={`No ${stateLabel} pull requests match`}
            body="Nothing in this repository matches the current search and filters. Try a different wording or clear the filters."
            actions={
              <>
                <Button onClick={clearFilters}>Clear filters</Button>
                {state !== 'open' && (
                  <Button variant="ghost" onClick={() => changeState('open')}>
                    View open pull requests
                  </Button>
                )}
              </>
            }
          />
        </div>
      ) : (
        <div className="pr-list__rows" ref={rowsRef}>
          {filtered.map((pull, index) => {
            const stateMeta = prStateMeta(pull.state, pull.draft);
            const StateIcon = stateMeta.icon;
            const summary = checksSummary(pull.checks);
            const ChecksIcon = checksSummaryIcon(summary.tone);
            const decision = reviewDecisionMeta(pull.reviewDecision);
            const DecisionIcon = decision.icon;
            const comments = commentCount(pull);
            return (
              <a
                key={pull.id}
                href={prPath(repo.owner, repo.name, pull.number)}
                data-internal
                data-row-index={index}
                className={cn(
                  'pr-row',
                  `pr-row--${pull.state}`,
                  selected === index && 'pr-row--selected',
                )}
              >
                <span className={cn('pr-row__state', stateMeta.tone)}>
                  <StateIcon />
                </span>
                <div className="pr-row__main">
                  <div className="pr-row__title-line">
                    <span className="pr-row__title">{pull.title}</span>
                    {pull.draft && <Badge variant="muted">Draft</Badge>}
                  </div>
                  <div className="pr-row__meta">
                    <span className="mono">#{pull.number}</span>
                    <span>opened</span>
                    <RelativeTime value={pull.createdAt} />
                    <span>by</span>
                    <span className="pr-row__author">{user(pull.author).name}</span>
                    {pull.labels.length > 0 && (
                      <span className="pr-row__labels">
                        {pull.labels.map((entry) => (
                          <LabelPill
                            key={entry.name}
                            name={entry.name}
                            color={entry.color}
                            dot
                          />
                        ))}
                      </span>
                    )}
                  </div>
                </div>
                <div className="pr-row__side">
                  <div className="pr-row__chips">
                    {pull.reviewers.length > 0 && (
                      <span className={cn('pr-row__chip', decision.tone)}>
                        <DecisionIcon />
                        {decision.label}
                      </span>
                    )}
                    {pull.checks.length > 0 && (
                      <span
                        className={cn(
                          'pr-row__chip',
                          summary.tone === 'failure'
                            ? 'text-danger'
                            : summary.tone === 'pending'
                              ? 'text-info'
                              : 'text-success',
                        )}
                      >
                        <ChecksIcon className={summary.tone === 'pending' ? 'spin' : undefined} />
                        {summary.failed > 0
                          ? `${summary.failed} failing`
                          : summary.pending > 0
                            ? `${summary.pending} running`
                            : `${summary.passed}/${summary.passed + summary.failed + summary.pending}`}
                      </span>
                    )}
                  </div>
                  <div className="pr-row__activity">
                    <span className="pr-row__comments" title={`${comments} comments`}>
                      <MessageSquare /> {comments}
                    </span>
                    <RelativeTime value={pull.updatedAt} className="pr-row__age" />
                  </div>
                </div>
              </a>
            );
          })}
        </div>
      )}

      {!onNewPullRequest && canCreatePullRequest && (
        <NewPullRequestModal
          open={newPrOpen}
          onClose={() => setNewPrOpen(false)}
          repo={repo}
        />
      )}
    </div>
  );
}
