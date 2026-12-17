import { describe, expect, it } from 'vitest'
import type {
  DeleteRepositoryResponse,
  RepoGeneralSettingsResponse,
  RepoOwnersResponse,
  RepoSummary,
} from '@opengit/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeCall,
  type FakeRoute,
} from './helpers.js'

const LIMITS = {
  RATE_LIMIT_MUTATION_MAX_PER_MINUTE: '1000',
  RATE_LIMIT_API_MAX_PER_MINUTE: '10000',
}

const aliceAvatar = 'https://git.example.test/avatars/alice'

const baseRepo = {
  id: 11,
  owner: { login: 'alice', avatar_url: aliceAvatar },
  name: 'demo',
  full_name: 'alice/demo',
  description: 'A project',
  website: 'https://example.test',
  private: true,
  empty: false,
  archived: false,
  default_branch: 'main',
  has_issues: true,
  has_pull_requests: true,
  permissions: { admin: true, push: true, pull: true },
  html_url: 'https://git.example.test/alice/demo',
  updated_at: '2026-12-15T00:00:00Z',
}

function repo(overrides: Record<string, unknown> = {}) {
  return { ...baseRepo, ...overrides }
}

const mainBranch = {
  name: 'main',
  commit: { id: 'main-sha', timestamp: '2026-12-14T10:00:00Z' },
  protected: true,
}

function sessionHeaders(session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}): Record<string, string> {
  return {
    cookie: sessionCookieHeader(session),
    'x-csrf-token': session.csrfToken,
  }
}

function parseBody(call: FakeCall): Record<string, unknown> {
  return JSON.parse(call.body ?? '{}') as Record<string, unknown>
}

async function buildWithSession(routes: FakeRoute[]) {
  const built = await buildTestApp(routes, LIMITS)
  const session = await createTestSession(built.config, built.store)
  return { ...built, session }
}

// ── Authentication / CSRF ───────────────────────────────────────────────────

describe('repository management authentication', () => {
  const endpoints: Array<{
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    url: string
    payload?: Record<string, unknown>
  }> = [
    { method: 'GET', url: '/api/repos/owners' },
    { method: 'GET', url: '/api/repos/alice/demo/settings' },
    { method: 'GET', url: '/api/repos/alice/demo/commits' },
    { method: 'GET', url: '/api/repos/alice/demo/commits/abcdef' },
    { method: 'GET', url: '/api/repos/alice/demo/compare' },
    { method: 'POST', url: '/api/repos', payload: { name: 'fresh' } },
    {
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      payload: { archived: true },
    },
    { method: 'DELETE', url: '/api/repos/alice/demo', payload: { confirm: 'alice/demo' } },
    {
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      payload: { title: 'A pull request', base: 'main', head: 'feature' },
    },
  ]
  const mutations = endpoints.filter((endpoint) => endpoint.method !== 'GET')

  it('rejects every endpoint without a session', async () => {
    const { app } = await buildTestApp([], LIMITS)
    for (const endpoint of endpoints) {
      const response = await app.inject({
        method: endpoint.method,
        url: endpoint.url,
        ...(endpoint.payload === undefined ? {} : { payload: endpoint.payload }),
      })
      expect(response.statusCode, `${endpoint.method} ${endpoint.url}`).toBe(401)
      expect(response.json()).toEqual({
        error: { code: 'unauthenticated', message: 'Sign in to continue.' },
      })
    }
    await app.close()
  })

  it('requires a valid CSRF token for every mutation', async () => {
    const { app, session } = await buildWithSession([])
    for (const endpoint of mutations) {
      const response = await app.inject({
        method: endpoint.method,
        url: endpoint.url,
        headers: { cookie: sessionCookieHeader(session) },
        payload: endpoint.payload,
      })
      expect(response.statusCode, `${endpoint.method} ${endpoint.url}`).toBe(403)
      expect(response.json()).toEqual({
        error: {
          code: 'csrf_invalid',
          message: 'The CSRF token is missing or invalid. Reload the page and try again.',
        },
      })
    }
    await app.close()
  })

  it('rejects a cross-origin mutation even with a valid session and CSRF token', async () => {
    const { app, session } = await buildWithSession([])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: { ...sessionHeaders(session), origin: 'https://evil.example.test' },
      payload: { name: 'fresh' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json().error.code).toBe('origin_not_allowed')
    await app.close()
  })
})

// ── GET /api/repos/owners ───────────────────────────────────────────────────

describe('GET /api/repos/owners', () => {
  it('returns the personal owner first and deduped, alphabetized organizations', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/user/orgs',
        respond: (_url, call) => {
          expect(call.headers['x-webauth-user']).toBe('alice')
          expect(call.headers.authorization).toBeUndefined()
          expect(call.headers.cookie).toBeUndefined()
          return jsonResponse([
            { username: 'zeta', avatar_url: 'https://git.example.test/a/zeta' },
            { username: 'Acme', avatar_url: 'https://git.example.test/a/acme' },
            { username: 'acme', avatar_url: 'https://git.example.test/a/acme-2' },
            { username: 'alice', avatar_url: 'https://git.example.test/a/not-personal' },
            { username: 'bad name', avatar_url: 'https://git.example.test/a/bad' },
            { avatar_url: 'https://git.example.test/a/missing' },
          ])
        },
      },
    ])

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/owners',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as RepoOwnersResponse
    expect(body.items).toEqual([
      { login: 'alice', type: 'user', avatarUrl: aliceAvatar },
      { login: 'Acme', type: 'organization', avatarUrl: 'https://git.example.test/a/acme' },
      { login: 'zeta', type: 'organization', avatarUrl: 'https://git.example.test/a/zeta' },
    ])
    expect(typeof body.generatedAt).toBe('string')
    expect(fake.calls).toHaveLength(1)
    await app.close()
  })

  it('maps an upstream failure through the shared error contract', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/user/orgs',
        respond: () => jsonResponse({ message: 'boom' }, { status: 500 }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/owners',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(502)
    expect(response.json().error.code).toBe('upstream_unavailable')
    await app.close()
  })
})

// ── POST /api/repos ─────────────────────────────────────────────────────────

describe('POST /api/repos', () => {
  it('creates a personal repository with defaults and the initialized README', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const createdRepo = repo({
      id: 21,
      name: 'fresh',
      full_name: 'alice/fresh',
      description: null,
      default_branch: 'main',
      html_url: 'https://git.example.test/alice/fresh',
    })
    const { app, session, fake } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: (_url, call) => {
          expect(call.headers['x-webauth-user']).toBe('alice')
          expect(call.headers.authorization).toBeUndefined()
          payloads.push(parseBody(call))
          return jsonResponse(createdRepo, { status: 201 })
        },
      },
    ])

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'fresh' },
    })
    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(payloads).toEqual([
      {
        name: 'fresh',
        private: true,
        auto_init: true,
        default_branch: 'main',
        readme: 'Default',
      },
    ])
    const body = response.json() as RepoSummary
    expect(body.owner).toEqual({ login: 'alice', type: 'user', avatarUrl: aliceAvatar })
    expect(body.name).toBe('fresh')
    expect(body.fullName).toBe('alice/fresh')
    expect(body.defaultBranch).toBe('main')
    expect(body.cloneUrl).toBe('https://git.example.test/alice/fresh.git')
    expect(fake.calls.map((call) => call.url.pathname)).toEqual(['/api/v1/user/repos'])
    await app.close()
  })

  it('sends trimmed description, privacy, custom default branch and auto_init options', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(
            repo({
              id: 22,
              name: 'custom',
              full_name: 'alice/custom',
              description: 'Hello world',
              private: false,
              default_branch: 'trunk',
            }),
            { status: 201 },
          )
        },
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: {
        name: ' custom ',
        description: '  Hello world  ',
        private: false,
        autoInit: true,
        defaultBranch: 'trunk',
      },
    })
    expect(response.statusCode).toBe(201)
    expect(payloads[0]).toEqual({
      name: 'custom',
      description: 'Hello world',
      private: false,
      auto_init: true,
      default_branch: 'trunk',
      readme: 'Default',
    })
    expect(response.json().defaultBranch).toBe('trunk')
    await app.close()
  })

  it('creates an empty repository without a README when autoInit is false', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(
            repo({
              id: 23,
              name: 'empty',
              full_name: 'alice/empty',
              empty: true,
              default_branch: 'develop',
            }),
            { status: 201 },
          )
        },
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'empty', autoInit: false, defaultBranch: 'develop' },
    })
    expect(response.statusCode).toBe(201)
    expect(payloads[0]).toEqual({
      name: 'empty',
      private: true,
      auto_init: false,
      default_branch: 'develop',
    })
    expect(payloads[0]).not.toHaveProperty('readme')
    expect(response.json().empty).toBe(true)
    expect(response.json().defaultBranch).toBe('develop')
    await app.close()
  })

  it('creates in an organization the user belongs to', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/user/orgs',
        respond: () =>
          jsonResponse([{ username: 'acme', avatar_url: 'https://git.example.test/a/acme' }]),
      },
      {
        method: 'POST',
        path: '/api/v1/orgs/acme/repos',
        respond: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(
            repo({
              id: 24,
              owner: { login: 'acme', avatar_url: 'https://git.example.test/a/acme' },
              name: 'proj',
              full_name: 'acme/proj',
            }),
            { status: 201 },
          )
        },
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { owner: 'acme', name: 'proj' },
    })
    expect(response.statusCode).toBe(201)
    expect(payloads[0]).toMatchObject({ name: 'proj', auto_init: true, readme: 'Default' })
    const body = response.json() as RepoSummary
    expect(body.owner).toEqual({
      login: 'acme',
      type: 'organization',
      avatarUrl: 'https://git.example.test/a/acme',
    })
    expect(fake.calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
      'GET /api/v1/user/orgs',
      'POST /api/v1/orgs/acme/repos',
    ])
    await app.close()
  })

  it('returns 403 owner_not_allowed when the owner is not one of the user organizations', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/user/orgs',
        respond: () => jsonResponse([{ username: 'acme', avatar_url: '' }]),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { owner: 'other-org', name: 'proj' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      error: {
        code: 'owner_not_allowed',
        message: "You don't have permission to create repositories for that owner.",
      },
    })
    expect(fake.calls.some((call) => call.method === 'POST')).toBe(false)
    await app.close()
  })

  it('maps a duplicate repository name to 409 repo_exists', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: () =>
          jsonResponse(
            { message: 'The repository with the same name already exists.' },
            { status: 409 },
          ),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'taken' },
    })
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: {
        code: 'repo_exists',
        message: 'A repository with this name already exists for that owner.',
        upstreamStatus: 409,
      },
    })
    await app.close()
  })

  it('maps a Forgejo 422 [Name] error to a name field error', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: () => jsonResponse({ message: '[Name]: AlphaDashDot' }, { status: 422 }),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'valid-name' },
    })
    expect(response.statusCode).toBe(422)
    const body = response.json()
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.fieldErrors).toEqual({
      name: 'Use letters, digits, hyphens, underscores and dots (max 100).',
    })
    expect(body.error.message).toContain('The repository name is not valid.')
    await app.close()
  })

  it('passes through a safe non-name 422 message with validation_failed', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: () =>
          jsonResponse({ message: 'Repository creation is disabled on this instance.' }, { status: 422 }),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'valid-name' },
    })
    expect(response.statusCode).toBe(422)
    expect(response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'Repository creation is disabled on this instance.',
        upstreamStatus: 422,
      },
    })
    await app.close()
  })

  it('maps an upstream 403 to a contextual forbidden error', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: () => jsonResponse({ message: 'forbidden' }, { status: 403 }),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'valid-name' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      error: {
        code: 'forbidden',
        message: "You don't have permission to create repositories for that owner.",
        upstreamStatus: 403,
      },
    })
    await app.close()
  })

  it('maps an upstream 404 to not_found', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'POST',
        path: '/api/v1/user/repos',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
    ])
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { name: 'valid-name' },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json().error.code).toBe('not_found')
    await app.close()
  })

  it('rejects invalid local input before calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    const cases: Array<{ payload: Record<string, unknown>; field: string; status?: number }> = [
      { payload: { name: 'bad name' }, field: 'name' },
      { payload: { name: 'x'.repeat(101) }, field: 'name' },
      { payload: { name: 'ok', description: 'd'.repeat(256) }, field: 'description' },
      { payload: { name: 'ok', defaultBranch: '-bad' }, field: 'defaultBranch' },
      { payload: { name: 'ok', defaultBranch: 'a..b' }, field: 'defaultBranch' },
      { payload: { name: 'ok', defaultBranch: 'bad branch' }, field: 'defaultBranch' },
    ]
    for (const testCase of cases) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/repos',
        headers: sessionHeaders(session),
        payload: testCase.payload,
      })
      expect(response.statusCode, JSON.stringify(testCase.payload)).toBe(400)
      const body = response.json()
      expect(body.error.code).toBe('validation_failed')
      expect(body.error.fieldErrors[testCase.field]).toBeTruthy()
    }
    const invalidOwner = await app.inject({
      method: 'POST',
      url: '/api/repos',
      headers: sessionHeaders(session),
      payload: { owner: 'bad owner', name: 'ok' },
    })
    expect(invalidOwner.statusCode).toBe(400)
    expect(invalidOwner.json().error.code).toBe('invalid_owner')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── GET /api/repos/:owner/:repo/settings ────────────────────────────────────

describe('GET /api/repos/:owner/:repo/settings', () => {
  it('returns mapped settings and branches', async () => {
    const { app, session } = await buildWithSession([
      { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () =>
          jsonResponse([
            mainBranch,
            { name: 'feature/x', commit: { id: 'feat-sha', timestamp: '2026-12-13T10:00:00Z' }, protected: false },
            { name: 'missing-sha' },
          ]),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/settings',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as RepoGeneralSettingsResponse
    expect(body.settings).toEqual({
      owner: 'alice',
      name: 'demo',
      fullName: 'alice/demo',
      description: 'A project',
      website: 'https://example.test',
      private: true,
      archived: false,
      defaultBranch: 'main',
      hasIssues: true,
      hasPullRequests: true,
      canAdmin: true,
      updatedAt: '2026-12-15T00:00:00Z',
    })
    expect(body.branches).toEqual([
      { name: 'main', sha: 'main-sha', isProtected: true, updatedAt: '2026-12-14T10:00:00Z' },
      { name: 'feature/x', sha: 'feat-sha', isProtected: false, updatedAt: '2026-12-13T10:00:00Z' },
    ])
    expect(typeof body.generatedAt).toBe('string')
    await app.close()
  })

  it('returns canAdmin false for a non-admin viewer without failing', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () =>
          jsonResponse(
            repo({
              permissions: { admin: false, push: true, pull: true },
              description: '',
              website: '',
              archived: true,
              has_issues: false,
              has_pull_requests: false,
            }),
          ),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch]),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/settings',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoGeneralSettingsResponse
    expect(body.settings.canAdmin).toBe(false)
    expect(body.settings.description).toBeNull()
    expect(body.settings.website).toBeNull()
    expect(body.settings.archived).toBe(true)
    expect(body.settings.hasIssues).toBe(false)
    expect(body.settings.hasPullRequests).toBe(false)
    await app.close()
  })

  it('degrades branches to an empty list when the branch endpoint fails', async () => {
    const { app, session } = await buildWithSession([
      { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse({ message: 'nope' }, { status: 500 }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/settings',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().branches).toEqual([])
    await app.close()
  })

  it('maps an upstream repository 404 to not_found', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/missing',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/missing/branches',
        respond: () => jsonResponse([]),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/missing/settings',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json().error.code).toBe('not_found')
    await app.close()
  })
})

// ── PATCH /api/repos/:owner/:repo/settings ──────────────────────────────────

describe('PATCH /api/repos/:owner/:repo/settings', () => {
  it('requires repository admin', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () =>
          jsonResponse(repo({ permissions: { admin: false, push: true, pull: true } })),
      },
    ])
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      headers: sessionHeaders(session),
      payload: { archived: true },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      error: {
        code: 'forbidden',
        message: 'You need repository admin access to change these settings.',
      },
    })
    expect(fake.calls.some((call) => call.method === 'PATCH')).toBe(false)
    await app.close()
  })

  it('validates the default branch against the branch list before patching', async () => {
    const { app, session, fake } = await buildWithSession([
      { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch]),
      },
    ])
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      headers: sessionHeaders(session),
      payload: { defaultBranch: 'does-not-exist' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'The default branch must be an existing branch.',
        fieldErrors: { defaultBranch: 'The default branch must be an existing branch.' },
      },
    })
    expect(fake.calls.some((call) => call.method === 'PATCH')).toBe(false)
    await app.close()
  })

  it('clears description and website with empty strings and returns fresh settings', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo({ description: 'old', website: 'https://old.example.test' })),
      },
      {
        method: 'PATCH',
        path: '/api/v1/repos/alice/demo',
        respond: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(repo({ description: '', website: '' }))
        },
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch]),
      },
    ])
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      headers: sessionHeaders(session),
      payload: { description: '', website: null },
    })
    expect(response.statusCode).toBe(200)
    expect(payloads).toEqual([{ description: '', website: '' }])
    const body = response.json() as RepoGeneralSettingsResponse
    expect(body.settings.description).toBeNull()
    expect(body.settings.website).toBeNull()
    await app.close()
  })

  it('rejects unsafe websites and empty updates without calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    const badWebsites = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.test/file',
      'https://user:pass@example.test/',
      'not a url',
    ]
    for (const website of badWebsites) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/alice/demo/settings',
        headers: sessionHeaders(session),
        payload: { website },
      })
      expect(response.statusCode, website).toBe(400)
      expect(response.json().error.code).toBe('validation_failed')
      expect(response.json().error.fieldErrors.website).toBeTruthy()
    }
    const empty = await app.inject({
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      headers: sessionHeaders(session),
      payload: {},
    })
    expect(empty.statusCode).toBe(400)
    expect(empty.json().error.code).toBe('validation_failed')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('patches all supported fields including archive and feature toggles', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const branchCalls: FakeCall[] = []
    const { app, session } = await buildWithSession([
      { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: (_url, call) => {
          branchCalls.push(call)
          return jsonResponse([
            mainBranch,
            { name: 'trunk', commit: { id: 'trunk-sha', timestamp: '2026-12-12T10:00:00Z' }, protected: false },
          ])
        },
      },
      {
        method: 'PATCH',
        path: '/api/v1/repos/alice/demo',
        respond: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(
            repo({
              description: 'New description',
              website: 'https://example.test/docs',
              private: false,
              default_branch: 'trunk',
              archived: false,
              has_issues: false,
              has_pull_requests: false,
            }),
          )
        },
      },
    ])
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/alice/demo/settings',
      headers: sessionHeaders(session),
      payload: {
        description: '  New description  ',
        website: ' https://example.test/docs ',
        private: false,
        defaultBranch: 'trunk',
        archived: false,
        hasIssues: false,
        hasPullRequests: false,
      },
    })
    expect(response.statusCode).toBe(200)
    expect(payloads).toEqual([
      {
        description: 'New description',
        website: 'https://example.test/docs',
        private: false,
        archived: false,
        has_issues: false,
        has_pull_requests: false,
        default_branch: 'trunk',
      },
    ])
    // Validation read + post-patch re-read of branches.
    expect(branchCalls).toHaveLength(2)
    const body = response.json() as RepoGeneralSettingsResponse
    expect(body.settings.defaultBranch).toBe('trunk')
    expect(body.settings.description).toBe('New description')
    expect(body.settings.website).toBe('https://example.test/docs')
    expect(body.settings.hasIssues).toBe(false)
    expect(body.settings.hasPullRequests).toBe(false)
    expect(body.branches.map((branch) => branch.name)).toEqual(['main', 'trunk'])
    await app.close()
  })

  it('archives and unarchives via the archived boolean', async () => {
    let archived = false
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo({ archived })),
      },
      {
        method: 'PATCH',
        path: '/api/v1/repos/alice/demo',
        respond: (_url, call) => {
          const payload = parseBody(call)
          payloads.push(payload)
          archived = payload.archived === true
          return jsonResponse(repo({ archived }))
        },
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch]),
      },
    ])
    for (const next of [true, false]) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/alice/demo/settings',
        headers: sessionHeaders(session),
        payload: { archived: next },
      })
      expect(response.statusCode).toBe(200)
      expect(response.json().settings.archived).toBe(next)
    }
    expect(payloads).toEqual([{ archived: true }, { archived: false }])
    await app.close()
  })

  it('maps upstream PATCH errors safely', async () => {
    for (const scenario of [
      { status: 422, code: 'validation_failed', message: 'Website is invalid.' },
      { status: 403, code: 'forbidden', message: 'You do not have permission to change these settings.' },
      { status: 404, code: 'not_found', message: 'The repository was not found.' },
    ]) {
      const { app, session } = await buildWithSession([
        { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
        {
          method: 'PATCH',
          path: '/api/v1/repos/alice/demo',
          respond: () => jsonResponse({ message: 'upstream failure' }, { status: scenario.status }),
        },
        {
          method: 'GET',
          path: '/api/v1/repos/alice/demo/branches',
          respond: () => jsonResponse([mainBranch]),
        },
      ])
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/alice/demo/settings',
        headers: sessionHeaders(session),
        payload: { description: 'changed' },
      })
      expect(response.statusCode, `status ${scenario.status}`).toBe(
        scenario.status === 422 ? 422 : scenario.status,
      )
      expect(response.json().error.code).toBe(scenario.code)
      expect(response.json().error.message).toBe(
        scenario.status === 422 ? 'upstream failure' : scenario.message,
      )
      await app.close()
    }
  })
})

// ── DELETE /api/repos/:owner/:repo ──────────────────────────────────────────

describe('DELETE /api/repos/:owner/:repo', () => {
  it('requires the exact owner/name confirmation before any upstream call', async () => {
    const { app, session, fake } = await buildWithSession([])
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/repos/alice/demo',
      headers: sessionHeaders(session),
      payload: { confirm: 'alice/other' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'The confirmation does not match the repository name.',
        fieldErrors: { confirm: 'Type owner/name exactly to confirm deletion.' },
      },
    })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('requires repository admin', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () =>
          jsonResponse(repo({ permissions: { admin: false, push: true, pull: true } })),
      },
    ])
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/repos/alice/demo',
      headers: sessionHeaders(session),
      payload: { confirm: 'alice/demo' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({
      error: {
        code: 'forbidden',
        message: 'You need repository admin access to delete this repository.',
      },
    })
    expect(fake.calls.some((call) => call.method === 'DELETE')).toBe(false)
    await app.close()
  })

  it('deletes the repository and returns the confirmation response', async () => {
    const { app, session, fake } = await buildWithSession([
      { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
      {
        method: 'DELETE',
        path: '/api/v1/repos/alice/demo',
        respond: (_url, call) => {
          expect(call.headers['x-webauth-user']).toBe('alice')
          expect(call.headers.authorization).toBeUndefined()
          expect(call.headers.cookie).toBeUndefined()
          return new Response(null, { status: 204 })
        },
      },
    ])
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/repos/alice/demo',
      headers: sessionHeaders(session),
      payload: { confirm: 'alice/demo' },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as DeleteRepositoryResponse
    expect(body).toEqual({ deleted: true, fullName: 'alice/demo' })
    expect(fake.calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
      'GET /api/v1/repos/alice/demo',
      'DELETE /api/v1/repos/alice/demo',
    ])
    await app.close()
  })

  it('maps delete errors safely', async () => {
    for (const scenario of [
      { status: 403, code: 'forbidden', message: 'You need repository admin access to delete this repository.' },
      { status: 404, code: 'not_found', message: 'The repository was not found.' },
    ]) {
      const { app, session } = await buildWithSession([
        { method: 'GET', path: '/api/v1/repos/alice/demo', respond: () => jsonResponse(repo()) },
        {
          method: 'DELETE',
          path: '/api/v1/repos/alice/demo',
          respond: () => jsonResponse({ message: 'nope' }, { status: scenario.status }),
        },
      ])
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/repos/alice/demo',
        headers: sessionHeaders(session),
        payload: { confirm: 'alice/demo' },
      })
      expect(response.statusCode).toBe(scenario.status)
      expect(response.json().error.code).toBe(scenario.code)
      expect(response.json().error.message).toBe(scenario.message)
      await app.close()
    }
  })
})
