import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type {
  CreatePersonalAccessTokenResponse,
  PersonalAccessToken,
  UserSettings,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import type { AuthenticatedSession } from '../auth/sessions.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { asArray } from '../forgejo/mappers.js'
import type { ForgejoUser } from '../forgejo/types.js'
import type { ForgejoClient } from '../forgejo/client.js'
import {
  PERSONAL_ACCESS_TOKEN_SCOPES,
  isKnownPersonalAccessTokenScope,
  toCreatedPersonalAccessToken,
  toPersonalAccessToken,
  toUserSettings,
} from '../forgejo/settings.js'
import { parseJsonBody, readPositiveIdParam } from '../lib/request.js'

/**
 * Self-service account settings and personal access tokens.
 *
 * All calls run as the session's Forgejo identity (reverse-proxy header); no
 * OAuth token participates. Tokens are security-sensitive:
 *  - the raw token value exists only in the create response, is never logged,
 *    never cached and never persisted by the BFF;
 *  - API responses are explicitly `no-store`;
 *  - list/delete map by numeric token id.
 *
 * Forgejo has no "company" profile field (verified against 17.0.3 and the 18
 * dev line) and no token `last_used_at`; those contract fields are returned
 * empty/null rather than fabricated.
 */

const MAX_TOKENS = 50
const MAX_TOKEN_NAME_LENGTH = 100
const MAX_TOKEN_SCOPES = 20
const MAX_WEBSITE_LENGTH = 255

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

const websiteSchema = z
  .string()
  .trim()
  .max(MAX_WEBSITE_LENGTH, `The website must be at most ${MAX_WEBSITE_LENGTH} characters.`)
  .refine(isHttpUrlOrEmpty, 'The website must be empty or an http(s) URL.')

const updateProfileSchema = z
  .object({
    fullName: z.string().trim().max(100, 'The full name must be at most 100 characters.').optional(),
    bio: z.string().trim().max(255, 'The bio must be at most 255 characters.').optional(),
    location: z
      .string()
      .trim()
      .max(50, 'The location must be at most 50 characters.')
      .optional(),
    website: websiteSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one profile field is required.',
  })

const createTokenSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'A token name is required.')
      .max(MAX_TOKEN_NAME_LENGTH, `The token name must be at most ${MAX_TOKEN_NAME_LENGTH} characters.`)
      .refine((value) => !CONTROL_CHARS.test(value), 'The token name contains invalid characters.'),
    scopes: z
      .array(z.string().trim().min(1).max(50))
      .min(1)
      .max(MAX_TOKEN_SCOPES),
  })
  .strict()

type UpdateProfileBody = z.infer<typeof updateProfileSchema>
type CreateTokenBody = z.infer<typeof createTokenSchema>

export function registerSettingsRoutes(app: FastifyInstance, services: Services): void {
  // ── GET /api/settings/profile ─────────────────────────────────────────────
  app.get('/api/settings/profile', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const { rawUser, rawSettings } = await loadProfile(client)
    const body: UserSettings = toUserSettings(rawUser, rawSettings, sessionFallback(session))
    return body
  })

  // ── PATCH /api/settings/profile ──────────────────────────────────────────
  app.patch('/api/settings/profile', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const body = parseJsonBody<UpdateProfileBody>(request, updateProfileSchema)

    // Map only fields Forgejo actually supports; omitted fields stay untouched
    // (the upstream endpoint uses pointer semantics).
    const payload: Record<string, string> = {}
    if (body.fullName !== undefined) payload.full_name = body.fullName
    if (body.bio !== undefined) payload.description = body.bio
    if (body.location !== undefined) payload.location = body.location
    if (body.website !== undefined) payload.website = body.website

    if (Object.keys(payload).length === 0) {
      throw new ApiError(
        400,
        'validation_failed',
        'No updatable profile field was provided.',
      )
    }

    const rawSettings = await client.patch<unknown>('/user/settings', payload)
    // The patch response carries the editable profile fields; login/email/avatar
    // cannot be changed here, so the verified session values remain accurate.
    const merged = toUserSettings(
      {
        login: session.record.login,
        email: session.record.email ?? undefined,
        full_name: session.record.name,
        avatar_url: session.record.avatarUrl,
      },
      rawSettings,
      sessionFallback(session),
    )
    return merged
  })

  // ── GET /api/settings/tokens ─────────────────────────────────────────────
  app.get('/api/settings/tokens', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const raw = await client.get<unknown>(tokensPath(session.record.login), {
      limit: MAX_TOKENS,
      page: 1,
    })
    const items: PersonalAccessToken[] = []
    for (const entry of asArray<unknown>(raw)) {
      const token = toPersonalAccessToken(entry)
      if (token !== null) items.push(token)
    }
    return items
  })

  // ── POST /api/settings/tokens ────────────────────────────────────────────
  app.post('/api/settings/tokens', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const body = parseJsonBody<CreateTokenBody>(request, createTokenSchema)
    const scopes = resolveTokenScopes(body.scopes)

    const raw = await client.post<unknown>(tokensPath(session.record.login), {
      name: body.name,
      scopes,
    })
    const created: CreatePersonalAccessTokenResponse | null = toCreatedPersonalAccessToken(raw)
    if (created === null) {
      // Never return an empty/fake token; the raw value is shown exactly once.
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo did not return the new access token value. The token may have been created; list tokens and revoke it if needed.',
      )
    }
    // SECURITY: `created.token` is the one-time secret. It is returned here and
    // nowhere else: no logging, no caching, no persistence.
    reply.code(201)
    return created
  })

  // ── DELETE /api/settings/tokens/:id ──────────────────────────────────────
  app.delete('/api/settings/tokens/:id', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const id = readPositiveIdParam(
      request.params,
      'id',
      'invalid_token_id',
      'The access token id must be a positive integer.',
    )
    const client = services.forgejo({ login: session.record.login })
    await client.delete<unknown>(`${tokensPath(session.record.login)}/${id}`)
    reply.code(204)
    return reply.send()
  })
}

/** Load the signed-in user's profile and editable settings concurrently. */
async function loadProfile(
  client: ForgejoClient,
): Promise<{ rawUser: ForgejoUser; rawSettings: unknown }> {
  const [user, settings] = await Promise.all([
    client.get<ForgejoUser>('/user'),
    client.get<unknown>('/user/settings'),
  ])
  if (typeof user !== 'object' || user === null) {
    throw new ApiError(
      502,
      'upstream_invalid_response',
      'Forgejo returned an unexpected account response.',
    )
  }
  return { rawUser: user, rawSettings: settings }
}

function sessionFallback(session: AuthenticatedSession): {
  login: string
  name: string
  email: string | null
  avatarUrl: string
} {
  return {
    login: session.record.login,
    name: session.record.name,
    email: session.record.email,
    avatarUrl: session.record.avatarUrl,
  }
}

function tokensPath(login: string): string {
  return `/users/${encodeURIComponent(login)}/tokens`
}

/**
 * Validate scope names against Forgejo's vocabulary and de-duplicate them.
 * Forgejo rejects an empty scope list, so an omitted list falls back to the
 * broadest grant (`all`) to keep the contract's "omit for the default scope
 * set" behaviour working. Clients that care about least privilege should send
 * explicit scopes; the web UI should always do so.
 */
function resolveTokenScopes(requested: string[] | undefined): string[] {
  if (requested === undefined || requested.length === 0) {
    throw new ApiError(400, 'validation_failed', 'The request body is not valid.', {
      scopes: 'Select at least one access token scope.',
    })
  }
  const scopes = requested
  const unknown = scopes.filter((scope) => !isKnownPersonalAccessTokenScope(scope))
  if (unknown.length > 0) {
    throw new ApiError(
      400,
      'validation_failed',
      'The request body is not valid.',
      {
        scopes: `Unknown access token scope(s): ${unknown.join(', ')}. Allowed values: ${PERSONAL_ACCESS_TOKEN_SCOPES.join(', ')}.`,
      },
    )
  }
  return [...new Set(scopes)]
}

/** Empty clears the website; otherwise require an absolute http(s) URL. */
function isHttpUrlOrEmpty(value: string): boolean {
  if (value.length === 0) return true
  if (value.length > MAX_WEBSITE_LENGTH) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
