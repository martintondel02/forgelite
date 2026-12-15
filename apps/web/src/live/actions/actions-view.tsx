import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock3,
  GitBranch,
  RefreshCw,
  Search,
  Workflow,
} from 'lucide-react';
import type { WorkflowRunListResponse, WorkflowRunSummary } from '@forgelite/shared';
import { Badge, Button, EmptyState, RelativeTime, Skeleton } from '../../components/ui';
import { PageHeader } from '../../components/ops/primitives';
import { plural } from '../../lib/utils';
import { ApiError } from '../api';
import { fetchRunList } from './api';
import { ActorAvatar, EventIcon, StatusIcon } from './icons';
import { RunDetail } from './run-detail';
import { GuidanceCard, RouteErrorCard } from './states';
import {
  actionsHref,
  describeEvent,
  describeRunStatus,
  emptyRunListGuide,
  formatRunDuration,
  pageCount,
  runDisplayTitle,
  runHref,
} from './format';
import '../../styles/ops.css';
import './actions.css';

/**
 * Live Actions read surface.
 *
 * Two screens share the `{ owner, repo, runId? }` contract:
 * - no `runId`: workflow-run list with pagination, refresh and honest empty /
 *   error states;
 * - `runId`: run detail with jobs, steps, lazy logs and 2.5s polling while the
 *   run is active.
 *
 * Navigation is injectable (`runUrl`, `onBackToRuns`) so the Lead can plug this
 * into the live router; without callbacks the component performs the canonical
 * full-page navigation and builds hrefs for middle-click/open-in-new-tab.
 */

export interface LiveActionsViewProps {
  owner: string;
  repo: string;
  /** When present, renders the run detail instead of the list. */
  runId?: string;
  /**
   * Run-row navigation. The callback may return a URL string (the component
   * opens it), or navigate itself and return nothing. Defaults to a full-page
   * navigation to `/repos/:owner/:repo/actions/runs/:runId`.
   */
  runUrl?: (run: WorkflowRunSummary) => string | void;
  /** Detail-view "All workflow runs" navigation; defaults to the list URL. */
  onBackToRuns?: () => void;
  /** Page size for the run list; the BFF accepts 1–50 and defaults to 20. */
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 20;

export function LiveActionsView({
  owner,
  repo,
  runId,
  runUrl,
  onBackToRuns,
  pageSize = DEFAULT_PAGE_SIZE,
}: LiveActionsViewProps) {
  if (runId !== undefined && runId.length > 0) {
    const backToRuns = onBackToRuns ?? (() => window.location.assign(actionsHref(owner, repo)));
    return <RunDetail owner={owner} repo={repo} runId={runId} onBack={backToRuns} />;
  }
  return <RunList owner={owner} repo={repo} runUrl={runUrl} pageSize={pageSize} />;
}

/* ------------------------------------------------------------------ */
/* Run list                                                            */
/* ------------------------------------------------------------------ */

type ListState =
  | { status: 'loading' }
  | { status: 'ready'; data: WorkflowRunListResponse }
  | { status: 'error'; error: unknown };

function useRunList(owner: string, repo: string, page: number, pageSize: number) {
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [requestId, setRequestId] = useState(0);
  const previousPage = useRef(page);

  useEffect(() => {
    const pageChanged = previousPage.current !== page;
    previousPage.current = page;

    const controller = new AbortController();
    let active = true;

    if (pageChanged) setState({ status: 'loading' });
    else if (requestId > 0) setIsRefreshing(true);
    else setState((current) => (current.status === 'loading' ? current : { status: 'loading' }));

    fetchRunList(owner, repo, { limit: pageSize, page, signal: controller.signal })
      .then((data) => {
        if (!active) return;
        setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState((current) =>
          current.status === 'ready' && !(error instanceof ApiError && error.isUnauthorized)
            ? current
            : { status: 'error', error },
        );
      })
      .finally(() => {
        if (active) setIsRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, page, pageSize, requestId]);

  const reload = useCallback(() => setRequestId((value) => value + 1), []);
  return { state, isRefreshing, reload };
}

function RunListSkeleton() {
  return (
    <div className="ops-skeleton" aria-busy="true" aria-label="Loading workflow runs">
      <div className="ops-skeleton__toolbar card">
        <Skeleton width={180} height={12} />
        <Skeleton width={92} height={28} />
      </div>
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div className="ops-skeleton__run" key={index}>
          <Skeleton width={18} height={18} circle />
          <div className="grow stack gap-6">
            <Skeleton width={`${64 - index * 5}%`} height={12} />
            <Skeleton width={`${40 - index * 3}%`} height={9} />
          </div>
          <Skeleton width={78} height={20} />
          <Skeleton width={104} height={10} />
        </div>
      ))}
    </div>
  );
}

function RunRow({
  run,
  href,
  onOpen,
}: {
  run: WorkflowRunSummary;
  href: string;
  onOpen: () => void;
}) {
  const status = describeRunStatus(run.status, run.conclusion);
  const event = describeEvent(run.event);
  return (
    <a
      className="ops-run"
      href={href}
      onClick={(clickEvent) => {
        if (clickEvent.defaultPrevented) return;
        if (
          clickEvent.button !== 0 ||
          clickEvent.metaKey ||
          clickEvent.ctrlKey ||
          clickEvent.shiftKey ||
          clickEvent.altKey
        ) {
          return; /* Let the browser open the canonical href in a new tab. */
        }
        clickEvent.preventDefault();
        onOpen();
      }}
    >
      <span className="ops-run__status">
        <StatusIcon view={status} size={17} />
      </span>
      <span className="ops-run__main">
        <span className="ops-run__title">{runDisplayTitle(run)}</span>
        <span className="ops-run__meta">
          <span className="ops-run__workflow">
            <Workflow />
            {run.workflow}
            <span className="ops-run__number">#{run.number}</span>
          </span>
          <span className="ops-run__meta-item">
            <GitBranch /> {run.branch}
          </span>
          <span className="ops-run__meta-item mono" title={run.sha}>
            {run.shortSha}
          </span>
          <span className="ops-run__meta-item">
            <EventIcon name={event.icon} /> {event.label}
          </span>
          {run.attempt > 1 && (
            <span className="ops-run__attempt">attempt {run.attempt}</span>
          )}
        </span>
      </span>
      <span className="ops-run__side">
        {run.actor && (
          <span className="ops-run__actor">
            <ActorAvatar actor={run.actor} />
            <span className="truncate">{run.actor.login}</span>
          </span>
        )}
        <Badge variant={status.tone}>{status.label}</Badge>
        <span className="ops-run__duration">
          <Clock3 /> {formatRunDuration(run)}
        </span>
        <RelativeTime value={run.createdAt} className="ops-run__age" />
        <ChevronRight className="ops-run__chevron" aria-hidden="true" />
      </span>
    </a>
  );
}

function RunList({
  owner,
  repo,
  runUrl,
  pageSize,
}: {
  owner: string;
  repo: string;
  runUrl?: LiveActionsViewProps['runUrl'];
  pageSize: number;
}) {
  const [page, setPage] = useState(1);
  const { state, isRefreshing, reload } = useRunList(owner, repo, page, pageSize);

  /* Repository changed under the same mounted view: start at page 1. */
  useEffect(() => {
    setPage(1);
  }, [owner, repo]);

  const total = state.status === 'ready' ? state.data.total : 0;
  const pages = pageCount(total, pageSize);
  const items = state.status === 'ready' ? state.data.items : [];
  const generatedAt = state.status === 'ready' ? state.data.generatedAt : undefined;

  function openRun(run: WorkflowRunSummary) {
    if (runUrl) {
      const target = runUrl(run);
      if (typeof target === 'string' && target.length > 0) window.location.assign(target);
      return;
    }
    window.location.assign(runHref(owner, repo, run.id));
  }

  function goToPage(next: number) {
    setPage(Math.min(Math.max(1, next), Math.max(1, pages)));
  }

  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = rangeStart === 0 ? 0 : rangeStart + Math.max(0, items.length - 1);

  let content: ReactNode;
  if (state.status === 'loading') {
    content = <RunListSkeleton />;
  } else if (state.status === 'error') {
    content = (
      <RouteErrorCard
        title="Couldn’t load workflow runs"
        error={state.error}
        onRetry={reload}
        retrying={isRefreshing}
      />
    );
  } else if (total === 0) {
    content = (
      <GuidanceCard
        guidance={emptyRunListGuide()}
        icon={Workflow}
        actions={
          <Button onClick={reload} loading={isRefreshing}>
            <RefreshCw />
            Check again
          </Button>
        }
      />
    );
  } else if (items.length === 0) {
    content = (
      <div className="card la-guidance">
        <EmptyState
          icon={Search}
          title="No runs on this page"
          body="The run list changed while you were browsing. Go back to the first page to see the latest workflow runs."
          actions={<Button onClick={() => goToPage(1)}>Back to the first page</Button>}
        />
      </div>
    );
  } else {
    content = (
      <>
        <div className="card ops-run-list">
          {items.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              href={runHref(owner, repo, run.id)}
              onOpen={() => openRun(run)}
            />
          ))}
        </div>
        <div className="ops-result-bar la-result-bar">
          <span>
            Showing {rangeStart}–{rangeEnd} of {total.toLocaleString('en-GB')}{' '}
            {plural(total, 'run')}
          </span>
          <span className="ops-result-bar__hint">
            <Clock3 />
            {generatedAt ? (
              <>
                Snapshot <RelativeTime value={generatedAt} />
              </>
            ) : (
              'Live from Forgejo Actions'
            )}
          </span>
          <div className="la-pager">
            <Button
              size="sm"
              disabled={page <= 1 || isRefreshing}
              onClick={() => goToPage(page - 1)}
              aria-label="Previous page of workflow runs"
            >
              <ChevronLeft />
              Previous
            </Button>
            <span className="mono la-pager__label">
              Page {page} of {pages}
            </span>
            <Button
              size="sm"
              disabled={page >= pages || isRefreshing}
              onClick={() => goToPage(page + 1)}
              aria-label="Next page of workflow runs"
            >
              Next
              <ChevronRight />
            </Button>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="page-wrap ops-page la-page route-enter">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <Workflow /> Actions
          </span>
        }
        title="Workflow runs"
        description={
          <>
            Live workflow history for <span className="mono">{owner}/{repo}</span>, read from
            this instance’s Forgejo Actions API. No demo fixtures are loaded in live mode.
          </>
        }
        meta={
          <>
            <span className="live-mode-chip live-mode-chip--inline">
              <span className="status-dot status-dot--success status-dot--pulse" />
              Live
            </span>
            {generatedAt && (
              <span className="ops-muted">
                <Clock3 />
                Snapshot <RelativeTime value={generatedAt} />
              </span>
            )}
          </>
        }
        actions={
          <Button onClick={reload} loading={isRefreshing}>
            <RefreshCw />
            Refresh
          </Button>
        }
      />
      {content}
    </div>
  );
}
