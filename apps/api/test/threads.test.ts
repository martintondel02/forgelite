import { describe, expect, it } from 'vitest'
import type { PullRequestDetail } from '@forgelite/shared'
import {
  InMemoryThreadResolutionStore,
  PostgresThreadResolutionStore,
  type PostgresThreadResolutionPool,
} from '../src/auth/thread-resolution-store.js'
import { threadIdFor } from '../src/forgejo/thread-mappers.js'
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
const dave = { login: 'dave', full_name: 'Dave Example', avatar_url: 'https://git.example.test/a/dave' }

const pull = {
  id: 101,
  number: 7,
  title: 'Add transport retries',
  body: 'Adds retries.',
  state: 'open',
  draft: false,
  user: alice,
  created_at: '2026-12-10T09:00:00Z',
  updated_at: '2026-12-12T10:00:00Z',
  base: { ref: 'main', sha: 'base-sha' },
  head: { ref: 'feat/retries', sha: 'head-sha' },
  additions: 5,
  deletions: 1,
  changed_files: 2,
  comments: 0,
  mergeable: true,
}

const reviews = [
  {
    id: 501,
    user: bob,
    body: 'Review body',
    state: 'COMMENT',
    submitted_at: '2026-12-12T09:00:00Z',
    comments_count: 2,
  },
  {
    id: 502,
    user: carol,
    body: '',
    state: 'COMMENT',
    submitted_at: '2026-12-12T10:00:00Z',
    comments_count: 3,
  },
]

const reviewComments501 = [
  {
    id: 9001,
    pull_request_review_id: 501,
    user: bob,
    body: 'Root comment on the new side',
    path: 'src/a.ts',
    position: 10,
    diff_hunk: '@@ -1,2 +1,3 @@\n context line',
    created_at: '2026-12-12T09:01:00Z',
  },
  {
    id: 9002,
    pull_request_review_id: 501,
    user: alice,
    body: 'Reply on the same new-side line',
    path: 'src/a.ts',
    position: 10,
    created_at: '2026-12-12T09:05:00Z',
  },
]

const reviewComments502 = [
  {
    id: 9100,
    pull_request_review_id: 502,
    user: carol,
    body: 'Comment on a removed line',
    path: 'src/a.ts',
    position: 0,
    original_position: 4,
    created_at: '2026-12-12T10:01:00Z',
  },
  {
    id: 9200,
    pull_request_review_id: 502,
    user: carol,
    body: 'File-level comment',
    path: 'README.md',
    created_at: '2026-12-12T10:02:00Z',
  },
  {
    id: 9300,
    pull_request_review_id: 502,
    user: dave,
    body: 'Resolved upstream',
    path: 'src/b.ts',
    line: 2,
    resolver: dave,
    created_at: '2026-12-12T10:03:00Z',
  },
]

function detailRoutes(): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/collaborators/alice/permission',
      respond: () => jsonResponse({ pull: true, push: true, admin: false }),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/collaborators/dave/permission',
      respond: () => jsonResponse({ pull: true, push: false, admin: false }),
    },
    { method: 'GET', path: '/api/v1/repos/acme/proj/pulls/7', respond: () => jsonResponse(pull) },
    { method: 'GET', path: '/api/v1/repos/acme/proj/pulls/7/reviews', respond: () => jsonResponse(reviews) },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7/reviews/501/comments',
      respond: () => jsonResponse(reviewComments501),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7/reviews/502/comments',
      respond: () => jsonResponse(reviewComments502),
    },
    { method: 'GET', path: '/api/v1/repos/acme/proj/issues/7/comments', respond: () => jsonResponse([]) },
    { method: 'GET', path: '/api/v1/repos/acme/proj/pulls/7/commits', respond: () => jsonResponse([]) },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/pulls/7.diff',
      respond: () => new Response('', { status: 200, headers: { 'content-type': 'text/plain' } }),
    },
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/commits/head-sha/status',
      respond: () => jsonResponse({ state: 'pending', statuses: [] }),
    },
  ]
}

const sessionHeaders = (session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) => ({
  cookie: sessionCookieHeader(session),
  'x-csrf-token': session.csrfToken,
  'content-type': 'application/json',
})

async function getDetail(app: Awaited<ReturnType<typeof import('../src/app.js').buildApp>>, cookie: string) {
  const response = await app.inject({
    method: 'GET',
    url: '/api/repos/acme/proj/pulls/7',
    headers: { cookie },
  })
  expect(response.statusCode).toBe(200)
  return response.json() as PullRequestDetail
}

// ── Mapping and grouping ────────────────────────────────────────────────────

describe('inline review thread mapping', () => {
  it('groups comments by path/side/line with stable opaque ids and reply ordering', async () => {
    const { app, config, store } = await buildTestApp(detailRoutes())
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))

    expect(detail.threads).toHaveLength(4)
    const ids = detail.threads.map((thread) => thread.id)
    expect(new Set(ids).size).toBe(4)
    for (const id of ids) expect(id).toMatch(/^th_[A-Za-z0-9_-]{20,}$/)

    const newSide = detail.threads.find((thread) => thread.side === 'new' && thread.path === 'src/a.ts')!
    expect(newSide).toMatchObject({
      side: 'new',
      line: 10,
      fileLevel: false,
      state: 'open',
      resolved: false,
      hunkHeader: '@@ -1,2 +1,3 @@',
    })
    expect(newSide.comments.map((comment) => comment.id)).toEqual([9001, 9002])
    expect(newSide.comments[0]).toMatchObject({
      reviewId: 501,
      author: { login: 'bob', name: 'Bob Example' },
      body: 'Root comment on the new side',
      side: 'new',
      line: 10,
      resolved: false,
    })
    expect(newSide.comments[0]?.diffHunk).toContain('@@ -1,2 +1,3 @@')
    expect(newSide.comments[1]?.author.login).toBe('alice')

    const oldSide = detail.threads.find((thread) => thread.side === 'old')!
    expect(oldSide).toMatchObject({ path: 'src/a.ts', side: 'old', line: 4, fileLevel: false })
    expect(oldSide.comments[0]?.id).toBe(9100)

    const fileLevel = detail.threads.find((thread) => thread.fileLevel)!
    expect(fileLevel).toMatchObject({ path: 'README.md', fileLevel: true, line: 0 })
    expect(fileLevel.comments[0]?.line).toBeNull()

    // Upstream `resolver` is honoured when no BFF overlay exists.
    const upstreamResolved = detail.threads.find((thread) => thread.path === 'src/b.ts')!
    expect(upstreamResolved).toMatchObject({
      resolved: true,
      state: 'resolved',
      resolvedBy: { login: 'dave' },
    })

    // Deterministic ids across detail loads (no comment-id-dependent ids).
    const again = await getDetail(app, sessionCookieHeader(session))
    expect(again.threads.map((thread) => thread.id)).toEqual(ids)
    await app.close()
  })

  it('derives ids exclusively from the grouping key', () => {
    const first = threadIdFor('acme/proj', 7, 'src/a.ts', 'new', 10)
    expect(first).toBe(threadIdFor('ACME/Proj', 7, 'src/a.ts', 'new', 10))
    expect(first).not.toBe(threadIdFor('acme/proj', 7, 'src/a.ts', 'old', 10))
    expect(first).not.toBe(threadIdFor('acme/proj', 7, 'src/a.ts', 'new', 11))
    expect(first).not.toBe(threadIdFor('acme/proj', 8, 'src/a.ts', 'new', 10))
  })
})

// ── Resolve overlay ─────────────────────────────────────────────────────────

describe('thread resolve overlay', () => {
  it('resolves, unresolves and lets the overlay win over the upstream resolver', async () => {
    const overlay = new InMemoryThreadResolutionStore()
    const { app, config, store } = await buildTestApp(detailRoutes(), {}, { threadResolutionStore: overlay })
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)
    const detail = await getDetail(app, cookie)

    const newSide = detail.threads.find(
      (thread) => thread.side === 'new' && thread.path === 'src/a.ts',
    )!
    const resolved = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${newSide.id}/resolve`,
      headers: sessionHeaders(session),
      payload: { resolved: true },
    })
    expect(resolved.statusCode).toBe(200)
    const resolvedBody = resolved.json()
    expect(resolvedBody).toMatchObject({
      threadId: newSide.id,
      resolved: true,
      resolvedBy: { login: 'alice', name: 'Alice Example' },
    })
    expect(resolvedBody.resolvedAt).toMatch(/Z$/)

    const afterResolve = await getDetail(app, cookie)
    const resolvedThread = afterResolve.threads.find((thread) => thread.id === newSide.id)!
    expect(resolvedThread).toMatchObject({ state: 'resolved', resolved: true })
    expect(resolvedThread.resolvedBy?.login).toBe('alice')
    expect(resolvedThread.comments.every((comment) => comment.resolved)).toBe(true)

    const unresolved = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${newSide.id}/resolve`,
      headers: sessionHeaders(session),
      payload: { resolved: false },
    })
    expect(unresolved.statusCode).toBe(200)
    expect(unresolved.json()).toEqual({ threadId: newSide.id, resolved: false })
    const afterUnresolve = await getDetail(app, cookie)
    expect(afterUnresolve.threads.find((thread) => thread.id === newSide.id)).toMatchObject({
      state: 'open',
      resolved: false,
    })

    // Overlay always wins: an upstream-resolved thread can be re-opened.
    const upstreamResolved = detail.threads.find((thread) => thread.path === 'src/b.ts')!
    const reopen = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${upstreamResolved.id}/resolve`,
      headers: sessionHeaders(session),
      payload: { resolved: false },
    })
    expect(reopen.statusCode).toBe(200)
    const afterReopen = await getDetail(app, cookie)
    const reopened = afterReopen.threads.find((thread) => thread.id === upstreamResolved.id)!
    expect(reopened.resolved).toBe(false)
    expect(reopened.resolvedBy).toBeUndefined()

    // Persistence is keyed by repo/pull and survives separate lookups.
    const stored = await overlay.list('ACME/Proj', 7)
    expect(stored.get(newSide.id)).toMatchObject({ resolved: false, resolvedBy: { login: 'alice' } })
    await app.close()
  })

  it('rejects resolve by a reader who is neither author nor participant nor writer', async () => {
    const overlay = new InMemoryThreadResolutionStore()
    const { app, config, store } = await buildTestApp(detailRoutes(), {}, { threadResolutionStore: overlay })
    const daveSession = await createTestSession(config, store, {
      login: 'dave',
      name: 'Dave Reader',
      email: 'dave@example.test',
      avatarUrl: 'https://git.example.test/a/dave',
    })
    const aliceSession = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(aliceSession))
    const newSide = detail.threads.find(
      (thread) => thread.side === 'new' && thread.path === 'src/a.ts',
    )!

    const denied = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${newSide.id}/resolve`,
      headers: {
        cookie: sessionCookieHeader(daveSession),
        'content-type': 'application/json',
        'x-csrf-token': daveSession.csrfToken,
      },
      payload: { resolved: true },
    })
    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toMatchObject({ error: { code: 'forbidden' } })
    expect((await overlay.list('acme/proj', 7)).size).toBe(0)

    // A reader cannot self-grant resolve rights by replying first: replies also
    // require repository write access.
    const replyDenied = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${newSide.id}/replies`,
      headers: {
        cookie: sessionCookieHeader(daveSession),
        'content-type': 'application/json',
        'x-csrf-token': daveSession.csrfToken,
      },
      payload: {
        body: 'I should not be able to write this.',
        path: newSide.path,
        side: newSide.side,
        line: newSide.line,
      },
    })
    expect(replyDenied.statusCode).toBe(403)
    expect(replyDenied.json()).toMatchObject({ error: { code: 'forbidden' } })
    await app.close()
  })

  it('validates thread existence, auth, CSRF and body shape', async () => {
    const { app, config, store, fake } = await buildTestApp(detailRoutes())
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)

    const unknown = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${'th_' + 'a'.repeat(43)}/resolve`,
      headers: sessionHeaders(session),
      payload: { resolved: true },
    })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: { code: 'thread_not_found' } })

    const invalid = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${'th_' + 'a'.repeat(43)}/resolve`,
      headers: sessionHeaders(session),
      payload: { resolved: 'yes' },
    })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${'th_' + 'a'.repeat(43)}/resolve`,
      headers: { 'content-type': 'application/json' },
      payload: { resolved: true },
    })
    expect(unauthenticated.statusCode).toBe(401)

    const detail = await getDetail(app, cookie)
    const threadId = detail.threads[0]!.id
    const noCsrf = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${threadId}/resolve`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { resolved: true },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    // No mutation reached Forgejo, and no call carried browser credentials.
    expect(fake.calls.every((call) => call.method === 'GET')).toBe(true)
    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })
})

// ── Review comments forwarded ───────────────────────────────────────────────

describe('review submission with inline comments', () => {
  it('forwards new/old side comments with extra_lines_count', async () => {
    const routes: FakeRoute[] = [
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/pulls/7/reviews',
        respond: () => jsonResponse({ id: 601, state: 'COMMENT' }),
      },
      ...detailRoutes(),
    ]
    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers: sessionHeaders(session),
      payload: {
        event: 'COMMENT',
        body: 'Overall notes',
        comments: [
          { path: 'src/a.ts', body: 'Nit here', side: 'new', line: 10, startLine: 8 },
          { path: 'src/a.ts', body: 'Removed line note', side: 'old', line: 4 },
        ],
      },
    })

    expect(response.statusCode).toBe(200)
    expect((response.json() as PullRequestDetail).threads).toHaveLength(4)
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      event: 'COMMENT',
      body: 'Overall notes',
      comments: [
        { path: 'src/a.ts', body: 'Nit here', new_position: 10, extra_lines_count: 2 },
        { path: 'src/a.ts', body: 'Removed line note', old_position: 4 },
      ],
    })
    expect(postCall?.headers['x-webauth-user']).toBe('alice')
    expect(postCall?.headers.authorization).toBeUndefined()
    expect(postCall?.headers.cookie).toBeUndefined()

    // Existing clients without comments still work.
    const plain = await app.inject({
      method: 'POST',
      url: '/api/repos/acme/proj/pulls/7/reviews',
      headers: sessionHeaders(session),
      payload: { event: 'APPROVE', body: '' },
    })
    expect(plain.statusCode).toBe(200)
    await app.close()
  })

  it('rejects invalid inline comment payloads before calling Forgejo', async () => {
    const { app, config, store, fake } = await buildTestApp(detailRoutes())
    const session = await createTestSession(config, store)
    const headers = sessionHeaders(session)

    for (const comments of [
      [{ path: '', body: 'x', side: 'new', line: 1 }],
      [{ path: 'src/a.ts', body: '', side: 'new', line: 1 }],
      [{ path: 'src/a.ts', body: 'x', side: 'sideways', line: 1 }],
      [{ path: 'src/a.ts', body: 'x', side: 'new', line: 0 }],
      [{ path: 'src/a.ts', body: 'x', side: 'new', line: 4, startLine: 4 }],
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/repos/acme/proj/pulls/7/reviews',
        headers,
        payload: { event: 'COMMENT', body: 'notes', comments },
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } })
    }
    expect(fake.calls.some((call) => call.method === 'POST')).toBe(false)
    await app.close()
  })
})

// ── Thread replies ──────────────────────────────────────────────────────────

describe('thread replies', () => {
  it('creates a one-comment COMMENT review anchored to the thread and returns the refreshed detail', async () => {
    const routes: FakeRoute[] = [
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/pulls/7/reviews',
        respond: () => jsonResponse({ id: 602, state: 'COMMENT' }),
      },
      ...detailRoutes(),
    ]
    const { app, config, store, fake } = await buildTestApp(routes)
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))
    const thread = detail.threads.find(
      (candidate) => candidate.side === 'new' && candidate.path === 'src/a.ts',
    )!

    const response = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/replies`,
      headers: sessionHeaders(session),
      payload: { body: 'Fixed in the latest push', path: 'src/a.ts', side: 'new', line: 10 },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as PullRequestDetail
    expect(body.threads).toHaveLength(4)
    const postCall = fake.calls.find((call) => call.method === 'POST')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      event: 'COMMENT',
      body: 'Fixed in the latest push',
      comments: [
        { path: 'src/a.ts', body: 'Fixed in the latest push', new_position: 10 },
      ],
    })
    expect(postCall?.headers['x-webauth-user']).toBe('alice')
    await app.close()
  })

  it('rejects unknown threads, mismatched anchors and upstream refusals', async () => {
    const { app, config, store, fake } = await buildTestApp([
      {
        method: 'POST',
        path: '/api/v1/repos/acme/proj/pulls/7/reviews',
        respond: () => jsonResponse({ message: 'comment is invalid' }, { status: 422 }),
      },
      ...detailRoutes(),
    ])
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)
    const detail = await getDetail(app, cookie)
    const thread = detail.threads.find(
      (candidate) => candidate.side === 'new' && candidate.path === 'src/a.ts',
    )!

    const unknown = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${'th_' + 'b'.repeat(43)}/replies`,
      headers: sessionHeaders(session),
      payload: { body: 'reply', path: 'src/a.ts', side: 'new', line: 10 },
    })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: { code: 'thread_not_found' } })

    const mismatch = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/replies`,
      headers: sessionHeaders(session),
      payload: { body: 'reply', path: 'other/file.ts', side: 'new', line: 10 },
    })
    expect(mismatch.statusCode).toBe(400)
    expect(mismatch.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const refused = await app.inject({
      method: 'POST',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/replies`,
      headers: sessionHeaders(session),
      payload: { body: 'reply', path: 'src/a.ts', side: 'new', line: 10 },
    })
    expect(refused.statusCode).toBe(422)
    expect(refused.json()).toMatchObject({
      error: { code: 'validation_failed', message: 'comment is invalid', upstreamStatus: 422 },
    })

    const postCount = fake.calls.filter((call) => call.method === 'POST').length
    expect(postCount).toBe(1)
    await app.close()
  })
})

// ── Persistence interfaces ──────────────────────────────────────────────────

interface FakeQueryCall {
  sql: string
  values?: readonly unknown[]
}

class FakeResolutionPool implements PostgresThreadResolutionPool {
  readonly calls: FakeQueryCall[] = []
  rows: Array<Record<string, unknown>> = []
  ended = false

  async query(
    sql: string,
    values?: readonly unknown[],
  ): Promise<{ rows: ReadonlyArray<Record<string, unknown>> }> {
    this.calls.push(values ? { sql, values } : { sql })
    return { rows: sql.trimStart().toLowerCase().startsWith('select') ? this.rows : [] }
  }

  async end(): Promise<void> {
    this.ended = true
  }
}

describe('thread resolution store', () => {
  it('keeps in-memory overlays isolated per repository and pull request', async () => {
    const store = new InMemoryThreadResolutionStore()
    const actor = { login: 'alice', name: 'Alice', avatarUrl: '' }
    await store.set('acme/proj', 7, {
      threadId: 'th_one',
      resolved: true,
      resolvedBy: actor,
      resolvedAt: '2026-12-15T00:00:00.000Z',
    })
    await store.set('acme/proj', 8, {
      threadId: 'th_other',
      resolved: false,
      resolvedBy: actor,
      resolvedAt: '2026-12-15T01:00:00.000Z',
    })

    const pullSeven = await store.list('ACME/Proj', 7)
    expect(pullSeven.size).toBe(1)
    expect(pullSeven.get('th_one')).toMatchObject({ resolved: true, resolvedBy: { login: 'alice' } })
    const pullEight = await store.list('acme/proj', 8)
    expect([...pullEight.keys()]).toEqual(['th_other'])
    expect((await store.list('acme/other', 7)).size).toBe(0)

    await store.dispose()
    expect((await store.list('acme/proj', 7)).size).toBe(0)
  })

  it('creates the PostgreSQL schema, parameterizes queries and disposes the pool', async () => {
    const pool = new FakeResolutionPool()
    const store = new PostgresThreadResolutionStore({
      connectionString: 'postgres://forgelite:secret@127.0.0.1:5432/forgelite',
      pool,
    })
    await store.initialize()
    const createCall = pool.calls.find((call) => call.sql.includes('create table if not exists'))
    expect(createCall).toBeDefined()
    expect(createCall?.sql).toContain('forgelite_review_thread_resolution')
    expect(createCall?.sql).toContain('primary key (repo_full_name, pull_number, thread_id)')

    pool.rows = [
      {
        thread_id: 'th_abc',
        resolved: true,
        resolved_by_login: 'alice',
        resolved_by_name: 'Alice Example',
        resolved_by_avatar_url: 'https://git.example.test/a/alice',
        resolved_at: '2026-12-15T00:00:00.000Z',
      },
      // Malformed rows are skipped rather than surfacing garbage.
      { thread_id: 42 },
      { thread_id: 'th_partial', resolved: 'yes' },
      { thread_id: 'th_no_time', resolved: true },
    ]
    const overlays = await store.list('Acme/Proj', 7)
    expect(overlays.size).toBe(1)
    expect(overlays.get('th_abc')).toEqual({
      threadId: 'th_abc',
      resolved: true,
      resolvedBy: {
        login: 'alice',
        name: 'Alice Example',
        avatarUrl: 'https://git.example.test/a/alice',
      },
      resolvedAt: '2026-12-15T00:00:00.000Z',
    })
    const selectCall = pool.calls.find(
      (call) => call.sql.trimStart().toLowerCase().startsWith('select'),
    )
    expect(selectCall?.values).toEqual(['acme/proj', 7])

    await store.set('Acme/Proj', 7, {
      threadId: 'th_abc',
      resolved: false,
      resolvedBy: { login: 'bob', name: 'Bob', avatarUrl: '' },
      resolvedAt: '2026-12-15T02:00:00.000Z',
    })
    const upsertCall = [...pool.calls].reverse().find((call) => call.sql.includes('on conflict'))
    expect(upsertCall).toBeDefined()
    expect(upsertCall?.values).toEqual([
      'acme/proj',
      7,
      'th_abc',
      false,
      'bob',
      'Bob',
      '',
      '2026-12-15T02:00:00.000Z',
    ])

    await store.dispose()
    expect(pool.ended).toBe(true)
    // Idempotent dispose must not end the pool twice.
    await store.dispose()

    expect(
      () =>
        new PostgresThreadResolutionStore({
          connectionString: 'postgres://x',
          pool: new FakeResolutionPool(),
          tableName: 'bad;drop table x',
        }),
    ).toThrow(/simple SQL identifier/)
  })
})

// ── Inline comment edit/delete (phase 3 backend B) ─────────────────────────

interface CommentMutationOptions {
  deleteStatus?: number
  postStatus?: number
  denyPermission?: boolean
}

function commentMutationRoutes(options: CommentMutationOptions = {}): FakeRoute[] {
  const routes = detailRoutes()
  if (options.denyPermission) {
    for (const route of routes) {
      if (route.path === '/api/v1/repos/acme/proj/collaborators/alice/permission') {
        route.respond = () => jsonResponse({ message: 'not found' }, { status: 404 })
      }
    }
  }
  routes.push(
    {
      method: 'DELETE',
      path: (url) =>
        url.pathname.startsWith('/api/v1/repos/acme/proj/pulls/7/reviews/') &&
        url.pathname.includes('/comments/'),
      respond: () => new Response(null, { status: options.deleteStatus ?? 204 }),
    },
    {
      method: 'POST',
      path: '/api/v1/repos/acme/proj/pulls/7/reviews',
      respond: () => jsonResponse({ id: 602, state: 'COMMENT' }, { status: options.postStatus ?? 200 }),
    },
  )
  return routes
}

function newSideThread(detail: PullRequestDetail) {
  return detail.threads.find(
    (thread) => thread.side === 'new' && thread.path === 'src/a.ts',
  )!
}

function deleteHeaders(session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) {
  // A bodyless DELETE must not claim `content-type: application/json`, or
  // Fastify rejects the empty JSON body before the route runs.
  return {
    cookie: sessionCookieHeader(session),
    'x-csrf-token': session.csrfToken,
  }
}

describe('inline review comment delete', () => {
  it('deletes a comment authored by the session user and keeps thread ids stable', async () => {
    const { app, config, store, fake } = await buildTestApp(commentMutationRoutes())
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)
    const detail = await getDetail(app, cookie)
    const thread = newSideThread(detail)

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9002`,
      headers: deleteHeaders(session),
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ threadId: thread.id, commentId: 9002, deleted: true })

    const deleteCall = fake.calls.find((call) => call.method === 'DELETE')
    expect(deleteCall?.url.pathname).toBe(
      '/api/v1/repos/acme/proj/pulls/7/reviews/501/comments/9002',
    )
    expect(deleteCall?.headers['x-webauth-user']).toBe('alice')
    expect(deleteCall?.headers.authorization).toBeUndefined()
    expect(deleteCall?.headers.cookie).toBeUndefined()

    // Hydration and opaque thread ids stay stable across re-fetches.
    const again = await getDetail(app, cookie)
    expect(again.threads.map((candidate) => candidate.id)).toEqual(
      detail.threads.map((candidate) => candidate.id),
    )
    await app.close()
  })

  it('lets a repository push collaborator delete another author’s comment', async () => {
    const { app, config, store, fake } = await buildTestApp(commentMutationRoutes())
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))
    const thread = newSideThread(detail)

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9001`,
      headers: deleteHeaders(session),
    })
    expect(response.statusCode).toBe(200)
    const deleteCall = fake.calls.find((call) => call.method === 'DELETE')
    expect(deleteCall?.url.pathname).toBe(
      '/api/v1/repos/acme/proj/pulls/7/reviews/501/comments/9001',
    )
    await app.close()
  })

  it('rejects non-authors without repository write access', async () => {
    const { app, config, store, fake } = await buildTestApp(
      commentMutationRoutes({ denyPermission: true }),
    )
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))
    const thread = newSideThread(detail)

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9001`,
      headers: deleteHeaders(session),
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({
      error: {
        code: 'forbidden',
        message: 'You do not have permission to edit or delete this review comment.',
      },
    })
    expect(fake.calls.some((call) => call.method === 'DELETE')).toBe(false)
    await app.close()
  })

  it('rejects a comment that is not in the requested thread', async () => {
    const { app, config, store } = await buildTestApp(commentMutationRoutes())
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))
    const oldSideThread = detail.threads.find((thread) => thread.side === 'old')!

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${oldSideThread.id}/comments/9001`,
      headers: deleteHeaders(session),
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({ error: { code: 'comment_not_found' } })
    await app.close()
  })

  it('maps upstream 404/403 and enforces auth + CSRF', async () => {
    for (const [status, expectedCode] of [
      [404, 'not_found'],
      [403, 'forbidden'],
    ] as const) {
      const { app, config, store } = await buildTestApp(
        commentMutationRoutes({ deleteStatus: status }),
      )
      const session = await createTestSession(config, store)
      const detail = await getDetail(app, sessionCookieHeader(session))
      const thread = newSideThread(detail)
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9002`,
        headers: deleteHeaders(session),
      })
      expect(response.statusCode).toBe(status)
      expect(response.json()).toMatchObject({
        error: { code: expectedCode, upstreamStatus: status },
      })
      await app.close()
    }

    const { app, config, store } = await buildTestApp(commentMutationRoutes())
    const session = await createTestSession(config, store)
    const detail = await getDetail(app, sessionCookieHeader(session))
    const thread = newSideThread(detail)

    const unauthenticated = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9002`,
    })
    expect(unauthenticated.statusCode).toBe(401)

    const noCsrf = await app.inject({
      method: 'DELETE',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9002`,
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })
    await app.close()
  })
})

describe('inline review comment edit', () => {
  it('recreates an edited comment at the same anchor through delete + COMMENT review', async () => {
    const { app, config, store, fake } = await buildTestApp(commentMutationRoutes())
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)
    const detail = await getDetail(app, cookie)
    const thread = newSideThread(detail)

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments/9002`,
      headers: sessionHeaders(session),
      payload: { body: 'Edited: fixed the wording' },
    })

    expect(response.statusCode).toBe(200)
    expect((response.json() as PullRequestDetail).threads).toHaveLength(4)

    const mutateCalls = fake.calls.filter((call) => call.method === 'DELETE' || call.method === 'POST')
    expect(mutateCalls).toHaveLength(2)
    const deleteCall = mutateCalls.find((call) => call.method === 'DELETE')
    expect(deleteCall?.url.pathname).toBe(
      '/api/v1/repos/acme/proj/pulls/7/reviews/501/comments/9002',
    )
    const postCall = mutateCalls.find((call) => call.method === 'POST')
    expect(postCall?.headers['x-webauth-user']).toBe('alice')
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      event: 'COMMENT',
      body: 'Edited: fixed the wording',
      comments: [
        {
          path: 'src/a.ts',
          body: 'Edited: fixed the wording',
          new_position: 10,
        },
      ],
    })

    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('validates the body, ownership, thread and upstream errors', async () => {
    const { app, config, store, fake } = await buildTestApp(
      commentMutationRoutes({ denyPermission: true }),
    )
    const session = await createTestSession(config, store)
    const cookie = sessionCookieHeader(session)
    const detail = await getDetail(app, cookie)
    const thread = newSideThread(detail)
    const baseUrl = `/api/repos/acme/proj/pulls/7/threads/${thread.id}/comments`

    const emptyBody = await app.inject({
      method: 'PATCH',
      url: `${baseUrl}/9002`,
      headers: sessionHeaders(session),
      payload: { body: '   ' },
    })
    expect(emptyBody.statusCode).toBe(400)
    expect(emptyBody.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const tooLong = await app.inject({
      method: 'PATCH',
      url: `${baseUrl}/9002`,
      headers: sessionHeaders(session),
      payload: { body: 'x'.repeat(20_001) },
    })
    expect(tooLong.statusCode).toBe(400)

    const nonAuthor = await app.inject({
      method: 'PATCH',
      url: `${baseUrl}/9001`,
      headers: sessionHeaders(session),
      payload: { body: 'hijacked' },
    })
    expect(nonAuthor.statusCode).toBe(403)
    expect(fake.calls.some((call) => call.method === 'DELETE' || call.method === 'POST')).toBe(false)

    await app.close()

    const failing = await buildTestApp(commentMutationRoutes({ deleteStatus: 404 }))
    const failingSession = await createTestSession(failing.config, failing.store)
    const failingDetail = await getDetail(failing.app, sessionCookieHeader(failingSession))
    const failingThread = newSideThread(failingDetail)
    const upstream404 = await failing.app.inject({
      method: 'PATCH',
      url: `/api/repos/acme/proj/pulls/7/threads/${failingThread.id}/comments/9002`,
      headers: sessionHeaders(failingSession),
      payload: { body: 'ok' },
    })
    expect(upstream404.statusCode).toBe(404)
    expect(upstream404.json()).toMatchObject({ error: { code: 'not_found', upstreamStatus: 404 } })
    await failing.app.close()
  })
})
