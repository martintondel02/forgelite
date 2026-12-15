import type {
  CreateRepositoryWebhookRequest,
  RepositoryWebhook,
  UpdateRepositoryWebhookRequest,
} from '@forgelite/shared';
import { ApiError, apiRequest } from '../api.ts';
import { normalizeRepositoryWebhook, normalizeWebhookList } from './webhooks-format.ts';

/**
 * Typed client for repository webhooks.
 *
 * `GET` returns the shared `RepositoryWebhook` contract (secrets are only ever
 * exposed as `secretSet`). Mutations reuse the shared CSRF-aware `apiRequest`
 * client; the create/update calls tolerate a body-less response and report
 * `undefined` so the view can refetch the authoritative list.
 */

export function repoWebhooksPath(owner: string, repo: string): string {
  return `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/webhooks`;
}

export function repositoryWebhookPath(
  owner: string,
  repo: string,
  id: number | string,
): string {
  return `${repoWebhooksPath(owner, repo)}/${encodeURIComponent(String(id))}`;
}

function invalidResponse(url: string, what: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'invalid_response',
    message: `The API returned ${what} ForgeLite could not read.`,
    url,
  });
}

/**
 * `GET /api/repos/:owner/:repo/webhooks`; accepts a bare array or an
 * `{ items }` envelope because the shared package does not define a list
 * wrapper for webhooks.
 */
export async function fetchRepositoryWebhooks(
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<RepositoryWebhook[]> {
  const url = repoWebhooksPath(owner, repo);
  const raw = await apiRequest<unknown>(url, { signal });
  const webhooks = normalizeWebhookList(raw);
  if (webhooks === null) throw invalidResponse(url, 'a webhook list');
  return webhooks;
}

export async function createRepositoryWebhook(
  owner: string,
  repo: string,
  request: CreateRepositoryWebhookRequest,
): Promise<RepositoryWebhook | undefined> {
  const url = repoWebhooksPath(owner, repo);
  const raw = await apiRequest<unknown>(url, { method: 'POST', body: request });
  if (raw === undefined) return undefined;
  /* A body-less or non-echoing success is fine: the caller refetches. */
  return normalizeRepositoryWebhook(raw) ?? undefined;
}

export async function updateRepositoryWebhook(
  owner: string,
  repo: string,
  id: number | string,
  request: UpdateRepositoryWebhookRequest,
): Promise<RepositoryWebhook | undefined> {
  const url = repositoryWebhookPath(owner, repo, id);
  const raw = await apiRequest<unknown>(url, { method: 'PATCH', body: request });
  if (raw === undefined) return undefined;
  return normalizeRepositoryWebhook(raw) ?? undefined;
}

export async function deleteRepositoryWebhook(
  owner: string,
  repo: string,
  id: number | string,
): Promise<void> {
  await apiRequest<unknown>(repositoryWebhookPath(owner, repo, id), { method: 'DELETE' });
}
