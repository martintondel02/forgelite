import type {
  AdminOverview,
  AdminRunnerListResponse,
  AdminUserListResponse,
} from '@forgelite/shared';
import { ApiError, apiRequest } from '../api.ts';
import {
  normalizeAdminOverview,
  normalizeAdminRunnerList,
  normalizeAdminUserList,
} from './admin-format.ts';

/**
 * Read-only client for the admin endpoints. Nothing here mutates instance
 * state: the live admin slice is an overview, not a control panel.
 *
 * Admin access is enforced by the BFF; the SPA still refuses to mount these
 * calls for a non-admin session so a forbidden route performs zero requests.
 */

export const ADMIN_OVERVIEW_PATH = '/api/admin/overview';
export const ADMIN_USERS_PATH = '/api/admin/users';
export const ADMIN_RUNNERS_PATH = '/api/admin/runners';
export const ADMIN_USERS_DEFAULT_LIMIT = 20;

export interface FetchAdminUsersOptions {
  /** Case-insensitive search string; omitted when empty. */
  query?: string;
  /** 1-based page number. */
  page?: number;
  /** Page size. */
  limit?: number;
  signal?: AbortSignal;
}

/**
 * Builds `/api/admin/users` with an optional search query and pagination.
 * Parameters keep a stable order (`query`, `page`, `limit`) and empty values
 * are omitted entirely.
 */
export function buildAdminUsersUrl(options: FetchAdminUsersOptions = {}): string {
  const params = new URLSearchParams();
  const query = options.query?.trim();
  if (query) params.set('query', query);
  if (options.page !== undefined) params.set('page', String(options.page));
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const serialized = params.toString();
  return serialized.length > 0 ? `${ADMIN_USERS_PATH}?${serialized}` : ADMIN_USERS_PATH;
}

function invalidResponse(url: string, what: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'invalid_response',
    message: `The API returned ${what} ForgeLite could not read.`,
    url,
  });
}

export async function fetchAdminOverview(signal?: AbortSignal): Promise<AdminOverview> {
  const raw = await apiRequest<unknown>(ADMIN_OVERVIEW_PATH, { signal });
  const overview = normalizeAdminOverview(raw);
  if (!overview) throw invalidResponse(ADMIN_OVERVIEW_PATH, 'an admin overview');
  return overview;
}

export async function fetchAdminUsers(
  options: FetchAdminUsersOptions = {},
): Promise<AdminUserListResponse> {
  const url = buildAdminUsersUrl(options);
  const raw = await apiRequest<unknown>(url, { signal: options.signal });
  const users = normalizeAdminUserList(raw);
  if (!users) throw invalidResponse(url, 'an admin user list');
  return users;
}

export async function fetchAdminRunners(
  signal?: AbortSignal,
): Promise<AdminRunnerListResponse> {
  const raw = await apiRequest<unknown>(ADMIN_RUNNERS_PATH, { signal });
  const runners = normalizeAdminRunnerList(raw);
  if (!runners) throw invalidResponse(ADMIN_RUNNERS_PATH, 'an admin runner list');
  return runners;
}
