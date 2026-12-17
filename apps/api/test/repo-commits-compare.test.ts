import { describe, expect, it } from 'vitest'
import type {
  PullRequestDetail,
  RepoCommitDetailResponse,
  RepoCommitListResponse,
  RepoCommitSummary,
  RepoCompareResponse,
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
const aliceUser = { login: 'alice', full_name: 'Alice Example', avatar_url: aliceAvatar }

const shaA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const shaB = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890a'
const commitA = {
  sha: shaA,
  created: '2026-12-14T08:00:00Z',
  html_url: 'https://git.example.test/alice/demo/commit/a1b2c3',
  commit: {
    message: 'Add feature\n\nDetailed body\nmore',
    author: { name: 'Alice Author', email: 'alice@example.test', date: '2026-12-14T09:00:00Z' },
    committer: {
      name: 'Committer Name',
      email: 'committer@example.test',
      date: '2026-12-14T09:30:00Z',
    },
    verification: { verified: true },
  },
  author: { login: 'alice', avatar_url: aliceAvatar },
  parents: [{ sha: 'parent-1' }, { sha: '' }],
  stats: { total: 5, additions: 4, deletions: 1 },
  files: [
    { filename: 'src/a.ts', status: 'modified' },
    { filename: 'old.txt', status: 'removed' },
    { filename: 'weird.bin', status: 'whatever' },
    { filename: '' },
  ],
}
const commitB = {
  sha: shaB,
  created: '2026-12-13T08:00:00Z',
  commit: { message: 'Fix bug' },
  author: null,
  parents: [],
}

const expectedCommitA: RepoCommitSummary = {
  sha: shaA,
  shortSha: shaA.slice(0, 7),
  message: 'Add feature',
  body: 'Detailed body\nmore',
  authorName: 'Alice Author',
  authorEmail: 'alice@example.test',
  authorLogin: 'alice',
  avatarUrl: aliceAvatar,
  committedAt: '2026-12-14T09:00:00Z',
  verified: true,
  parents: ['parent-1'],
  stats: { additions: 4, deletions: 1, total: 5 },
  href: `/repos/alice/demo/commit/${shaA}`,
}

const mainBranch = {
  name: 'main',
  commit: { id: 'main-sha', timestamp: '2026-12-14T10:00:00Z' },
  protected: false,
}
const featureBranch = {
  name: 'feature',
  commit: { id: 'feature-sha', timestamp: '2026-12-13T10:00:00Z' },
  protected: false,
}

const baseRepo = {
  id: 11,
  owner: { login: 'alice', avatar_url: aliceAvatar },
  name: 'demo',
  full_name: 'alice/demo',
  description: 'A project',
  private: true,
  empty: false,
  archived: false,
  default_branch: 'main',
  has_issues: true,
  has_pull_requests: true,
  permissions: { admin: true, push: true, pull: true },
  updated_at: '2026-12-15T00:00:00Z',
}

function repo(overrides: Record<string, unknown> = {}) {
  return { ...baseRepo, ...overrides }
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

const comparePayload = {
  total_commits: 3,
  commits: [commitA, commitB],
  files: [
    { filename: 'src/a.ts', status: 'modified' },
    { filename: 'new.txt', status: 'added' },
    { filename: 'gone.txt', status: 'removed' },
    { filename: '', status: 'modified' },
  ],
}

interface CompareRouteOptions {
  repo?: Record<string, unknown>
  branches?: Array<Record<string, unknown>>
  compare?: (url: URL) => Response
  pulls?: (url: URL) => Response
}

function compareRoutes(options: CompareRouteOptions = {}): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/repos/alice/demo',
      respond: () => jsonResponse(options.repo ?? repo()),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/alice/demo/branches',
      respond: () =>
        jsonResponse(options.branches ?? [mainBranch, featureBranch]),
    },
    {
      method: 'GET',
      path: (url) => url.pathname.startsWith('/api/v1/repos/alice/demo/compare/'),
      respond: (url) => (options.compare ? options.compare(url) : jsonResponse(comparePayload)),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/alice/demo/pulls',
      respond: (url) => (options.pulls ? options.pulls(url) : jsonResponse([])),
    },
  ]
}

// ── GET /api/repos/:owner/:repo/commits ─────────────────────────────────────

describe('GET /api/repos/:owner/:repo/commits', () => {
  it('uses the repository default branch and maps commits, stats, verification and parents', async () => {
    const seen: URL[] = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo({ default_branch: 'trunk' })),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/commits',
        respond: (url) => {
          seen.push(url)
          // A commit without a SHA is dropped by the mapper.
          return jsonResponse([commitA, { commit: { message: 'no sha' } }], {
            headers: { 'x-total-count': '60' },
          })
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as RepoCommitListResponse
    expect(body.ref).toBe('trunk')
    expect(body.page).toBe(1)
    expect(body.perPage).toBe(30)
    expect(body.total).toBe(60)
    expect(body.hasMore).toBe(true)
    expect(body.items).toEqual([expectedCommitA])
    expect(typeof body.generatedAt).toBe('string')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.searchParams.get('sha')).toBe('trunk')
    expect(seen[0]?.searchParams.get('page')).toBe('1')
    expect(seen[0]?.searchParams.get('limit')).toBe('30')
    expect(seen[0]?.searchParams.get('stat')).toBe('true')
    expect(seen[0]?.searchParams.get('verification')).toBe('true')
    await app.close()
  })

  it('honours a requested ref and pagination without fetching the repository', async () => {
    const seen: URL[] = []
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/commits',
        respond: (url) => {
          seen.push(url)
          return jsonResponse([commitA], { headers: { 'x-total-count': '25' } })
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits?ref=feature%2Fx&page=2&limit=10',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCommitListResponse
    expect(body.ref).toBe('feature/x')
    expect(body.page).toBe(2)
    expect(body.perPage).toBe(10)
    expect(body.total).toBe(25)
    expect(body.hasMore).toBe(true)
    expect(seen[0]?.searchParams.get('sha')).toBe('feature/x')
    expect(fake.calls.map((call) => call.url.pathname)).toEqual([
      '/api/v1/repos/alice/demo/commits',
    ])
    await app.close()
  })

  it('computes hasMore from the page size when x-total-count is absent', async () => {
    let items: unknown[] = [commitA, commitB]
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/commits',
        respond: () => jsonResponse(items),
      },
    ])
    const first = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits?ref=main&limit=2',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(first.statusCode).toBe(200)
    expect(first.json().total).toBeNull()
    expect(first.json().hasMore).toBe(true)

    items = [commitA]
    const second = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits?ref=main&limit=2',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(second.json().hasMore).toBe(false)
    await app.close()
  })

  it('clamps limit to 50 and page to 1000', async () => {
    const seen: URL[] = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/commits',
        respond: (url) => {
          seen.push(url)
          return jsonResponse([])
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits?ref=main&page=5000&limit=500',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(seen[0]?.searchParams.get('limit')).toBe('50')
    expect(seen[0]?.searchParams.get('page')).toBe('1000')
    expect(response.json().perPage).toBe(50)
    expect(response.json().page).toBe(1000)
    await app.close()
  })

  it('rejects an invalid ref before calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits?ref=-bad',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('invalid_ref')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps upstream 404 and 422 to the selected-ref not_found contract', async () => {
    for (const status of [404, 422]) {
      const { app, session } = await buildWithSession([
        {
          method: 'GET',
          path: '/api/v1/repos/alice/demo/commits',
          respond: () => jsonResponse({ message: 'no such ref' }, { status }),
        },
      ])
      const response = await app.inject({
        method: 'GET',
        url: '/api/repos/alice/demo/commits?ref=missing',
        headers: { cookie: sessionCookieHeader(session) },
      })
      expect(response.statusCode).toBe(404)
      expect(response.json()).toEqual({
        error: {
          code: 'not_found',
          message: 'The selected branch or ref was not found.',
          upstreamStatus: status,
        },
      })
      await app.close()
    }
  })
})

// ── GET /api/repos/:owner/:repo/commits/:sha ────────────────────────────────

const diffText = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 export function a() {
-  return 1
+  return 2
 }
`

describe('GET /api/repos/:owner/:repo/commits/:sha', () => {
  it('returns the mapped commit, parsed diff files and normalized changed files', async () => {
    const calls: string[] = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}`,
        respond: (_url, call) => {
          calls.push(call.url.pathname)
          return jsonResponse(commitA)
        },
      },
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}.diff`,
        respond: (_url, call) => {
          calls.push(call.url.pathname)
          return new Response(diffText, {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          })
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: `/api/repos/alice/demo/commits/${shaA}`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as RepoCommitDetailResponse
    expect(body.commit).toEqual(expectedCommitA)
    expect(body.files).toHaveLength(1)
    expect(body.files[0]?.path).toBe('src/a.ts')
    expect(body.files[0]?.status).toBe('modified')
    expect(body.files[0]?.additions).toBe(1)
    expect(body.files[0]?.deletions).toBe(1)
    expect(body.changedFiles).toEqual([
      { path: 'src/a.ts', status: 'modified' },
      { path: 'old.txt', status: 'deleted' },
      { path: 'weird.bin', status: 'unknown' },
    ])
    expect(body.truncated).toBe(false)
    expect(calls.sort()).toEqual([
      `/api/v1/repos/alice/demo/git/commits/${shaA}`,
      `/api/v1/repos/alice/demo/git/commits/${shaA}.diff`,
    ])
    await app.close()
  })

  it('degrades to an empty diff when the diff endpoint fails', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}`,
        respond: () => jsonResponse(commitA),
      },
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}.diff`,
        respond: () => jsonResponse({ message: 'diff unavailable' }, { status: 500 }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: `/api/repos/alice/demo/commits/${shaA}`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCommitDetailResponse
    expect(body.files).toEqual([])
    expect(body.truncated).toBe(false)
    expect(body.changedFiles).toHaveLength(3)
    await app.close()
  })

  it('caps the diff at 2 MiB and marks it truncated', async () => {
    const oversized = `${diffText}+${'x'.repeat(2 * 1024 * 1024 + 128)}\n`
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}`,
        respond: () => jsonResponse(commitA),
      },
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}.diff`,
        respond: () =>
          new Response(oversized, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: `/api/repos/alice/demo/commits/${shaA}`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCommitDetailResponse
    expect(body.truncated).toBe(true)
    expect(body.commit.sha).toBe(shaA)
    await app.close()
  })

  it('rejects malformed SHAs before calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    for (const sha of ['abc', 'zzzz12', 'a'.repeat(65)]) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/repos/alice/demo/commits/${sha}`,
        headers: { cookie: sessionCookieHeader(session) },
      })
      expect(response.statusCode, sha).toBe(400)
      expect(response.json().error.code).toBe('invalid_commit')
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps upstream 404 to commit_not_found', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: `/api/v1/repos/alice/demo/git/commits/${shaA}`,
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: `/api/repos/alice/demo/commits/${shaA}`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({
      error: {
        code: 'commit_not_found',
        message: 'The commit was not found.',
        upstreamStatus: 404,
      },
    })
    await app.close()
  })

  it('maps upstream 422 to invalid_commit', async () => {
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/git/commits/abcdef',
        respond: () => jsonResponse({ message: 'invalid sha' }, { status: 422 }),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/commits/abcdef',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('invalid_commit')
    await app.close()
  })
})

// ── GET /api/repos/:owner/:repo/compare ─────────────────────────────────────

describe('GET /api/repos/:owner/:repo/compare', () => {
  it('defaults base to the default branch and head to the first other branch', async () => {
    const seenCompare: string[] = []
    const seenPullParams: Array<Record<string, string | null>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo()),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () =>
          jsonResponse([
            mainBranch,
            { name: 'feature', commit: { id: 'feature-sha' }, protected: false },
            { name: 'other', commit: { id: 'other-sha' }, protected: false },
          ]),
      },
      {
        method: 'GET',
        path: (url) => url.pathname.startsWith('/api/v1/repos/alice/demo/compare/'),
        respond: (url) => {
          seenCompare.push(url.pathname)
          return jsonResponse(comparePayload)
        },
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/pulls',
        respond: (url) => {
          seenPullParams.push({
            state: url.searchParams.get('state'),
            base: url.searchParams.get('base'),
            head: url.searchParams.get('head'),
            limit: url.searchParams.get('limit'),
          })
          return jsonResponse([])
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json() as RepoCompareResponse
    expect(body.base).toBe('main')
    expect(body.head).toBe('feature')
    expect(body.baseSha).toBe('main-sha')
    expect(body.headSha).toBe('feature-sha')
    expect(body.totalCommits).toBe(3)
    expect(body.commits).toEqual([
      expectedCommitA,
      {
        sha: shaB,
        shortSha: shaB.slice(0, 7),
        message: 'Fix bug',
        body: '',
        authorName: 'unknown',
        authorEmail: '',
        authorLogin: null,
        avatarUrl: null,
        committedAt: '2026-12-13T08:00:00Z',
        verified: false,
        parents: [],
        stats: null,
        href: `/repos/alice/demo/commit/${shaB}`,
      },
    ])
    expect(body.files).toEqual([
      { path: 'src/a.ts', status: 'modified' },
      { path: 'new.txt', status: 'added' },
      { path: 'gone.txt', status: 'deleted' },
    ])
    expect(body.existingPull).toBeNull()
    expect(body.canOpenPullRequest).toBe(true)
    expect(body.blockedReason).toBeNull()
    expect(body.generatedAt).toEqual(expect.any(String))
    expect(seenCompare).toEqual(['/api/v1/repos/alice/demo/compare/main...feature'])
    expect(seenPullParams).toEqual([
      { state: 'open', base: 'main', head: 'feature', limit: '50' },
    ])
    await app.close()
  })

  it('percent-encodes slash refs on both sides of the compare path', async () => {
    const seenCompare: string[] = []
    const seenPullParams: Array<Record<string, string | null>> = []
    const { app, session } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo()),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () =>
          jsonResponse([
            { name: 'release/1', commit: { id: 'release-sha' }, protected: false },
            { name: 'agent/pushopt', commit: { id: 'agent-sha' }, protected: false },
          ]),
      },
      {
        method: 'GET',
        path: (url) => url.pathname.startsWith('/api/v1/repos/alice/demo/compare/'),
        respond: (url) => {
          seenCompare.push(url.pathname)
          return jsonResponse(comparePayload)
        },
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/pulls',
        respond: (url) => {
          seenPullParams.push({
            state: url.searchParams.get('state'),
            base: url.searchParams.get('base'),
            head: url.searchParams.get('head'),
            limit: url.searchParams.get('limit'),
          })
          return jsonResponse([])
        },
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=release%2F1&head=agent%2Fpushopt',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.base).toBe('release/1')
    expect(body.head).toBe('agent/pushopt')
    expect(body.baseSha).toBe('release-sha')
    expect(body.headSha).toBe('agent-sha')
    expect(seenCompare).toEqual([
      '/api/v1/repos/alice/demo/compare/release%2F1...agent%2Fpushopt',
    ])
    expect(seenPullParams[0]).toEqual({
      state: 'open',
      base: 'release/1',
      head: 'agent/pushopt',
      limit: '50',
    })
    await app.close()
  })

  it('returns an existing open pull request for the branch pair', async () => {
    const openPull = {
      id: 70,
      number: 7,
      title: 'Existing pull request',
      state: 'open',
      base: { ref: 'main', sha: 'main-sha' },
      head: { ref: 'feature', sha: 'feature-sha' },
    }
    const { app, session } = await buildWithSession(
      compareRoutes({
        pulls: () =>
          jsonResponse([
            // A PR for a different head must be ignored.
            { ...openPull, number: 8, head: { ref: 'other', sha: 'o' } },
            openPull,
          ]),
      }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.existingPull).toEqual({
      number: 7,
      title: 'Existing pull request',
      state: 'open',
      href: '/repos/alice/demo/pull/7',
    })
    expect(body.canOpenPullRequest).toBe(false)
    expect(body.blockedReason).toBe('A pull request already exists for these branches.')
    await app.close()
  })

  it('ignores a fork pull request whose head branch has the same name', async () => {
    const forkPull = {
      id: 71,
      number: 9,
      title: 'Fork feature into main',
      state: 'open',
      base: { ref: 'main', sha: 'main-sha', repo: { full_name: 'alice/demo' } },
      head: {
        ref: 'feature',
        sha: 'fork-sha',
        repo: { full_name: 'bob/demo', owner: { login: 'bob' }, name: 'demo' },
      },
    }
    const sameRepoPull = {
      id: 72,
      number: 10,
      title: 'Local feature',
      state: 'open',
      base: { ref: 'main', sha: 'main-sha', repo: { full_name: 'alice/demo' } },
      head: {
        ref: 'feature',
        sha: 'feature-sha',
        repo: { full_name: 'alice/demo', owner: { login: 'alice' }, name: 'demo' },
      },
    }
    const { app, session } = await buildWithSession(
      compareRoutes({ pulls: () => jsonResponse([forkPull, sameRepoPull]) }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.existingPull?.number).toBe(10)
    expect(body.canOpenPullRequest).toBe(false)
    await app.close()
  })

  it('blocks opening a pull request when the repository is archived', async () => {
    const { app, session } = await buildWithSession(
      compareRoutes({ repo: repo({ archived: true }) }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.canOpenPullRequest).toBe(false)
    expect(body.blockedReason).toBe(
      'This repository is archived. Unarchive it before opening a pull request.',
    )
    await app.close()
  })

  it('blocks opening a pull request when pull requests are disabled', async () => {
    const { app, session } = await buildWithSession(
      compareRoutes({ repo: repo({ has_pull_requests: false }) }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.canOpenPullRequest).toBe(false)
    expect(body.blockedReason).toBe('Pull requests are disabled for this repository.')
    await app.close()
  })

  it('blocks opening a pull request when there are no commits between the branches', async () => {
    const { app, session } = await buildWithSession(
      compareRoutes({
        compare: () => jsonResponse({ total_commits: 0, commits: [], files: [] }),
      }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.totalCommits).toBe(0)
    expect(body.canOpenPullRequest).toBe(false)
    expect(body.blockedReason).toBe('No commits between base and head.')
    await app.close()
  })

  it('returns an empty comparison without calling upstream when base equals head', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo()),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch, featureBranch]),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=main&head=main',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      base: 'main',
      head: 'main',
      baseSha: 'main-sha',
      headSha: 'main-sha',
      totalCommits: 0,
      commits: [],
      files: [],
      existingPull: null,
      canOpenPullRequest: false,
      blockedReason: 'Choose two different branches to compare.',
    })
    expect(
      fake.calls.some((call) => call.url.pathname.includes('/compare/')),
    ).toBe(false)
    expect(fake.calls.some((call) => call.url.pathname.endsWith('/pulls'))).toBe(false)
    await app.close()
  })

  it('falls back to the base branch as head when no other branch exists', async () => {
    const { app, session, fake } = await buildWithSession([
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo',
        respond: () => jsonResponse(repo()),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/alice/demo/branches',
        respond: () => jsonResponse([mainBranch]),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.base).toBe('main')
    expect(body.head).toBe('main')
    expect(body.canOpenPullRequest).toBe(false)
    expect(body.blockedReason).toBe('Choose two different branches to compare.')
    expect(fake.calls.some((call) => call.url.pathname.includes('/compare/'))).toBe(false)
    await app.close()
  })

  it('maps an invalid upstream ref to not_found', async () => {
    const { app, session } = await buildWithSession(
      compareRoutes({
        compare: () => jsonResponse({ message: 'no such ref' }, { status: 404 }),
      }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=main&head=missing',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({
      error: {
        code: 'not_found',
        message: 'The selected branch or ref was not found.',
        upstreamStatus: 404,
      },
    })
    await app.close()
  })

  it('rejects malformed refs before calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=bad%20ref',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('invalid_ref')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('caps commits at 100 and files at 500 while keeping the upstream total', async () => {
    const manyCommits = Array.from({ length: 101 }, (_, index) => ({
      sha: (index + 1).toString(16).padStart(40, '0'),
      commit: { message: `Commit ${index}`, author: { name: 'A', email: 'a@example.test', date: '2026-12-14T09:00:00Z' } },
    }))
    const manyFiles = Array.from({ length: 501 }, (_, index) => ({
      filename: `file-${index}.txt`,
      status: 'modified',
    }))
    const { app, session } = await buildWithSession(
      compareRoutes({
        compare: () =>
          jsonResponse({ total_commits: 101, commits: manyCommits, files: manyFiles }),
      }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.totalCommits).toBe(101)
    expect(body.commits).toHaveLength(100)
    expect(body.files).toHaveLength(500)
    expect(body.canOpenPullRequest).toBe(true)
    await app.close()
  })
})

// ── POST /api/repos/:owner/:repo/pulls ──────────────────────────────────────

const createdPull = {
  id: 101,
  number: 7,
  title: 'New feature',
  body: 'Body from Forgejo',
  state: 'open',
  draft: false,
  user: aliceUser,
  created_at: '2026-12-15T10:00:00Z',
  updated_at: '2026-12-15T10:00:00Z',
  base: { ref: 'main', sha: 'main-sha' },
  head: { ref: 'feature', sha: 'head-sha' },
  additions: 1,
  deletions: 0,
  changed_files: 1,
  comments: 0,
  mergeable: true,
  mergeable_state: null,
}

function createPullRoutes(options: {
  create?: (url: URL, call: FakeCall) => Response
  detail?: () => Response
} = {}): FakeRoute[] {
  return [
    {
      method: 'POST',
      path: '/api/v1/repos/alice/demo/pulls',
      respond: (url, call) =>
        options.create
          ? options.create(url, call)
          : jsonResponse(createdPull, { status: 201 }),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/alice/demo/pulls/7',
      respond: () => (options.detail ? options.detail() : jsonResponse(createdPull)),
    },
  ]
}

describe('POST /api/repos/:owner/:repo/pulls', () => {
  it('creates the pull request and returns the loaded detail', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(createdPull, { status: 201 })
        },
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: {
        title: '  New feature  ',
        body: 'Some details',
        base: 'main',
        head: 'feature',
      },
    })
    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(payloads).toEqual([
      { title: 'New feature', body: 'Some details', base: 'main', head: 'feature' },
    ])
    const body = response.json() as PullRequestDetail
    expect(body.number).toBe(7)
    expect(body.title).toBe('New feature')
    expect(body.state).toBe('open')
    expect(body.baseRef).toBe('main')
    expect(body.headRef).toBe('feature')
    await app.close()
  })

  it('defaults the pull request body to an empty string', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: (_url, call) => {
          payloads.push(parseBody(call))
          return jsonResponse(createdPull, { status: 201 })
        },
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'New feature', base: 'main', head: 'feature' },
    })
    expect(response.statusCode).toBe(201)
    expect(payloads[0]).toEqual({
      title: 'New feature',
      body: '',
      base: 'main',
      head: 'feature',
    })
    await app.close()
  })

  it('maps a duplicate pull request to 409 pull_request_exists', async () => {
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: () =>
          jsonResponse(
            { message: 'pull request already exists for these targets [main <- feature]' },
            { status: 409 },
          ),
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'Dupe', base: 'main', head: 'feature' },
    })
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: {
        code: 'pull_request_exists',
        message: 'A pull request already exists for these branches.',
        upstreamStatus: 409,
      },
    })
    await app.close()
  })

  it('maps a missing branch to 404 not_found', async () => {
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: () => jsonResponse({ message: 'branch not found' }, { status: 404 }),
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'Missing', base: 'main', head: 'missing' },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({
      error: {
        code: 'not_found',
        message: 'The base or head branch was not found.',
        upstreamStatus: 404,
      },
    })
    await app.close()
  })

  it('maps a 422 from Forgejo to validation_failed with a safe message', async () => {
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: () => jsonResponse({ message: 'title is invalid' }, { status: 422 }),
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'Bad', base: 'main', head: 'feature' },
    })
    expect(response.statusCode).toBe(422)
    expect(response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'title is invalid',
        upstreamStatus: 422,
      },
    })
    await app.close()
  })

  it('maps a 403 from Forgejo to forbidden', async () => {
    const { app, session } = await buildWithSession(
      createPullRoutes({
        create: () => jsonResponse({ message: 'forbidden' }, { status: 403 }),
      }),
    )
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'Nope', base: 'main', head: 'feature' },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json().error.code).toBe('forbidden')
    await app.close()
  })

  it('rejects invalid input before calling Forgejo', async () => {
    const { app, session, fake } = await buildWithSession([])
    const cases: Array<{ payload: Record<string, unknown>; field: string }> = [
      { payload: { base: 'main', head: 'feature' }, field: 'title' },
      { payload: { title: '', base: 'main', head: 'feature' }, field: 'title' },
      { payload: { title: 'x'.repeat(257), base: 'main', head: 'feature' }, field: 'title' },
      { payload: { title: 'x', base: 'main', head: 'main' }, field: 'head' },
      { payload: { title: 'x', base: 'main', head: '' }, field: 'head' },
      { payload: { title: 'x', base: 'main:', head: 'feature' }, field: 'base' },
      { payload: { title: 'x', base: 'main', head: 'feature', body: 'b'.repeat(20_001) }, field: 'body' },
      { payload: { title: 'x', base: 'main', head: 'bad ref' }, field: 'head' },
    ]
    for (const testCase of cases) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/repos/alice/demo/pulls',
        headers: sessionHeaders(session),
        payload: testCase.payload,
      })
      expect(response.statusCode, JSON.stringify(testCase.payload)).toBe(400)
      const body = response.json()
      expect(body.error.code).toBe('validation_failed')
      expect(body.error.fieldErrors[testCase.field]).toBeTruthy()
    }
    const unknownField = await app.inject({
      method: 'POST',
      url: '/api/repos/alice/demo/pulls',
      headers: sessionHeaders(session),
      payload: { title: 'x', base: 'main', head: 'feature', draft: true },
    })
    expect(unknownField.statusCode).toBe(400)
    expect(unknownField.json().error.code).toBe('validation_failed')
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})
describe('compare file dedupe', () => {
  it('resolves duplicated per-commit entries against base/head existence', async () => {
    const contentRespond = (url: URL) => {
      const path = decodeURIComponent(url.pathname.split('/contents/')[1] ?? '')
      const ref = url.searchParams.get('ref')
      const present =
        (path === 'src/a.ts' && ref === 'feature') ||
        (path === 'gone.txt' && ref === 'main') ||
        (path === 're-add.txt' && (ref === 'main' || ref === 'feature'))
      return present
        ? jsonResponse({ name: path, path })
        : jsonResponse({ message: 'not found' }, { status: 404 })
    }
    const { app, session } = await buildWithSession([
      ...compareRoutes({
        compare: () =>
          jsonResponse({
            total_commits: 2,
            commits: [commitA, commitB],
            files: [
              // added then modified: exists at head only -> added
              { filename: 'src/a.ts', status: 'modified' },
              { filename: 'src/a.ts', status: 'added' },
              // modified then deleted: exists at base only -> deleted
              { filename: 'gone.txt', status: 'removed' },
              { filename: 'gone.txt', status: 'modified' },
              // added then removed: absent at both ends -> omit
              { filename: 'cancelled.txt', status: 'added' },
              { filename: 'cancelled.txt', status: 'removed' },
              // modified then re-added: exists at both ends -> modified
              { filename: 're-add.txt', status: 'added' },
              { filename: 're-add.txt', status: 'modified' },
            ],
          }),
      }),
      {
        method: 'GET',
        path: (url) => url.pathname.startsWith('/api/v1/repos/alice/demo/contents/'),
        respond: (url) => contentRespond(url),
      },
    ])
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=main&head=feature',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.files).toEqual([
      { path: 'src/a.ts', status: 'added' },
      { path: 'gone.txt', status: 'deleted' },
      { path: 're-add.txt', status: 'modified' },
    ])
    expect(body.filesTruncated).toBe(false)
    await app.close()
  })

  it('falls back to a bounded status heuristic when existence lookups fail', async () => {
    const { app, session } = await buildWithSession(
      compareRoutes({
        compare: () =>
          jsonResponse({
            total_commits: 1,
            commits: [commitA],
            files: [
              { filename: 'dup.txt', status: 'modified' },
              { filename: 'dup.txt', status: 'added' },
            ],
          }),
      }),
    )
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/alice/demo/compare?base=main&head=feature',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as RepoCompareResponse
    expect(body.files).toEqual([{ path: 'dup.txt', status: 'added' }])
    await app.close()
  })
})
