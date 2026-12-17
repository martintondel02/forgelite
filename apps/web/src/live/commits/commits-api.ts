import type { RepoCommitDetailResponse, RepoCommitListResponse } from '@opengit/shared';
import { apiRequest } from '../api.ts';

/**
 * Typed client for the commit-history endpoints.
 *
 * The BFF exposes:
 * - `GET /api/repos/:owner/:repo/commits?ref=&page=&limit=` -> RepoCommitListResponse
 * - `GET /api/repos/:owner/:repo/commits/:sha` -> RepoCommitDetailResponse
 *
 * Reads never carry the CSRF header; `apiRequest` attaches the session cookie
 * and normalises every failure to `ApiError`.
 */

const encode = encodeURIComponent;
export const DEFAULT_COMMIT_PAGE_SIZE = 30;
export const MAX_COMMIT_PAGE_SIZE = 50;

export interface FetchCommitListOptions {
  /** Branch/tag to read; omitted lets the BFF use the default branch. */
  ref?: string;
  /** 1-based page. Values below 1 are ignored. */
  page?: number;
  /** Page size; clamped to the BFF's 1..50 range. */
  limit?: number;
  signal?: AbortSignal;
}

export function commitsApiPath(owner: string, repo: string): string {
  return `/api/repos/${encode(owner)}/${encode(repo)}/commits`;
}

export function commitDetailApiPath(owner: string, repo: string, sha: string): string {
  return `${commitsApiPath(owner, repo)}/${encode(sha)}`;
}

function normalisePage(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 1) return undefined;
  return Math.floor(value);
}

function normaliseLimit(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 1) return undefined;
  return Math.min(MAX_COMMIT_PAGE_SIZE, Math.floor(value));
}

/**
 * Query string for the commit list. `ref` is omitted when blank; `page` only
 * when it is a positive integer; `limit` is clamped to 1..50. Values are
 * percent-encoded through `URLSearchParams` (branch names may contain `/`).
 */
export function buildCommitListUrl(
  owner: string,
  repo: string,
  options: FetchCommitListOptions = {},
): string {
  const search = new URLSearchParams();
  const ref = options.ref?.trim();
  if (ref) search.set('ref', ref);
  const page = normalisePage(options.page);
  if (page !== undefined) search.set('page', String(page));
  const limit = normaliseLimit(options.limit);
  if (limit !== undefined) search.set('limit', String(limit));
  const query = search.toString();
  return `${commitsApiPath(owner, repo)}${query ? `?${query}` : ''}`;
}

export function fetchCommitList(
  owner: string,
  repo: string,
  options: FetchCommitListOptions = {},
): Promise<RepoCommitListResponse> {
  return apiRequest<RepoCommitListResponse>(buildCommitListUrl(owner, repo, options), {
    signal: options.signal,
  });
}

export function fetchCommitDetail(
  owner: string,
  repo: string,
  sha: string,
  signal?: AbortSignal,
): Promise<RepoCommitDetailResponse> {
  return apiRequest<RepoCommitDetailResponse>(commitDetailApiPath(owner, repo, sha), {
    signal,
  });
}
