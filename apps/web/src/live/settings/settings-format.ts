import type {
  CreatePersonalAccessTokenRequest,
  CreatePersonalAccessTokenResponse,
  PersonalAccessToken,
  UpdateUserSettingsRequest,
  UserSettings,
} from '@forgelite/shared';

/**
 * Pure mapping and validation for the live account settings slice.
 *
 * The BFF returns the shared `UserSettings` / `PersonalAccessToken` contracts;
 * these helpers normalise transport payloads defensively and turn the profile
 * form into a minimal PATCH so a save can never overwrite fields the user did
 * not touch. No React or DOM dependencies: Node's test runner imports this
 * module directly.
 */

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */

export interface ProfileDraft {
  fullName: string;
  bio: string;
  location: string;
  website: string;
}

export type ProfileField = keyof ProfileDraft;

export type ProfileFieldErrors = Partial<Record<ProfileField, string>>;

export const PROFILE_LIMITS = {
  fullName: 80,
  bio: 200,
  location: 80,
  website: 200,
} as const;

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** Defensive `UserSettings` normaliser; `null` means the payload is unreadable. */
export function normalizeUserSettings(raw: unknown): UserSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const login = trimmedString(record.login).trim();
  if (!login) return null;
  return {
    login,
    fullName: trimmedString(record.fullName),
    email: stringOrNull(record.email),
    bio: trimmedString(record.bio),
    location: trimmedString(record.location),
    website: trimmedString(record.website),
    avatarUrl: trimmedString(record.avatarUrl),
  };
}

export function draftFromSettings(settings: UserSettings): ProfileDraft {
  return {
    fullName: settings.fullName,
    bio: settings.bio,
    location: settings.location,
    website: settings.website,
  };
}

const WEBSITE_PATTERN = /^https?:\/\/[^\s]+$/i;
const BARE_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:\/[^\s]*)?$/i;

/** Accepts an empty website, a full http(s) URL, or a bare domain. */
export function isWebsiteInputValid(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.length > PROFILE_LIMITS.website) return false;
  if (/\s/.test(trimmed)) return false;
  if (WEBSITE_PATTERN.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }
  return BARE_DOMAIN_PATTERN.test(trimmed);
}

export function validateProfileDraft(draft: ProfileDraft): ProfileFieldErrors {
  const errors: ProfileFieldErrors = {};
  const fullName = draft.fullName.trim();
  if (fullName.length < 2) {
    errors.fullName = 'Enter your full name (at least 2 characters).';
  } else if (fullName.length > PROFILE_LIMITS.fullName) {
    errors.fullName = `Keep the full name under ${PROFILE_LIMITS.fullName} characters.`;
  }
  if (draft.bio.length > PROFILE_LIMITS.bio) {
    errors.bio = `Keep the bio under ${PROFILE_LIMITS.bio} characters.`;
  }
  if (draft.location.length > PROFILE_LIMITS.location) {
    errors.location = `Keep the location under ${PROFILE_LIMITS.location} characters.`;
  }
  if (!isWebsiteInputValid(draft.website)) {
    errors.website = 'Enter a full http(s) URL or a bare domain — no spaces.';
  }
  return errors;
}

export function hasProfileErrors(errors: ProfileFieldErrors): boolean {
  return Object.keys(errors).length > 0;
}

/**
 * Only changed fields become part of the PATCH. Values are trimmed, and an
 * empty string is an explicit request to clear an optional field.
 */
export function buildProfilePatch(
  settings: UserSettings,
  draft: ProfileDraft,
): UpdateUserSettingsRequest {
  const patch: UpdateUserSettingsRequest = {};
  const current = draftFromSettings(settings);

  const nextFullName = draft.fullName.trim();
  if (nextFullName !== current.fullName.trim()) patch.fullName = nextFullName;

  const nextBio = draft.bio.trim();
  if (nextBio !== current.bio.trim()) patch.bio = nextBio;


  const nextLocation = draft.location.trim();
  if (nextLocation !== current.location.trim()) patch.location = nextLocation;

  const nextWebsite = draft.website.trim();
  if (nextWebsite !== current.website.trim()) patch.website = nextWebsite;

  return patch;
}

export function isProfileDirty(settings: UserSettings, draft: ProfileDraft): boolean {
  return Object.keys(buildProfilePatch(settings, draft)).length > 0;
}

export function hasProfilePatch(patch: UpdateUserSettingsRequest): boolean {
  return Object.keys(patch).length > 0;
}

/** Picks the profile field errors out of a normalised `ApiError.fieldErrors`. */
export function pickProfileFieldErrors(
  fieldErrors: Record<string, string> | undefined,
): ProfileFieldErrors {
  const picked: ProfileFieldErrors = {};
  if (!fieldErrors) return picked;
  const fields: ProfileField[] = ['fullName', 'bio', 'location', 'website'];
  for (const field of fields) {
    const message = fieldErrors[field];
    if (typeof message === 'string' && message.trim().length > 0) picked[field] = message;
  }
  return picked;
}

/* ------------------------------------------------------------------ */
/* Personal access tokens                                              */
/* ------------------------------------------------------------------ */

export interface TokenScopeOption {
  id: string;
  label: string;
  description: string;
}

export interface TokenScopeGroup {
  id: string;
  label: string;
  description: string;
  scopes: TokenScopeOption[];
}

/**
 * Forgejo's documented access-token scopes. Sending no scopes at all is valid
 * (the contract says the server applies Forgejo's default scope set), so the
 * create form treats scope selection as optional.
 */
export const TOKEN_SCOPE_GROUPS: readonly TokenScopeGroup[] = [
  {
    id: 'user',
    label: 'User',
    description: 'Your profile and account metadata.',
    scopes: [
      { id: 'read:user', label: 'read:user', description: 'Read your profile, email and account data.' },
      { id: 'write:user', label: 'write:user', description: 'Update your profile settings.' },
    ],
  },
  {
    id: 'repository',
    label: 'Repositories',
    description: 'Git data, repository metadata and pushes.',
    scopes: [
      {
        id: 'read:repository',
        label: 'read:repository',
        description: 'Read repository data and clone private repositories.',
      },
      {
        id: 'write:repository',
        label: 'write:repository',
        description: 'Push commits and manage repository settings.',
      },
    ],
  },
  {
    id: 'organization',
    label: 'Organizations',
    description: 'Organization and team membership.',
    scopes: [
      {
        id: 'read:organization',
        label: 'read:organization',
        description: 'Read organizations and team membership.',
      },
      {
        id: 'write:organization',
        label: 'write:organization',
        description: 'Manage organizations, teams and members.',
      },
    ],
  },
  {
    id: 'issue',
    label: 'Issues',
    description: 'Issues, pull requests and comments.',
    scopes: [
      { id: 'read:issue', label: 'read:issue', description: 'Read issues, pull requests and comments.' },
      { id: 'write:issue', label: 'write:issue', description: 'Create and edit issues and comments.' },
    ],
  },
  {
    id: 'notification',
    label: 'Notifications',
    description: 'The notification inbox.',
    scopes: [
      {
        id: 'read:notification',
        label: 'read:notification',
        description: 'Read notifications for the account.',
      },
      {
        id: 'write:notification',
        label: 'write:notification',
        description: 'Mark notifications as read.',
      },
    ],
  },
  {
    id: 'package',
    label: 'Packages',
    description: 'The package registry.',
    scopes: [
      {
        id: 'read:package',
        label: 'read:package',
        description: 'Read package registry metadata and download packages.',
      },
      {
        id: 'write:package',
        label: 'write:package',
        description: 'Publish and delete packages.',
      },
    ],
  },
  {
    id: 'misc',
    label: 'Miscellaneous',
    description: 'Instance-level data that is not part of another scope.',
    scopes: [
      { id: 'read:misc', label: 'read:misc', description: 'Read miscellaneous instance data.' },
      { id: 'write:misc', label: 'write:misc', description: 'Change miscellaneous instance data.' },
    ],
  },
  {
    id: 'admin',
    label: 'Administration',
    description: 'Only grant these to scripts that truly need instance control.',
    scopes: [
      {
        id: 'read:admin',
        label: 'read:admin',
        description: 'Read instance administration data.',
      },
      {
        id: 'write:admin',
        label: 'write:admin',
        description: 'Administer this instance. Dangerous.',
      },
      {
        id: 'all',
        label: 'all',
        description: 'Full access to everything the account can do. Dangerous.',
      },
    ],
  },
];

const TOKEN_SCOPE_LABELS: ReadonlyMap<string, string> = new Map(
  TOKEN_SCOPE_GROUPS.flatMap((group) =>
    group.scopes.map((scope) => [scope.id, scope.label] as const),
  ),
);

export function tokenScopeLabel(id: string): string {
  return TOKEN_SCOPE_LABELS.get(id) ?? id;
}

function finiteId(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

export function normalizePersonalAccessToken(raw: unknown): PersonalAccessToken | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = finiteId(record.id);
  const name = trimmedString(record.name).trim();
  const createdAt = trimmedString(record.createdAt);
  if (id === null || name.length === 0 || createdAt.length === 0) return null;
  const scopes = Array.isArray(record.scopes)
    ? record.scopes.filter((scope): scope is string => typeof scope === 'string')
    : [];
  return {
    id,
    name,
    scopes,
    createdAt,
    lastUsedAt: stringOrNull(record.lastUsedAt),
  };
}

/**
 * The shared contract does not define a token-list envelope, so the client
 * accepts both a bare array (Forgejo style) and `{ items: [...] }`. `null`
 * means the payload was not a list at all.
 */
export function normalizeTokenList(raw: unknown): PersonalAccessToken[] | null {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : null;
  if (!rows) return null;
  return sortTokens(
    rows
      .map((row) => normalizePersonalAccessToken(row))
      .filter((row): row is PersonalAccessToken => row !== null),
  );
}

export function sortTokens(tokens: ReadonlyArray<PersonalAccessToken>): PersonalAccessToken[] {
  return [...tokens].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    return right.id - left.id;
  });
}

export interface TokenDraft {
  name: string;
  scopes: string[];
}

export interface TokenDraftErrors {
  name?: string;
  scopes?: string;
}

export function validateTokenDraft(draft: TokenDraft): TokenDraftErrors {
  const errors: TokenDraftErrors = {};
  const name = draft.name.trim();
  if (name.length < 3) errors.name = 'Enter a name with at least 3 characters.';
  else if (name.length > 64) errors.name = 'Keep the token name under 64 characters.';
  if (draft.scopes.length === 0) {
    errors.scopes = 'Select at least one scope. Tokens must use least privilege.';
  } else {
    const invalid = draft.scopes.find((scope) => scope.trim().length === 0);
    if (invalid !== undefined) errors.scopes = 'Scope identifiers cannot be empty.';
  }
  return errors;
}

/**
 * Builds the create request. `scopes` is omitted entirely when nothing is
 * selected, which asks the server for Forgejo's default scope set.
 */
export function buildCreateTokenRequest(draft: TokenDraft): CreatePersonalAccessTokenRequest {
  const request: CreatePersonalAccessTokenRequest = { name: draft.name.trim(), scopes: [] };
  request.scopes = Array.from(
    new Set(draft.scopes.map((scope) => scope.trim()).filter((scope) => scope.length > 0)),
  );
  return request;
}

export function normalizeCreatedToken(raw: unknown): CreatePersonalAccessTokenResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const token = trimmedString(record.token);
  if (token.length === 0) return null;
  const accessToken = normalizePersonalAccessToken(record.accessToken);
  if (!accessToken) return null;
  return { token, accessToken };
}

export function tokenStats(tokens: ReadonlyArray<PersonalAccessToken>): {
  total: number;
  scopes: number;
  used: number;
} {
  let scopes = 0;
  let used = 0;
  for (const token of tokens) {
    scopes += token.scopes.length;
    if (token.lastUsedAt) used += 1;
  }
  return { total: tokens.length, scopes, used };
}

/** Display mask for a one-time token while it is hidden on screen. */
export function maskTokenValue(token: string): string {
  if (token.length <= 8) return '•'.repeat(Math.max(8, token.length));
  return `${token.slice(0, 8)}${'•'.repeat(24)}`;
}

/** First `max` scopes plus the number hidden behind a “+N” chip. */
export function visibleTokenScopes(
  scopes: ReadonlyArray<string>,
  max = 4,
): { visible: string[]; hidden: number } {
  const visible = scopes.slice(0, Math.max(0, max));
  return { visible, hidden: Math.max(0, scopes.length - visible.length) };
}
