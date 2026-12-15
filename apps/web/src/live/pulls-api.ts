import type {
  CreatePullCommentRequest,
  CreatePullReviewRequest,
  MergePullRequestRequest,
  MergePullRequestResponse,
  PullCommentResponse,
  PullRequestDetail,
  PullRequestListResponse,
  RepoListResponse,
  RepoSummary,
} from '@forgelite/shared';
import { apiRequest } from './api.ts';

/**
 * Typed pull-request endpoints for the live production slice.
 *
 * Mutations go through the shared client, so they automatically use
 * `credentials: 'include'` and the in-memory `X-CSRF-Token`. Responses are the
 * shared transport contracts from `@forgelite/shared`; mapping to the
 * prototype's view models happens in `pr-adapter.ts`.
 */

export type PullListState = 'open' | 'closed' | 'all';
export type PullState = 'open' | 'closed';

const encode = encodeURIComponent;

function repoPath(owner: string, repo: string): string {
  return `/api/repos/${encode(owner)}/${encode(repo)}`;
}

function pullPath(owner: string, repo: string, number: number): string {
  return `${repoPath(owner, repo)}/pulls/${number}`;
}

/** `GET /api/repos` → `{ items, generatedAt }`; unwrap to the repo summaries. */
export async function fetchRepos(signal?: AbortSignal): Promise<RepoSummary[]> {
  const response = await apiRequest<RepoListResponse>('/api/repos', { signal });
  return Array.isArray(response?.items) ? response.items : [];
}

export function fetchPullList(
  owner: string,
  repo: string,
  state: PullListState = 'all',
  signal?: AbortSignal,
): Promise<PullRequestListResponse> {
  return apiRequest<PullRequestListResponse>(
    `${repoPath(owner, repo)}/pulls?state=${encodeURIComponent(state)}`,
    { signal },
  );
}

export function fetchPullDetail(
  owner: string,
  repo: string,
  number: number,
  signal?: AbortSignal,
): Promise<PullRequestDetail> {
  return apiRequest<PullRequestDetail>(pullPath(owner, repo, number), { signal });
}

export function submitPullReview(
  owner: string,
  repo: string,
  number: number,
  request: CreatePullReviewRequest,
): Promise<PullRequestDetail | undefined> {
  return apiRequest<PullRequestDetail | undefined>(
    `${pullPath(owner, repo, number)}/reviews`,
    { method: 'POST', body: request },
  );
}

export function mergePullRequest(
  owner: string,
  repo: string,
  number: number,
  request: MergePullRequestRequest,
): Promise<MergePullRequestResponse> {
  return apiRequest<MergePullRequestResponse>(
    `${pullPath(owner, repo, number)}/merge`,
    { method: 'POST', body: request },
  );
}

export function createPullComment(
  owner: string,
  repo: string,
  number: number,
  body: string,
): Promise<PullCommentResponse> {
  const request: CreatePullCommentRequest = { body };
  return apiRequest<PullCommentResponse>(
    `${pullPath(owner, repo, number)}/comments`,
    { method: 'POST', body: request },
  );
}

export function updatePullState(
  owner: string,
  repo: string,
  number: number,
  state: PullState,
): Promise<PullRequestDetail | undefined> {
  return apiRequest<PullRequestDetail | undefined>(pullPath(owner, repo, number), {
    method: 'PATCH',
    body: { state },
  });
}
