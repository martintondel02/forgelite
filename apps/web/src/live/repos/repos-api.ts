import type {
  CreateRepositoryRequest,
  DeleteRepositoryRequest,
  DeleteRepositoryResponse,
  RepoGeneralSettingsResponse,
  RepoOwnersResponse,
  RepoSummary,
  UpdateRepoGeneralSettingsRequest,
} from '@opengit/shared';
import { ApiError, apiRequest } from '../api.ts';
import {
  normalizeDeleteRepositoryResponse,
  normalizeRepoGeneralSettingsResponse,
  normalizeRepoOwnersResponse,
  normalizeRepoSummary,
} from './repo-management-format.ts';

/**
 * Typed client for repository creation and general settings.
 *
 * Every call goes through the shared `apiRequest` client, which owns the
 * same-origin session cookie and the in-memory CSRF header. Nothing here
 * touches browser storage or exposes a token.
 */

export const REPO_OWNERS_PATH = '/api/repos/owners';
export const REPOSITORIES_PATH = '/api/repos';

/** `/api/repos/:owner/:repo` with each path segment encoded. */
export function repoPath(owner: string, repo: string): string {
  return `${REPOSITORIES_PATH}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/** `/api/repos/:owner/:repo/settings` with each path segment encoded. */
export function repoSettingsPath(owner: string, repo: string): string {
  return `${repoPath(owner, repo)}/settings`;
}

function invalidResponse(url: string, what: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'invalid_response',
    message: `The API returned ${what} OpenGit could not read.`,
    url,
  });
}

/** `GET /api/repos/owners` → personal login plus organizations the user belongs to. */
export async function fetchRepoOwners(signal?: AbortSignal): Promise<RepoOwnersResponse> {
  const raw = await apiRequest<unknown>(REPO_OWNERS_PATH, { signal });
  const owners = normalizeRepoOwnersResponse(raw);
  if (!owners) throw invalidResponse(REPO_OWNERS_PATH, 'a repository owner list');
  return owners;
}

/** `POST /api/repos` → the created repository (HTTP 201). */
export async function createRepository(request: CreateRepositoryRequest): Promise<RepoSummary> {
  const raw = await apiRequest<unknown>(REPOSITORIES_PATH, { method: 'POST', body: request });
  const repo = normalizeRepoSummary(raw);
  if (!repo) throw invalidResponse(REPOSITORIES_PATH, 'the created repository');
  return repo;
}

/** `GET /api/repos/:owner/:repo/settings` → general settings plus branches. */
export async function fetchRepoGeneralSettings(
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<RepoGeneralSettingsResponse> {
  const url = repoSettingsPath(owner, repo);
  const raw = await apiRequest<unknown>(url, { signal });
  const settings = normalizeRepoGeneralSettingsResponse(raw);
  if (!settings) throw invalidResponse(url, 'the repository settings');
  return settings;
}

/**
 * `PATCH /api/repos/:owner/:repo/settings` with the changed fields. The BFF
 * answers with the updated settings and branches; a body-less success is
 * followed by one GET so the caller still receives an authoritative snapshot.
 */
export async function updateRepoGeneralSettings(
  owner: string,
  repo: string,
  request: UpdateRepoGeneralSettingsRequest,
): Promise<RepoGeneralSettingsResponse> {
  const url = repoSettingsPath(owner, repo);
  const raw = await apiRequest<unknown>(url, { method: 'PATCH', body: request });
  if (raw === undefined) return fetchRepoGeneralSettings(owner, repo);
  const settings = normalizeRepoGeneralSettingsResponse(raw);
  if (!settings) throw invalidResponse(url, 'the repository settings');
  return settings;
}

/**
 * `DELETE /api/repos/:owner/:repo` with the typed `owner/name` confirmation.
 * A 2xx without a body still means the repository is gone; an explicit
 * `deleted: false` is treated as a failure so the UI does not navigate away.
 */
export async function deleteRepository(
  owner: string,
  repo: string,
  request: DeleteRepositoryRequest,
): Promise<DeleteRepositoryResponse> {
  const url = repoPath(owner, repo);
  const raw = await apiRequest<unknown>(url, { method: 'DELETE', body: request });
  if (raw === undefined) return { deleted: true, fullName: `${owner}/${repo}` };
  const result = normalizeDeleteRepositoryResponse(raw);
  if (!result) return { deleted: true, fullName: `${owner}/${repo}` };
  if (!result.deleted) {
    throw new ApiError({
      status: 502,
      code: 'delete_failed',
      message: 'The API did not confirm that the repository was deleted. Reload and try again.',
      url,
    });
  }
  return result;
}
