import type {
  WorkflowJob,
  WorkflowRunConclusion,
  WorkflowRunStatus,
  WorkflowRunSummary,
  WorkflowStep,
} from '@forgelite/shared';

/**
 * Pure presentation mappers for the live Actions screen.
 *
 * This module is deliberately free of React, DOM and `@forgelite/shared`
 * runtime values so Node's native test runner can import it without a build
 * step. Everything here maps BFF contract data to labels/styles; nothing
 * invents data the API did not return.
 */

export type StatusTone = 'success' | 'danger' | 'warning' | 'info' | 'muted';

export type StatusIconName =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'action-required'
  | 'in-progress'
  | 'queued'
  | 'waiting'
  | 'blocked'
  | 'neutral'
  | 'unknown';

export interface StatusView {
  label: string;
  tone: StatusTone;
  icon: StatusIconName;
  /** Render the icon with the shared spin animation. */
  busy: boolean;
  /** The lifecycle state can still change without a page reload. */
  active: boolean;
}

/** Statuses that represent work that may still produce new data. */
export function isActiveRunStatus(status: WorkflowRunStatus): boolean {
  return (
    status === 'queued' ||
    status === 'waiting' ||
    status === 'in_progress' ||
    status === 'running'
  );
}

/**
 * Maps the contract's split `status`/`conclusion` pair to one UI state.
 * Forgejo reports lifecycle states and terminal conclusions in a single
 * upstream field; the BFF splits them, so terminal conclusions only appear
 * together with `completed` (or as the lifecycle `cancelled`).
 */
export function describeRunStatus(
  status: WorkflowRunStatus,
  conclusion: WorkflowRunConclusion,
): StatusView {
  if (status === 'queued') {
    return { label: 'Queued', tone: 'muted', icon: 'queued', busy: false, active: true };
  }
  if (status === 'waiting') {
    return { label: 'Waiting', tone: 'muted', icon: 'waiting', busy: false, active: true };
  }
  if (status === 'in_progress') {
    return { label: 'In progress', tone: 'info', icon: 'in-progress', busy: true, active: true };
  }
  if (status === 'running') {
    return { label: 'Running', tone: 'info', icon: 'in-progress', busy: true, active: true };
  }
  if (status === 'cancelled') {
    return { label: 'Cancelled', tone: 'warning', icon: 'cancelled', busy: false, active: false };
  }
  if (status === 'blocked') {
    return { label: 'Blocked', tone: 'warning', icon: 'blocked', busy: false, active: false };
  }
  switch (conclusion) {
    case 'success':
      return { label: 'Success', tone: 'success', icon: 'success', busy: false, active: false };
    case 'failure':
      return { label: 'Failure', tone: 'danger', icon: 'failure', busy: false, active: false };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'warning', icon: 'cancelled', busy: false, active: false };
    case 'skipped':
      return { label: 'Skipped', tone: 'muted', icon: 'skipped', busy: false, active: false };
    case 'timed_out':
      return { label: 'Timed out', tone: 'danger', icon: 'failure', busy: false, active: false };
    case 'action_required':
      return {
        label: 'Action required',
        tone: 'warning',
        icon: 'action-required',
        busy: false,
        active: false,
      };
    default:
      break;
  }
  if (status === 'completed') {
    return { label: 'Completed', tone: 'muted', icon: 'neutral', busy: false, active: false };
  }
  return { label: 'Unknown', tone: 'muted', icon: 'unknown', busy: false, active: false };
}

export function describeJobStatus(
  job: Pick<WorkflowJob, 'status' | 'conclusion'>,
): StatusView {
  return describeRunStatus(job.status, job.conclusion);
}

export function describeStepStatus(
  step: Pick<WorkflowStep, 'status' | 'conclusion'>,
): StatusView {
  return describeRunStatus(step.status, step.conclusion);
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

export type EventIconName =
  | 'push'
  | 'pull-request'
  | 'schedule'
  | 'dispatch'
  | 'release'
  | 'activity';

export interface EventView {
  label: string;
  icon: EventIconName;
}

/** Maps the raw Forgejo event name to an icon; the label stays unmodified. */
export function describeEvent(event: string | null | undefined): EventView {
  const label = (event ?? '').trim() || 'unknown';
  switch (label) {
    case 'push':
      return { label, icon: 'push' };
    case 'pull_request':
    case 'pull_request_target':
      return { label, icon: 'pull-request' };
    case 'schedule':
      return { label, icon: 'schedule' };
    case 'workflow_dispatch':
    case 'manual':
      return { label, icon: 'dispatch' };
    case 'release':
      return { label, icon: 'release' };
    default:
      return { label, icon: 'activity' };
  }
}

/* ------------------------------------------------------------------ */
/* Durations                                                           */
/* ------------------------------------------------------------------ */

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

function parseTimestamp(value: string | undefined | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Compact duration formatting for run/job metadata:
 * `950ms`, `14s`, `2m 14s`, `1h 02m`. `null`/negative values render as an
 * em dash so a missing duration never looks like zero.
 */
export function formatDurationMs(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value < SECOND_MS) return `${Math.round(value)}ms`;
  const totalSeconds = Math.floor(value / SECOND_MS);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${String(totalSeconds % 60).padStart(2, '0')}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h ${String(totalMinutes % 60).padStart(2, '0')}m`;
}

/**
 * Duration for a run row/header. Active runs count up from their start (or
 * creation) time; completed runs use the reported duration and fall back to
 * `stoppedAt - startedAt` when the BFF could not compute it.
 */
export function runDurationMs(run: WorkflowRunSummary, now: number = Date.now()): number | null {
  const startedAt = parseTimestamp(run.startedAt) ?? parseTimestamp(run.createdAt);
  if (isActiveRunStatus(run.status) && startedAt !== null) {
    return Math.max(0, now - startedAt);
  }
  if (
    typeof run.durationMs === 'number' &&
    Number.isFinite(run.durationMs) &&
    run.durationMs >= 0
  ) {
    return run.durationMs;
  }
  const stoppedAt = parseTimestamp(run.stoppedAt);
  if (startedAt !== null && stoppedAt !== null && stoppedAt >= startedAt) {
    return stoppedAt - startedAt;
  }
  return null;
}

export function formatRunDuration(run: WorkflowRunSummary, now: number = Date.now()): string {
  if (run.status === 'queued' || run.status === 'waiting') {
    const startedAt = parseTimestamp(run.startedAt);
    return startedAt === null ? 'waiting' : formatDurationMs(Math.max(0, now - startedAt));
  }
  const duration = runDurationMs(run, now);
  return duration === null ? '—' : formatDurationMs(duration);
}

/** Duration of one job, derived from its timestamps (the contract has no ms field). */
export function jobDurationMs(job: WorkflowJob, now: number = Date.now()): number | null {
  const startedAt = parseTimestamp(job.startedAt);
  if (startedAt === null) return null;
  const stoppedAt = parseTimestamp(job.stoppedAt);
  if (stoppedAt !== null) return Math.max(0, stoppedAt - startedAt);
  if (isActiveRunStatus(job.status)) return Math.max(0, now - startedAt);
  return null;
}

export function formatJobDuration(job: WorkflowJob, now: number = Date.now()): string {
  if (
    (job.status === 'queued' || job.status === 'waiting') &&
    parseTimestamp(job.startedAt) === null
  ) {
    return 'waiting';
  }
  const duration = jobDurationMs(job, now);
  return duration === null ? '—' : formatDurationMs(duration);
}

/** Duration of one step, derived from its timestamps. */
export function formatStepDuration(step: WorkflowStep, now: number = Date.now()): string {
  const startedAt = parseTimestamp(step.startedAt);
  if (startedAt === null) return '—';
  const stoppedAt = parseTimestamp(step.stoppedAt);
  if (stoppedAt !== null) return formatDurationMs(Math.max(0, stoppedAt - startedAt));
  if (isActiveRunStatus(step.status)) return formatDurationMs(Math.max(0, now - startedAt));
  return '—';
}

/* ------------------------------------------------------------------ */
/* Selection + pagination                                              */
/* ------------------------------------------------------------------ */

/** Failure-ish conclusions worth opening first when a run detail loads. */
const FAILED_CONCLUSIONS: ReadonlySet<WorkflowRunConclusion> = new Set([
  'failure',
  'timed_out',
  'action_required',
]);

/** The job a run detail should open by default: the first failure, else job 1. */
export function defaultJobId(jobs: ReadonlyArray<WorkflowJob>): number | null {
  if (jobs.length === 0) return null;
  const failed = jobs.find((job) => FAILED_CONCLUSIONS.has(job.conclusion));
  return (failed ?? jobs[0]!).id;
}

/** Number of list pages for a total, never below 1. */
export function pageCount(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  if (!Number.isFinite(limit) || limit <= 0) return 1;
  return Math.max(1, Math.ceil(total / limit));
}

/* ------------------------------------------------------------------ */
/* Honest empty states                                                 */
/* ------------------------------------------------------------------ */

export interface GuidanceCheck {
  label: string;
  detail: string;
}

export interface Guidance {
  title: string;
  body: string;
  checks: ReadonlyArray<GuidanceCheck>;
}

/**
 * Shown when the run list is empty. An empty list can only prove "no runs
 * exist right now"; the checks explain the three usual reasons without
 * inventing instance state.
 */
export function emptyRunListGuide(): Guidance {
  return {
    title: 'No workflow runs yet',
    body:
      'Nothing has run on this repository. Runs appear here as soon as a push, pull request, schedule or manual dispatch triggers a workflow.',
    checks: [
      {
        label: 'Actions is enabled for this repository',
        detail:
          'Forgejo can disable Actions instance-wide or per repository. If it is off, workflow files are ignored.',
      },
      {
        label: 'The repository defines a workflow',
        detail:
          'A run is only created when a workflow file exists on the branch that received the event.',
      },
      {
        label: 'A runner is registered',
        detail:
          'Queued jobs stay queued until a self-hosted runner with matching labels is online.',
      },
    ],
  };
}

/**
 * Shown in the run detail when the API returned no jobs (typical for a run
 * that is still waiting for a free runner).
 */
export function emptyJobListGuide(): Guidance {
  return {
    title: 'No jobs have been reported yet',
    body:
      'The run exists, but no job has been scheduled. Jobs appear here once a self-hosted runner picks the workflow up.',
    checks: [
      {
        label: 'Waiting for a runner',
        detail:
          'A run stays in the queue until a runner with matching labels is online. Check the runner pool if this run should already be executing.',
      },
      {
        label: 'Jobs that were skipped',
        detail:
          'A workflow with only conditional jobs can complete without reporting any job output.',
      },
    ],
  };
}

/**
 * Non-null notice when the BFF had to truncate log output. The BFF caps the
 * response to a well-formed prefix, so it is the end of the job output that is
 * missing.
 */
export function logTruncationNotice(truncated: boolean): string | null {
  if (!truncated) return null;
  return 'The server truncated this log at its output limit. Only the beginning of the output is available; later lines were dropped.';
}

/* ------------------------------------------------------------------ */
/* Navigation + file names                                             */
/* ------------------------------------------------------------------ */

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

/** SPA path of the workflow-run list for a repository. */
export function actionsHref(owner: string, repo: string): string {
  return `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/actions`;
}

/** SPA path of one workflow run. */
export function runHref(owner: string, repo: string, runId: string | number): string {
  return `${actionsHref(owner, repo)}/runs/${encodeSegment(runId)}`;
}

/** Title fallback used only when the API returns an empty run title. */
export function runDisplayTitle(
  run: Pick<WorkflowRunSummary, 'title' | 'workflow' | 'number'>,
): string {
  const title = run.title?.trim();
  if (title) return title;
  const workflow = run.workflow?.trim() || 'Workflow';
  return `${workflow} #${run.number}`;
}

/** Makes a string safe as a download filename component. */
export function sanitizeFilePart(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return slug.length > 0 ? slug : 'log';
}

/** Plain-text log download name, e.g. `proj-run-1849-build-1-step-2.log`. */
export function logFileName(input: {
  repo: string;
  runNumber: number | string;
  jobName: string;
  step?: number | null;
}): string {
  const base = `${sanitizeFilePart(input.repo)}-run-${sanitizeFilePart(String(input.runNumber))}-${sanitizeFilePart(input.jobName)}`;
  const suffix = input.step === null || input.step === undefined ? '' : `-step-${input.step}`;
  return `${base}${suffix}.log`;
}
