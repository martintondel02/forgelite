import type {
  CreatePersonalAccessTokenRequest,
  CreatePersonalAccessTokenResponse,
  PersonalAccessToken,
  UpdateUserSettingsRequest,
  UserSettings,
} from '@forgelite/shared';
import { ApiError, apiRequest } from '../api.ts';
import {
  normalizeCreatedToken,
  normalizeTokenList,
  normalizeUserSettings,
} from './settings-format.ts';

/**
 * Typed client for the live account settings endpoints.
 *
 * All mutations go through the shared `apiRequest` client, so the same-origin
 * session cookie and the in-memory `X-CSRF-Token` are handled there. Token
 * values are only ever returned by the create call; everything else in this
 * module is write-safe.
 */

export const SETTINGS_PROFILE_PATH = '/api/settings/profile';
export const SETTINGS_TOKENS_PATH = '/api/settings/tokens';

export function personalAccessTokenPath(id: number | string): string {
  return `${SETTINGS_TOKENS_PATH}/${encodeURIComponent(String(id))}`;
}

function invalidResponse(url: string, what: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'invalid_response',
    message: `The API returned ${what} ForgeLite could not read.`,
    url,
  });
}

/** `GET /api/settings/profile` → shared `UserSettings`. */
export async function fetchUserSettings(signal?: AbortSignal): Promise<UserSettings> {
  const raw = await apiRequest<unknown>(SETTINGS_PROFILE_PATH, { signal });
  const settings = normalizeUserSettings(raw);
  if (!settings) throw invalidResponse(SETTINGS_PROFILE_PATH, 'an account profile');
  return settings;
}

/**
 * `PATCH /api/settings/profile` with only the changed fields. The BFF may
 * answer with the updated profile or `204`; the caller treats `undefined` as
 * “saved, no echo” and can apply its own optimistic snapshot.
 */
export async function updateUserSettings(
  request: UpdateUserSettingsRequest,
): Promise<UserSettings | undefined> {
  const raw = await apiRequest<unknown>(SETTINGS_PROFILE_PATH, {
    method: 'PATCH',
    body: request,
  });
  if (raw === undefined) return undefined;
  /* Some BFF builds answer 200 without echoing the profile; that is still a
   * successful save, so the caller falls back to its optimistic snapshot. */
  return normalizeUserSettings(raw) ?? undefined;
}

/** `GET /api/settings/tokens`; accepts a bare array or an `{ items }` envelope. */
export async function fetchPersonalAccessTokens(
  signal?: AbortSignal,
): Promise<PersonalAccessToken[]> {
  const raw = await apiRequest<unknown>(SETTINGS_TOKENS_PATH, { signal });
  const tokens = normalizeTokenList(raw);
  if (tokens === null) throw invalidResponse(SETTINGS_TOKENS_PATH, 'an access-token list');
  return tokens;
}

/**
 * `POST /api/settings/tokens`. The response is the only place the one-time
 * token value ever appears; the settings view keeps it in component memory and
 * wipes it when the reveal dialog closes.
 */
export async function createPersonalAccessToken(
  request: CreatePersonalAccessTokenRequest,
): Promise<CreatePersonalAccessTokenResponse> {
  const raw = await apiRequest<unknown>(SETTINGS_TOKENS_PATH, {
    method: 'POST',
    body: request,
  });
  const created = normalizeCreatedToken(raw);
  if (!created) throw invalidResponse(SETTINGS_TOKENS_PATH, 'a new access token');
  return created;
}

/** `DELETE /api/settings/tokens/:id`; revocation is immediate on the server. */
export async function deletePersonalAccessToken(id: number | string): Promise<void> {
  await apiRequest<unknown>(personalAccessTokenPath(id), { method: 'DELETE' });
}
