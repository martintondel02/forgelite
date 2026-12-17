import type {
  CreatePullRequestRequest,
  PullRequestDetail,
  RepoCompareResponse,
} from '@opengit/shared';
import { apiRequest } from '../api.ts';

/**
 * Typed client for branch comparison and opening a pull request.
 *
 * - `GET /api/repos/:owner/:repo/compare?base=&head=` -> RepoCompareResponse
 * - `POST /api/repos/:owner/:repo/pulls` -> PullRequestDetail (201)
 *
 * The POST goes through `apiRequest`, so the in-memory CSRF token is attached
 * and failures (409 pull_request_exists, 422 validation_failed, 404) arrive as
 * normalised `ApiError`s with `fieldErrors` preserved.
 */

const encode = encodeURIComponent;

export interface FetchCompareOptions {
  base?: string;
  head?: string;
  signal?: AbortSignal;
}

export function compareApiPath(owner: string, repo: string): string {
  return `/api/repos/${encode(owner)}/${encode(repo)}/compare`;
}

export function createPullApiPath(owner: string, repo: string): string {
  return `/api/repos/${encode(owner)}/${encode(repo)}/pulls`;
}

/** Compare URL with optional base/head query parameters (blank values omitted). */
export function buildCompareUrl(
  owner: string,
  repo: string,
  options: FetchCompareOptions = {},
): string {
  const search = new URLSearchParams();
  const base = options.base?.trim();
  const head = options.head?.trim();
  if (base) search.set('base', base);
  if (head) search.set('head', head);
  const query = search.toString();
  return `${compareApiPath(owner, repo)}${query ? `?${query}` : ''}`;
}

export function fetchCompare(
  owner: string,
  repo: string,
  options: FetchCompareOptions = {},
): Promise<RepoCompareResponse> {
  return apiRequest<RepoCompareResponse>(buildCompareUrl(owner, repo, options), {
    signal: options.signal,
  });
}

export function createPullRequest(
  owner: string,
  repo: string,
  request: CreatePullRequestRequest,
): Promise<PullRequestDetail> {
  return apiRequest<PullRequestDetail>(createPullApiPath(owner, repo), {
    method: 'POST',
    body: request,
  });
}
