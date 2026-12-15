import { describe, expect, it } from 'vitest'
import type { IssueDetail, IssueLabelOption, IssueMilestoneOption } from '@forgelite/shared'
import { registerIssueRoutes } from '../src/routes/issues.js'
import { buildMinimalTestApp } from './minimal-app.js'
import {
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeForgejo,
  type FakeRoute,
} from './helpers.js'

// ── Fixtures ────────────────────────────────────────────────────────────────

const alice = {
  login: 'alice',
  full_name: 'Alice Example',
  avatar_url: 'https://git.example.test/a/alice',
}
const bob = { login: 'bob', full_name: 'Bob Example', avatar_url: 'https://git.example.test/a/bob' }

const LABELS_PATH = '/api/v1/repos/acme/proj/labels'
const MILESTONES_PATH = '/api/v1/repos/acme/proj/milestones'
const ISSUE_PATH = '/api/v1/repos/acme/proj/issues/3'

const labelBug = {
  id: 11,
  name: 'bug',
  color: 'd73a4a',
  description: 'Broken behaviour',
}
const labelEnhancement = {
  id: 12,
  name: 'enhancement',
  color: 'a2eeef',
  description: '',
}
const labelHelpWanted = {
  id: 13,
  name: 'help wanted',
  color: '008672',
}

const milestoneOpen = {
  id: 7,
  title: 'v1.2',
  state: 'open',
  due_on: '2027-01-01T00:00:00Z',
}
const milestoneClosed = {
  id: 8,
  title: 'v1.0',
  state: 'closed',
  due_on: null,
}
/** Forgejo/Go zero timestamp means "no deadline". */
const milestoneZeroDate = {
  id: 9,
  title: 'backlog',
  state: 'open',
  due_on: '0001-01-01T00:00:00Z',
}

const LABEL_CATALOGUE = [labelBug, labelEnhancement, labelHelpWanted]
const MILESTONE_CATALOGUE = [milestoneOpen, milestoneClosed, milestoneZeroDate]

/** Raw Forgejo issue resource returned by the fake upstream. */
function rawIssue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 301,
    number: 3,
    title: 'Fix sync bug',
    body: 'Sync breaks when the retry queue is full.',
    state: 'open',
    state_reason: null,
    user: alice,
    assignees: [],
    labels: [],
    comments: 2,
    created_at: '2026-12-10T09:00:00Z',
    updated_at: '2026-12-14T12:00:00Z',
    closed_at: null,
    milestone: null,
    pull_request: null,
    ...overrides,
  }
}

interface MetadataRouteOptions {
  /** Issue resource returned by the refreshed detail read. */
  issue?: Record<string, unknown>
  labels?: (url: URL) => Response
  milestones?: (url: URL) => Response
  /** Issue label list used for the compensating-write snapshot. */
  issueLabels?: () => Response
  putLabels?: () => Response
  patchIssue?: () => Response
  getIssue?: () => Response
}

/**
 * Fake upstream for the label/milestone catalogues and the two issue writes.
 * `FakeRoute.respond` only receives the URL, so request bodies are asserted via
 * `fake.calls` instead of being parsed inside the fake.
 */
function metadataRoutes(options: MetadataRouteOptions = {}): FakeRoute[] {
  const issue = options.issue ?? rawIssue()
  return [
    {
      method: 'GET',
      path: (url) => url.pathname === LABELS_PATH,
      respond: options.labels ?? (() => jsonResponse(LABEL_CATALOGUE)),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === MILESTONES_PATH,
      respond:
        options.milestones ??
        ((url) => {
          const state = url.searchParams.get('state')
          const data =
            state === null
              ? MILESTONE_CATALOGUE
              : MILESTONE_CATALOGUE.filter((milestone) => milestone.state === state)
          return jsonResponse(data)
        }),
    },
    {
      method: 'PUT',
      path: (url) => url.pathname === `${ISSUE_PATH}/labels`,
      respond: options.putLabels ?? (() => jsonResponse([], { status: 200 })),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === `${ISSUE_PATH}/labels`,
      respond: options.issueLabels ?? (() => jsonResponse([labelEnhancement])),
    },
    {
      method: 'PATCH',
      path: (url) => url.pathname === ISSUE_PATH,
      respond: options.patchIssue ?? (() => jsonResponse(issue, { status: 201 })),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === ISSUE_PATH,
      respond: options.getIssue ?? (() => jsonResponse(issue)),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === `${ISSUE_PATH}/comments`,
      respond: () => jsonResponse([]),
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
})

const jsonHeaders = (session: {
  cookieName: string
  cookieValue: string
  csrfToken: string
}) => ({
  ...sessionHeaders(session),
  'content-type': 'application/json',
})

function callsTo(fake: FakeForgejo, method: string, pathname: string) {
  return fake.calls.filter((call) => call.method === method && call.url.pathname === pathname)
}

function expectSanitizedUpstreamCalls(calls: { headers: Record<string, string> }[]): void {
  for (const call of calls) {
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
  }
}

// ── GET /api/repos/:owner/:repo/labels ──────────────────────────────────────

describe('GET /api/repos/:owner/:repo/labels', () => {
  it('maps the repository label catalogue, including null descriptions', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/labels',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as IssueLabelOption[]
    expect(body).toEqual([
      { id: 11, name: 'bug', color: 'd73a4a', description: 'Broken behaviour' },
      { id: 12, name: 'enhancement', color: 'a2eeef', description: null },
      { id: 13, name: 'help wanted', color: '008672', description: null },
    ])

    const listCall = callsTo(fake, 'GET', LABELS_PATH)[0]
    expect(listCall?.url.searchParams.get('page')).toBe('1')
    // Forgejo caps one page at 50 items; the BFF never requests more per page.
    expect(listCall?.url.searchParams.get('limit')).toBe('50')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('honours and clamps the optional limit, and drops malformed labels', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      [
        {
          method: 'GET',
          path: (url) => url.pathname === LABELS_PATH,
          respond: () =>
            jsonResponse([
              labelBug,
              { id: 0, name: 'invalid-id', color: 'ffffff' },
              { id: 14, name: '', color: 'ffffff' },
              labelEnhancement,
            ]),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const limited = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/labels?limit=1',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(limited.statusCode).toBe(200)
    expect((limited.json() as IssueLabelOption[]).map((label) => label.id)).toEqual([11])

    const clamped = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/labels?limit=999',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(clamped.statusCode).toBe(200)
    expect((clamped.json() as IssueLabelOption[]).map((label) => label.id)).toEqual([11, 12])
    // `limit=1` maps to a one-item upstream page; the clamped request stays at
    // Forgejo's 50-item page cap and is truncated locally to the requested count.
    expect(
      callsTo(fake, 'GET', LABELS_PATH).map((call) => call.url.searchParams.get('limit')),
    ).toEqual(['1', '50'])
    await app.close()
  })

  it('requires a session and maps upstream 404', async () => {
    const { app } = await buildMinimalTestApp(metadataRoutes(), registerIssueRoutes)
    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/labels',
    })
    expect(unauthenticated.statusCode).toBe(401)
    await app.close()

    const missingRepo = await buildMinimalTestApp(
      [
        {
          method: 'GET',
          path: (url) => url.pathname === LABELS_PATH,
          respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
        },
      ],
      registerIssueRoutes,
    )
    const session = await createTestSession(missingRepo.config, missingRepo.store)
    const response = await missingRepo.app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/labels',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({
      error: { code: 'not_found', upstreamStatus: 404 },
    })
    await missingRepo.app.close()
  })
})

// ── GET /api/repos/:owner/:repo/milestones ──────────────────────────────────

describe('GET /api/repos/:owner/:repo/milestones', () => {
  it('maps open milestones by default with due dates and zero-date suppression', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/milestones',
      headers: { cookie: sessionCookieHeader(session) },
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as IssueMilestoneOption[]
    expect(body).toEqual([
      { id: 7, title: 'v1.2', state: 'open', dueOn: '2027-01-01T00:00:00Z' },
      { id: 9, title: 'backlog', state: 'open' },
    ])

    const listCall = callsTo(fake, 'GET', MILESTONES_PATH)[0]
    expect(listCall?.url.searchParams.get('state')).toBe('open')
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('forwards closed state and omits the filter for all', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const closed = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/milestones?state=closed',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(closed.statusCode).toBe(200)
    expect(closed.json()).toEqual([{ id: 8, title: 'v1.0', state: 'closed' }])
    expect(
      fake.calls.find((call) => call.url.pathname === MILESTONES_PATH)?.url.searchParams.get(
        'state',
      ),
    ).toBe('closed')

    const all = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/milestones?state=all',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(all.statusCode).toBe(200)
    expect((all.json() as IssueMilestoneOption[]).map((milestone) => milestone.id)).toEqual([
      7, 8, 9,
    ])
    const allCall = fake.calls.filter((call) => call.url.pathname === MILESTONES_PATH).at(-1)
    expect(allCall?.url.searchParams.get('state')).toBeNull()
    await app.close()
  })

  it('rejects invalid state values and unauthenticated requests without calling Forgejo', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/milestones?state=done',
      headers: { cookie: sessionCookieHeader(session) },
    })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: { code: 'invalid_state' } })

    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/milestones',
    })
    expect(unauthenticated.statusCode).toBe(401)
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

// ── PATCH /api/repos/:owner/:repo/issues/:number/metadata ───────────────────

describe('PATCH issue metadata', () => {
  it('resolves label names to ids and replaces labels only', async () => {
    const labels = [{ name: 'bug', color: 'd73a4a' }]
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({ issue: rawIssue({ labels }) }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug', 'enhancement'] },
    })

    expect(response.statusCode).toBe(200)
    const detail = response.json() as IssueDetail
    expect(detail.number).toBe(3)
    expect(detail.labels).toEqual([{ name: 'bug', color: 'd73a4a' }])

    const labelWrite = callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)[0]
    expect(JSON.parse(labelWrite?.body ?? '{}')).toEqual({ labels: [11, 12] })
    // Only the labels half was requested, so the issue edit endpoint is unused.
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    expect(callsTo(fake, 'GET', LABELS_PATH)).toHaveLength(1)
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('resolves names case-insensitively, dedupes them and preserves numeric ids', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const byNames = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['BUG', 'bug', 'Enhancement'] },
    })
    expect(byNames.statusCode).toBe(200)
    expect(
      JSON.parse(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)[0]?.body ?? '{}'),
    ).toEqual({ labels: [11, 12] })

    const numeric = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: [11, 12, 11] },
    })
    expect(numeric.statusCode).toBe(200)
    expect(
      JSON.parse(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)[1]?.body ?? '{}'),
    ).toEqual({ labels: [11, 12] })
    // Numeric ids are ownership-checked against the catalogue too, so both
    // requests read it exactly once.
    expect(callsTo(fake, 'GET', LABELS_PATH)).toHaveLength(2)
    await app.close()
  })

  it('rejects unknown label names before writing anything', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug', 'does-not-exist'] },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({
      error: {
        code: 'invalid_labels',
        fieldErrors: { labels: expect.stringContaining('does-not-exist') },
      },
    })
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    // The catalogue was read to prove the name is unknown, but no issue read is
    // performed because the request failed before returning a detail.
    expect(callsTo(fake, 'GET', ISSUE_PATH)).toHaveLength(0)
    await app.close()
  })

  it('rejects blank/oversized label names and invalid label ids locally', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)

    for (const payload of [
      { labels: ['   '] },
      { labels: ['x'.repeat(101)] },
      { labels: [0] },
      { labels: [-3] },
      { labels: [Number.MAX_SAFE_INTEGER + 2] },
    ]) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/acme/proj/issues/3/metadata',
        headers: jsonHeaders(session),
        payload,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'invalid_labels' } })
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('sets assignees only, deduping logins case-insensitively', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        issue: rawIssue({ assignees: [bob] }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { assignees: ['bob', 'carol', 'Bob'] },
    })

    expect(response.statusCode).toBe(200)
    expect((response.json() as IssueDetail).assignees).toEqual(['bob'])
    const issueEdit = callsTo(fake, 'PATCH', ISSUE_PATH)[0]
    expect(JSON.parse(issueEdit?.body ?? '{}')).toEqual({ assignees: ['bob', 'carol'] })
    // Labels were not part of the patch, so neither the labels write nor the
    // label catalogue read may happen.
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    expect(callsTo(fake, 'GET', LABELS_PATH)).toHaveLength(0)
    await app.close()
  })

  it('clears labels and assignees with empty arrays', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: [], assignees: [] },
    })

    expect(JSON.parse(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)[0]?.body ?? '{}')).toEqual({
      labels: [],
    })
    expect(JSON.parse(callsTo(fake, 'PATCH', ISSUE_PATH)[0]?.body ?? '{}')).toEqual({
      assignees: [],
    })
    // Clearing labels needs no name resolution, so no catalogue read.
    expect(callsTo(fake, 'GET', LABELS_PATH)).toHaveLength(0)
    await app.close()
  })

  it('clears a milestone with null (Forgejo id 0) and sets milestone ids', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({ issue: rawIssue({ milestone: milestoneOpen }) }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const cleared = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: null },
    })
    expect(cleared.statusCode).toBe(200)
    expect((cleared.json() as IssueDetail).milestone).toBe('v1.2')
    expect(JSON.parse(callsTo(fake, 'PATCH', ISSUE_PATH)[0]?.body ?? '{}')).toEqual({
      milestone: 0,
    })

    const assigned = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: 7 },
    })
    expect(assigned.statusCode).toBe(200)
    expect(JSON.parse(callsTo(fake, 'PATCH', ISSUE_PATH)[1]?.body ?? '{}')).toEqual({
      milestone: 7,
    })
    // A milestone update never triggers a labels write.
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    await app.close()
  })

  it('applies labels and assignee/milestone together, labels first', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug'], assignees: ['bob'], milestone: 7 },
    })

    expect(response.statusCode).toBe(200)
    const labelWrite = callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)[0]
    const issueEdit = callsTo(fake, 'PATCH', ISSUE_PATH)[0]
    expect(JSON.parse(labelWrite?.body ?? '{}')).toEqual({ labels: [11] })
    expect(JSON.parse(issueEdit?.body ?? '{}')).toEqual({ assignees: ['bob'], milestone: 7 })
    expect(fake.calls.indexOf(labelWrite!)).toBeLessThan(fake.calls.indexOf(issueEdit!))
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('validates the body shape, bounds and non-empty requirement locally', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp([], registerIssueRoutes)
    const session = await createTestSession(config, store)
    const headers = jsonHeaders(session)

    const empty = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers,
      payload: {},
    })
    expect(empty.statusCode).toBe(400)
    expect(empty.json()).toMatchObject({ error: { code: 'validation_failed' } })

    const invalidBodies = [
      { labels: 'bug' },
      { labels: Array.from({ length: 51 }, (_, index) => `label-${index}`) },
      { assignees: 'bob' },
      { assignees: ['bad login'] },
      { assignees: Array.from({ length: 21 }, (_, index) => `user${index}`) },
      { milestone: 0 },
      { milestone: -1 },
      { milestone: 1.5 },
      { milestone: '7' },
    ]
    for (const payload of invalidBodies) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/acme/proj/issues/3/metadata',
        headers,
        payload,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } })
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('requires a session and a CSRF token', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const unauthenticated = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: { 'content-type': 'application/json' },
      payload: { assignees: ['bob'] },
    })
    expect(unauthenticated.statusCode).toBe(401)

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: { cookie: sessionCookieHeader(session), 'content-type': 'application/json' },
      payload: { assignees: ['bob'] },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(noCsrf.json()).toMatchObject({ error: { code: 'csrf_invalid' } })

    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps upstream 403 (labels write), 422 and 404 (issue edit) through the shared contract', async () => {
    const forbidden = await buildMinimalTestApp(
      metadataRoutes({
        putLabels: () => jsonResponse({ message: 'no write access' }, { status: 403 }),
      }),
      registerIssueRoutes,
    )
    const forbiddenSession = await createTestSession(forbidden.config, forbidden.store)
    const forbiddenResponse = await forbidden.app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(forbiddenSession),
      payload: { labels: ['bug'] },
    })
    expect(forbiddenResponse.statusCode).toBe(403)
    expect(forbiddenResponse.json()).toMatchObject({
      error: { code: 'forbidden', upstreamStatus: 403 },
    })
    // A failed labels write must not trigger the issue edit half.
    expect(callsTo(forbidden.fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    await forbidden.app.close()

    for (const status of [422, 404]) {
      const { app, config, store } = await buildMinimalTestApp(
        metadataRoutes({
          patchIssue: () => jsonResponse({ message: 'issue rejected' }, { status }),
        }),
        registerIssueRoutes,
      )
      const session = await createTestSession(config, store)
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/repos/acme/proj/issues/3/metadata',
        headers: jsonHeaders(session),
        payload: { assignees: ['bob'] },
      })
      expect(response.statusCode).toBe(status)
      expect(response.json()).toMatchObject({
        error: {
          code: status === 422 ? 'validation_failed' : 'not_found',
          message: status === 422 ? 'issue rejected' : expect.any(String),
          upstreamStatus: status,
        },
      })
      await app.close()
    }
  })

  it('surfaces catalogue failures during name resolution without writing', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        labels: () => jsonResponse({ message: 'catalogue down' }, { status: 500 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug'] },
    })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    await app.close()
  })
})

// ── Ownership checks and compensating writes ────────────────────────────────

describe('PATCH issue metadata ownership and compensation', () => {
  it('rejects numeric label ids that are not in the repository catalogue', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const foreign = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: [999] },
    })
    expect(foreign.statusCode).toBe(400)
    expect(foreign.json()).toMatchObject({
      error: {
        code: 'invalid_labels',
        fieldErrors: { labels: expect.stringContaining('999') },
      },
    })

    // A valid name does not excuse a foreign numeric id in the same request.
    const mixed = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug', 999] },
    })
    expect(mixed.statusCode).toBe(400)
    expect(mixed.json()).toMatchObject({
      error: {
        code: 'invalid_labels',
        fieldErrors: { labels: expect.stringContaining('999') },
      },
    })

    // The catalogue is read to validate ownership, but nothing is written and
    // no detail read happens.
    expect(callsTo(fake, 'GET', LABELS_PATH)).toHaveLength(2)
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    expect(callsTo(fake, 'GET', ISSUE_PATH)).toHaveLength(0)
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('rejects a milestone id that does not belong to the repository', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: 999 },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({
      error: {
        code: 'invalid_milestone',
        fieldErrors: { milestone: expect.any(String) },
      },
    })
    expect(callsTo(fake, 'GET', MILESTONES_PATH)).toHaveLength(1)
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    await app.close()
  })

  it('accepts a closed milestone id by checking the all-states catalogue', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: 8 },
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(callsTo(fake, 'PATCH', ISSUE_PATH)[0]?.body ?? '{}')).toEqual({
      milestone: 8,
    })
    // Ownership is validated against all states, so no `state` filter is sent.
    const milestoneCall = callsTo(fake, 'GET', MILESTONES_PATH)[0]
    expect(milestoneCall?.url.searchParams.get('state')).toBeNull()
    await app.close()
  })

  it('keeps null milestone clearing valid without a catalogue read', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes(),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: null },
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(callsTo(fake, 'PATCH', ISSUE_PATH)[0]?.body ?? '{}')).toEqual({
      milestone: 0,
    })
    expect(callsTo(fake, 'GET', MILESTONES_PATH)).toHaveLength(0)
    await app.close()
  })

  it('restores the previous labels when the issue edit fails after the labels write', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        // The issue currently has the "enhancement" label (id 12).
        issueLabels: () => jsonResponse([labelEnhancement]),
        patchIssue: () => jsonResponse({ message: 'issue rejected' }, { status: 422 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug'], assignees: ['bob'] },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({
      error: { code: 'validation_failed', upstreamStatus: 422 },
    })
    const labelWrites = callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)
    expect(labelWrites).toHaveLength(2)
    // Forward write, then the compensating write restores the snapshot.
    expect(JSON.parse(labelWrites[0]?.body ?? '{}')).toEqual({ labels: [11] })
    expect(JSON.parse(labelWrites[1]?.body ?? '{}')).toEqual({ labels: [12] })
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(1)
    expectSanitizedUpstreamCalls(fake.calls)
    await app.close()
  })

  it('still returns the original error when the compensating write also fails', async () => {
    let labelWrites = 0
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        issueLabels: () => jsonResponse([labelEnhancement]),
        putLabels: () => {
          labelWrites += 1
          return labelWrites === 1
            ? jsonResponse([], { status: 200 })
            : jsonResponse({ message: 'rollback failed' }, { status: 500 })
        },
        patchIssue: () => jsonResponse({ message: 'issue rejected' }, { status: 422 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug'], assignees: ['bob'] },
    })

    // The original upstream failure is surfaced, not the rollback failure; the
    // rollback failure is logged server-side.
    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({
      error: { code: 'validation_failed', upstreamStatus: 422 },
    })
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(2)
    await app.close()
  })

  it('aborts before writing when the label snapshot cannot be read', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        issueLabels: () => jsonResponse({ message: 'snapshot failed' }, { status: 500 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { labels: ['bug'], assignees: ['bob'] },
    })

    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })
    // Nothing was mutated because the snapshot failure happened before any write.
    expect(callsTo(fake, 'PUT', `${ISSUE_PATH}/labels`)).toHaveLength(0)
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    await app.close()
  })

  it('maps a milestone catalogue failure during validation without writing', async () => {
    const { app, config, store, fake } = await buildMinimalTestApp(
      metadataRoutes({
        milestones: () => jsonResponse({ message: 'catalogue down' }, { status: 500 }),
      }),
      registerIssueRoutes,
    )
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/repos/acme/proj/issues/3/metadata',
      headers: jsonHeaders(session),
      payload: { milestone: 7 },
    })

    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })
    expect(callsTo(fake, 'PATCH', ISSUE_PATH)).toHaveLength(0)
    await app.close()
  })
})
