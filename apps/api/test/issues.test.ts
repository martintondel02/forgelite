import { describe, expect, it } from 'vitest'
import type { IssueDetail, IssueListResponse } from '@forgelite/shared'
import { registerIssueRoutes } from '../src/routes/issues.js'
import { buildMinimalTestApp } from './minimal-app.js'
import {
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

// ── Fixtures ────────────────────────────────────────────────────────────────

const alice = {
  login: 'alice',
  full_name: 'Alice Example',
  avatar_url: 'https://git.example.test/a/alice',
}
const bob = { login: 'bob', full_name: 'Bob Example', avatar_url: 'https://git.example.test/a/bob' }
const carol = {
  login: 'carol',
  full_name: 'Carol Example',
  avatar_url: 'https://git.example.test/a/carol',
}

const issueOpen = {
  id: 301,
  number: 3,
  title: 'Fix sync bug',
  body: 'Sync breaks when the retry queue is full.',
  state: 'open',
  state_reason: null,
  user: alice,
  assignee: null,
  assignees: [bob],
  labels: [{ id: 1, name: 'bug', color: 'd73a4a' }],
  comments: 2,
  created_at: '2026-12-10T09:00:00Z',
  updated_at: '2026-12-14T12:00:00Z',
  closed_at: null,
  milestone: { id: 7, title: 'v1.2' },
  pull_request: null,
}

const issueClosed = {
  ...issueOpen,
  id: 302,
  number: 2,
  title: 'Dashboard is slow',
  body: 'Pagination blocks the render.',
  state: 'closed',
  state_reason: 'completed',
  user: bob,
  assignees: [],
  labels: [],
  comments: 0,
  created_at: '2026-12-09T08:00:00Z',
  updated_at: '2026-12-09T12:00:00Z',
  closed_at: '2026-12-09T11:00:00Z',
  milestone: null,
}

/** Forgejo's issue list endpoint can include pull requests; these must be filtered. */
const pullInIssueList = {
  id: 309,
  number: 9,
  title: 'Add transport retries',
  body: 'Not an issue.',
  state: 'open',
  user: carol,
  pull_request: { merged: false },
  created_at: '2026-12-08T09:00:00Z',
  updated_at: '2026-12-08T09:00:00Z',
}

const issueComment = {
  id: 900,
  user: carol,
  body: 'Tracked in the sync epic.',
  created_at: '2026-12-12T08:00:00Z',
}

const ISSUES_PATH = '/api/v1/repos/acme/proj/issues'

const sessionHeaders = (session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) => ({
  cookie: sessionCookieHeader(session),
  'x-csrf-token': session.csrfToken,
})

const jsonHeaders = (session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) => ({
  ...sessionHeaders(session),
  'content-type': 'application/json',
})

/** Assert every upstream call used the session identity and no browser credential. */
function expectSanitizedUpstreamCalls(calls: { headers: Record<string, string> }[]): void {
  for (const call of calls) {
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
  }
}

// ── GET /api/repos/:owner/:repo/issues ──────────────────────────────────────

describe('GET /api/repos/:owner/:repo/issues', () => {
  function listRoutes(): FakeRoute[] {
    return [
      {
        method: 'GET',
        path: (url) => url.pathname === ISSUES_PATH,
        respond: (url) => {
          const limit = url.searchParams.get('limit')
          if (limit === '1') {
            const state = url.searchParams.get('state')
            return jsonResponse([], {
              headers: { 'x-total-count': state === 'closed' ? '4' : '7' },
            })
          }
          const state = url.searchParams.get('state')
          const all = [issueOpen, issueClosed, pullInIssueList]
          const data =
            state === 'open'
              ? all.filter((issue) => issue.state === 'open')
              : state === 'closed'
                ? all.filter((issue) => issue.state === 'closed')
                : all
          return jsonResponse(data)
        },
      },
    ]
  }

  it('maps issue summaries, filters pull requests and returns exact open/closed counts', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(listRoutes(), registerIssueRoutes)
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?state=open',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    expect(String(response.headers['content-type'])).toContain('application/json')
    const body = response.json() as IssueListResponse

    expect(body.counts).toEqual({ open: 7, closed: 4 })
    expect(body.generatedAt).toMatch(/Z$/)
    // The PR element is excluded; only the open issue remains from the open list.
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({
      id: 301,
      number: 3,
      title: 'Fix sync bug',
      body: 'Sync breaks when the retry queue is full.',
      state: 'open',
      stateReason: null,
      author: {
        login: 'alice',
        name: 'Alice Example',
        avatarUrl: 'https://git.example.test/a/alice',
      },
      assignees: ['bob'],
      labels: [{ name: 'bug', color: 'd73a4a' }],
      commentsCount: 2,
      createdAt: '2026-12-10T09:00:00Z',
      updatedAt: '2026-12-14T12:00:00Z',
      milestone: 'v1.2',
    })
    expect(body.items[0]?.closedAt).toBeUndefined()

    const listCall = fake.calls.find(
      (call) =>
        call.url.pathname === ISSUES_PATH && call.url.searchParams.get('limit') === '30',
    )
    expect(listCall?.url.searchParams.get('state')).toBe('open')
    // Forgejo returns PRs from this endpoint unless `type=issues` is sent.
    expect(listCall?.url.searchParams.get('type')).toBe('issues')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('forwards q/labels/page/limit and caches the per-filter counts briefly', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(listRoutes(), registerIssueRoutes)
    const session = await createTestSession(config, store)
    const headers = { cookie: sessionCookieHeader(session) }

    const first = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?state=all&page=2&limit=50&q=sync&labels=bug,enhancement',
      headers,
    })
    expect(first.statusCode).toBe(200)
    expect((first.json() as IssueListResponse).items).toHaveLength(2)

    const listCall = fake.calls.find((call) => call.url.searchParams.get('limit') === '50')
    expect(listCall?.url.searchParams.get('state')).toBe('all')
    expect(listCall?.url.searchParams.get('page')).toBe('2')
    expect(listCall?.url.searchParams.get('q')).toBe('sync')
    expect(listCall?.url.searchParams.get('labels')).toBe('bug,enhancement')

    const countCalls = () =>
      fake.calls.filter((call) => call.url.searchParams.get('limit') === '1')
    expect(countCalls()).toHaveLength(2)
    expect(countCalls().map((call) => call.url.searchParams.get('q'))).toEqual(['sync', 'sync'])
    expect(countCalls().map((call) => call.url.searchParams.get('labels'))).toEqual([
      'bug,enhancement',
      'bug,enhancement',
    ])

    // Second identical request is served from the short-lived counts cache.
    const second = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?state=all&page=2&limit=50&q=sync&labels=bug,enhancement',
      headers,
    })
    expect(second.statusCode).toBe(200)
    expect(countCalls()).toHaveLength(2)
    await app.close()
  })

  it('rejects invalid state, page and limit values without calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)
    const headers = { cookie: sessionCookieHeader(session) }

    const badState = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?state=merged',
      headers,
    })
    expect(badState.statusCode).toBe(400)
    expect(badState.json()).toMatchObject({ error: { code: 'invalid_state' } })

    const badPage = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?page=zero',
      headers,
    })
    expect(badPage.statusCode).toBe(400)
    expect(badPage.json()).toMatchObject({ error: { code: 'invalid_query' } })

    const badLimit = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues?limit=0',
      headers,
    })
    expect(badLimit.statusCode).toBe(400)

    const tooLongQuery = await app.inject({
      method: 'GET',
      url: `/api/repos/acme/proj/issues?q=${'x'.repeat(201)}`,
      headers,
    })
    expect(tooLongQuery.statusCode).toBe(400)
    expect(tooLongQuery.json()).toMatchObject({ error: { code: 'invalid_query' } })

    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('requires a session', async () => {
    const { app } = await buildMinimalTestApp([], registerIssueRoutes)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues',
    })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in to continue.' },
    })
    await app.close()
  })
})

// ── GET /api/repos/:owner/:repo/issues/:number ──────────────────────────────

function detailRoutes(options: {
  issue?: () => Response
  comments?: () => Response
} = {}): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: `${ISSUES_PATH}/3`,
      respond: options.issue ?? (() => jsonResponse(issueOpen)),
    },
    {
      method: 'GET',
      path: `${ISSUES_PATH}/3/comments`,
      respond: options.comments ?? (() => jsonResponse([issueComment])),
    },
    {
      method: 'GET',
      path: `${ISSUES_PATH}/2`,
      respond: () => jsonResponse(issueClosed),
    },
    {
      method: 'GET',
      path: `${ISSUES_PATH}/2/comments`,
      respond: () => jsonResponse([]),
    },
  ]
}

describe('GET /api/repos/:owner/:repo/issues/:number', () => {
  it('combines the issue with its comments into IssueDetail', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      detailRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues/3',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const detail = response.json() as IssueDetail
    expect(detail).toMatchObject({
      number: 3,
      title: 'Fix sync bug',
      state: 'open',
      commentsCount: 2,
    })
    expect(detail.comments).toEqual([
      {
        id: 900,
        author: {
          login: 'carol',
          name: 'Carol Example',
          avatarUrl: 'https://git.example.test/a/carol',
        },
        body: 'Tracked in the sync epic.',
        createdAt: '2026-12-12T08:00:00Z',
      },
    ])
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('maps stateReason/closedAt for closed issues when Forgejo exposes them', async () => {
    const { app, config, store } = await buildMinimalTestApp(detailRoutes(), registerIssueRoutes)
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues/2',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      number: 2,
      state: 'closed',
      stateReason: 'completed',
      closedAt: '2026-12-09T11:00:00Z',
      milestone: null,
    })
    await app.close()
  })

  it('degrades only the comment list when the comments API fails', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      detailRoutes({
        comments: () => jsonResponse({ message: 'comments unavailable' }, { status: 500 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues/3',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const detail = response.json() as IssueDetail
    expect(detail.number).toBe(3)
    expect(detail.comments).toEqual([])
    await app.close()
  })

  it('maps an upstream 404 to the shared not_found contract', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        {
          method: 'GET',
          path: `${ISSUES_PATH}/4`,
          respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/issues/4',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({
      error: { code: 'not_found', upstreamStatus: 404 },
    })
    await app.close()
  })

  it('rejects malformed issue numbers without calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)

    for (const value of ['0', 'abc', '-1', '9007199254740992']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/repos/acme/proj/issues/${value}`,
        headers: { cookie: sessionCookieHeader(session) },
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'invalid_issue_number' } })
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── POST /api/repos/:owner/:repo/issues ─────────────────────────────────────

describe('POST /api/repos/:owner/:repo/issues', () => {
  it('creates an issue and returns the mapped IssueDetail', async () => {
    const created = {
      ...issueOpen,
      id: 310,
      number: 10,
      comments: 0,
      assignees: [],
      labels: [],
      milestone: null,
      title: 'Retry jitter',
      body: 'Add jitter to retries.',
    }
    const { app, config, store, fake } = await buildMinimalTestApp(
      [
        {
          method: 'POST',
          path: ISSUES_PATH,
          respond: () => jsonResponse(created, { status: 201 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers: jsonHeaders(session),
      payload: { title: '  Retry jitter  ', body: 'Add jitter to retries.' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      id: 310,
      number: 10,
      title: 'Retry jitter',
      body: 'Add jitter to retries.',
      state: 'open',
      commentsCount: 0,
      comments: [],
    })

    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(postCall?.headers['content-type']).toBe('application/json')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      title: 'Retry jitter',
      body: 'Add jitter to retries.',
    })
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('requires a session and a CSRF token', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)

    const unauthenticated = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers: { 'content-type': 'application/json' },
      payload: { title: 'No session', body: '' },
    })
    expect(unauthenticated.statusCode).toBe(401)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { title: 'No CSRF', body: '' },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('validates title/body before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)
    const headers = jsonHeaders(session)

    const missingTitle = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers,
      payload: { body: 'no title' },
    })
    expect(missingTitle.statusCode).toBe(400)
    expect(missingTitle.json()).toMatchObject({
      error: { code: 'validation_failed', fieldErrors: { title: expect.any(String) } },
    })

    const blankTitle = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers,
      payload: { title: '   ', body: '' },
    })
    expect(blankTitle.statusCode).toBe(400)

    const tooLongBody = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers,
      payload: { title: 'ok', body: 'x'.repeat(20_001) },
    })
    expect(tooLongBody.statusCode).toBe(400)
    expect(tooLongBody.json()).toMatchObject({
      error: { fieldErrors: { body: expect.any(String) } },
    })

    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('normalizes upstream validation and permission failures', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        {
          method: 'POST',
          path: ISSUES_PATH,
          respond: () => jsonResponse({ message: 'title is invalid' }, { status: 422 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers: jsonHeaders(session),
      payload: { title: 'ok', body: '' },
    })
    expect(rejected.statusCode).toBe(422)
    expect(rejected.json()).toMatchObject({
      error: {
        code: 'validation_failed',
        message: 'title is invalid',
        upstreamStatus: 422,
      },
    })
    await app.close()
  })

  it('maps upstream 403 to the forbidden contract', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        {
          method: 'POST',
          path: ISSUES_PATH,
          respond: () => jsonResponse({ message: 'no write access' }, { status: 403 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues',
      headers: jsonHeaders(session),
      payload: { title: 'ok', body: '' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({
      error: { code: 'forbidden', upstreamStatus: 403 },
    })
    await app.close()
  })
})

// ── POST /api/repos/:owner/:repo/issues/:number/comments ────────────────────

describe('POST /api/repos/:owner/:repo/issues/:number/comments', () => {
  it('posts a comment and maps the created IssueComment', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      [
        {
          method: 'POST',
          path: `${ISSUES_PATH}/3/comments`,
          respond: () => jsonResponse(issueComment, { status: 201 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues/3/comments',
      headers: jsonHeaders(session),
      payload: { body: '  Tracked in the sync epic.  ' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      id: 900,
      author: {
        login: 'carol',
        name: 'Carol Example',
        avatarUrl: 'https://git.example.test/a/carol',
      },
      body: 'Tracked in the sync epic.',
      createdAt: '2026-12-12T08:00:00Z',
    })
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({ body: 'Tracked in the sync epic.' })
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('rejects empty bodies and missing CSRF tokens', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)

    const empty = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues/3/comments',
      headers: jsonHeaders(session),
      payload: { body: '   ' },
    })
    expect(empty.statusCode).toBe(400)
    expect(empty.json()).toMatchObject({
      error: { code: 'validation_failed', fieldErrors: { body: expect.any(String) } },
    })

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/issues/3/comments',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { body: 'hello' },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── PATCH /api/repos/:owner/:repo/issues/:number ─────────────────────────────

describe('PATCH /api/repos/:owner/:repo/issues/:number', () => {
  it('closes an issue and returns the refreshed detail', async () => {
    let state = 'open'
    const routes: FakeRoute[] = [
      {
        method: 'PATCH',
        path: `${ISSUES_PATH}/3`,
        respond: () => {
          state = 'closed'
          return jsonResponse(
            {
              ...issueClosed,
              id: 301,
              number: 3,
              title: 'Fix sync bug',
              body: issueOpen.body,
              user: alice,
              assignees: [bob],
              labels: issueOpen.labels,
              comments: 2,
              milestone: issueOpen.milestone,
            },
            { status: 201 },
          )
        },
      },
      ...detailRoutes({
        issue: () =>
          jsonResponse({
            ...issueOpen,
            state,
            state_reason: state === 'closed' ? 'completed' : null,
            closed_at: state === 'closed' ? '2026-12-15T02:00:00Z' : null,
          }),
      }),
    ]
    const { app, config, store, fake } = await buildMinimalTestApp(routes, registerIssueRoutes)
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3',
      headers: jsonHeaders(session),
      payload: { state: 'closed' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      number: 3,
      state: 'closed',
      stateReason: 'completed',
      closedAt: '2026-12-15T02:00:00Z',
    })
    const patchCall = fake.calls.find((call) => call.method === 'PATCH')
    expect(JSON.parse(patchCall?.body ?? '{}')).toEqual({ state: 'closed' })
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('validates the state and requires CSRF', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)

    const invalid = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3',
      headers: jsonHeaders(session),
      payload: { state: 'merged' },
    })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { state: 'closed' },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps an upstream 404 when the issue does not exist', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        {
          method: 'PATCH',
          path: `${ISSUES_PATH}/99`,
          respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/99',
      headers: jsonHeaders(session),
      payload: { state: 'closed' },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({
      error: { code: 'not_found', upstreamStatus: 404 },
    })
    await app.close()
  })
})
