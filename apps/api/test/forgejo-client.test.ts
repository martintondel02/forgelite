import { describe, expect, it } from 'vitest'
import {
  FORGEJO_IDENTITY_HEADER,
  ForgejoClient,
  ForgejoHttpError,
  ForgejoProtocolError,
  ForgejoResponseTooLargeError,
} from '../src/forgejo/client.js'
import { createFakeForgejo, jsonResponse } from './helpers.js'

const BASE_URL = 'http://forgejo.internal:3000'

describe('ForgejoClient security boundary', () => {
  it('sends only allowlisted headers and the session-derived identity header', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/user',
        respond: () => jsonResponse({ login: 'alice', id: 42 }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    await client.get('/user')

    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]!
    expect(call.url.toString()).toBe(`${BASE_URL}/api/v1/user`)
    expect(call.method).toBe('GET')
    expect(Object.keys(call.headers).sort()).toEqual([
      'accept',
      'user-agent',
      'x-webauth-user',
    ])
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
    expect(call.headers.accept).toBe('application/json')
  })

  it('never sends the identity header for anonymous probes', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/version',
        respond: () => jsonResponse({ version: '17.0.3' }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, fetchImpl: fake.fetchImpl })
    await client.get('/version')
    expect(fake.calls[0]!.headers['x-webauth-user']).toBeUndefined()
    expect(client.hasIdentity).toBe(false)
  })

  it('derives identity clients without mutating the original', async () => {
    const fake = createFakeForgejo([
      { method: 'GET', path: '/api/v1/user', respond: () => jsonResponse({ login: 'bob' }) },
    ])
    const anonymous = new ForgejoClient({ baseUrl: BASE_URL, fetchImpl: fake.fetchImpl })
    const bob = anonymous.withIdentity({ login: 'bob' })
    expect(anonymous.hasIdentity).toBe(false)
    expect(bob.hasIdentity).toBe(true)
    await bob.get('/user')
    expect(fake.calls[0]!.headers['x-webauth-user']).toBe('bob')
    expect(FORGEJO_IDENTITY_HEADER).toBe('X-WEBAUTH-USER')
  })

  it('fails closed on header-injection-shaped logins', () => {
    expect(
      () => new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice\r\nX-Admin: true' } }),
    ).toThrow(/not a valid login/)
    expect(() => new ForgejoClient({ baseUrl: BASE_URL, identity: { login: '' } })).toThrow(
      /not a valid login/,
    )
  })
})

describe('ForgejoClient URL and response handling', () => {
  it('builds URLs with encoded query parameters and skips empty values', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/commits',
        respond: () => jsonResponse([]),
      },
    ])
    const client = new ForgejoClient({ baseUrl: `${BASE_URL}/`, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    await client.get('/repos/acme/proj/commits', {
      sha: 'release/v1',
      limit: 25,
      stat: true,
      empty: undefined,
      nothing: null,
    })
    const url = fake.calls[0]!.url
    expect(url.searchParams.get('sha')).toBe('release/v1')
    expect(url.searchParams.get('limit')).toBe('25')
    expect(url.searchParams.get('stat')).toBe('true')
    expect(url.searchParams.has('empty')).toBe(false)
    expect(url.searchParams.has('nothing')).toBe(false)
  })

  it('exposes pagination totals from X-Total-Count', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/user/repos',
        respond: () => jsonResponse([{ id: 1 }], { headers: { 'x-total-count': '42' } }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    const result = await client.getWithMeta<Array<{ id: number }>>('/user/repos', { limit: 1 })
    expect(result.totalCount).toBe(42)
    expect(result.data).toEqual([{ id: 1 }])
  })

  it('normalizes upstream error responses', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/private-proj',
        respond: () => jsonResponse({ message: 'repo not found' }, { status: 404 }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    await expect(client.get('/repos/acme/private-proj')).rejects.toMatchObject({
      name: 'ForgejoHttpError',
      status: 404,
      upstreamMessage: 'repo not found',
    })
  })

  it('rejects redirects instead of following them', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/user',
        respond: () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    await expect(client.get('/user')).rejects.toBeInstanceOf(ForgejoHttpError)
  })

  it('maps timeouts and network failures', async () => {
    const timeoutFetch = (async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    }) as unknown as typeof fetch
    const timeoutClient = new ForgejoClient({ baseUrl: BASE_URL, fetchImpl: timeoutFetch })
    await expect(timeoutClient.get('/version')).rejects.toMatchObject({
      name: 'ForgejoNetworkError',
      kind: 'timeout',
    })

    const networkFetch = (async () => {
      throw new TypeError('connection refused')
    }) as unknown as typeof fetch
    const networkClient = new ForgejoClient({ baseUrl: BASE_URL, fetchImpl: networkFetch })
    await expect(networkClient.get('/version')).rejects.toMatchObject({
      name: 'ForgejoNetworkError',
      kind: 'network',
    })
  })

  it('rejects invalid JSON responses', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/user',
        respond: () =>
          new Response('<html>not json</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      },
    ])
    const client = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: fake.fetchImpl })
    await expect(client.get('/user')).rejects.toBeInstanceOf(ForgejoProtocolError)
    await expect(client.get('/user')).rejects.toBeInstanceOf(Error)
  })

  it('caps raw file downloads by declared and actual size', async () => {
    const sizeHeaders = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/raw/README.md',
        respond: () =>
          new Response('x', {
            status: 200,
            headers: { 'content-length': String(10 * 1024 * 1024), 'content-type': 'text/plain' },
          }),
      },
    ])
    const headerClient = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: sizeHeaders.fetchImpl })
    await expect(
      headerClient.getRaw('/repos/acme/proj/raw/README.md', undefined, { maxBytes: 1024 }),
    ).rejects.toBeInstanceOf(ForgejoResponseTooLargeError)

    const actualSize = createFakeForgejo([
      {
        method: 'GET',
        path: '/api/v1/repos/acme/proj/raw/README.md',
        respond: () => new Response('0123456789', { status: 200, headers: { 'content-type': 'text/plain' } }),
      },
    ])
    const bodyClient = new ForgejoClient({ baseUrl: BASE_URL, identity: { login: 'alice' }, fetchImpl: actualSize.fetchImpl })
    await expect(
      bodyClient.getRaw('/repos/acme/proj/raw/README.md', undefined, { maxBytes: 4 }),
    ).rejects.toBeInstanceOf(ForgejoResponseTooLargeError)
  })
})

describe('ForgejoClient DELETE', () => {
  it('sends allowlisted headers only, with no JSON body or content-type', async () => {
    const fake = createFakeForgejo([
      {
        method: 'DELETE',
        path: '/api/v1/repos/acme/proj/pulls/7/reviews/501/comments/9002',
        respond: () => new Response(null, { status: 204 }),
      },
    ])
    const client = new ForgejoClient({
      baseUrl: BASE_URL,
      identity: { login: 'alice' },
      fetchImpl: fake.fetchImpl,
    })

    const result = await client.delete(
      '/repos/acme/proj/pulls/7/reviews/501/comments/9002',
    )
    expect(result).toBeUndefined()

    const call = fake.calls[0]!
    expect(call.method).toBe('DELETE')
    expect(Object.keys(call.headers).sort()).toEqual(['accept', 'user-agent', 'x-webauth-user'])
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers['content-type']).toBeUndefined()
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
    expect(call.body).toBeNull()
  })
})
