import { describe, expect, it } from 'vitest'
import type { RepositoryWebhook } from '@forgelite/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeForgejo,
} from './helpers.js'

/**
 * Repository webhook tests.
 *
 * Focus: mapping never leaks the secret, write-time URL/SSRF validation,
 * partial updates preserve untouched upstream fields, and every mutation goes
 * through CSRF validation.
 */

const HOOKS_PATH = '/api/v1/repos/acme/proj/hooks'
const HOOK_PATH = `${HOOKS_PATH}/7`
const SECRET = 'super-secret-signing-value'

const configWithSecret = {
  url: 'https://ci.example.test/hooks/forgejo',
  content_type: 'json',
  secret: SECRET,
}

const rawHookWithSecret = {
  id: 7,
  type: 'forgejo',
  branch_filter: 'main',
  url: 'https://ci.example.test/hooks/forgejo',
  content_type: 'json',
  events: ['push', 'pull_request'],
  authorization_header: 'Bearer upstream-header-token',
  config: { ...configWithSecret },
  active: true,
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-10T09:00:00Z',
}

const rawHookNoSecret = {
  id: 8,
  type: 'forgejo',
  branch_filter: '',
  url: 'https://other.example.test/hook',
  content_type: 'form',
  events: ['push'],
  config: { url: 'https://other.example.test/hook', content_type: 'form' },
  active: false,
  created_at: '2026-12-02T09:00:00Z',
  updated_at: '2026-12-03T09:00:00Z',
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

describe('GET /api/repos/:owner/:repo/webhooks', () => {
  it('lists hooks without ever exposing the secret or auth header', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'GET',
        path: HOOKS_PATH,
        respond: () => jsonResponse([rawHookWithSecret, rawHookNoSecret]),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/webhooks',
      headers: sessionHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const items = response.json() as RepositoryWebhook[]
    expect(items).toEqual([
      {
        id: 7,
        url: 'https://ci.example.test/hooks/forgejo',
        contentType: 'json',
        events: ['push', 'pull_request'],
        active: true,
        secretSet: true,
        lastStatus: null,
        lastDeliveryAt: null,
        createdAt: '2026-12-01T09:00:00Z',
        updatedAt: '2026-12-10T09:00:00Z',
      },
      {
        id: 8,
        url: 'https://other.example.test/hook',
        contentType: 'form',
        events: ['push'],
        active: false,
        secretSet: false,
        lastStatus: null,
        lastDeliveryAt: null,
        createdAt: '2026-12-02T09:00:00Z',
        updatedAt: '2026-12-03T09:00:00Z',
      },
    ])
    expect(response.body).not.toContain(SECRET)
    expect(response.body).not.toContain('upstream-header-token')
    expect(response.body).not.toContain('authorization_header')
    expect(response.body).not.toContain('config')
    expect(fake.calls.every((call) => call.headers['x-webauth-user'] === 'alice')).toBe(true)
    expect(fake.calls[0]?.url.searchParams.get('limit')).toBe('50')
    await app.close()
  })

  it('rejects unauthenticated requests', async () => {
    const { app, fake } = await buildTestApp([])
    const response = await app.inject({ method: 'GET', url: '/api/repos/acme/proj/webhooks' })
    expect(response.statusCode).toBe(401)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

describe('POST /api/repos/:owner/:repo/webhooks', () => {
  it('creates a hook, forwards the secret upstream but never echoes it', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: HOOKS_PATH,
        respond: () => jsonResponse({ ...rawHookWithSecret, id: 21 }, { status: 201 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'https://ci.example.test/hooks/forgejo',
        contentType: 'json',
        events: ['push', 'pull_request'],
        active: true,
        secret: SECRET,
      },
    })

    expect(response.statusCode).toBe(201)
    const body = response.json() as RepositoryWebhook
    expect(body).toMatchObject({ id: 21, secretSet: true, contentType: 'json' })
    expect(response.body).not.toContain(SECRET)

    const postCall = callsTo(fake, 'POST', HOOKS_PATH)[0]
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      type: 'forgejo',
      config: {
        url: 'https://ci.example.test/hooks/forgejo',
        content_type: 'json',
        secret: SECRET,
      },
      events: ['push', 'pull_request'],
      active: true,
    })
    await app.close()
  })

  it('rejects unsafe/private webhook targets at write time', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: HOOKS_PATH,
        respond: () => jsonResponse(rawHookNoSecret, { status: 201 }),
      },
    ])
    const session = await createTestSession(config, store)

    const blocked = [
      'ftp://example.test/hook',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://user:pass@example.test/hook',
      'https://example.test/hook#fragment',
      'http://localhost:8080/hook',
      'http://127.0.0.1/hook',
      'http://[::1]/hook',
      'http://10.0.0.5/hook',
      'http://172.16.4.2/hook',
      'http://192.168.1.10/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://db:9000/hook',
      'http://forgejo:3000/hook',
      'http://ci.local/hook',
      'http://metadata.google.internal/hook',
    ]
    for (const url of blocked) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/repos/acme/proj/webhooks',
        headers: jsonHeaders(session),
        payload: { url, contentType: 'json', events: ['push'], active: true },
      })
      expect(response.statusCode, url).toBe(400)
      expect(['invalid_webhook_url', 'webhook_target_blocked']).toContain(
        response.json().error.code,
      )
    }
    expect(fake.calls).toHaveLength(0)

    // A public endpoint still passes.
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'https://ci.example.test/hooks/forgejo',
        contentType: 'json',
        events: ['push'],
        active: true,
      },
    })
    expect(accepted.statusCode).toBe(201)
    expect(fake.calls).toHaveLength(1)
    await app.close()
  })

  it('requires HTTPS unless the operator explicitly opts into insecure HTTP', async () => {
    const { app, config, store, fake } = await buildTestApp(
      [],
      { WEBHOOK_ALLOW_INSECURE_HTTP: 'false' },
    )
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'http://ci.example.test/hooks/forgejo',
        contentType: 'json',
        events: ['push'],
        active: true,
      },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('invalid_webhook_url')
    expect(response.json().error.fieldErrors.url).toContain('HTTPS')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('can allow private targets only via the explicit operator flag', async () => {
    const { app, config, store, fake } = await buildTestApp(
      [
        {
          method: 'POST',
          path: HOOKS_PATH,
          respond: () => jsonResponse(rawHookNoSecret, { status: 201 }),
        },
      ],
      { WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' },
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'http://127.0.0.1:9999/internal-hook',
        contentType: 'json',
        events: ['push'],
        active: true,
      },
    })
    expect(response.statusCode).toBe(201)
    expect(callsTo(fake, 'POST', HOOKS_PATH)).toHaveLength(1)

    // Structural checks still apply when private targets are allowed.
    const credentialUrl = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'http://user:pass@127.0.0.1:9999/hook',
        contentType: 'json',
        events: ['push'],
        active: true,
      },
    })
    expect(credentialUrl.statusCode).toBe(400)
    await app.close()
  })

  it('validates events, content type and CSRF', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: HOOKS_PATH,
        respond: () => jsonResponse(rawHookNoSecret, { status: 201 }),
      },
    ])
    const session = await createTestSession(config, store)
    const base = {
      url: 'https://ci.example.test/hooks/forgejo',
      contentType: 'json',
      events: ['push'],
      active: true,
    }

    const unknownEvent = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: { ...base, events: ['push', 'not_an_event'] },
    })
    expect(unknownEvent.statusCode).toBe(400)
    expect(unknownEvent.json().error.fieldErrors.events).toContain('not_an_event')

    const emptyEvents = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: { ...base, events: [] },
    })
    expect(emptyEvents.statusCode).toBe(400)

    const badContentType = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: { ...base, contentType: 'xml' },
    })
    expect(badContentType.statusCode).toBe(400)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: sessionHeaders(session),
      payload: base,
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps an upstream permission failure to the shared 403 contract', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'POST',
        path: HOOKS_PATH,
        respond: () => jsonResponse({ message: 'user needs admin access' }, { status: 403 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/webhooks',
      headers: jsonHeaders(session),
      payload: {
        url: 'https://ci.example.test/hooks/forgejo',
        contentType: 'json',
        events: ['push'],
        active: true,
      },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json().error.code).toBe('forbidden')
    await app.close()
  })
})

describe('PATCH /api/repos/:owner/:repo/webhooks/:id', () => {
  it('updates only requested fields and preserves the rest upstream', async () => {
    const { app, config, store, fake } = await buildTestApp([
      { method: 'GET', path: HOOK_PATH, respond: () => jsonResponse(rawHookWithSecret) },
      {
        method: 'PATCH',
        path: HOOK_PATH,
        respond: () =>
          jsonResponse({
            ...rawHookWithSecret,
            active: false,
            updated_at: '2026-12-15T10:00:00Z',
          }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: jsonHeaders(session),
      payload: { active: false },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as RepositoryWebhook
    expect(body).toMatchObject({ id: 7, active: false, secretSet: true })
    expect(response.body).not.toContain(SECRET)

    const patchCall = callsTo(fake, 'PATCH', HOOK_PATH)[0]
    expect(JSON.parse(patchCall?.body ?? '{}')).toEqual({
      config: {
        url: 'https://ci.example.test/hooks/forgejo',
        content_type: 'json',
      },
      // Events/branch filter/authorization header are echoed unchanged so the
      // Forgejo edit endpoint does not reset them.
      events: ['push', 'pull_request'],
      branch_filter: 'main',
      authorization_header: 'Bearer upstream-header-token',
      active: false,
    })
    await app.close()
  })

  it('validates replacement URLs and refuses in-place secret changes', async () => {
    const { app, config, store, fake } = await buildTestApp([
      { method: 'GET', path: HOOK_PATH, respond: () => jsonResponse(rawHookWithSecret) },
      {
        method: 'PATCH',
        path: HOOK_PATH,
        respond: () => jsonResponse(rawHookWithSecret),
      },
    ])
    const session = await createTestSession(config, store)

    const privateUrl = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: jsonHeaders(session),
      payload: { url: 'http://127.0.0.1:9000/hook' },
    })
    expect(privateUrl.statusCode).toBe(400)
    expect(privateUrl.json().error.code).toBe('webhook_target_blocked')

    const scheme = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: jsonHeaders(session),
      payload: { url: 'ftp://ci.example.test/hook' },
    })
    expect(scheme.statusCode).toBe(400)

    const secretChange = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: jsonHeaders(session),
      payload: { secret: 'new-secret-value' },
    })
    expect(secretChange.statusCode).toBe(422)
    expect(secretChange.json().error.code).toBe('validation_failed')
    expect(secretChange.json().error.fieldErrors.secret).toBeDefined()

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: sessionHeaders(session),
      payload: { active: true },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps a missing hook to the shared 404 contract', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: HOOK_PATH,
        respond: () => jsonResponse({ message: 'hook not found' }, { status: 404 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: jsonHeaders(session),
      payload: { active: false },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json().error.code).toBe('not_found')
    await app.close()
  })
})

describe('DELETE /api/repos/:owner/:repo/webhooks/:id', () => {
  it('deletes by id and validates the id', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'DELETE',
        path: HOOK_PATH,
        respond: () => new Response(null, { status: 204 }),
      },
    ])
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'DELETE',
      url: '/api/repos/acme/proj/webhooks/7',
      headers: { ...sessionHeaders(session), 'x-csrf-token': session.csrfToken },
    })
    expect(response.statusCode).toBe(204)
    expect(callsTo(fake, 'DELETE', HOOK_PATH)).toHaveLength(1)

    for (const id of ['0', 'nope']) {
      const invalid = await app.inject({
        method: 'DELETE',
        url: `/api/repos/acme/proj/webhooks/${id}`,
        headers: { ...sessionHeaders(session), 'x-csrf-token': session.csrfToken },
      })
      expect(invalid.statusCode, id).toBe(400)
      expect(invalid.json().error.code).toBe('invalid_webhook_id')
    }
    await app.close()
  })
})

describe('webhook route registration', () => {
  it('does not expose delivery history or test-delivery endpoints', async () => {
    const { app } = await buildTestApp([])
    for (const url of [
      '/api/repos/acme/proj/webhooks/7/deliveries',
      '/api/repos/acme/proj/webhooks/7/tests',
    ]) {
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode, url).toBe(404)
    }
    await app.close()
  })
})
