import { describe, expect, it } from 'vitest'
import { registerNotificationRoutes } from '../src/routes/notifications.js'
import { buildMinimalTestApp } from './minimal-app.js'
import {
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

// ── Fixtures ────────────────────────────────────────────────────────────────

const notificationThread = {
  id: 21,
  unread: true,
  pinned: false,
  subject: {
    title: 'Fix sync bug',
    url: 'https://git.example.test/acme/proj/issues/3',
    type: 'Issue',
  },
  repository: {
    id: 11,
    name: 'proj',
    full_name: 'acme/proj',
    owner: { login: 'acme' },
    html_url: 'https://git.example.test/acme/proj',
  },
  updated_at: '2026-12-14T10:00:00Z',
}

const INBOX_ROUTES: FakeRoute[] = [
  {
    method: 'GET',
    path: '/api/v1/notifications',
    respond: () => jsonResponse([notificationThread]),
  },
  {
    method: 'GET',
    path: '/api/v1/notifications/new',
    respond: () => jsonResponse({ new: 2 }),
  },
]

/** Upstream notification mutations answer 205 with a null body (Forgejo swagger). */
function noContent205(): Response {
  return new Response(null, { status: 205 })
}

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

function expectSanitizedUpstreamCalls(calls: { headers: Record<string, string> }[]): void {
  for (const call of calls) {
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
  }
}

// ── GET /api/notifications ──────────────────────────────────────────────────

describe('GET /api/notifications', () => {
  it('keeps the NotificationsResponse contract shape and unread count', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      INBOX_ROUTES,
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body).toMatchObject({
      unreadCount: 2,
      items: [
        {
          id: '21',
          unread: true,
          pinned: false,
          title: 'Fix sync bug',
          subjectType: 'Issue',
          repoFullName: 'acme/proj',
          repoOwner: 'acme',
          repoName: 'proj',
          href: '/acme/proj/issues/3',
          updatedAt: '2026-12-14T10:00:00Z',
        },
      ],
    })
    expect(body.generatedAt).toMatch(/Z$/)
    expect(Object.keys(body).sort()).toEqual(['generatedAt', 'items', 'unreadCount'])
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('falls back to counting unread items when the new-count probe fails', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        INBOX_ROUTES[0]!,
        {
          method: 'GET',
          path: '/api/v1/notifications/new',
          respond: () => jsonResponse({ message: 'unavailable' }, { status: 500 }),
        },
      ],
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().unreadCount).toBe(1)
    await app.close()
  })

  it('requires a session', async () => {
    const { app } = await buildMinimalTestApp([], registerNotificationRoutes)
    const response = await app.inject({ method: 'GET', url: '/api/notifications' })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'unauthenticated' } })
    await app.close()
  })
})

// ── PATCH /api/notifications/threads/:id ────────────────────────────────────

describe('PATCH /api/notifications/threads/:id', () => {
  function threadRoute(): FakeRoute {
    return {
      method: 'PATCH',
      path: '/api/v1/notifications/threads/21',
      respond: () => noContent205(),
    }
  }

  it('marks a thread read through Forgejo with to-status=read', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      [threadRoute()],
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: jsonHeaders(session),
      payload: { unread: false },
    })

    expect(response.statusCode).toBe(204)
    expect(response.body).toBe('')
    const patchCall = fake.calls.find((call) => call.method === 'PATCH')
    expect(patchCall?.url.pathname).toBe('/api/v1/notifications/threads/21')
    expect(patchCall?.url.searchParams.get('to-status')).toBe('read')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('marks a thread unread through Forgejo with to-status=unread', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      [threadRoute()],
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: jsonHeaders(session),
      payload: { unread: true },
    })

    expect(response.statusCode).toBe(204)
    const patchCall = fake.calls.find((call) => call.method === 'PATCH')
    expect(patchCall?.url.searchParams.get('to-status')).toBe('unread')
    await app.close()
  })

  it('validates the thread id and body before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerNotificationRoutes)
    const session = await createTestSession(config, store)

    const badId = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/abc',
      headers: jsonHeaders(session),
      payload: { unread: false },
    })
    expect(badId.statusCode).toBe(400)
    expect(badId.json()).toMatchObject({ error: { code: 'invalid_thread_id' } })

    const badBody = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: jsonHeaders(session),
      payload: { unread: 'nope' },
    })
    expect(badBody.statusCode).toBe(400)
    expect(badBody.json()).toMatchObject({
      error: { code: 'validation_failed', fieldErrors: { unread: expect.any(String) } },
    })

    const missingBody = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: jsonHeaders(session),
      payload: {},
    })
    expect(missingBody.statusCode).toBe(400)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('requires a session and a CSRF token', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerNotificationRoutes)
    const session = await createTestSession(config, store)

    const unauthenticated = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: { 'content-type': 'application/json' },
      payload: { unread: false },
    })
    expect(unauthenticated.statusCode).toBe(401)

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/notifications/threads/21',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { unread: false },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps upstream 404 and 403 to the shared error contract', async () => {
    for (const status of [404, 403]) {
      const { app, config, store } = await buildMinimalTestApp(
        [
          {
            method: 'PATCH',
            path: '/api/v1/notifications/threads/21',
            respond: () => jsonResponse({ message: 'denied' }, { status }),
          },
        ],
        registerNotificationRoutes,
      )
      const session = await createTestSession(config, store)

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/notifications/threads/21',
        headers: jsonHeaders(session),
        payload: { unread: false },
      })
      expect(response.statusCode).toBe(status)
      expect(response.json()).toMatchObject({
        error: { upstreamStatus: status, code: status === 404 ? 'not_found' : 'forbidden' },
      })
      await app.close()
    }
  })
})

// ── POST /api/notifications/read-all ────────────────────────────────────────

describe('POST /api/notifications/read-all', () => {
  it('marks every notification read through Forgejo and returns 204', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      [
        {
          method: 'PUT',
          path: '/api/v1/notifications',
          respond: () => noContent205(),
        },
      ],
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(204)
    expect(response.body).toBe('')
    const putCall = fake.calls.find((call) => call.method === 'PUT')
    expect(putCall?.url.pathname).toBe('/api/v1/notifications')
    expect(putCall?.url.searchParams.get('all')).toBe('true')
    expect(putCall?.url.searchParams.get('to-status')).toBe('read')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('requires a session and a CSRF token', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerNotificationRoutes)
    const session = await createTestSession(config, store)

    const unauthenticated = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
    })
    expect(unauthenticated.statusCode).toBe(401)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps an upstream 403 to the forbidden contract', async () => {
    const { app, config, store } = await buildMinimalTestApp(
      [
        {
          method: 'PUT',
          path: '/api/v1/notifications',
          respond: () => jsonResponse({ message: 'forbidden' }, { status: 403 }),
        },
      ],
      registerNotificationRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: sessionHeaders(session),
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({
      error: { code: 'forbidden', upstreamStatus: 403 },
    })
    await app.close()
  })
})
