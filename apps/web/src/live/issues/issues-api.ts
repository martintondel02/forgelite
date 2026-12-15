import type {
  CreateIssueCommentRequest,
  CreateIssueRequest,
  EditIssueStateRequest,
  IssueComment,
  IssueDetail,
  IssueLabelOption,
  IssueListResponse,
  IssueMilestoneOption,
  IssueState,
  PatchIssueMetadataRequest,
} from '@forgelite/shared';
import { apiRequest } from '../api.ts';
import {
  normalizeLabelOptions,
  normalizeMilestoneOptions,
} from './issue-metadata.ts';

/**
 * Typed client for the ForgeLite issue endpoints.
 *
 * All requests go through the shared `apiRequest`, so the same-origin session
 * cookie, in-memory CSRF token, timeout handling and `ApiError` normalisation
 * are shared with the rest of the live slice. URL/query construction is kept in
 * exported pure helpers so the encoding rules are testable without a DOM.
 *
 * Endpoints (implemented by the BFF in parallel):
 * - `GET    /api/repos/:owner/:repo/issues`
 * - `GET    /api/repos/:owner/:repo/issues/:number`
 * - `POST   /api/repos/:owner/:repo/issues`
 * - `POST   /api/repos/:owner/:repo/issues/:number/comments`
 * - `PATCH  /api/repos/:owner/:repo/issues/:number` (`{ state }`)
 * - `GET    /api/repos/:owner/:repo/labels` (metadata editor)
 * - `GET    /api/repos/:owner/:repo/milestones?state=all` (metadata editor)
 * - `PATCH  /api/repos/:owner/:repo/issues/:number/metadata`
 */

export type IssueListState = 'open' | 'closed' | 'all';

export interface FetchIssueListOptions {
  /** State filter; defaults to `open` (matches the issue list's default tab). */
  state?: IssueListState;
  /** 1-based page number. Omitted from the URL when undefined. */
  page?: number;
  /** Page size. Omitted from the URL when undefined. */
  limit?: number;
  /** Free-text search; trimmed, omitted when empty. */
  q?: string;
  /** Comma-separated label filter; trimmed, omitted when empty. */
  labels?: string;
  signal?: AbortSignal;
}

/** Encode one untrusted URL path segment (owner, repo, ids). */
export function encodePathSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

/** `/api/repos/:owner/:repo/issues` (no query string). */
export function repoIssuesPath(owner: string, repo: string): string {
  return `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}/issues`;
}

/** `/api/repos/:owner/:repo/issues/:number`. */
export function issuePath(owner: string, repo: string, number: number): string {
  return `${repoIssuesPath(owner, repo)}/${encodePathSegment(number)}`;
}

/**
 * Deterministic query string for the issue list.
 *
 * `state` is always present because the two list tabs depend on it. Optional
 * values are set in a fixed order and omitted when undefined/empty, so request
 * URLs are stable enough to assert in tests and to cache upstream.
 */
export function buildIssueListQuery(options: FetchIssueListOptions = {}): string {
  const search = new URLSearchParams();
  search.set('state', options.state ?? 'open');
  if (options.page !== undefined) search.set('page', String(options.page));
  if (options.limit !== undefined) search.set('limit', String(options.limit));
  const q = options.q?.trim();
  if (q) search.set('q', q);
  const labels = options.labels?.trim();
  if (labels) search.set('labels', labels);
  return `?${search.toString()}`;
}

/** Full issue-list URL, including the optional filters. */
export function buildIssueListUrl(
  owner: string,
  repo: string,
  options: FetchIssueListOptions = {},
): string {
  return `${repoIssuesPath(owner, repo)}${buildIssueListQuery(options)}`;
}

export function fetchIssueList(
  owner: string,
  repo: string,
  options: FetchIssueListOptions = {},
): Promise<IssueListResponse> {
  return apiRequest<IssueListResponse>(buildIssueListUrl(owner, repo, options), {
    signal: options.signal,
  });
}

export function fetchIssueDetail(
  owner: string,
  repo: string,
  number: number,
  signal?: AbortSignal,
): Promise<IssueDetail> {
  return apiRequest<IssueDetail>(issuePath(owner, repo, number), { signal });
}

/** Create an issue. The BFF responds with the full detail payload. */
export function createIssue(
  owner: string,
  repo: string,
  request: CreateIssueRequest,
): Promise<IssueDetail> {
  return apiRequest<IssueDetail>(repoIssuesPath(owner, repo), {
    method: 'POST',
    body: request,
  });
}

/** Add a comment to an issue. The BFF responds with the stored comment. */
export function createIssueComment(
  owner: string,
  repo: string,
  number: number,
  request: CreateIssueCommentRequest,
): Promise<IssueComment> {
  return apiRequest<IssueComment>(`${issuePath(owner, repo, number)}/comments`, {
    method: 'POST',
    body: request,
  });
}

/** Close or reopen an issue. The BFF responds with the updated detail payload. */
export function updateIssueState(
  owner: string,
  repo: string,
  number: number,
  state: IssueState,
): Promise<IssueDetail> {
  const request: EditIssueStateRequest = { state };
  return apiRequest<IssueDetail>(issuePath(owner, repo, number), {
    method: 'PATCH',
    body: request,
  });
}


/* ------------------------------------------------------------------ */
/* Metadata editing                                                    */
/* ------------------------------------------------------------------ */

/** `/api/repos/:owner/:repo/labels` — the repository label catalogue. */
export function repoLabelsPath(owner: string, repo: string): string {
  return `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}/labels`;
}

/** Milestone filter accepted by the BFF. */
export type MilestoneListState = 'open' | 'closed' | 'all';

/**
 * `/api/repos/:owner/:repo/milestones?state=all` — the repository milestone
 * catalogue used by the editor. `state=all` is the default because clearing or
 * replacing a closed milestone requires it to be selectable.
 */
export function repoMilestonesPath(
  owner: string,
  repo: string,
  state: MilestoneListState = 'all',
): string {
  return `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}/milestones?state=${state}`;
}

/** `/api/repos/:owner/:repo/issues/:number/metadata`. */
export function issueMetadataPath(owner: string, repo: string, number: number): string {
  return `${issuePath(owner, repo, number)}/metadata`;
}

/**
 * Repository labels. The response is normalised defensively (colours, ids,
 * duplicate rows) before the editor renders it.
 */
export async function fetchLabels(
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<IssueLabelOption[]> {
  const payload = await apiRequest<unknown>(repoLabelsPath(owner, repo), { signal });
  return normalizeLabelOptions(payload);
}

/** Repository milestones, normalised and sorted for the `<select>`. */
export async function fetchMilestones(
  owner: string,
  repo: string,
  options: { state?: MilestoneListState; signal?: AbortSignal } = {},
): Promise<IssueMilestoneOption[]> {
  const payload = await apiRequest<unknown>(
    repoMilestonesPath(owner, repo, options.state ?? 'all'),
    { signal: options.signal },
  );
  return normalizeMilestoneOptions(payload);
}

/**
 * Replace editable issue metadata. Omitted fields are untouched by the BFF;
 * the response is the refreshed detail, so callers never have to guess what
 * Forgejo normalised (label colours, milestone title, assignee casing).
 */
export function updateIssueMetadata(
  owner: string,
  repo: string,
  number: number,
  request: PatchIssueMetadataRequest,
): Promise<IssueDetail> {
  return apiRequest<IssueDetail>(issueMetadataPath(owner, repo, number), {
    method: 'PATCH',
    body: request,
  });
}
