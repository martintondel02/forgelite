import { describe, expect, it } from 'vitest'
import type { SearchResponse } from '@forgelite/shared'
import { registerSearchRoutes } from '../src/routes/search.js'
import { buildMinimalTestApp } from './minimal-app.js'
import {
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

// ── Fixtures ────────────────────────────────────────────────────────────────

const repoAcme = {
  id: 11,
  owner: { login: 'acme', avatar_url: 'https://git.example.test/a/acme' },
  name: 'proj',
  full_name: 'acme/proj',
  description: 'A project',
  private: false,
  html_url: 'https://git.example.test/acme/proj',
  updated_at: '2026-12-15T00:00:00Z',
}

const repoDuplicate = { ...repoAcme }

const issueHit = {
  id: 301,
  number: 3,
  title: 'Fix sync bug',
  state: 'open',
  user: { login: 'alice' },
  repository: { full_name: 'acme/proj' },
  html_url: 'https://git.example.test/acme/proj/issues/3',
  created_at: '2026-12-10T09:00:00Z',
  updated_at: '2026-12-14T12:00:00Z',
}

const pullHit = {
  id: 401,
  number: 7,
  title: 'Add transport retries',
  state: 'closed',
  user: { login: 'bob' },
  repository: { full_name: 'acme/proj' },
  pull_request: { merged: true, merged_at: '2026-12-09T10:00:00Z' },
  html_url: 'https://git.example.test/acme/proj/pulls/7',
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-09T10:00:00Z',
}

const userAlice = {
  id: 42,
  login: 'alice',
  full_name: 'Alice Example',
  avatar_url: 'https://git.example.test/a/alice',
}

interface SearchRouteOptions {
  repositories?: (url: URL) => Response
  issues?: (url: URL) => Response
  pulls?: (url: URL) => Response
  users?: (url: URL) => Response
}

function searchRoutes(options: SearchRouteOptions = {}): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: (url) => url.pathname === '/api/v1/repos/search',
      respond:
        options.repositories ??
        (() => jsonResponse({ ok: true, data: [repoAcme, repoDuplicate] })),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === '/api/v1/repos/issues/search',
      respond: (url) => {
        if (url.searchParams.get('type') === 'pulls') {
          return options.pulls?.(url) ?? jsonResponse([pullHit])
        }
        return options.issues?.(url) ?? jsonResponse([issueHit])
      },
    },
    {
      method: 'GET',
      path: (url) => url.pathname === '/api/v1/users/search',
      respond: options.users ?? (() => jsonResponse({ ok: true, data: [userAlice] })),
    },
  ]
}

function expectSanitizedUpstreamCalls(calls: { headers: Record<string, string> }[]): void {
  for (const call of calls) {
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
  }
}

// ── GET /api/search ─────────────────────────────────────────────────────────

describe('GET /api/search', () => {
  it('aggregates repositories, pulls, issues and users with app-relative hrefs', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      searchRoutes(),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync%20bug&limit=8',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    expect(String(response.headers['content-type'])).toContain('application/json')
    const body = response.json() as SearchResponse

    expect(body.query).toBe('sync bug')
    expect(body.truncated).toBe(false)
    expect(body.generatedAt).toMatch(/Z$/)

    // Duplicate repository hits are deduplicated by stable id.
    const repositories = body.items.filter((item) => item.kind === 'repository')
    expect(repositories).toHaveLength(1)
    expect(repositories[0]).toEqual({
      id: 'repository:acme/proj',
      kind: 'repository',
      title: 'acme/proj',
      subtitle: 'A project',
      href: '/repos/acme/proj',
      meta: 'Public',
      avatarUrl: 'https://git.example.test/a/acme',
    })

    const pulls = body.items.filter((item) => item.kind === 'pull')
    expect(pulls).toHaveLength(1)
    expect(pulls[0]).toMatchObject({
      id: 'pull:acme/proj#7',
      title: 'Add transport retries',
      subtitle: 'acme/proj#7',
      href: '/repos/acme/proj/pull/7',
      meta: 'Closed',
    })

    const issues = body.items.filter((item) => item.kind === 'issue')
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      id: 'issue:acme/proj#3',
      title: 'Fix sync bug',
      subtitle: 'acme/proj#3',
      href: '/repos/acme/proj/issues/3',
      meta: 'Open',
    })

    const users = body.items.filter((item) => item.kind === 'user')
    expect(users).toEqual([
      {
        id: 'user:alice',
        kind: 'user',
        title: 'Alice Example',
        subtitle: '@alice',
        href: '/users/alice',
        avatarUrl: 'https://git.example.test/a/alice',
      },
    ])

    // Nothing links off-site; the SPA router owns every href.
    for (const item of body.items) {
      expect(item.href.startsWith('/')).toBe(true)
      expect(item.href.startsWith('//')).toBe(false)
    }

    // Every group was queried in parallel with the trimmed query and 1 extra
    // item so truncation can be detected without guessing.
    expect(
      fake.calls.filter((call) => call.url.searchParams.get('q') === 'sync bug'),
    ).toHaveLength(4)
    for (const call of fake.calls) {
      expect(call.url.searchParams.get('limit')).toBe('9')
    }
    const issueCall = fake.calls.find(
      (call) =>
        call.url.pathname === '/api/v1/repos/issues/search' &&
        call.url.searchParams.get('type') === 'issues',
    )
    expect(issueCall?.url.searchParams.get('state')).toBe('all')
    const pullCall = fake.calls.find(
      (call) =>
        call.url.pathname === '/api/v1/repos/issues/search' &&
        call.url.searchParams.get('type') === 'pulls',
    )
    expect(pullCall?.url.searchParams.get('state')).toBe('all')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('caps the merged list at limit and marks it truncated when more results exist', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      searchRoutes(),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=2',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.items).toHaveLength(2)
    expect(body.truncated).toBe(true)
    // Round-robin keeps categories mixed instead of one group starving the rest.
    expect(body.items.map((item) => item.kind)).toEqual(['repository', 'pull'])
    await app.close()
  })

  it('clamps the limit to the 1..20 bound', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      searchRoutes(),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=50',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect((response.json() as SearchResponse).items.length).toBeLessThanOrEqual(20)
    for (const call of fake.calls) {
      expect(call.url.searchParams.get('limit')).toBe('21')
    }
    await app.close()
  })

  it('derives issue repository/href from the HTML URL when the search hit omits it', async () => {
    const issueFromUrl = {
      id: 302,
      number: 4,
      title: 'Fix from URL',
      state: 'open',
      html_url: 'https://git.example.test/acme/proj/issues/4',
    }
    const unidentified = { id: 303, number: 5, title: 'No repository anywhere' }
    const malformedRepo = { id: 99 }
    const { app, config, store } = await buildMinimalTestApp(
      searchRoutes({
        repositories: () => jsonResponse({ ok: true, data: [malformedRepo] }),
        issues: () => jsonResponse([issueFromUrl, unidentified]),
        pulls: () => jsonResponse([]),
        users: () => jsonResponse({ ok: true, data: [{ id: 1, full_name: 'No login' }] }),
      }),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=fix&limit=8',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({
      kind: 'issue',
      title: 'Fix from URL',
      subtitle: 'acme/proj#4',
      href: '/repos/acme/proj/issues/4',
    })
    await app.close()
  })

  it('does not double-count a pull request returned by the issues type', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      searchRoutes({
        repositories: () => jsonResponse({ ok: true, data: [] }),
        issues: () => jsonResponse([issueHit, pullHit]),
        pulls: () => jsonResponse([pullHit]),
        users: () => jsonResponse({ ok: true, data: [] }),
      }),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=10',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.items.filter((item) => item.kind === 'pull')).toHaveLength(1)
    expect(body.items.filter((item) => item.kind === 'issue')).toHaveLength(1)
    expect(body.items).toHaveLength(2)
    await app.close()
  })

  it('returns the other groups and flags truncation when one upstream search fails', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      searchRoutes({
        users: () => jsonResponse({ message: 'search unavailable' }, { status: 500 }),
      }),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=8',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.items.map((item) => item.kind).sort()).toEqual([
      'issue',
      'pull',
      'repository',
    ])
    expect(body.truncated).toBe(true)
    expect(body.items.some((item) => item.kind === 'user')).toBe(false)
    await app.close()
  })

  it('surfaces an upstream error when every search group fails', async () => {
    const fail = () => jsonResponse({ message: 'search down' }, { status: 500 })
    const { app, config, store } = await buildMinimalTestApp(
      searchRoutes({ repositories: fail, issues: fail, pulls: fail, users: fail }),
      registerSearchRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=8',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({
      error: { code: 'upstream_unavailable', upstreamStatus: 500 },
    })
    await app.close()
  })

  it('validates the query and limit before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerSearchRoutes)
    const session = await createTestSession(config, store)
    const headers = { cookie: sessionCookieHeader(session) }

    const missing = await app.inject({ method: 'GET', url: '/api/search', headers })
    expect(missing.statusCode).toBe(400)
    expect(missing.json()).toMatchObject({
      error: { code: 'invalid_query', fieldErrors: { q: expect.any(String) } },
    })

    for (const query of ['a', '%20a%20', 'x'.repeat(201)]) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/search?q=${query}`,
        headers,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'invalid_query' } })
    }

    const badLimit = await app.inject({
      method: 'GET',
      url: '/api/search?q=sync&limit=0',
      headers,
    })
    expect(badLimit.statusCode).toBe(400)
    expect(badLimit.json()).toMatchObject({ error: { code: 'invalid_query' } })

    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('requires a session', async () => {
    const { app } = await buildMinimalTestApp([], registerSearchRoutes)
    const response = await app.inject({ method: 'GET', url: '/api/search?q=sync' })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'unauthenticated' } })
    await app.close()
  })
})
