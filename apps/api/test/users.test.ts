import { describe, expect, it } from 'vitest'
import type { ForgeLiteUserProfile } from '@forgelite/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

const aliceUser = {
  id: 7,
  login: 'alice',
  full_name: 'Alice Example',
  email: 'alice@example.test',
  avatar_url: 'https://git.example.test/a/alice',
  description: 'Maintainer of the sync engine',
  company: 'Acme',
  location: 'Oslo',
  website: 'https://alice.example.test',
  followers_count: 42,
  following_count: 3,
}

const bobUser = {
  id: 8,
  login: 'bob',
  full_name: 'Bob Example',
  email: 'bob@example.test',
  avatar_url: 'https://git.example.test/a/bob',
  followers_count: 1,
  following_count: 0,
}

const alicePublicRepo = {
  id: 21,
  owner: { login: 'alice', avatar_url: 'https://git.example.test/a/alice' },
  name: 'dotfiles',
  full_name: 'alice/dotfiles',
  description: 'Public dotfiles',
  private: false,
  empty: false,
  default_branch: 'main',
  html_url: 'https://git.example.test/alice/dotfiles',
  updated_at: '2026-12-15T00:00:00Z',
}

const alicePrivateRepo = {
  ...alicePublicRepo,
  id: 22,
  name: 'secret',
  full_name: 'alice/secret',
  private: true,
}

const bobPublicRepo = {
  ...alicePublicRepo,
  id: 31,
  owner: { login: 'bob', avatar_url: 'https://git.example.test/a/bob' },
  name: 'notes',
  full_name: 'bob/notes',
}

function profileRoutes(): FakeRoute[] {
  return [
    { method: 'GET', path: '/api/v1/users/alice', respond: () => jsonResponse(aliceUser) },
    {
      method: 'GET',
      path: '/api/v1/users/alice/repos',
      respond: () =>
        jsonResponse([alicePublicRepo, alicePrivateRepo], { headers: { 'x-total-count': '2' } }),
    },
    {
      method: 'GET',
      path: '/api/v1/orgs/alice',
      respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
    },
    { method: 'GET', path: '/api/v1/users/bob', respond: () => jsonResponse(bobUser) },
    {
      method: 'GET',
      path: '/api/v1/users/bob/repos',
      respond: () => jsonResponse([bobPublicRepo], { headers: { 'x-total-count': '1' } }),
    },
    {
      method: 'GET',
      path: '/api/v1/orgs/bob',
      respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
    },
    {
      method: 'GET',
      path: '/api/v1/users/missing',
      respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
    },
  ]
}

describe('public user profile', () => {
  it('maps the signed-in user’s own profile with public repositories only', async () => {
    const { app, config, store, fake } = await buildTestApp(profileRoutes())
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/users/alice',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const profile = response.json() as ForgeLiteUserProfile

    expect(profile.user).toEqual({
      login: 'alice',
      name: 'Alice Example',
      email: 'alice@example.test',
      avatarUrl: 'https://git.example.test/a/alice',
      isAdmin: false,
    })
    expect(profile).toMatchObject({
      bio: 'Maintainer of the sync engine',
      company: 'Acme',
      location: 'Oslo',
      website: 'https://alice.example.test',
      followers: 42,
      following: 3,
      publicRepos: 1,
    })
    expect(profile.repositories).toHaveLength(1)
    expect(profile.repositories[0]).toMatchObject({
      fullName: 'alice/dotfiles',
      owner: { login: 'alice', type: 'user' },
      cloneUrl: 'https://git.example.test/alice/dotfiles.git',
      sshUrl: 'ssh://git@git.example.test:2222/alice/dotfiles.git',
    })
    // Private repositories never leak into a public profile response.
    expect(JSON.stringify(profile)).not.toContain('alice/secret')

    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('hides another account’s email on their public profile', async () => {
    const { app, config, store } = await buildTestApp(profileRoutes())
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/users/bob',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const profile = response.json() as ForgeLiteUserProfile
    expect(profile.user).toMatchObject({
      login: 'bob',
      name: 'Bob Example',
      email: null,
      avatarUrl: 'https://git.example.test/a/bob',
    })
    expect(profile.repositories.map((repo) => repo.fullName)).toEqual(['bob/notes'])
    expect(profile.followers).toBe(1)
    expect(profile.following).toBe(0)
    expect(JSON.stringify(profile)).not.toContain('bob@example.test')
    await app.close()
  })

  it('requires a session, validates the login and maps 404 upstream errors', async () => {
    const { app, config, store } = await buildTestApp(profileRoutes())
    const session = await createTestSession(config, store)

    const unauthenticated = await app.inject({ method: 'GET', url: '/api/users/alice' })
    expect(unauthenticated.statusCode).toBe(401)

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/users/bad%20login',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: { code: 'invalid_login' } })

    const missing = await app.inject({
      method: 'GET',
      url: '/api/users/missing',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({
      error: { code: 'not_found', message: 'The requested resource was not found.', upstreamStatus: 404 },
    })
    await app.close()
  })
})
