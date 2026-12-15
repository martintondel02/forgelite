import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import type { SessionStore } from '../src/auth/sessions.js'
import {
  buildTestApp,
  cookiesFromHeaders,
  createTestSession,
  jsonResponse,
  readSetCookie,
  sessionCookieHeader,
  signIdToken,
  testConfig,
  TEST_CLIENT_ID,
  type FakeRoute,
} from './helpers.js'

const repoFixture = {
  id: 11,
  owner: { login: 'acme', avatar_url: 'https://git.example.test/avatars/acme' },
  name: 'proj',
  full_name: 'acme/proj',
  description: 'A project',
  private: false,
  empty: false,
  default_branch: 'main',
  html_url: 'https://git.example.test/acme/proj',
  updated_at: '2026-12-15T00:00:00Z',
}

const commitFixture = {
  sha: 'abcdef1234567890abcdef1234567890abcdef12',
  commit: {
    message: 'Refactor transport\n\nBody text',
    author: { name: 'Bob', email: 'bob@example.test', date: '2026-12-14T09:00:00Z' },
  },
  author: { login: 'bob', full_name: 'Bob Example', avatar_url: 'https://git.example.test/a/bob' },
}

const issueActivityFixture = {
  id: 3,
  number: 3,
  title: 'Fix sync bug',
  html_url: 'https://git.example.test/acme/proj/issues/3',
  state: 'open',
  user: { login: 'bob', full_name: 'Bob Example', avatar_url: '' },
  created_at: '2026-12-14T10:00:00Z',
  updated_at: '2026-12-14T10:00:00Z',
}

const pullActivityFixture = {
  id: 4,
  number: 4,
  title: 'Add QUIC transport',
  pull_request: { merged: false, merged_at: null },
  repository: { full_name: 'acme/proj' },
  user: { login: 'bob', full_name: 'Bob Example', avatar_url: '' },
  updated_at: '2026-12-14T11:00:00Z',
}

const runFixture = {
  id: 9,
  display_title: 'CI',
  status: 'running',
  event: 'push',
  run_started_at: '2026-12-14T08:00:00Z',
  trigger_user: { login: 'bob', full_name: 'Bob Example', avatar_url: '' },
}

const notificationFixtures = [
  {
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
  },
]

describe('health and readiness', () => {
  const unreachableFetch = (async () => {
    throw new TypeError('connection refused')
  }) as unknown as typeof fetch

  it('serves /api/health from the cached snapshot without awaiting a slow probe', async () => {
    const slowFetch = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 750))
      return jsonResponse({ version: '17.0.3' })
    }) as unknown as typeof fetch

    const app = await buildApp({
      config: testConfig(),
      deps: { forgejoFetch: slowFetch, oidcFetch: slowFetch },
      logger: false,
    })

    const startedAt = Date.now()
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    const elapsed = Date.now() - startedAt
    expect(health.statusCode).toBe(200)
    // No snapshot yet: the route reports the cached default, never the probe.
    expect(health.json()).toMatchObject({ ok: true, service: 'opengit-api', upstream: 'unavailable' })
    expect(health.headers['x-frame-options']).toBe('DENY')
    expect(health.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    // The probe takes 750 ms; a healthcheck with a 5 s timeout must not wait.
    expect(elapsed).toBeLessThan(400)

    // The explicit upstream endpoint performs (and caches) the real check.
    const upstream = await app.inject({ method: 'GET', url: '/api/health/upstream' })
    expect(upstream.statusCode).toBe(200)
    expect(upstream.json()).toMatchObject({ upstream: 'ok', forgejoVersion: null })
    expect(upstream.json().checkedAt).toMatch(/Z$/)

    const cached = await app.inject({ method: 'GET', url: '/api/health' })
    expect(cached.json()).toMatchObject({ ok: true, upstream: 'ok' })

    const ready = await app.inject({ method: 'GET', url: '/api/ready' })
    expect(ready.statusCode).toBe(200)
    expect(ready.json()).toEqual({ ready: true, checks: { bff: 'ok', sessionStore: 'ok' } })
    await app.close()
  })

  it('stays live and ready when Forgejo is degraded or unreachable', async () => {
    const degraded = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/version',
        respond: () => jsonResponse({ message: 'boom' }, { status: 503 }),
      },
    ])
    const unreached = await degraded.app.inject({ method: 'GET', url: '/api/health' })
    expect(unreached.statusCode).toBe(200)
    expect(unreached.json()).toMatchObject({ ok: true, upstream: 'unavailable' })
    const probe = await degraded.app.inject({ method: 'GET', url: '/api/health/upstream' })
    expect(probe.statusCode).toBe(200)
    expect(probe.json()).toMatchObject({ upstream: 'degraded', forgejoVersion: null })
    const cached = await degraded.app.inject({ method: 'GET', url: '/api/health' })
    expect(cached.json()).toMatchObject({ ok: true, upstream: 'degraded' })
    const ready = await degraded.app.inject({ method: 'GET', url: '/api/ready' })
    expect(ready.statusCode).toBe(200)
    expect(ready.json()).toEqual({ ready: true, checks: { bff: 'ok', sessionStore: 'ok' } })
    await degraded.app.close()

    const orphan = await buildApp({
      config: testConfig(),
      deps: { forgejoFetch: unreachableFetch, oidcFetch: unreachableFetch },
      logger: false,
    })
    const down = await orphan.inject({ method: 'GET', url: '/api/health' })
    expect(down.statusCode).toBe(200)
    expect(down.json()).toMatchObject({ ok: true, upstream: 'unavailable' })
    const downUpstream = await orphan.inject({ method: 'GET', url: '/api/health/upstream' })
    expect(downUpstream.statusCode).toBe(200)
    expect(downUpstream.json()).toMatchObject({ upstream: 'unavailable', forgejoVersion: null })
    const downReady = await orphan.inject({ method: 'GET', url: '/api/ready' })
    expect(downReady.statusCode).toBe(200)
    expect(downReady.json()).toMatchObject({ ready: true })
    await orphan.close()
  })

  it('returns 503 from /api/ready only when the configured session store is unhealthy', async () => {
    const unhealthyStore: SessionStore = {
      async create() {
        /* no-op */
      },
      async find() {
        return null
      },
      async touch() {
        /* no-op */
      },
      async destroy() {
        /* no-op */
      },
      async checkHealth() {
        return 'unavailable' as const
      },
    }
    const app = await buildApp({
      config: testConfig(),
      deps: { sessionStore: unhealthyStore, forgejoFetch: unreachableFetch, oidcFetch: unreachableFetch },
      logger: false,
    })

    const ready = await app.inject({ method: 'GET', url: '/api/ready' })
    expect(ready.statusCode).toBe(503)
    expect(ready.json()).toEqual({ ready: false, checks: { bff: 'ok', sessionStore: 'unavailable' } })

    // Liveness is still 200: store health does not affect /api/health.
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    await app.close()
  })

  it('rate-limits authenticated /api reads per identity, exempting health probes', async () => {
    const { app, config, store } = await buildTestApp([], {
      RATE_LIMIT_API_MAX_PER_MINUTE: '2',
    })

    // Docker/Caddy probes never consume or hit the API quota.
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/ready' })).statusCode).toBe(200)

    const session = await createTestSession(config, store)
    const headers = { cookie: sessionCookieHeader(session) }
    expect((await app.inject({ method: 'GET', url: '/api/session', headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/session', headers })).statusCode).toBe(200)

    const limited = await app.inject({ method: 'GET', url: '/api/session', headers })
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ error: { code: 'rate_limited' } })
    expect(limited.headers['x-ratelimit-limit']).toBe('2')
    expect(limited.headers['x-ratelimit-remaining']).toBe('0')
    expect(limited.headers['retry-after']).toBeDefined()

    // Per-session-login key: another user's quota is independent.
    const other = await createTestSession(config, store, { login: 'bob' })
    const otherResponse = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessionCookieHeader(other) },
    })
    expect(otherResponse.statusCode).toBe(200)
    await app.close()
  })

  it('rate-limits mutating requests separately from reads', async () => {
    const { app, config, store } = await buildTestApp(
      [
        {
          method: 'PUT',
          path: '/api/v1/notifications',
          respond: () => new Response(null, { status: 204 }),
        },
      ],
      { RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '1' },
    )
    const session = await createTestSession(config, store)
    const headers = {
      cookie: sessionCookieHeader(session),
      origin: config.appOrigin,
      'x-csrf-token': session.csrfToken,
    }
    const first = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers,
    })
    expect(first.statusCode).toBe(204)

    const second = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers,
    })
    expect(second.statusCode).toBe(429)
    expect(second.json()).toMatchObject({ error: { code: 'rate_limited' } })
    expect(second.headers['retry-after']).toBeDefined()
    await app.close()
  })

  it('pins TRUST_PROXY to a CIDR and derives per-IP quota keys from X-Forwarded-For', async () => {
    const { app } = await buildTestApp([], {
      RATE_LIMIT_API_MAX_PER_MINUTE: '1',
      TRUST_PROXY: '127.0.0.1/32',
    })
    const anonymous = (forwardedFor: string) =>
      app.inject({
        method: 'GET',
        url: '/api/session',
        headers: { 'x-forwarded-for': forwardedFor },
      })

    expect((await anonymous('203.0.113.5')).statusCode).toBe(200)
    // Same client IP hits the per-IP quota.
    expect((await anonymous('203.0.113.5')).statusCode).toBe(429)
    // A different client IP gets its own bucket (proves request.ip trusts the
    // pinned proxy address rather than a fixed value or the proxy's own IP).
    expect((await anonymous('198.51.100.7')).statusCode).toBe(200)
    await app.close()
  })
})

describe('session and config', () => {
  it('returns the unauthenticated session and public configuration', async () => {
    const { app } = await buildTestApp([])
    const session = await app.inject({ method: 'GET', url: '/api/session' })
    expect(session.statusCode).toBe(200)
    expect(session.json()).toEqual({
      authenticated: false,
      instance: {
        forgejoVersion: 'unknown',
        publicGitUrl: 'https://git.example.test',
        publicSshPort: 2222,
      },
    })

    const config = await app.inject({ method: 'GET', url: '/api/config' })
    expect(config.statusCode).toBe(200)
    expect(config.json()).toMatchObject({
      appName: 'OpenGit',
      publicGitUrl: 'https://git.example.test',
      publicSshPort: 2222,
      forgejoPublicUrl: 'https://git.example.test',
      features: { oidcLogin: true, reverseProxyAuth: true },
    })
    await app.close()
  })

  it('warms the Forgejo version into the authenticated session bootstrap', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/version',
        respond: () => jsonResponse({ version: '17.0.3' }),
      },
    ])
    const auth = await createTestSession(config, store)
    const session = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessionCookieHeader(auth) },
    })
    expect(session.statusCode).toBe(200)
    expect(session.json().instance.forgejoVersion).toBe('17.0.3')
    await app.close()
  })

  it('returns the authenticated user and CSRF token for a session cookie', async () => {
    const { app, config, store } = await buildTestApp([])
    const session = await createTestSession(config, store, { isAdmin: true })
    const response = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.authenticated).toBe(true)
    expect(body.user).toEqual({
      login: 'alice',
      name: 'Alice Example',
      email: 'alice@example.test',
      avatarUrl: 'https://git.example.test/avatars/alice',
      isAdmin: true,
    })
    expect(body.csrfToken).toBe(session.csrfToken)
    expect(response.headers['cache-control']).toBe('no-store')
    await app.close()
  })
})

describe('dashboard aggregation', () => {
  it('aggregates real Forgejo counts and recent activity as the session user', async () => {
    const routes: FakeRoute[] = [
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/user/repos' && url.searchParams.get('limit') === '1',
        respond: () => jsonResponse([], { headers: { 'x-total-count': '7' } }),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/user/repos' && url.searchParams.get('limit') === '5',
        respond: () => jsonResponse([repoFixture]),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/issues/search' && url.searchParams.get('type') === 'issues',
        respond: () => jsonResponse([], { headers: { 'x-total-count': '5' } }),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/issues/search' && url.searchParams.get('type') === 'pulls',
        respond: () => jsonResponse([], { headers: { 'x-total-count': '2' } }),
      },
      {
        method: 'GET',
        path: (url) => url.pathname === '/api/v1/repos/issues/search',
        respond: () => jsonResponse([issueActivityFixture, pullActivityFixture]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/actions/runs',
        respond: () => jsonResponse([runFixture, { ...runFixture, id: 10, status: 'success', conclusion: 'success' }]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([commitFixture]),
      },
    ]

    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.stats).toEqual({ openIssues: 5, openPulls: 2, activeRuns: 1, repositories: 7 })
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.activity).toHaveLength(5)
    expect(body.activity[0]).toMatchObject({ kind: 'pull', repo: 'acme/proj', href: '/repos/acme/proj/pull/4' })
    expect(body.activity.map((item: { kind: string }) => item.kind).sort()).toEqual([
      'commit',
      'issue',
      'pull',
      'run',
      'run',
    ])
    const commitItem = body.activity.find((item: { kind: string }) => item.kind === 'commit')
    expect(commitItem).toMatchObject({
      title: 'Refactor transport',
      href: '/repos/acme/proj/commit/abcdef1234567890abcdef1234567890abcdef12',
    })
    const runItem = body.activity.find((item: { kind: string }) => item.kind === 'run')
    expect(runItem).toMatchObject({ detail: 'push · running', href: '/repos/acme/proj/actions/runs/9' })

    // Every upstream call must carry only the session-derived identity header.
    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    expect(fake.calls.some((call) => call.url.pathname === '/api/v1/version')).toBe(false)

    // Second hit is cached: no additional upstream calls within the TTL.
    const callCount = fake.calls.length
    const cached = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(cached.statusCode).toBe(200)
    expect(fake.calls.length).toBe(callCount)
    await app.close()
  })

  it('rejects unauthenticated dashboard requests with the contract error body', async () => {
    const { app } = await buildTestApp([])
    const response = await app.inject({ method: 'GET', url: '/api/dashboard' })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in to continue.' },
    })
    await app.close()
  })
})

describe('repository routes', () => {
  it('maps repo overview with config-derived clone URLs', async () => {
    const { app, config, store, fake } = await buildTestApp([
      { method: 'GET', path: '/api/v1/repos/acme/proj', respond: () => jsonResponse(repoFixture) },
      {
        method: 'GET',
        path: '/api/v1/orgs/acme',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/branches',
        respond: () =>
          jsonResponse([
            { name: 'main', commit: { id: 'sha-main', timestamp: '2026-12-14T00:00:00Z' }, protected: true },
          ]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/tags',
        respond: () =>
          jsonResponse([{ name: 'v1.0.0', commit: { sha: 'sha-tag', created: '2026-12-01T00:00:00Z' } }]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([commitFixture]),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/overview',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.repo).toMatchObject({
      id: 11,
      fullName: 'acme/proj',
      defaultBranch: 'main',
      private: false,
      empty: false,
      owner: { login: 'acme', type: 'user' },
      cloneUrl: 'https://git.example.test/acme/proj.git',
      sshUrl: 'ssh://git@git.example.test:2222/acme/proj.git',
    })
    expect(body.defaultBranch).toBe('main')
    expect(body.branches).toEqual([
      { name: 'main', sha: 'sha-main', isProtected: true, updatedAt: '2026-12-14T00:00:00Z' },
    ])
    expect(body.tags).toEqual([{ name: 'v1.0.0', sha: 'sha-tag', createdAt: '2026-12-01T00:00:00Z' }])
    expect(body.latestCommit).toMatchObject({
      sha: commitFixture.sha,
      shortSha: 'abcdef1',
      message: 'Refactor transport',
      href: '/repos/acme/proj/commit/abcdef1234567890abcdef1234567890abcdef12',
    })
    expect(fake.calls.every((call) => call.headers['x-webauth-user'] === 'alice')).toBe(true)
    await app.close()
  })

  it('lists directory entries with directories first', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([commitFixture]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/contents/src',
        respond: () =>
          jsonResponse([
            { name: 'app.ts', path: 'src/app.ts', type: 'file', size: 120, sha: 'sha-file' },
            { name: 'components', path: 'src/components', type: 'dir', size: 0, sha: 'sha-dir' },
          ]),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/tree?ref=main&path=src',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.ref).toBe('main')
    expect(body.commitSha).toBe(commitFixture.sha)
    expect(body.path).toBe('src')
    expect(body.entries.map((entry: { type: string; name: string }) => entry)).toEqual([
      { name: 'components', path: 'src/components', type: 'dir', size: null, sha: 'sha-dir' },
      { name: 'app.ts', path: 'src/app.ts', type: 'file', size: 120, sha: 'sha-file' },
    ])
    await app.close()
  })

  it('decodes file content, detects language and marks binary files', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([commitFixture]),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/contents/README.md',
        respond: () =>
          jsonResponse({
            name: 'README.md',
            path: 'README.md',
            type: 'file',
            size: 8,
            sha: 'sha-readme',
            encoding: 'base64',
            content: Buffer.from('# Hello\n').toString('base64'),
          }),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/contents/assets/logo.png',
        respond: () =>
          jsonResponse({
            name: 'logo.png',
            path: 'assets/logo.png',
            type: 'file',
            size: 5,
            sha: 'sha-png',
            encoding: 'base64',
            content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]).toString('base64'),
          }),
      },
    ])
    const session = await createTestSession(config, store)

    const text = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/file?ref=main&path=README.md',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(text.statusCode).toBe(200)
    expect(text.json()).toMatchObject({
      ref: 'main',
      commitSha: commitFixture.sha,
      path: 'README.md',
      name: 'README.md',
      language: 'Markdown',
      binary: false,
      truncated: false,
      content: '# Hello\n',
      rawUrl: '/api/repos/acme/proj/raw?ref=main&path=README.md',
    })

    const binary = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/file?ref=main&path=assets/logo.png',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(binary.statusCode).toBe(200)
    expect(binary.json()).toMatchObject({ binary: true, content: null })
    await app.close()
  })

  it('serves raw bytes only as hardened downloads, never as active content', async () => {
    const rawRoute = (file: string, contentType: string, body: string) => ({
      method: 'GET' as const,
      path: `/api/v1/repos/acme/proj/raw/${file}`,
      respond: () =>
        new Response(body, { status: 200, headers: { 'content-type': contentType } }),
    })
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([commitFixture]),
      },
      rawRoute('README.md', 'text/plain; charset=utf-8', 'raw file text'),
      rawRoute('evil.html', 'text/html; charset=utf-8', '<script>alert(document.cookie)</script>'),
      rawRoute('evil.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      rawRoute('pixel.png', 'image/png', 'not-really-a-png'),
    ])
    const session = await createTestSession(config, store)
    const fetchRaw = (path: string) =>
      app.inject({
        method: 'GET',
        url: `/api/repos/acme/proj/raw?ref=main&path=${encodeURIComponent(path)}`,
        headers: { cookie: sessionCookieHeader(session) },
      })

    const markdown = await fetchRaw('README.md')
    expect(markdown.statusCode).toBe(200)
    expect(markdown.body).toBe('raw file text')
    expect(markdown.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(markdown.headers['x-content-type-options']).toBe('nosniff')
    expect(markdown.headers['content-disposition']).toBe('attachment; filename="README.md"')
    expect(markdown.headers['cache-control']).toContain('private')
    expect(String(markdown.headers['content-security-policy'])).toContain('sandbox')

    // A repository-supplied HTML file must never be renderable as active
    // content on the app origin.
    const html = await fetchRaw('evil.html')
    expect(html.statusCode).toBe(200)
    expect(html.headers['content-type']).toBe('application/octet-stream')
    expect(html.headers['content-disposition']).toBe('attachment; filename="evil.html"')
    expect(html.headers['x-content-type-options']).toBe('nosniff')
    expect(html.headers['x-download-options']).toBe('noopen')
    expect(String(html.headers['content-security-policy'])).toContain('sandbox')
    expect(String(html.headers['content-security-policy'])).toContain("default-src 'none'")
    expect(html.body).toContain('<script>') // bytes are still downloadable
    // The app-wide CSP must not replace the stricter sandbox CSP.
    expect(String(html.headers['content-security-policy'])).not.toContain('script-src')

    // SVG is untrusted too: coerced to download bytes, never rendered.
    const svg = await fetchRaw('evil.svg')
    expect(svg.headers['content-type']).toBe('application/octet-stream')
    expect(svg.headers['content-disposition']).toBe('attachment; filename="evil.svg"')

    // Inert raster images keep their type (Content-Disposition is ignored for
    // <img> subresources) but are still attachments.
    const png = await fetchRaw('pixel.png')
    expect(png.headers['content-type']).toBe('image/png')
    expect(png.headers['content-disposition']).toBe('attachment; filename="pixel.png"')

    await app.close()
  })

  it('rejects traversal-shaped paths before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp([])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/file?ref=main&path=src%2F..%2F..%2Fetc%2Fpasswd',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'invalid_path' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

describe('notifications', () => {
  it('maps the notification inbox and unread count', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/notifications',
        respond: () => jsonResponse(notificationFixtures),
      },
      {
        method: 'GET',
        path: '/api/v1/notifications/new',
        respond: () => jsonResponse({ new: 2 }),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      unreadCount: 2,
      items: [
        {
          id: '21',
          unread: true,
          title: 'Fix sync bug',
          subjectType: 'Issue',
          repoFullName: 'acme/proj',
          href: '/acme/proj/issues/3',
        },
      ],
    })
    expect(fake.calls.every((call) => call.headers['x-webauth-user'] === 'alice')).toBe(true)
    await app.close()
  })
})

describe('auth routes', () => {
  const oidcDiscoveryRoute: FakeRoute = {
    method: 'GET',
    path: '/.well-known/openid-configuration',
    respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
  }

  it('runs the full id_token login flow and issues a server-side session', async () => {
    let expectedNonce = ''
    const { app, store, fake } = await buildTestApp([
      oidcDiscoveryRoute,
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: async () =>
          jsonResponse({
            access_token: 'SECRET-ACCESS-TOKEN',
            refresh_token: 'SECRET-REFRESH-TOKEN',
            token_type: 'bearer',
            id_token: await signIdToken({ nonce: expectedNonce }),
          }),
      },
      {
        method: 'GET',
        path: '/api/v1/user',
        respond: () =>
          jsonResponse({
            id: 42,
            login: 'alice',
            full_name: 'Alice Example',
            email: 'alice@example.test',
            avatar_url: 'https://git.example.test/avatars/alice',
            is_admin: false,
          }),
      },
    ])

    const login = await app.inject({
      method: 'GET',
      url: '/auth/login?returnTo=%2Frepos%2Facme%2Fproj%3Ftab%3Dcode',
    })
    expect(login.statusCode).toBe(302)
    const location = new URL(String(login.headers.location))
    expect(location.origin + location.pathname).toBe('https://git.example.test/login/oauth/authorize')
    expect(location.searchParams.get('client_id')).toBe(TEST_CLIENT_ID)
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expectedNonce = location.searchParams.get('nonce') ?? ''
    const state = location.searchParams.get('state') ?? ''
    expect(expectedNonce.length).toBeGreaterThan(20)
    expect(state.length).toBeGreaterThan(20)

    const flowCookies = cookiesFromHeaders(login.headers)
    const flowCookie = readSetCookie(flowCookies, 'opengit_oidc')
    expect(flowCookie).not.toBeNull()
    expect(flowCookies.join(';')).toContain('HttpOnly')
    expect(flowCookies.join(';')).toContain('SameSite=Lax')

    const callback = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=the-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: flowCookie! },
    })
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/repos/acme/proj?tab=code')
    expect(JSON.stringify(callback.headers)).not.toContain('SECRET-ACCESS-TOKEN')
    expect(JSON.stringify(callback.headers)).not.toContain('SECRET-REFRESH-TOKEN')

    const sessionCookies = cookiesFromHeaders(callback.headers)
    const sessionCookie = readSetCookie(sessionCookies, 'opengit_session')
    expect(sessionCookie).not.toBeNull()
    expect(sessionCookies.join(';')).toContain('HttpOnly')
    expect(store.size()).toBe(1)

    const session = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessionCookie! },
    })
    expect(session.json()).toMatchObject({
      authenticated: true,
      user: { login: 'alice', name: 'Alice Example', isAdmin: false },
    })

    // Identity came from the reverse-proxy header, and the token exchange was
    // a confidential server-to-server form post with PKCE.
    const userCall = fake.calls.find((call) => call.url.pathname === '/api/v1/user')
    expect(userCall?.headers['x-webauth-user']).toBe('alice')
    expect(userCall?.headers.authorization).toBeUndefined()
    const tokenCall = fake.calls.find((call) => call.url.pathname === '/login/oauth/access_token')
    expect(tokenCall?.headers['content-type']).toBe('application/x-www-form-urlencoded')
    const tokenForm = new URLSearchParams(tokenCall?.body ?? '')
    expect(tokenForm.get('grant_type')).toBe('authorization_code')
    expect(tokenForm.get('code')).toBe('the-code')
    expect((tokenForm.get('code_verifier') ?? '').length).toBeGreaterThanOrEqual(43)
    await app.close()
  })

  it('fails closed when the token endpoint returns no id_token', async () => {
    const { app, store } = await buildTestApp([
      oidcDiscoveryRoute,
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: () => jsonResponse({ access_token: 'SECRET-ACCESS-TOKEN' }),
      },
    ])
    const login = await app.inject({ method: 'GET', url: '/auth/login' })
    const location = new URL(String(login.headers.location))
    const state = location.searchParams.get('state') ?? ''
    const flowCookie = readSetCookie(cookiesFromHeaders(login.headers), 'opengit_oidc')

    const callback = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=the-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: flowCookie! },
    })
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/?auth_error=missing_id_token')
    expect(readSetCookie(cookiesFromHeaders(callback.headers), 'opengit_session')).toBeNull()
    expect(store.size()).toBe(0)
    await app.close()
  })

  it('rejects a callback with a mismatched state before exchanging the code', async () => {
    const { app, store } = await buildTestApp([oidcDiscoveryRoute])
    const login = await app.inject({ method: 'GET', url: '/auth/login' })
    const flowCookie = readSetCookie(cookiesFromHeaders(login.headers), 'opengit_oidc')

    const callback = await app.inject({
      method: 'GET',
      url: '/auth/callback?code=the-code&state=wrong-state',
      headers: { cookie: flowCookie! },
    })
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/?auth_error=state_mismatch')
    expect(store.size()).toBe(0)
    await app.close()
  })

  it('logs out, destroys the session and rejects disallowed origins', async () => {
    const { app, config, store } = await buildTestApp([])
    const session = await createTestSession(config, store)

    const evil = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: sessionCookieHeader(session), origin: 'https://evil.example' },
    })
    expect(evil.statusCode).toBe(403)
    expect(evil.json()).toMatchObject({ error: { code: 'origin_not_allowed' } })

    const crossSite = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: {
        cookie: sessionCookieHeader(session),
        origin: config.appOrigin,
        'sec-fetch-site': 'cross-site',
      },
    })
    expect(crossSite.statusCode).toBe(403)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: sessionCookieHeader(session), origin: config.appOrigin },
    })
    expect(noCsrf.statusCode).toBe(403)

    const logout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: {
        cookie: sessionCookieHeader(session),
        origin: config.appOrigin,
        'x-csrf-token': session.csrfToken,
      },
    })
    expect(logout.statusCode).toBe(204)
    expect(store.size()).toBe(0)

    const getLogout = await app.inject({
      method: 'GET',
      url: '/auth/logout',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(getLogout.statusCode).toBe(404)

    const after = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(after.json()).toMatchObject({ authenticated: false })
    await app.close()
  })
})

describe('SPA hosting', () => {
  it('serves index.html for client routes and JSON errors for API routes', async () => {
    const webDist = await mkdtemp(join(tmpdir(), 'opengit-web-'))
    await writeFile(
      join(webDist, 'index.html'),
      '<!doctype html><html><body><div id="root">opengit-marker</div></body></html>',
      'utf8',
    )
    const { app } = await buildTestApp([], { WEB_DIST: webDist })

    const spaRoute = await app.inject({ method: 'GET', url: '/repos/acme/proj/tree/main' })
    expect(spaRoute.statusCode).toBe(200)
    expect(spaRoute.headers['content-type']).toContain('text/html')
    expect(spaRoute.body).toContain('opengit-marker')

    const root = await app.inject({ method: 'GET', url: '/' })
    expect(root.statusCode).toBe(200)
    expect(root.body).toContain('opengit-marker')

    // Dotted repository file/blob paths are SPA routes, not static assets.
    for (const url of [
      '/repos/acme/proj/blob/main/src/App.tsx',
      '/repos/acme/proj/tree/main/docs/guide.md',
      '/users/alice',
      '/settings/profile',
      '/admin/overview',
    ]) {
      const route = await app.inject({ method: 'GET', url })
      expect(route.statusCode, url).toBe(200)
      expect(route.headers['content-type'], url).toContain('text/html')
      expect(route.body, url).toContain('opengit-marker')
    }

    const apiMissing = await app.inject({ method: 'GET', url: '/api/does-not-exist' })
    expect(apiMissing.statusCode).toBe(404)
    expect(apiMissing.json()).toMatchObject({ error: { code: 'not_found' } })

    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing-abc123.js' })
    expect(missingAsset.statusCode).toBe(404)
    expect(missingAsset.json()).toMatchObject({ error: { code: 'not_found' } })

    await app.close()
    await rm(webDist, { recursive: true, force: true })
  })
})
