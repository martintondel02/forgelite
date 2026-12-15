import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Clock3,
  GitBranch,
  ListChecks,
  RefreshCw,
  Search,
  SquareTerminal,
  Workflow,
} from 'lucide-react';
import type { WorkflowJob, WorkflowRunDetail, WorkflowStep } from '@forgelite/shared';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  RelativeTime,
  Skeleton,
  Spinner,
} from '../../components/ui';
import { cn, plural } from '../../lib/utils';
import { ApiError, errorMessage } from '../api';
import { fetchJobLog, fetchRunDetail } from './api';
import { ActorAvatar, EventIcon, StatusIcon } from './icons';
import { LogTerminal, type LogViewState } from './log-terminal';
import { GuidanceCard, RouteErrorCard } from './states';
import {
  actionsHref,
  defaultJobId,
  describeEvent,
  describeJobStatus,
  describeRunStatus,
  describeStepStatus,
  emptyJobListGuide,
  formatJobDuration,
  formatRunDuration,
  formatStepDuration,
  isActiveRunStatus,
  logFileName,
  runDisplayTitle,
} from './format';

/**
 * Live workflow-run detail: summary header, jobs with steps, and lazily
 * fetched job/step logs.
 *
 * Polling contract: while the run is queued/running and the tab is visible,
 * both the run detail and the selected log refresh every ~2.5s. Every request
 * is aborted on unmount or when the selection changes; polling stops as soon
 * as the run reaches a terminal state.
 */

export const RUN_POLL_INTERVAL_MS = 2_500;

/** Stable empty state for job cards that are not the selected one. */
const IDLE_LOG: LogViewState = { status: 'loading' };

type DetailState =
  | { status: 'loading' }
  | { status: 'ready'; data: WorkflowRunDetail }
  | { status: 'error'; error: unknown };

interface RunDetailQuery {
  state: DetailState;
  isRefreshing: boolean;
  refreshError: unknown;
  reload: () => void;
}

function useRunDetail(owner: string, repo: string, runId: string): RunDetailQuery {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [requestId, setRequestId] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (requestId > 0) setIsRefreshing(true);

    fetchRunDetail(owner, repo, runId, controller.signal)
      .then((data) => {
        if (!active) return;
        setState({ status: 'ready', data });
        setRefreshError(null);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setRefreshError(error);
        setState((current) =>
          /*
           * Keep the last good snapshot on background refresh failures. A 401
           * is not stale data: the session provider re-boots to sign-in, so the
           * view drops the snapshot like `useLiveQuery` does.
           */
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
  }, [owner, repo, runId, requestId]);

  const reload = useCallback(() => setRequestId((value) => value + 1), []);
  return { state, isRefreshing, refreshError, reload };
}

function emptyLogHint(job: WorkflowJob | null, step: WorkflowStep | null): string {
  if (step) return 'This step did not produce any output.';
  if (!job) return 'Select a job to read its log.';
  if (job.status === 'queued' || job.status === 'waiting') {
    return 'This job is queued. Logs appear here once a runner picks it up.';
  }
  if (job.status === 'blocked') {
    return 'This job is blocked and has not produced any output.';
  }
  return 'No output was captured for this job.';
}

function RunDetailSkeleton() {
  return (
    <div className="ops-skeleton" aria-busy="true" aria-label="Loading workflow run">
      <Skeleton width={132} height={10} />
      <div className="card ops-runhead ops-skeleton__head">
        <Skeleton width={22} height={22} circle />
        <div className="grow stack gap-8">
          <Skeleton width="46%" height={16} />
          <Skeleton width="72%" height={10} />
        </div>
        <Skeleton width={116} height={30} />
      </div>
      <div className="card ops-skeleton__job">
        <Skeleton width={220} height={14} />
        <Skeleton width="100%" height={40} />
      </div>
      {[0, 1, 2].map((index) => (
        <div className="card ops-skeleton__job" key={index}>
          <Skeleton width={200} height={13} />
          <Skeleton width="88%" height={30} />
        </div>
      ))}
    </div>
  );
}

function RunMissingState({ runId, owner, repo, onBack }: { runId: string; owner: string; repo: string; onBack: () => void }) {
  return (
    <div className="card live-state live-state--compact la-state-card">
      <EmptyState
        icon={Search}
        title="Workflow run not found"
        body={
          <span>
            Run <span className="mono">{runId}</span> is not attached to{' '}
            <span className="mono">
              {owner}/{repo}
            </span>
            . It may have expired from the server&rsquo;s retention window, or the link is out
            of date.
          </span>
        }
        actions={
          <Button variant="primary" onClick={onBack}>
            <ArrowLeft />
            All workflow runs
          </Button>
        }
      />
    </div>
  );
}

interface JobCardProps {
  job: WorkflowJob;
  open: boolean;
  selectedStep: number | null;
  log: LogViewState;
  logRefreshing: boolean;
  runNumber: number;
  runActive: boolean;
  repo: string;
  onSelectJob: () => void;
  onSelectStep: (stepNumber: number) => void;
  onRetryLog: () => void;
}

function JobCard({
  job,
  open,
  selectedStep,
  log,
  logRefreshing,
  runNumber,
  runActive,
  repo,
  onSelectJob,
  onSelectStep,
  onRetryLog,
}: JobCardProps) {
  const status = describeJobStatus(job);
  const completedSteps = job.steps.filter((step) => step.status === 'completed').length;
  const activeStep = selectedStep === null ? null : job.steps.find((step) => step.number === selectedStep) ?? null;
  const logLive = isActiveRunStatus(job.status);
  const title = activeStep ? `step ${activeStep.number} · ${activeStep.name}` : job.name;
  const downloadName = logFileName({
    repo,
    runNumber,
    jobName: job.name,
    step: activeStep ? activeStep.number : null,
  });

  return (
    <section
      className={cn('card', 'ops-job', open && 'is-open', job.conclusion === 'failure' && 'is-failed')}
      aria-label={`Job ${job.name}`}
    >
      <button
        type="button"
        className="ops-job__head"
        onClick={onSelectJob}
        aria-expanded={open}
        aria-controls={`la-job-${job.id}`}
      >
        <span className="ops-job__chevron" aria-hidden="true">
          {open ? <ChevronDown /> : <ChevronRight />}
        </span>
        <span className="ops-job__status">
          <StatusIcon view={status} size={15} />
        </span>
        <span className="ops-job__name">{job.name}</span>
        <Badge variant={status.tone}>{status.label}</Badge>
        {job.needs.length > 0 && (
          <span className="ops-job__needs" title={job.needs.join(', ')}>
            needs {job.needs.length === 1 ? job.needs[0] : `${job.needs.length} jobs`}
          </span>
        )}
        <span className="ops-job__spacer" />
        <span className="ops-job__runner mono" title={job.runner ?? undefined}>
          {job.runner ?? 'runner pending'}
        </span>
        <span className="ops-job__steps-count">
          {job.steps.length > 0 ? `${completedSteps}/${job.steps.length} steps` : 'no steps'}
        </span>
        <span className="ops-job__duration">
          <Clock3 />
          {formatJobDuration(job)}
        </span>
      </button>

      {open && (
        <div className="ops-job__body" id={`la-job-${job.id}`}>
          <div className="ops-job__toolbar">
            <div className="ops-job__preamble">
              {job.attempt > 1 && <span className="mono">attempt {job.attempt}</span>}
              {job.needs.length > 0 && <span className="mono">needs: {job.needs.join(', ')}</span>}
              {job.runner && <span className="mono">runner: {job.runner}</span>}
            </div>
            {activeStep !== null && (
              <Button size="sm" variant="ghost" onClick={() => onSelectStep(activeStep.number)}>
                <ListChecks />
                Full job log
              </Button>
            )}
          </div>

          {job.steps.length > 0 && (
            <ol className="ops-steps">
              {job.steps.map((step, index) => {
                const stepStatus = describeStepStatus(step);
                const stepOpen = activeStep?.number === step.number;
                return (
                  <li className={cn('ops-step', stepOpen && 'is-open')} key={`${step.number}-${step.name}`}>
                    <div className="ops-step__row">
                      <span className="ops-step__index mono">{(index + 1).toString().padStart(2, '0')}</span>
                      <span className="ops-step__icon">
                        <StatusIcon view={stepStatus} size={14} />
                      </span>
                      <span className="ops-step__name">{step.name}</span>
                      <span className="ops-step__duration">{formatStepDuration(step)}</span>
                      <button
                        type="button"
                        className="ops-step__log-toggle"
                        aria-expanded={stepOpen}
                        aria-label={`${stepOpen ? 'Hide' : 'Show'} log for ${step.name}`}
                        onClick={() => onSelectStep(step.number)}
                      >
                        <SquareTerminal />
                        {stepOpen ? 'Hide log' : 'View log'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          <div className="la-job__log">
            <LogTerminal
              title={title}
              log={log}
              live={logLive && runActive}
              refreshing={logRefreshing}
              downloadName={downloadName}
              emptyHint={emptyLogHint(job, activeStep)}
              onRetry={onRetryLog}
            />
          </div>
        </div>
      )}
    </section>
  );
}

export interface RunDetailProps {
  owner: string;
  repo: string;
  /** Run id from the route; passed to the BFF as a URL segment. */
  runId: string;
  /** Back navigation to the run list (Lead wires SPA routing). */
  onBack: () => void;
}

export function RunDetail({ owner, repo, runId, onBack }: RunDetailProps) {
  const { state, isRefreshing, refreshError, reload } = useRunDetail(owner, repo, runId);
  const run = state.status === 'ready' ? state.data : null;
  const runActive = run !== null && isActiveRunStatus(run.status);

  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const autoSelectedJob = useRef(false);

  const [logEntry, setLogEntry] = useState<{ key: string; state: LogViewState }>({
    key: '',
    state: { status: 'loading' },
  });
  const [logRefreshing, setLogRefreshing] = useState(false);
  const [logRequestId, setLogRequestId] = useState(0);

  /* New run: forget the previous job/step selection. */
  useEffect(() => {
    autoSelectedJob.current = false;
    setSelectedJobId(null);
    setSelectedStep(null);
    setLogEntry({ key: '', state: { status: 'loading' } });
  }, [runId]);

  /* First detail: open the first failed job, else the first job. */
  useEffect(() => {
    if (state.status !== 'ready' || autoSelectedJob.current) return;
    const nextJobId = defaultJobId(state.data.jobs);
    if (nextJobId === null) return;
    autoSelectedJob.current = true;
    setSelectedJobId(nextJobId);
  }, [state]);

  /* Poll the run detail while it is active and the tab is visible. */
  useEffect(() => {
    if (!runActive) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, RUN_POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [runActive, reload]);

  /* Lazily fetch the selected job/step log; refresh it with the run poll. */
  useEffect(() => {
    if (!run || selectedJobId === null) return;
    const job = run.jobs.find((entry) => entry.id === selectedJobId);
    if (!job) return;

    const attempt = job.attempt;
    const selectionKey = `${selectedJobId}:${selectedStep === null ? 'all' : selectedStep}:${attempt}`;

    const controller = new AbortController();
    let active = true;
    setLogRefreshing(true);
    setLogEntry((current) =>
      current.key === selectionKey && current.state.status === 'ready'
        ? current
        : { key: selectionKey, state: { status: 'loading' } },
    );

    fetchJobLog(owner, repo, runId, job.id, {
      /* The log endpoint selects the job attempt; 1 is the upstream default. */
      attempt: attempt > 1 ? attempt : undefined,
      step: selectedStep === null ? undefined : selectedStep,
      signal: controller.signal,
    })
      .then((data) => {
        if (!active) return;
        setLogEntry({ key: selectionKey, state: { status: 'ready', data } });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setLogEntry((current) =>
          current.key === selectionKey && current.state.status === 'ready'
            ? current
            : { key: selectionKey, state: { status: 'error', error } },
        );
      })
      .finally(() => {
        if (active) setLogRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, runId, selectedJobId, selectedStep, run, logRequestId]);

  function handleBack() {
    onBack();
  }

  function selectJob(job: WorkflowJob) {
    setSelectedStep(null);
    setSelectedJobId((current) => (current === job.id ? null : job.id));
  }

  function selectStep(stepNumber: number) {
    setSelectedStep((current) => (current === stepNumber ? null : stepNumber));
  }

  function retryLog() {
    setLogRequestId((value) => value + 1);
  }

  if (state.status === 'loading') {
    return (
      <div className="page-wrap ops-page la-page">
        <RunDetailSkeleton />
      </div>
    );
  }

  if (state.status === 'error') {
    const notFound = state.error instanceof ApiError && state.error.status === 404;
    return (
      <div className="page-wrap ops-page la-page route-enter">
        <a
          className="ops-back"
          href={actionsHref(owner, repo)}
          onClick={(event) => {
            event.preventDefault();
            handleBack();
          }}
        >
          <ArrowLeft /> All workflow runs
        </a>
        {notFound ? (
          <RunMissingState runId={runId} owner={owner} repo={repo} onBack={handleBack} />
        ) : (
          <RouteErrorCard
            title="Couldn’t load this workflow run"
            error={state.error}
            onRetry={reload}
            retrying={isRefreshing}
          />
        )}
      </div>
    );
  }

  const detail: WorkflowRunDetail = state.data;
  const status = describeRunStatus(detail.status, detail.conclusion);
  const event = describeEvent(detail.event);
  const jobs = detail.jobs;
  const selectedJob = jobs.find((job) => job.id === selectedJobId) ?? null;
  const logSelectionKey = selectedJob
    ? `${selectedJob.id}:${selectedStep === null ? 'all' : selectedStep}:${selectedJob.attempt}`
    : '';

  return (
    <div className="page-wrap ops-page la-page route-enter">
      <a
        className="ops-back"
        href={actionsHref(owner, repo)}
        onClick={(event) => {
          event.preventDefault();
          handleBack();
        }}
      >
        <ArrowLeft /> All workflow runs
      </a>

      <section className="card ops-runhead">
        <div className="ops-runhead__main">
          <div className="ops-runhead__status">
            <StatusIcon view={status} size={19} />
          </div>
          <div className="grow">
            <div className="ops-runhead__titles">
              <h1 className="ops-runhead__title">{runDisplayTitle(detail)}</h1>
              <Badge variant={status.tone}>{status.label}</Badge>
              {detail.attempt > 1 && <Badge variant="muted">attempt {detail.attempt}</Badge>}
              {runActive && (
                <span className="live-mode-chip live-mode-chip--inline">
                  <span className="status-dot status-dot--success status-dot--pulse" />
                  Live
                </span>
              )}
            </div>
            <div className="ops-runhead__meta">
              <span className="ops-runhead__workflow">
                <Workflow />
                {detail.workflow}
                <span className="text-tertiary">#{detail.number}</span>
              </span>
              <span className="ops-runhead__meta-item">
                <GitBranch /> {detail.branch}
              </span>
              <span className="ops-runhead__meta-item mono ops-runhead__sha" title={detail.sha}>
                {detail.shortSha}
                <CopyButton value={detail.sha} label="Copy full commit SHA" />
              </span>
              <span className="ops-runhead__meta-item">
                <EventIcon name={event.icon} /> {event.label}
              </span>
              {detail.actor && (
                <span className="ops-runhead__meta-item">
                  <ActorAvatar actor={detail.actor} />
                  <span className="truncate">{detail.actor.login}</span>
                  <span className="text-tertiary">triggered</span>
                </span>
              )}
              <RelativeTime value={detail.createdAt} prefix="created " />
              <span className="ops-runhead__meta-item">
                <Clock3 /> {formatRunDuration(detail)}
              </span>
            </div>
          </div>
        </div>
        <div className="ops-runhead__actions">
          <Button onClick={reload} loading={isRefreshing}>
            <RefreshCw />
            Refresh
          </Button>
        </div>
      </section>

      {refreshError != null && (
        <div className="live-banner live-banner--warning la-refresh-banner" role="status">
          <AlertTriangle />
          <span>
            Couldn’t refresh this run: {errorMessage(refreshError)}. Showing the last snapshot
            {runActive ? ' — live updates will resume automatically.' : '.'}
          </span>
          <button type="button" className="live-banner__action" onClick={reload}>
            Retry
          </button>
        </div>
      )}

      {runActive && (
        <div className="ops-sim-strip" role="status">
          <Spinner />
          <span>
            This run is still executing. Run detail and the selected job log refresh every{' '}
            {(RUN_POLL_INTERVAL_MS / 1000).toFixed(1)}s while this tab is visible.
          </span>
        </div>
      )}

      <div className="ops-jobs-head">
        <h2 className="ops-section-title">Jobs</h2>
        <div className="ops-jobs-head__right">
          <span className="ops-muted">
            {jobs.length} {plural(jobs.length, 'job')}
            {jobs.length > 0 && ' · select a job to read its log'}
          </span>
        </div>
      </div>

      {jobs.length === 0 ? (
        <GuidanceCard guidance={emptyJobListGuide()} icon={Workflow} />
      ) : (
        <div className="ops-jobs">
          {jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              open={job.id === selectedJobId}
              selectedStep={job.id === selectedJobId ? selectedStep : null}
              log={
                job.id === selectedJobId && logSelectionKey === logEntry.key
                  ? logEntry.state
                  : IDLE_LOG
              }
              logRefreshing={job.id === selectedJobId ? logRefreshing : false}
              runNumber={detail.number}
              runActive={runActive}
              repo={repo}
              onSelectJob={() => selectJob(job)}
              onSelectStep={selectStep}
              onRetryLog={retryLog}
            />
          ))}
        </div>
      )}

      {selectedJobId === null && jobs.length > 0 && (
        <p className="la-hint">Select any job above to fetch its log from the runner.</p>
      )}
    </div>
  );
}

