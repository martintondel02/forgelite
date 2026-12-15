import { describe, expect, it } from 'vitest'
import { AgentTokenVerifier } from '../src/auth/agent-token.js'
import { jsonResponse } from './helpers.js'

const ALICE_TOKEN = 'alice-agent-pat-0123456789'
const BOB_TOKEN = 'bob-agent-pat-0123456789'

interface RecordedRequest {
  url: string
  init: RequestInit
}

function makeFetch(
  handler: (request: RecordedRequest) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const request: RecordedRequest = { url, init: init ?? {} }
    requests.push(request)
    return handler(request)
  }) as typeof fetch
  return { fetchImpl, requests }
}

describe('AgentTokenVerifier', () => {
  it('verifies a PAT against /api/v1/user with only the allowed headers', async () => {
    const { fetchImpl, requests } = makeFetch(() => jsonResponse({ login: 'alice' }))
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000/',
      fetchImpl,
    })

    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.url).toBe('http://forgejo.internal:3000/api/v1/user')
    expect(request.init.method).toBe('GET')
    expect(request.init.redirect).toBe('error')
    expect(request.init.credentials).toBe('omit')

    const headers = request.init.headers as Record<string, string>
    expect(headers).toEqual({
      Authorization: `token ${ALICE_TOKEN}`,
      Accept: 'application/json',
      'User-Agent': expect.stringMatching(/^OpenGit-BFF\//),
    })
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain('cookie')
    expect(request.init.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([
    ['too short', 'short'],
    ['whitespace', 'has space 0123456789'],
    ['control character', '0123456789abcdef\n'],
    ['non-ASCII', 'üüüüüüüüüüüüüüüüüüü'],
    ['too long', 'x'.repeat(257)],
    ['empty', ''],
  ])('rejects a malformed token (%s) without calling Forgejo', async (_label, token) => {
    const { fetchImpl, requests } = makeFetch(() => {
      throw new Error('upstream must not be called for a malformed token')
    })
    const verifier = new AgentTokenVerifier({ baseUrl: 'http://forgejo.internal:3000', fetchImpl })

    await expect(verifier.verify(token)).resolves.toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('caches positive verifications by token hash for the TTL only', async () => {
    let now = 1_000
    const { fetchImpl, requests } = makeFetch(() => jsonResponse({ login: 'alice' }))
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000',
      fetchImpl,
      now: () => now,
      cacheTtlMs: 1_000,
    })

    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    expect(requests).toHaveLength(1)

    // Neither the cache key nor any stored value may be the raw token.
    const internals = verifier as unknown as { cache: Map<string, unknown> }
    const keys = [...internals.cache.keys()]
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(keys[0]).not.toContain(ALICE_TOKEN)
    expect(JSON.stringify([...internals.cache.entries()])).not.toContain(ALICE_TOKEN)

    now += 1_001
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    expect(requests).toHaveLength(2)
  })

  it('bounds the positive cache and evicts the oldest entry', async () => {
    const { fetchImpl, requests } = makeFetch(({ init }) => {
      const authorization = (init.headers as Record<string, string>).Authorization
      return jsonResponse({ login: authorization === `token ${ALICE_TOKEN}` ? 'alice' : 'bob' })
    })
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000',
      fetchImpl,
      cacheMaxEntries: 1,
      now: () => 1_000,
    })

    await verifier.verify(ALICE_TOKEN)
    await verifier.verify(BOB_TOKEN)
    await verifier.verify(ALICE_TOKEN)
    expect(requests).toHaveLength(3)
  })

  it('bypasses the positive cache when fresh verification is requested', async () => {
    const { fetchImpl, requests } = makeFetch(() => jsonResponse({ login: 'alice' }))
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000',
      fetchImpl,
      cacheTtlMs: 60_000,
    })

    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    expect(requests).toHaveLength(1)

    await expect(verifier.verify(ALICE_TOKEN, { fresh: true })).resolves.toEqual({
      login: 'alice',
    })
    expect(requests).toHaveLength(2)
  })

  it('does not cache negative results', async () => {
    let status = 401
    const { fetchImpl, requests } = makeFetch(() =>
      status === 200 ? jsonResponse({ login: 'alice' }) : jsonResponse({ message: 'no' }, { status }),
    )
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000',
      fetchImpl,
      now: () => 1_000,
    })

    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
    expect(requests).toHaveLength(2)

    status = 200
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toEqual({ login: 'alice' })
    expect(requests).toHaveLength(3)
  })

  it.each([401, 403, 404, 429, 500])('fails closed on upstream HTTP %i', async (status) => {
    const { fetchImpl } = makeFetch(() => jsonResponse({ login: 'alice' }, { status }))
    const verifier = new AgentTokenVerifier({ baseUrl: 'http://forgejo.internal:3000', fetchImpl })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
  })

  it.each([
    ['a login with whitespace', { login: 'bad login' }],
    ['a missing login', {}],
    ['a non-string login', { login: 42 }],
    ['a top-level array', [{ login: 'alice' }]],
  ])('fails closed on a 200 response with %s', async (_label, body) => {
    const { fetchImpl } = makeFetch(() => jsonResponse(body))
    const verifier = new AgentTokenVerifier({ baseUrl: 'http://forgejo.internal:3000', fetchImpl })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
  })

  it('fails closed on a 200 response that is not valid JSON', async () => {
    const { fetchImpl } = makeFetch(
      () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    const verifier = new AgentTokenVerifier({ baseUrl: 'http://forgejo.internal:3000', fetchImpl })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
  })

  it('fails closed on network errors without leaking the token', async () => {
    const { fetchImpl } = makeFetch(() => {
      throw new Error(`upstream exploded while checking ${ALICE_TOKEN}`)
    })
    const verifier = new AgentTokenVerifier({ baseUrl: 'http://forgejo.internal:3000', fetchImpl })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
  })

  it('aborts a hanging upstream request at the configured timeout', async () => {
    const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        )
      })) as typeof fetch
    const verifier = new AgentTokenVerifier({
      baseUrl: 'http://forgejo.internal:3000',
      fetchImpl,
      timeoutMs: 10,
    })
    await expect(verifier.verify(ALICE_TOKEN)).resolves.toBeNull()
  })
})
