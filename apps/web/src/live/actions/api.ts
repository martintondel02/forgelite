import type {
  WorkflowLogResponse,
  WorkflowRunDetail,
  WorkflowRunListResponse,
} from '@forgelite/shared';
import { apiRequest } from '../api.ts';

/**
 * Typed client for the ForgeLite Actions read endpoints.
 *
 * Everything here is read-only: the live slice renders workflow history and
 * runner logs, it never triggers, re-runs or cancels a workflow. Requests go
 * through `apiRequest`, so the same-origin session cookie, in-memory CSRF
 * token, timeout handling and `ApiError` normalisation are shared with the
 * rest of the live slice.
 *
 * URL building is exported separately from the network calls so the encoding
 * rules are unit-testable without a DOM or a server.
 */

export type RunId = number | string;
export type JobId = number | string;

/**
 * `status` filter values accepted by the Actions run-list endpoint. Forgejo
 * mixes lifecycle states and terminal conclusions in one enum, which is why
 * this list is not the same as `WorkflowRunStatus`.
 */
export const RUN_LIST_STATUS_FILTERS = [
  'unknown',
  'waiting',
  'running',
  'success',
  'failure',
  'cancelled',
  'skipped',
  'blocked',
] as const;

export type RunListStatusFilter = (typeof RUN_LIST_STATUS_FILTERS)[number];

export interface FetchRunListOptions {
  /** Page size; the BFF accepts 1–50 (defaults to 20). */
  limit?: number;
  /** 1-based page number (defaults to 1). */
  page?: number;
  /** Optional upstream status filter. */
  status?: RunListStatusFilter;
  signal?: AbortSignal;
}

export interface FetchJobLogOptions {
  /** 1-based run attempt; omit to let the BFF/Forgejo use the latest. */
  attempt?: number;
  /** 0-based step index; omit to fetch the whole job log. */
  step?: number;
  signal?: AbortSignal;
}

/** Encode a single URL path segment (ids and repo coordinates are untrusted). */
export function encodePathSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function repoPath(owner: string, repo: string): string {
  return `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}`;
}

/** `/api/repos/:owner/:repo/actions/runs` (no query string). */
export function runListPath(owner: string, repo: string): string {
  return `${repoPath(owner, repo)}/actions/runs`;
}

/** `/api/repos/:owner/:repo/actions/runs/:runId` (no query string). */
export function runDetailPath(owner: string, repo: string, runId: RunId): string {
  return `${runListPath(owner, repo)}/${encodePathSegment(runId)}`;
}

/** `/api/repos/:owner/:repo/actions/runs/:runId/jobs/:jobId/logs`. */
export function jobLogPath(owner: string, repo: string, runId: RunId, jobId: JobId): string {
  return `${runDetailPath(owner, repo, runId)}/jobs/${encodePathSegment(jobId)}/logs`;
}

/**
 * Deterministic query string. Values are set in insertion order, `undefined`
 * (and an empty string) are omitted entirely, and the result is prefixed with
 * `?` only when at least one parameter survives.
 */
export function buildQueryString(
  params: Readonly<Record<string, string | number | undefined>>,
): string {
  const search = new URLSearchParams();
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value === undefined) continue;
    const text = String(value);
    if (text.length === 0) continue;
    search.set(key, text);
  }
  const serialized = search.toString();
  return serialized.length > 0 ? `?${serialized}` : '';
}

/** Full run-list URL, including the optional `limit`/`page`/`status` filters. */
export function buildRunListUrl(
  owner: string,
  repo: string,
  options: Pick<FetchRunListOptions, 'limit' | 'page' | 'status'> = {},
): string {
  return `${runListPath(owner, repo)}${buildQueryString({
    limit: options.limit,
    page: options.page,
    status: options.status,
  })}`;
}

/** Full job-log URL, including the optional `attempt`/`step` selectors. */
export function buildJobLogUrl(
  owner: string,
  repo: string,
  runId: RunId,
  jobId: JobId,
  options: Pick<FetchJobLogOptions, 'attempt' | 'step'> = {},
): string {
  return `${jobLogPath(owner, repo, runId, jobId)}${buildQueryString({
    attempt: options.attempt,
    step: options.step,
  })}`;
}

/**
 * `GET …/actions/runs` — one page of workflow runs.
 *
 * The response is returned as the shared contract defines it; views decide
 * how to present empty pages and totals. The BFF is the authority on what the
 * caller may read.
 */
export function fetchRunList(
  owner: string,
  repo: string,
  options: FetchRunListOptions = {},
): Promise<WorkflowRunListResponse> {
  return apiRequest<WorkflowRunListResponse>(
    buildRunListUrl(owner, repo, options),
    { signal: options.signal },
  );
}

/** `GET …/actions/runs/:runId` — run summary plus jobs (and steps when known). */
export function fetchRunDetail(
  owner: string,
  repo: string,
  runId: RunId,
  signal?: AbortSignal,
): Promise<WorkflowRunDetail> {
  return apiRequest<WorkflowRunDetail>(runDetailPath(owner, repo, runId), { signal });
}

/**
 * `GET …/actions/runs/:runId/jobs/:jobId/logs` — JSON text with ANSI SGR
 * preserved by the BFF. A `404` here is expected while a job is still queued,
 * or after the log retention window; callers surface `ApiError.message`.
 */
export function fetchJobLog(
  owner: string,
  repo: string,
  runId: RunId,
  jobId: JobId,
  options: FetchJobLogOptions = {},
): Promise<WorkflowLogResponse> {
  return apiRequest<WorkflowLogResponse>(
    buildJobLogUrl(owner, repo, runId, jobId, options),
    { signal: options.signal },
  );
}
