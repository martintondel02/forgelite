/**
 * Forgejo account-settings and personal-access-token DTOs/mappers.
 *
 * Security notes:
 *  - The API's `AccessToken.sha1` field carries the **raw token value** exactly
 *    once, in the create response. It is read only there; list mapping never
 *    touches it, and nothing here stores or logs it.
 *  - Forgejo has no field for a personal-profile "company" (verified against
 *    17.0.3 structs and the 18 dev line) and no `last_used_at` on access
 *    tokens. Those contract fields are returned empty/null instead of invented.
 */

import type {
  CreatePersonalAccessTokenResponse,
  PersonalAccessToken,
  UserSettings,
} from '@forgelite/shared'
import { nonEmptyString } from './mappers.js'
import type { ForgejoUser } from './types.js'

/** Raw `UserSettings` from `GET/PATCH /user/settings`. */
export interface ForgejoUserSettingsDto {
  full_name?: string
  description?: string
  location?: string
  website?: string
  pronouns?: string
  language?: string
}

/** Raw `AccessToken` from `GET/POST /users/{login}/tokens`. */
export interface ForgejoAccessTokenDto {
  id?: number
  name?: string
  scopes?: string[]
  created_at?: string
  /** One-time raw token value; present only in the create response. */
  sha1?: string
}

/** Forgejo's access-token scope vocabulary (models/auth/access_token_scope.go). */
export const PERSONAL_ACCESS_TOKEN_SCOPES = [
  'all',
  'public-only',
  'read:activitypub',
  'write:activitypub',
  'read:admin',
  'write:admin',
  'read:misc',
  'write:misc',
  'read:notification',
  'write:notification',
  'read:organization',
  'write:organization',
  'read:package',
  'write:package',
  'read:issue',
  'write:issue',
  'read:repository',
  'write:repository',
  'read:user',
  'write:user',
] as const

const PERSONAL_ACCESS_TOKEN_SCOPE_SET: ReadonlySet<string> = new Set(PERSONAL_ACCESS_TOKEN_SCOPES)

export function isKnownPersonalAccessTokenScope(value: string): boolean {
  return PERSONAL_ACCESS_TOKEN_SCOPE_SET.has(value)
}

export interface UserSettingsFallback {
  login: string
  name: string
  email: string | null
  avatarUrl: string
}

/**
 * Merge `GET /user` with `GET /user/settings`. The settings endpoint is the
 * editable source for full name/bio/location/website; `/user` supplies the
 * immutable login/email/avatar and is a fallback for profile fields.
 */
export function toUserSettings(
  rawUser: ForgejoUser | null | undefined,
  rawSettings: unknown,
  fallback: UserSettingsFallback,
): UserSettings {
  const settings = isRecord(rawSettings) ? rawSettings : {}
  const user = isRecord(rawUser) ? rawUser : ({} as ForgejoUser)

  return {
    login: nonEmptyString(user.login) ?? fallback.login,
    fullName:
      nonEmptyString(settings.full_name) ??
      nonEmptyString(user.full_name) ??
      fallback.name,
    email: nonEmptyString(user.email) ?? fallback.email,
    bio: nonEmptyString(settings.description) ?? nonEmptyString(user.description) ?? '',
    location: nonEmptyString(settings.location) ?? nonEmptyString(user.location) ?? '',
    website: nonEmptyString(settings.website) ?? nonEmptyString(user.website) ?? '',
    avatarUrl: nonEmptyString(user.avatar_url) ?? fallback.avatarUrl,
  }
}

/**
 * Map a listed access token. Deliberately reads only the safe fields: the
 * one-time raw value (`sha1`) and `token_last_eight` are never copied.
 */
export function toPersonalAccessToken(raw: unknown): PersonalAccessToken | null {
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  if (id === null) return null

  const scopes = toNonEmptyStringArray(raw.scopes)
  return {
    id,
    name: nonEmptyString(raw.name) ?? '',
    scopes,
    createdAt: nonEmptyString(raw.created_at) ?? '',
    // Forgejo's AccessToken DTO has no last-used timestamp.
    lastUsedAt: null,
  }
}

/**
 * Map a create-token response. Returns null when Forgejo did not include the
 * one-time token value; callers must treat that as an upstream protocol error
 * rather than returning an empty token.
 */
export function toCreatedPersonalAccessToken(
  raw: unknown,
): CreatePersonalAccessTokenResponse | null {
  if (!isRecord(raw)) return null
  const accessToken = toPersonalAccessToken(raw)
  const token = nonEmptyString(raw.sha1)
  if (accessToken === null || token === null) return null
  return { token, accessToken }
}

function toNonEmptyStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const strings: string[] = []
  for (const entry of value) {
    const text = nonEmptyString(entry)
    if (text !== null && !strings.includes(text)) strings.push(text)
  }
  return strings
}

function toPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
