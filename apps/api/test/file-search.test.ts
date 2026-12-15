import { describe, expect, it } from 'vitest'
import type { SearchResponse } from '@forgelite/shared'
import {
  buildTestApp,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  type FakeRoute,
} from './helpers.js'

const treeEntries = [
  { path: 'src/app.ts', type: 'blob', size: 120, sha: 'sha-app' },
  { path: 'src/components/button.tsx', type: 'blob', size: 90, sha: 'sha-button' },
  { path: 'docs/App Guide.md', type: 'blob', size: 50, sha: 'sha-guide' },
  { path: 'README.md', type: 'blob', size: 30, sha: 'sha-readme' },
  { path: 'src', type: 'tree', size: 0, sha: 'sha-src-tree' },
]

interface TreeOptions {
  entries?: Array<Record<string, unknown>>
  truncated?: boolean
  status?: number
}

function searchRoutes(options: TreeOptions = {}): FakeRoute[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/repos/acme/proj/commits',
      respond: () =>
        jsonResponse([
          {
            sha: 'tree-sha',
            commit: {
              message: 'tip',
              author: { name: 'Alice', date: '2026-12-01T00:00:00Z' },
            },
          },
        ]),
    },
    {
      method: 'GET',
      path: (url) => url.pathname === '/api/v1/repos/acme/proj/git/trees/tree-sha',
      respond: () =>
        options.status
          ? jsonResponse({ message: 'boom' }, { status: options.status })
          : jsonResponse({
              sha: 'tree-sha',
              truncated: options.truncated ?? false,
              entries: options.entries ?? treeEntries,
            }),
    },
  ]
}

function searchHeaders(session: { cookieName: string; cookieValue: string }) {
  return { cookie: sessionCookieHeader(session) }
}

describe('repository file search', () => {
  it('filters by basename/path and encodes app-relative blob hrefs', async () => {
    const { app, config, store, fake } = await buildTestApp(searchRoutes())
    const session = await createTestSession(config, store)

    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=app&limit=10&ref=main',
      headers: searchHeaders(session),
    })

    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.query).toBe('app')
    expect(body.truncated).toBe(false)
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.items).toHaveLength(2)
    expect(body.items[0]).toMatchObject({
      kind: 'file',
      title: 'app.ts',
      subtitle: 'src',
      href: '/repos/acme/proj/blob/main/src/app.ts',
    })
    expect(body.items[1]).toMatchObject({
      title: 'App Guide.md',
      subtitle: 'docs',
      href: '/repos/acme/proj/blob/main/docs/App%20Guide.md',
    })
    // Directory entries never appear as file results.
    expect(body.items.some((item) => item.title === 'src')).toBe(false)

    const treeCall = fake.calls.find((call) => call.url.pathname.includes('/git/trees/'))
    expect(treeCall?.url.searchParams.get('recursive')).toBe('true')
    for (const call of fake.calls) {
      expect(call.headers['x-webauth-user']).toBe('alice')
      expect(call.headers.authorization).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
    }
    await app.close()
  })

  it('drops crafted tree paths containing dot segments or backslashes', async () => {
    const { app, config, store } = await buildTestApp(
      searchRoutes({
        entries: [
          { path: '../auth/logout', type: 'blob', size: 10, sha: 'bad-1' },
          { path: 'src/../../auth/logout', type: 'blob', size: 10, sha: 'bad-2' },
          { path: 'src\\..\\auth', type: 'blob', size: 10, sha: 'bad-3' },
          { path: 'src/safe.ts', type: 'blob', size: 10, sha: 'good' },
        ],
      }),
    )
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=src&limit=20&ref=main',
      headers: searchHeaders(session),
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as SearchResponse
    expect(body.items.map((item) => item.title)).toEqual(['safe.ts'])
    expect(body.items.every((item) => !item.href.includes('..'))).toBe(true)
    await app.close()
  })

  it('matches nested paths and reports truncation for limited result sets', async () => {
    const { app, config, store } = await buildTestApp(searchRoutes())
    const session = await createTestSession(config, store)

    const nested = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=button&ref=main',
      headers: searchHeaders(session),
    })
    expect(nested.statusCode).toBe(200)
    expect((nested.json() as SearchResponse).items).toEqual([
      {
        id: 'file:acme/proj:src/components/button.tsx',
        kind: 'file',
        title: 'button.tsx',
        subtitle: 'src/components',
        href: '/repos/acme/proj/blob/main/src/components/button.tsx',
      },
    ])

    const limited = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=ts&limit=1&ref=main',
      headers: searchHeaders(session),
    })
    const limitedBody = limited.json() as SearchResponse
    expect(limitedBody.items).toHaveLength(1)
    expect(limitedBody.truncated).toBe(true)
    await app.close()
  })

  it('does not pretend the scan is complete when the upstream tree is truncated', async () => {
    const { app, config, store } = await buildTestApp(searchRoutes({ truncated: true }))
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=src&limit=50&ref=main',
      headers: searchHeaders(session),
    })
    expect(response.statusCode).toBe(200)
    expect((response.json() as SearchResponse).truncated).toBe(true)
    await app.close()
  })

  it('resolves the default branch when no ref is supplied', async () => {
    const routes: FakeRoute[] = [
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj',
        respond: () =>
          jsonResponse({
            id: 11,
            owner: { login: 'acme' },
            name: 'proj',
            default_branch: 'trunk',
          }),
      },
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () =>
          jsonResponse([
            { sha: 'tree-sha', commit: { message: 'tip', author: { date: '2026-12-01T00:00:00Z' } } },
          ]),
      },
      {
        method: 'GET',
        path: (url) => url.pathname === '/api/v1/repos/acme/proj/git/trees/tree-sha',
        respond: () => jsonResponse({ sha: 'tree-sha', entries: treeEntries }),
      },
    ]
    const { app, config, store } = await buildTestApp(routes)
    const session = await createTestSession(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/search/files?q=readme',
      headers: searchHeaders(session),
    })
    expect(response.statusCode).toBe(200)
    expect((response.json() as SearchResponse).items[0]?.href).toBe(
      '/repos/acme/proj/blob/trunk/README.md',
    )
    await app.close()
  })

  it('validates q, limit and ref before scanning upstream', async () => {
    const { app, config, store, fake } = await buildTestApp(searchRoutes())
    const session = await createTestSession(config, store)
    const headers = searchHeaders(session)

    for (const url of [
      '/api/repos/acme/proj/search/files',
      '/api/repos/acme/proj/search/files?q=a',
      '/api/repos/acme/proj/search/files?q=' + 'x'.repeat(201),
      '/api/repos/acme/proj/search/files?q=app&limit=0',
      '/api/repos/acme/proj/search/files?q=app&limit=abc',
      '/api/repos/acme/proj/search/files?q=app&ref=..',
    ]) {
      const response = await app.inject({ method: 'GET', url, headers })
      expect(response.statusCode).toBe(400)
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('maps upstream tree failures through the shared error contract', async () => {
    for (const [status, expectedStatus, expectedCode] of [
      [404, 404, 'not_found'],
      [500, 502, 'upstream_unavailable'],
    ] as const) {
      const { app, config, store } = await buildTestApp(searchRoutes({ status }))
      const session = await createTestSession(config, store)
      const response = await app.inject({
        method: 'GET',
        url: '/api/repos/acme/proj/search/files?q=app&ref=main',
        headers: searchHeaders(session),
      })
      expect(response.statusCode).toBe(expectedStatus)
      expect(response.json()).toMatchObject({ error: { code: expectedCode } })
      await app.close()
    }
  })
})
