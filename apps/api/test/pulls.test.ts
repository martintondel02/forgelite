import { describe, expect, it } from 'vitest'
import type { PullRequestDetail } from '@opengit/shared'
import { parseUnifiedDiff } from '../src/lib/diff.js'
import { toPullChecks } from '../src/forgejo/pulls-mappers.js'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

// ── Fixtures ────────────────────────────────────────────────────────────────

const alice = { login: 'alice', full_name: 'Alice Example', avatar_url: 'https://git.example.test/a/alice' }
const bob = { login: 'bob', full_name: 'Bob Example', avatar_url: 'https://git.example.test/a/bob' }
const carol = { login: 'carol', full_name: 'Carol Example', avatar_url: 'https://git.example.test/a/carol' }

const pullOpen = {
  id: 101,
  number: 7,
  title: 'Add transport retries',
  body: 'Adds retries with jitter.',
  state: 'open',
  draft: false,
  user: alice,
  assignees: [bob],
  requested_reviewers: [carol],
  labels: [{ name: 'enhancement', color: 'a2eeef' }],
  created_at: '2026-12-10T09:00:00Z',
  updated_at: '2026-12-14T12:00:00Z',
  base: { ref: 'main', sha: 'base-sha' },
  head: { ref: 'feat/retries', sha: 'head-sha' },
  additions: 12,
  deletions: 3,
  changed_files: 2,
  comments: 1,
  mergeable: true,
  mergeable_state: null,
}

const pullClosedMerged = {
  ...pullOpen,
  id: 102,
  number: 6,
  state: 'closed',
  merged: true,
  merged_at: '2026-12-09T10:00:00Z',
  merged_by: alice,
  closed_at: '2026-12-09T10:00:00Z',
}

const pullClosedUnmerged = {
  ...pullOpen,
  id: 103,
  number: 5,
  state: 'closed',
  merged: false,
  merged_at: null,
  closed_at: '2026-12-08T10:00:00Z',
}

const reviewApproved = {
  id: 501,
  user: bob,
  body: 'Looks good to me.',
  state: 'APPROVED',
  submitted_at: '2026-12-13T09:00:00Z',
  commit_id: 'head-sha',
  comments_count: 0,
}

const reviewCommented = {
  id: 502,
  user: carol,
  body: 'Consider a different backoff curve.',
  state: 'COMMENT',
  submitted_at: '2026-12-12T09:00:00Z',
  commit_id: 'head-sha',
  comments_count: 2,
}

const issueComment = {
  id: 900,
  user: carol,
  body: 'Please add tests for the jitter path.',
  created_at: '2026-12-12T08:00:00Z',
}

const pullCommit1 = {
  sha: 'head-sha',
  commit: {
    message: 'Add retries\n\nWith jitter.',
    author: { name: 'Bob Example', email: 'bob@example.test', date: '2026-12-11T10:00:00Z' },
    verification: { verified: true },
  },
  author: bob,
  parents: [{ sha: 'base-sha' }],
}

const pullCommit2 = {
  sha: 'second-sha',
  commit: {
    message: 'Retry docs',
    author: { name: 'Alice Example', email: 'alice@example.test', date: '2026-12-10T10:00:00Z' },
  },
  author: alice,
  parents: [{ sha: 'head-sha' }],
}

const combinedStatus = {
  state: 'pending',
  sha: 'head-sha',
  statuses: [
    {
      id: 1,
      context: 'ci/test',
      status: 'success',
      description: 'All tests passed',
      target_url: 'https://ci.example.test/runs/1',
      created_at: '2026-12-14T10:00:00Z',
    },
    {
      id: 2,
      context: 'ci/lint',
      status: 'pending',
      description: 'Lint running',
      created_at: '2026-12-14T10:01:00Z',
    },
  ],
}

const diffText = `diff --git a/src/retry.ts b/src/retry.ts
index 1111111..2222222 100644
--- a/src/retry.ts
+++ b/src/retry.ts
@@ -1,3 +1,4 @@
 export function retry() {
-  return doWork()
+  return doWorkWithRetries()
+  // retry with jitter
 }
diff --git a/README.md b/README.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Retry
+Documentation.
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..4444444
Binary files /dev/null and b/logo.png differ
`

const repoAcme = {
  id: 11,
  owner: { login: 'acme', avatar_url: 'https://git.example.test/a/acme' },
  name: 'proj',
  full_name: 'acme/proj',
  description: 'A project',
  private: false,
  empty: false,
  default_branch: 'main',
  html_url: 'https://git.example.test/acme/proj',
  updated_at: '2026-12-15T00:00:00Z',
}

const repoAlice = {
  ...repoAcme,
  id: 12,
  owner: { login: 'alice', avatar_url: 'https://git.example.test/a/alice' },
  name: 'dotfiles',
  full_name: 'alice/dotfiles',
  html_url: 'https://git.example.test/alice/dotfiles',
}

interface DetailRouteOptions {
  pull?: () => Response
  reviews?: () => Response
  comments?: () => Response
  commits?: () => Response
  diff?: () => Response
  status?: () => Response
}

function detailRoutes(options: DetailRouteOptions = {}): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7',
      respond: options.pull ?? (() => jsonResponse(pullOpen)),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7/reviews',
      respond: options.reviews ?? (() => jsonResponse([reviewApproved, reviewCommented])),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/issues/7/comments',
      respond: options.comments ?? (() => jsonResponse([issueComment])),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7/commits',
      respond: options.commits ?? (() => jsonResponse([pullCommit1, pullCommit2])),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7.diff',
      respond:
        options.diff ??
        (() => new Response(diffText, { status: 200, headers: { 'content-type': 'text/plain' } })),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/commits/head-sha/status',
      respond: options.status ?? (() => jsonResponse(combinedStatus)),
    },
  ]
}

const sessionHeaders = (session: { cookieName: string; cookieValue: string; csrfToken: string }) => ({
  cookie: sessionCookieHeader(session),
  'x-csrf-token': session.csrfToken,
})

// ── Diff parser ─────────────────────────────────────────────────────────────

describe('unified diff parser', () => {
  it('parses modified, added and binary files with line numbers', () => {
    const parsed = parseUnifiedDiff(diffText)
    expect(parsed.files).toHaveLength(3)

    const modified = parsed.files[0]!
    expect(modified).toMatchObject({
      path: 'src/retry.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      binary: false,
      language: 'TypeScript',
    })
    expect(modified.hunks).toHaveLength(1)
    const hunk = modified.hunks[0]!
    expect(hunk.header).toBe('@@ -1,3 +1,4 @@')
    expect(hunk.oldStart).toBe(1)
    expect(hunk.newStart).toBe(1)
    expect(hunk.lines).toEqual([
      { type: 'context', content: 'export function retry() {', oldLine: 1, newLine: 1 },
      { type: 'del', content: '  return doWork()', oldLine: 2 },
      { type: 'add', content: '  return doWorkWithRetries()', newLine: 2 },
      { type: 'add', content: '  // retry with jitter', newLine: 3 },
      { type: 'context', content: '}', oldLine: 3, newLine: 4 },
    ])

    const added = parsed.files[1]!
    expect(added).toMatchObject({ path: 'README.md', status: 'added', additions: 2, deletions: 0 })
    expect(added.oldPath).toBeUndefined()

    const binary = parsed.files[2]!
    expect(binary).toMatchObject({ path: 'logo.png', status: 'added', binary: true, additions: 0 })

    expect(parsed.additions).toBe(4)
    expect(parsed.deletions).toBe(1)
  })

  it('detects renames and deleted files without hunks', () => {
    const parsed = parseUnifiedDiff(`diff --git a/old-name.ts b/new-name.ts
similarity index 90%
rename from old-name.ts
rename to new-name.ts
diff --git a/legacy.ts b/legacy.ts
deleted file mode 100644
index 1234567..0000000
--- a/legacy.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const legacy = true
-export const old = true
`)
    expect(parsed.files).toHaveLength(2)
    expect(parsed.files[0]).toMatchObject({
      path: 'new-name.ts',
      oldPath: 'old-name.ts',
      status: 'renamed',
    })
    expect(parsed.files[1]).toMatchObject({ path: 'legacy.ts', status: 'deleted', deletions: 2 })
  })

  it('handles CRLF, quoted paths, no-newline markers and malformed hunks without throwing', () => {
    const malformed = `diff --git "a/foo bar.ts" "b/foo bar.ts"\r
--- "a/foo bar.ts"\r
+++ "b/foo bar.ts"\r
@@ -1,2 +1,3 @@\r
-old\r
+new\r
this line is malformed\r
+after-malformed\r
\\ No newline at end of file\r
`
    const parsed = parseUnifiedDiff(malformed)
    expect(parsed.files).toHaveLength(1)
    const file = parsed.files[0]!
    expect(file.path).toBe('foo bar.ts')
    // Malformed line closes the hunk; the parser keeps what it understood.
    expect(file.hunks).toHaveLength(1)
    expect(file.hunks[0]!.lines.map((line) => line.type)).toEqual(['del', 'add'])

    expect(parseUnifiedDiff('')).toEqual({ files: [], additions: 0, deletions: 0 })
    expect(parseUnifiedDiff('not a diff at all').files).toEqual([])
  })
})

// ── GET /api/repos ──────────────────────────────────────────────────────────

describe('GET /api/repos', () => {
  it('lists repositories visible to the session user with config-derived clone URLs', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/user/repos',
        respond: () => jsonResponse([repoAcme, repoAlice]),
      },
      {
        method: 'GET',
        path: '/api/v1/orgs/acme',
        respond: () => jsonResponse({ id: 1, name: 'acme' }),
      },
      {
        method: 'GET',
        path: '/api/v1/orgs/alice',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.items).toHaveLength(2)
    expect(body.items[0]).toMatchObject({
      fullName: 'acme/proj',
      owner: { login: 'acme', type: 'organization' },
      cloneUrl: 'https://git.example.test/acme/proj.git',
      sshUrl: 'ssh://git@git.example.test:2222/acme/proj.git',
    })
    expect(body.items[1]).toMatchObject({ fullName: 'alice/dotfiles', owner: { type: 'user' } })
    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('rejects unauthenticated requests with the contract error', async () => {
    const { app } = await buildTestApp([])
    const response = await app.inject({ method: 'GET', url: '/api/repos' })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in to continue.' },
    })
    await app.close()
  })
})

// ── GET /api/repos/:owner/:repo/pulls ────────────────────────────────────────

describe('GET pulls list', () => {
  function listRoutes(): FakeRoute[] {
    return [
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/acme/proj/pulls' &&
          url.searchParams.get('state') === 'open' &&
          url.searchParams.get('limit') === '50',
        respond: () => jsonResponse([pullOpen], { headers: { 'x-total-count': '1' } }),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/acme/proj/pulls' &&
          url.searchParams.get('state') === 'open' &&
          url.searchParams.get('limit') === '1',
        respond: () => jsonResponse([pullOpen], { headers: { 'x-total-count': '1' } }),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/acme/proj/pulls' &&
          url.searchParams.get('state') === 'closed' &&
          url.searchParams.get('limit') === '1',
        respond: () => jsonResponse([], { headers: { 'x-total-count': '2' } }),
      },
      {
        method: 'GET',
        path: (url) =>
          url.pathname === '/api/v1/repos/acme/proj/pulls' &&
          url.searchParams.get('state') === 'closed' &&
          url.searchParams.get('limit') === '50',
        respond: () => jsonResponse([pullClosedMerged, pullClosedUnmerged]),
      },
    ]
  }

  it('maps summaries and open/closed/merged counts', async () => {
    const { app, config, store } = await buildTestApp(listRoutes())
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls?state=open',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.counts).toEqual({ open: 1, closed: 2, merged: 1 })
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({
      id: 101,
      number: 7,
      title: 'Add transport retries',
      state: 'open',
      draft: false,
      author: { login: 'alice', name: 'Alice Example' },
      baseRef: 'main',
      headRef: 'feat/retries',
      baseSha: 'base-sha',
      headSha: 'head-sha',
      labels: [{ name: 'enhancement', color: 'a2eeef' }],
      reviewers: [{ login: 'carol', state: 'pending' }],
      assignees: ['bob'],
      additions: 12,
      deletions: 3,
      changedFiles: 2,
      commentsCount: 1,
      mergeable: true,
      reviewDecision: null,
    })
    await app.close()
  })

  it('rejects invalid state values without calling Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp([])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls?state=nope',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'invalid_state' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── GET /api/repos/:owner/:repo/pulls/:number ────────────────────────────────

describe('GET pull detail', () => {
  it('combines PR, reviews, comments, commits, diff and checks into the shared detail', async () => {
    const { app, config, store, fake } = await buildTestApp(detailRoutes())
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls/7',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    expect(String(response.headers['content-type'])).toContain('application/json')
    const detail: PullRequestDetail = response.json()

    expect(detail).toMatchObject({
      number: 7,
      state: 'open',
      body: 'Adds retries with jitter.',
      reviewDecision: 'approved',
      canMerge: true,
      mergeBlockers: [],
    })
    expect(detail.threads).toEqual([])
    expect(detail.files).toHaveLength(3)
    expect(detail.files[0]).toMatchObject({
      path: 'src/retry.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
    })
    expect(detail.commits).toHaveLength(2)
    expect(detail.commits[0]).toMatchObject({
      sha: 'head-sha',
      shortSha: 'head-sh',
      message: 'Add retries',
      author: 'Bob Example',
      authorLogin: 'bob',
      verified: true,
      parents: ['base-sha'],
    })
    expect(detail.reviews).toHaveLength(2)
    expect(detail.reviews.map((review) => review.state).sort()).toEqual(['approved', 'commented'])
    expect(detail.reviews[0]).toMatchObject({ id: 501, author: { login: 'bob' }, commentsCount: 0 })
    expect(detail.checks).toHaveLength(2)
    expect(detail.checks[0]).toMatchObject({
      name: 'ci/test',
      status: 'completed',
      conclusion: 'success',
      detailsUrl: 'https://ci.example.test/runs/1',
    })
    expect(detail.checks[1]).toMatchObject({ name: 'ci/lint', status: 'in_progress' })

    const kinds = detail.timeline.map((item) => item.kind)
    expect(kinds).toContain('opened')
    expect(kinds).toContain('comment')
    expect(kinds).toContain('review')
    expect(kinds).toContain('commit')
    expect(detail.timeline.filter((item) => item.kind === 'commit')).toHaveLength(2)
    const reviewItems = detail.timeline.filter((item) => item.kind === 'review')
    expect(reviewItems.map((item) => item.reviewState).sort()).toEqual(['approved', 'commented'])
    // Conversation order is ascending.
    const timestamps = detail.timeline.map((item) => item.createdAt)
    expect([...timestamps].sort()).toEqual(timestamps)

    // The raw diff never leaves the BFF as text/HTML — only parsed JSON.
    expect(JSON.stringify(detail)).not.toContain('diff --git')
    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('derives stats from the diff when Forgejo reports zero for an AGit pull request', async () => {
    // AGit PRs can report changed_files/additions/deletions = 0 while the diff
    // endpoint has the real changes. The BFF must not show an empty PR.
    const zeroStatsPull = {
      ...pullOpen,
      additions: 0,
      deletions: 0,
      changed_files: 0,
      head: { ...pullOpen.head, ref: 'refs/pull/7/head' },
    }
    const { app, config, store } = await buildTestApp(
      detailRoutes({ pull: () => jsonResponse(zeroStatsPull) }),
    )
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls/7',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const detail: PullRequestDetail = response.json()
    expect(detail.files).toHaveLength(3)
    expect(detail.changedFiles).toBe(3)
    expect(detail.additions).toBe(4)
    expect(detail.deletions).toBe(1)
    await app.close()
  })

  it('degrades checks to an empty list when the status API is unavailable', async () => {
    const { app, config, store } = await buildTestApp(
      detailRoutes({
        status: () => jsonResponse({ message: 'not supported' }, { status: 500 }),
      }),
    )
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls/7',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().checks).toEqual([])
    expect(response.json().canMerge).toBe(true)
    await app.close()
  })

  it('maps upstream 404 to the generic not_found contract', async () => {
    const { app, config, store } = await buildTestApp([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/pulls/7',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/pulls/7',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({
      error: { code: 'not_found', message: 'The requested resource was not found.', upstreamStatus: 404 },
    })
    await app.close()
  })
})

// ── POST review ─────────────────────────────────────────────────────────────

describe('POST pull reviews', () => {
  it('submits an APPROVE review and returns the refreshed detail', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/pulls/7/reviews',
        respond: () => jsonResponse({ id: 601, state: 'APPROVED' }),
      },
      ...detailRoutes(),
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { event: 'APPROVE', body: 'LGTM' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ number: 7, reviewDecision: 'approved' })
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(postCall?.headers['content-type']).toBe('application/json')
    expect(postCall?.headers['x-webauth-user']).toBe('alice')
    expect(postCall?.headers.authorization).toBeUndefined()
    expect(postCall?.headers.cookie).toBeUndefined()
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({ event: 'APPROVE', body: 'LGTM' })
    await app.close()
  })

  it('validates the review payload before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp(detailRoutes())
    const session = await createTestSession(config, store)
    const headers = { ...sessionHeaders(session), 'content-type': 'application/json' }

    const badEvent = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers,
      payload: { event: 'LGTM', body: 'nice' },
    })
    expect(badEvent.statusCode).toBe(400)
    expect(badEvent.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const emptyBody = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers,
      payload: { event: 'REQUEST_CHANGES', body: '   ' },
    })
    expect(emptyBody.statusCode).toBe(400)
    expect(emptyBody.json().error.fieldErrors).toMatchObject({ body: expect.any(String) })

    const tooLong = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers,
      payload: { event: 'COMMENT', body: 'x'.repeat(20_001) },
    })
    expect(tooLong.statusCode).toBe(400)

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { event: 'APPROVE', body: 'ok' },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    expect(fake.calls.some((call) => call.method === 'POST')).toBe(false)
    await app.close()
  })
})

// ── POST merge ──────────────────────────────────────────────────────────────

describe('POST pull merge', () => {
  it('maps the merge strategy and returns the merge response', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/pulls/7/merge',
        respond: () => new Response('', { status: 200 }),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/pulls/7',
        respond: () =>
          jsonResponse({
            ...pullOpen,
            state: 'closed',
            merged: true,
            merged_at: '2026-12-15T00:00:00Z',
            merge_commit_sha: 'merge-sha',
          }),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/merge',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: {
        strategy: 'squash',
        deleteBranch: true,
        title: 'Add retries',
        message: 'Merged via OpenGit',
        headCommitId: 'head-sha',
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      merged: true,
      message: 'Pull request merged successfully.',
      sha: 'merge-sha',
    })
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      Do: 'squash',
      delete_branch_after_merge: true,
      MergeTitleField: 'Add retries',
      MergeMessageField: 'Merged via OpenGit',
      head_commit_id: 'head-sha',
    })
    await app.close()
  })

  it('maps Forgejo 405/409 merge failures to 409 merge_blocked with the upstream reason', async () => {
    for (const status of [405, 409]) {
      const { app, config, store } = await buildTestApp([
        {
          method: 'POST',
          path: '/api/v1/repos/acme/proj/pulls/7/merge',
          respond: () => jsonResponse({ message: 'pull request is not mergeable' }, { status }),
        },
      ])
      const session = await createTestSession(config, store)
      const response = await app.inject({
        method: 'POST',
        url: '/api/repos/acme/proj/pulls/7/merge',
        headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
        payload: { strategy: 'merge', deleteBranch: false },
      })
      expect(response.statusCode).toBe(409)
      expect(response.json()).toMatchObject({
        error: {
          code: 'merge_blocked',
          message: 'pull request is not mergeable',
          upstreamStatus: status,
        },
      })
      await app.close()
    }
  })

  it('rejects invalid merge strategies before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp([])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/merge',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { strategy: 'octopus', deleteBranch: false },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } })
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── POST comment / PATCH state ──────────────────────────────────────────────

describe('POST pull comment', () => {
  it('posts an issue comment and maps the created comment', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/issues/7/comments',
        respond: () =>
          jsonResponse({
            id: 900,
            user: alice,
            body: 'Thanks for the review!',
            created_at: '2026-12-15T01:00:00Z',
          }),
      },
    ])
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/comments',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { body: 'Thanks for the review!' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      id: 900,
      author: { login: 'alice', name: 'Alice Example', avatarUrl: 'https://git.example.test/a/alice' },
      body: 'Thanks for the review!',
      createdAt: '2026-12-15T01:00:00Z',
    })
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({ body: 'Thanks for the review!' })

    const empty = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/comments',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { body: '   ' },
    })
    expect(empty.statusCode).toBe(400)
    await app.close()
  })
})

describe('PATCH pull state', () => {
  it('closes a pull request and returns the refreshed detail', async () => {
    let state = 'open'
    const closedAt = '2026-12-15T02:00:00Z'
    const routes: FakeRoute[] = [
      {
        method: 'PATCH',
        path: '/api/v1/repos/acme/proj/pulls/7',
        respond: () => {
          state = 'closed'
          return jsonResponse({ ...pullOpen, state: 'closed', closed_at: closedAt })
        },
      },
      ...detailRoutes({
        pull: () => jsonResponse({ ...pullOpen, state, closed_at: state === 'closed' ? closedAt : null }),
      }),
    ]
    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/pulls/7',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      payload: { state: 'closed' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ number: 7, state: 'closed' })
    const patchCall = fake.calls.find((call) => call.method === 'PATCH')
    expect(JSON.parse(patchCall?.body ?? '{}')).toEqual({ state: 'closed' })
    const timelineKinds = (response.json() as PullRequestDetail).timeline.map((item) => item.kind)
    expect(timelineKinds).toContain('closed')
    await app.close()
  })
})

describe('commit status details URL safety', () => {
  it('only exposes HTTP(S) or single-slash app links, never active schemes', () => {
    const statuses = [
      { id: 1, context: 'safe-https', status: 'success', target_url: 'https://ci.example.test/run/1' },
      { id: 2, context: 'safe-path', status: 'success', target_url: '/actions/runs/1' },
      { id: 3, context: 'js', status: 'success', target_url: 'javascript:alert(1)' },
      { id: 4, context: 'data', status: 'success', target_url: 'data:text/html,<script>alert(1)</script>' },
      { id: 5, context: 'protocol-relative', status: 'success', target_url: '//evil.example/run' },
      { id: 6, context: 'malformed', status: 'success', target_url: 'not a url' },
    ] as Parameters<typeof toPullChecks>[0]
    const checks = toPullChecks(statuses)
    expect(checks.find((check) => check.name === 'safe-https')?.detailsUrl).toBe(
      'https://ci.example.test/run/1',
    )
    expect(checks.find((check) => check.name === 'safe-path')?.detailsUrl).toBe(
      '/actions/runs/1',
    )
    for (const name of ['js', 'data', 'protocol-relative', 'malformed']) {
      expect(checks.find((check) => check.name === name)?.detailsUrl).toBeUndefined()
    }
  })
})
