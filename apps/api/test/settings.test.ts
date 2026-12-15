import { describe, expect, it } from 'vitest'
import type { PersonalAccessToken, UserSettings } from '@forgelite/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeForgejo,
} from './helpers.js'

/**
 * Settings slice tests: profile mapping/partial update and personal access
 * tokens. Routes are registered in `src/app.ts`, so these exercise the real
 * full-app pipeline (session loading, Origin/CSRF, error contract, no-store).
 */

const USER_PATH = '/api/v1/user'
const USER_SETTINGS_PATH = '/api/v1/user/settings'
const TOKENS_PATH = '/api/v1/users/alice/tokens'
const TOKEN_VALUE = 'flt_ONE_TIME_TOKEN_VALUE_do_not_leak'

const forgejoUser = {
  id: 42,
  login: 'alice',
  full_name: 'Alice Example',
  email: 'alice@example.test',
  avatar_url: 'https://git.example.test/avatars/alice',
  is_admin: false,
}

const forgejoSettings = {
  full_name: 'Alice A. Example',
  description: 'Builds distributed systems.',
  location: 'Oslo',
  website: 'https://alice.example.test',
  pronouns: 'she/her',
  language: 'en',
  theme: 'forgejo-auto',
}

const rawTokenList = [
  {
    id: 11,
    name: 'laptop-cli',
    scopes: ['read:repository', 'write:issue'],
    created_at: '2026-12-01T09:00:00Z',
    // These upstream fields must never reach the response.
    sha1: 'SHOULD-NOT-LEAK-HASH',
    token_last_eight: 'abcd1234',
  },
  {
    id: 12,
    name: 'ci-deploy',
    scopes: ['write:repository'],
    created_at: '2026-12-02T09:00:00Z',
  },
]

const createdTokenResponse = {
  id: 13,
  name: 'new-token',
  scopes: ['read:repository'],
  created_at: '2026-12-15T10:00:00Z',
  sha1: TOKEN_VALUE,
  token_last_eight: 'wxyz9876',
}

const sessionHeaders = (session: { cookieName: string; cookieValue: string }) => ({
  cookie: sessionCookieHeader(session),
})

const jsonHeaders = (session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) => ({
  ...sessionHeaders(session),
  'x-csrf-token': session.csrfToken,
  'content-type': 'application/json',
})

function callsTo(fake: FakeForgejo, method: string, pathname: string) {
  return fake.calls.filter((call) => call.method === method && call.url.pathname === pathname)
}

describe('GET /api/settings/profile', () => {
  it('merges /user and /user/settings into UserSettings', async () => {
    const { app, config, store, fake } = await buildTestApp([
      { method: 'GET', path: USER_PATH, respond: () => jsonResponse(forgejoUser) },
      {
        method: 'GET',
        path: USER_SETTINGS_PATH,
        respond: () => jsonResponse(forgejoSettings),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/settings/profile',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as UserSettings
    expect(body).toEqual({
      login: 'alice',
      fullName: 'Alice A. Example',
      email: 'alice@example.test',
      bio: 'Builds distributed systems.',
        location: 'Oslo',
      website: 'https://alice.example.test',
      avatarUrl: 'https://git.example.test/avatars/alice',
    })

    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('rejects unauthenticated requests', async () => {
    const { app, fake } = await buildTestApp([])
    const response = await app.inject({ method: 'GET', url: '/api/settings/profile' })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in to continue.' },
    })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

describe('PATCH /api/settings/profile', () => {
  it('sends only provided fields and maps the updated settings', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'PATCH',
        path: USER_SETTINGS_PATH,
        respond: () =>
          jsonResponse({
            ...forgejoSettings,
            full_name: 'Alice B. Example',
            description: 'Now with a bio.',
            location: 'Bergen',
            website: 'https://new.example.test',
          }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: {
        fullName: 'Alice B. Example',
        bio: 'Now with a bio.',
        location: 'Bergen',
        website: 'https://new.example.test',
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as UserSettings
    expect(body).toMatchObject({
      login: 'alice',
      fullName: 'Alice B. Example',
      bio: 'Now with a bio.',
      location: 'Bergen',
      website: 'https://new.example.test',
      // Unchanged identity fields come from the verified session.
      email: 'alice@example.test',
      avatarUrl: 'https://git.example.test/avatars/alice',
    })

    const patchCall = callsTo(fake, 'PATCH', USER_SETTINGS_PATH)[0]
    expect(JSON.parse(patchCall?.body ?? '{}')).toEqual({
      full_name: 'Alice B. Example',
      description: 'Now with a bio.',
      location: 'Bergen',
      website: 'https://new.example.test',
    })
    expect(patchCall?.headers['x-webauth-user']).toBe('alice')
    expect(patchCall?.headers.authorization).toBeUndefined()
    expect(patchCall?.headers.cookie).toBeUndefined()
    await app.close()
  })

  it('allows clearing fields with empty strings and omits untouched fields', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'PATCH',
        path: USER_SETTINGS_PATH,
        respond: () => jsonResponse({ ...forgejoSettings, description: '', website: '' }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: { bio: '', website: '' },
    })
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(callsTo(fake, 'PATCH', USER_SETTINGS_PATH)[0]?.body ?? '{}')).toEqual({
      description: '',
      website: '',
    })
    await app.close()
  })

  it('requires CSRF and validates bounded/URL fields', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'PATCH',
        path: USER_SETTINGS_PATH,
        respond: () => jsonResponse(forgejoSettings),
      },
    ])
    const session = await createTestSession(config, store)

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: sessionHeaders(session),
      payload: { fullName: 'Alice' },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json().error.code).toBe('csrf_invalid')
    expect(fake.calls).toHaveLength(0)

    for (const website of ['javascript:alert(1)', 'ftp://example.test', 'not a url']) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/settings/profile',
        headers: jsonHeaders(session),
        payload: { website },
      })
      expect(response.statusCode, website).toBe(400)
      expect(response.json().error.code).toBe('validation_failed')
      expect(response.json().error.fieldErrors.website).toBeDefined()
    }

    const tooLong = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: { bio: 'x'.repeat(256) },
    })
    expect(tooLong.statusCode).toBe(400)
    expect(tooLong.json().error.fieldErrors.bio).toBeDefined()

    // An empty body has nothing to update.
    const empty = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: {},
    })
    expect(empty.statusCode).toBe(400)
    expect(empty.json().error.code).toBe('validation_failed')

    // Unknown fields are rejected rather than silently ignored.
    const unknown = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: { email: 'new@example.test' },
    })
    expect(unknown.statusCode).toBe(400)

    // Company-only updates cannot be persisted by Forgejo; say so explicitly.
    const companyOnly = await app.inject({
      method: 'PATCH',
      url: '/api/settings/profile',
      headers: jsonHeaders(session),
      payload: { company: 'Nimbus Labs' },
    })
    expect(companyOnly.statusCode).toBe(400)
    expect(companyOnly.json().error.code).toBe('validation_failed')

    // None of the rejected requests reached Forgejo.
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

describe('personal access tokens', () => {
  it('lists tokens by id/name/scopes without leaking token material', async () => {
    const { app, config, store, fake } = await buildTestApp([
      { method: 'GET', path: TOKENS_PATH, respond: () => jsonResponse(rawTokenList) },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/settings/tokens',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const items = response.json() as PersonalAccessToken[]
    expect(items).toEqual([
      {
        id: 11,
        name: 'laptop-cli',
        scopes: ['read:repository', 'write:issue'],
        createdAt: '2026-12-01T09:00:00Z',
        lastUsedAt: null,
      },
      {
        id: 12,
        name: 'ci-deploy',
        scopes: ['write:repository'],
        createdAt: '2026-12-02T09:00:00Z',
        lastUsedAt: null,
      },
    ])
    expect(response.body).not.toContain('SHOULD-NOT-LEAK-HASH')
    expect(response.body).not.toContain('token_last_eight')
    expect(response.body).not.toContain('abcd1234')
    expect(callsTo(fake, 'GET', TOKENS_PATH)[0]?.url.searchParams.get('limit')).toBe('50')
    await app.close()
  })

  it('creates a token, returning the one-time value exactly once', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: TOKENS_PATH,
        respond: () => jsonResponse(createdTokenResponse, { status: 201 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: jsonHeaders(session),
      payload: { name: 'new-token', scopes: ['read:repository'] },
    })

    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json()).toEqual({
      token: TOKEN_VALUE,
      accessToken: {
        id: 13,
        name: 'new-token',
        scopes: ['read:repository'],
        createdAt: '2026-12-15T10:00:00Z',
        lastUsedAt: null,
      },
    })
    const postCall = callsTo(fake, 'POST', TOKENS_PATH)[0]
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      name: 'new-token',
      scopes: ['read:repository'],
    })
    await app.close()
  })

  it('requires an explicit scope instead of minting an all-scope token', async () => {
    const { app, config, store, fake } = await buildTestApp([])
    const session = await createTestSession(config, store)

    const missing = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: jsonHeaders(session),
      payload: { name: 'broad-token' },
    })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error.code).toBe('validation_failed')
    expect(typeof missing.json().error.fieldErrors.scopes).toBe('string')
    expect(callsTo(fake, 'POST', TOKENS_PATH)).toHaveLength(0)
    await app.close()
  })

  it('validates token names/scopes and fails closed when no token value is returned', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'POST',
        path: TOKENS_PATH,
        respond: () =>
          jsonResponse({ id: 14, name: 'x', scopes: ['all'], created_at: '2026-12-15T00:00:00Z' }),
      },
    ])
    const session = await createTestSession(config, store)

    const unknownScope = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: jsonHeaders(session),
      payload: { name: 'bad-scope', scopes: ['root:everything'] },
    })
    expect(unknownScope.statusCode).toBe(400)
    expect(unknownScope.json().error.fieldErrors.scopes).toContain('root:everything')

    const missingName = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: jsonHeaders(session),
      payload: { scopes: ['all'] },
    })
    expect(missingName.statusCode).toBe(400)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: sessionHeaders(session),
      payload: { name: 'x' },
    })
    expect(noCsrf.statusCode).toBe(403)

    // The upstream fixture omits sha1: the BFF must not invent a token value.
    const noValue = await app.inject({
      method: 'POST',
      url: '/api/settings/tokens',
      headers: jsonHeaders(session),
      payload: { name: 'x', scopes: ['read:repository'] },
    })
    expect(noValue.statusCode).toBe(502)
    expect(noValue.json()).toEqual({
      error: { code: 'upstream_invalid_response', message: expect.any(String) },
    })
    expect(noValue.body).not.toContain(TOKEN_VALUE)
    await app.close()
  })

  it('deletes a token by numeric id and validates the id', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'DELETE',
        path: `${TOKENS_PATH}/11`,
        respond: () => new Response(null, { status: 204 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'DELETE',
      url: '/api/settings/tokens/11',
      headers: { ...sessionHeaders(session), 'x-csrf-token': session.csrfToken },
    })
    expect(response.statusCode).toBe(204)
    expect(callsTo(fake, 'DELETE', `${TOKENS_PATH}/11`)).toHaveLength(1)

    for (const id of ['0', 'abc', '-1']) {
      const invalid = await app.inject({
        method: 'DELETE',
        url: `/api/settings/tokens/${id}`,
        headers: { ...sessionHeaders(session), 'x-csrf-token': session.csrfToken },
      })
      expect(invalid.statusCode, id).toBe(400)
      expect(invalid.json().error.code).toBe('invalid_token_id')
    }

    const noCsrf = await app.inject({
      method: 'DELETE',
      url: '/api/settings/tokens/11',
      headers: sessionHeaders(session),
    })
    expect(noCsrf.statusCode).toBe(403)
    await app.close()
  })
})
