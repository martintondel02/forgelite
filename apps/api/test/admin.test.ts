import { describe, expect, it } from 'vitest'
import type {
  AdminOverview,
  AdminRunnerListResponse,
  AdminUserListResponse,
} from '@forgelite/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeForgejo,
  type FakeRoute,
} from './helpers.js'

/**
 * Admin read-slice tests.
 *
 * Key security behaviour under test: every `/api/admin/*` request re-verifies
 * `is_admin` live against Forgejo (so a demoted admin with a still-valid
 * session is rejected), errors fail closed, emails are never exposed, and
 * responses are `no-store`.
 */

const USER_PATH = '/api/v1/user'
const ADMIN_USERS_PATH = '/api/v1/admin/users'
const RUNNERS_PATH = '/api/v1/admin/actions/runners'
const RUNNER_JOBS_PATH = '/api/v1/admin/actions/runners/jobs'
const REPO_SEARCH_PATH = '/api/v1/repos/search'
const ISSUE_SEARCH_PATH = '/api/v1/repos/issues/search'
const USERS_SEARCH_PATH = '/api/v1/users/search'

const liveAdmin = {
  id: 42,
  login: 'alice',
  full_name: 'Alice Example',
  email: 'alice@example.test',
  avatar_url: 'https://git.example.test/avatars/alice',
  is_admin: true,
}

const demotedAdmin = { ...liveAdmin, is_admin: false }

const adminUserRows = [
  {
    id: 42,
    login: 'alice',
    full_name: 'Alice Example',
    email: 'alice@example.test',
    is_admin: true,
    active: true,
    created: '2026-01-02T10:00:00Z',
  },
  {
    id: 43,
    login: 'bob',
    full_name: 'Bob Example',
    email: 'bob@example.test',
    is_admin: false,
    active: true,
    created: '2026-02-03T10:00:00Z',
  },
]

const runnerRows = [
  { id: 1, name: 'runner-a', status: 'active', labels: ['self-hosted', 'linux'], version: '12.4.0' },
  { id: 2, name: 'runner-b', status: 'idle', labels: ['self-hosted'], version: '12.4.0' },
  { id: 3, name: 'runner-c', status: 'offline', labels: [], version: '' },
  { id: 4, name: 'runner-d', status: 'mystery', labels: ['gpu'], version: undefined },
]

const sessionHeaders = (session: { cookieName: string; cookieValue: string }) => ({
  cookie: sessionCookieHeader(session),
})

function callsTo(fake: FakeForgejo, method: string, pathname: string) {
  return fake.calls.filter((call) => call.method === method && call.url.pathname === pathname)
}

/** Fake upstream routes used by the overview/admin-list tests. */
function adminRoutes(options: { user?: unknown; runnerTotal?: number } = {}): FakeRoute[] {
  const user = options.user ?? liveAdmin
  return [
    { method: 'GET', path: USER_PATH, respond: () => jsonResponse(user) },
    {
      method: 'GET',
      path: ADMIN_USERS_PATH,
      respond: () => jsonResponse([], { headers: { 'x-total-count': '7' } }),
    },
    {
      method: 'GET',
      path: REPO_SEARCH_PATH,
      respond: () => jsonResponse({ ok: true, data: [] }, { headers: { 'x-total-count': '12' } }),
    },
    {
      method: 'GET',
      path: (url) =>
        url.pathname === ISSUE_SEARCH_PATH && url.searchParams.get('type') === 'issues',
      respond: () => jsonResponse([], { headers: { 'x-total-count': '5' } }),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === ISSUE_SEARCH_PATH && url.searchParams.get('type') === 'pulls',
      respond: () => jsonResponse([], { headers: { 'x-total-count': '2' } }),
    },
    {
      method: 'GET',
      path: RUNNER_JOBS_PATH,
      respond: () =>
        jsonResponse([
          { id: 101, status: 'waiting' },
          { id: 102, status: 'running' },
          { id: 103, status: 'waiting' },
        ]),
    },
    {
      method: 'GET',
      path: RUNNERS_PATH,
      respond: () =>
        jsonResponse(runnerRows, {
          headers: { 'x-total-count': String(options.runnerTotal ?? runnerRows.length) },
        }),
    },
  ]
}

describe('admin authorisation', () => {
  it('rejects unauthenticated requests', async () => {
    const { app, fake } = await buildTestApp([])
    for (const url of [
      '/api/admin/overview',
      '/api/admin/users',
      '/api/admin/runners',
    ]) {
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode, url).toBe(401)
      expect(response.json().error.code).toBe('unauthenticated')
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('rejects non-admin sessions before contacting Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp([])
    const session = await createTestSession(config, store, { login: 'bob', isAdmin: false })
    for (const url of [
      '/api/admin/overview',
      '/api/admin/users',
      '/api/admin/runners',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: sessionHeaders(session),
      })
      expect(response.statusCode, url).toBe(403)
      expect(response.json()).toEqual({
        error: { code: 'forbidden', message: 'Administrator access is required.' },
      })
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('rejects a demoted admin whose session flag is still true (live re-verification)', async () => {
    const { app, config, store, fake } = await buildTestApp(adminRoutes({ user: demotedAdmin }))
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(403)
    expect(response.json().error.code).toBe('forbidden')
    // Only the live `/user` check ran; no admin data endpoint was touched.
    expect(callsTo(fake, 'GET', USER_PATH)).toHaveLength(1)
    expect(callsTo(fake, 'GET', ADMIN_USERS_PATH)).toHaveLength(0)
    expect(callsTo(fake, 'GET', RUNNER_JOBS_PATH)).toHaveLength(0)
    expect(fake.calls.every((call) => call.headers['x-webauth-user'] === 'alice')).toBe(true)
    expect(fake.calls.every((call) => call.headers.authorization === undefined)).toBe(true)
    expect(fake.calls.every((call) => call.headers.cookie === undefined)).toBe(true)
    await app.close()
  })

  it('fails closed when live admin verification errors', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'GET',
        path: USER_PATH,
        respond: () => jsonResponse({ message: 'boom' }, { status: 500 }),
      },
    ])
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: sessionHeaders(session),
    })
    expect(response.statusCode).toBe(502)
    expect(response.json().error.code).toBe('upstream_unavailable')
    expect(callsTo(fake, 'GET', ADMIN_USERS_PATH)).toHaveLength(0)
    await app.close()
  })
})

describe('GET /api/admin/overview', () => {
  it('aggregates upstream totals and bounded runner/job counts', async () => {
    const { app, config, store, fake } = await buildTestApp(adminRoutes())
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as AdminOverview
    expect(body).toEqual({
      users: 7,
      repositories: 12,
      issues: 5,
      pullRequests: 2,
      activeRunners: 2, // active + idle; offline/unknown excluded
      queuedJobs: 2, // waiting jobs; running excluded
      generatedAt: expect.stringMatching(/Z$/),
    })

    // Scope of the counts is explicit: open issues/PRs, visible repositories.
    const issueSearch = callsTo(fake, 'GET', ISSUE_SEARCH_PATH)
    expect(issueSearch).toHaveLength(2)
    for (const call of issueSearch) {
      expect(call.url.searchParams.get('state')).toBe('open')
      expect(call.url.searchParams.get('limit')).toBe('1')
    }
    expect(callsTo(fake, 'GET', RUNNERS_PATH)[0]?.url.searchParams.get('visible')).toBe('true')
    await app.close()
  })

  it('caches the live admin verification briefly but never the data', async () => {
    const { app, config, store, fake } = await buildTestApp(adminRoutes())
    const session = await createTestSession(config, store, { isAdmin: true })

    const first = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: sessionHeaders(session),
    })
    expect(first.statusCode).toBe(200)
    const second = await app.inject({
      method: 'GET',
      url: '/api/admin/runners',
      headers: sessionHeaders(session),
    })
    expect(second.statusCode).toBe(200)

    // The `/user` re-verification is cached for a short TTL per login; the
    // admin data itself is always re-read upstream.
    expect(callsTo(fake, 'GET', USER_PATH)).toHaveLength(1)
    expect(callsTo(fake, 'GET', RUNNERS_PATH)).toHaveLength(2)
    await app.close()
  })
})

describe('GET /api/admin/users', () => {
  it('lists users without exposing emails and maps fields', async () => {
    const routes: FakeRoute[] = [
      { method: 'GET', path: USER_PATH, respond: () => jsonResponse(liveAdmin) },
      {
        method: 'GET',
        path: ADMIN_USERS_PATH,
        respond: () => jsonResponse(adminUserRows, { headers: { 'x-total-count': '7' } }),
      },
    ]
    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as AdminUserListResponse
    expect(body.total).toBe(7)
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.items).toEqual([
      {
        id: 42,
        login: 'alice',
        fullName: 'Alice Example',
        isAdmin: true,
        active: true,
        createdAt: '2026-01-02T10:00:00Z',
      },
      {
        id: 43,
        login: 'bob',
        fullName: 'Bob Example',
        isAdmin: false,
        active: true,
        createdAt: '2026-02-03T10:00:00Z',
      },
    ])
    // No bulk PII in the response.
    expect(response.body).not.toContain('alice@example.test')
    expect(response.body).not.toContain('bob@example.test')

    const call = callsTo(fake, 'GET', ADMIN_USERS_PATH)[0]
    expect(call?.url.searchParams.get('page')).toBe('1')
    expect(call?.url.searchParams.get('limit')).toBe('20')
    await app.close()
  })

  it('uses the user search endpoint for a free-text query', async () => {
    const routes: FakeRoute[] = [
      { method: 'GET', path: USER_PATH, respond: () => jsonResponse(liveAdmin) },
      {
        method: 'GET',
        path: USERS_SEARCH_PATH,
        respond: () =>
          jsonResponse({ ok: true, data: adminUserRows }, { headers: { 'x-total-count': '2' } }),
      },
    ]
    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/users?query=ali&page=2&limit=10',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as AdminUserListResponse
    expect(body.total).toBe(2)
    expect(body.items).toHaveLength(2)
    const call = callsTo(fake, 'GET', USERS_SEARCH_PATH)[0]
    expect(call?.url.searchParams.get('q')).toBe('ali')
    expect(call?.url.searchParams.get('page')).toBe('2')
    expect(call?.url.searchParams.get('limit')).toBe('10')
    await app.close()
  })

  it('validates query/pagination bounds before returning data', async () => {
    const { app, config, store } = await buildTestApp(adminRoutes())
    const session = await createTestSession(config, store, { isAdmin: true })

    const tooLongQuery = await app.inject({
      method: 'GET',
      url: `/api/admin/users?query=${'x'.repeat(101)}`,
      headers: sessionHeaders(session),
    })
    expect(tooLongQuery.statusCode).toBe(400)
    expect(tooLongQuery.json().error.code).toBe('invalid_query')

    for (const query of ['page=0', 'page=abc', 'limit=abc']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/users?${query}`,
        headers: sessionHeaders(session),
      })
      expect(response.statusCode, query).toBe(400)
      expect(response.json().error.code).toBe('invalid_query')
    }
    await app.close()
  })
})

describe('GET /api/admin/runners', () => {
  it('maps runner status, labels and version without inventing fields', async () => {
    const { app, config, store, fake } = await buildTestApp(adminRoutes())
    const session = await createTestSession(config, store, { isAdmin: true })

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/runners',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as AdminRunnerListResponse
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.items).toEqual([
      {
        id: 1,
        name: 'runner-a',
        status: 'online',
        labels: ['self-hosted', 'linux'],
        lastOnlineAt: null,
        version: '12.4.0',
      },
      {
        id: 2,
        name: 'runner-b',
        status: 'online',
        labels: ['self-hosted'],
        lastOnlineAt: null,
        version: '12.4.0',
      },
      {
        id: 3,
        name: 'runner-c',
        status: 'offline',
        labels: [],
        lastOnlineAt: null,
        version: null,
      },
      { id: 4, name: 'runner-d', status: 'unknown', labels: ['gpu'], lastOnlineAt: null, version: null },
    ])

    const call = callsTo(fake, 'GET', RUNNERS_PATH)[0]
    expect(call?.url.searchParams.get('visible')).toBe('true')
    expect(call?.url.searchParams.get('limit')).toBe('50')
    await app.close()
  })
})
