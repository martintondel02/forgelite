import type {
  ForgeLiteUser,
  ForgeLiteUserProfile,
  RepoSummary,
} from '@forgelite/shared';
import { ApiError, apiRequest } from './api.ts';

/**
 * Client for `GET /api/users/:login` → shared `ForgeLiteUserProfile`.
 *
 * The BFF owns the Forgejo mapping; this module only normalises the transport
 * payload defensively so a malformed profile can never crash the profile
 * screen (and an unreadable payload becomes a retryable `ApiError` instead of
 * a blank page).
 */

export function userProfilePath(login: string): string {
  return `/api/users/${encodeURIComponent(login.trim())}`;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function trimmed(value: unknown): string | null {
  const text = str(value)?.trim();
  return text ? text : null;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function normalizeUser(raw: unknown): ForgeLiteUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const login = trimmed(record.login);
  if (!login) return null;
  return {
    login,
    name: trimmed(record.name) ?? login,
    email: trimmed(record.email),
    avatarUrl: trimmed(record.avatarUrl) ?? '',
    isAdmin: record.isAdmin === true,
  };
}

function normalizeRepository(raw: unknown, index: number): RepoSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const name = trimmed(record.name);
  const ownerRaw = record.owner;
  const ownerRecord =
    ownerRaw && typeof ownerRaw === 'object'
      ? (ownerRaw as Record<string, unknown>)
      : null;
  const ownerLogin = trimmed(ownerRecord?.login);
  if (!name || !ownerLogin) return null;

  const numericId = record.id;
  const id =
    typeof numericId === 'number' && Number.isFinite(numericId)
      ? numericId
      : typeof numericId === 'string' && /^\d+$/.test(numericId)
        ? Number(numericId)
        : index;
  const visibility = record.private === true;

  return {
    id,
    owner: {
      login: ownerLogin,
      type: ownerRecord?.type === 'organization' ? 'organization' : 'user',
      avatarUrl: trimmed(ownerRecord?.avatarUrl) ?? '',
    },
    name,
    fullName: trimmed(record.fullName) ?? `${ownerLogin}/${name}`,
    description: trimmed(record.description),
    private: visibility,
    empty: record.empty === true,
    defaultBranch: trimmed(record.defaultBranch) ?? 'main',
    htmlUrl: trimmed(record.htmlUrl) ?? '',
    cloneUrl: trimmed(record.cloneUrl) ?? '',
    sshUrl: trimmed(record.sshUrl) ?? '',
    updatedAt: str(record.updatedAt) ?? '',
  };
}

/** Returns `null` when the payload is not a usable user profile. */
export function normalizeUserProfile(raw: unknown): ForgeLiteUserProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const user = normalizeUser(record.user);
  if (!user) return null;

  const repositories: RepoSummary[] = [];
  if (Array.isArray(record.repositories)) {
    record.repositories.forEach((entry, index) => {
      const repo = normalizeRepository(entry, index);
      if (repo) repositories.push(repo);
    });
  }

  return {
    user,
    bio: trimmed(record.bio),
    company: trimmed(record.company),
    location: trimmed(record.location),
    website: trimmed(record.website),
    followers: finiteNumber(record.followers),
    following: finiteNumber(record.following),
    publicRepos:
      typeof record.publicRepos === 'number'
        ? finiteNumber(record.publicRepos)
        : repositories.length,
    repositories,
  };
}

export interface FetchUserProfileOptions {
  signal?: AbortSignal;
}

export async function fetchUserProfile(
  login: string,
  options: FetchUserProfileOptions = {},
): Promise<ForgeLiteUserProfile> {
  const url = userProfilePath(login);
  const payload = await apiRequest<unknown>(url, { signal: options.signal });
  const profile = normalizeUserProfile(payload);
  if (!profile) {
    throw new ApiError({
      status: 502,
      code: 'invalid_response',
      message: 'The API returned a user profile ForgeLite could not read.',
      url,
    });
  }
  return profile;
}
