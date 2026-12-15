import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import {
  buildAuthorizationUrl,
  exchangeCodeForIdToken,
  generateOidcFlow,
  generatePkceVerifier,
  normalizeIssuer,
  OidcError,
  OidcService,
  parseOidcFlow,
  pkceChallenge,
  serializeOidcFlow,
  toInternalEndpoint,
  toPublicEndpoint,
  verifyIdToken,
  type OidcSettings,
} from '../src/auth/oidc.js'
import {
  createFakeForgejo,
  jsonResponse,
  signIdToken,
  TEST_CLIENT_ID,
  TEST_CLIENT_SECRET,
  TEST_ISSUER,
  TEST_REDIRECT_URI,
} from './helpers.js'

const settings: OidcSettings = {
  publicBaseUrl: TEST_ISSUER,
  internalBaseUrl: 'http://forgejo.internal:3000',
  clientId: TEST_CLIENT_ID,
  clientSecret: TEST_CLIENT_SECRET,
  redirectUri: TEST_REDIRECT_URI,
  issuer: TEST_ISSUER,
  issuerOverride: null,
  discoveryUrl: 'http://forgejo.internal:3000/.well-known/openid-configuration',
  tokenEndpointOverride: null,
  jwksUri: null,
}

/** RFC 7636 Appendix B test vector. */
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'

describe('PKCE and authorization URL', () => {
  it('matches the RFC 7636 S256 test vector', () => {
    expect(pkceChallenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE)
  })

  it('generates compliant verifiers and distinct flow values', () => {
    const verifier = generatePkceVerifier()
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(verifier.length).toBeLessThanOrEqual(128)
    const flow = generateOidcFlow('/dashboard')
    expect(flow.state).not.toBe(generateOidcFlow('/dashboard').state)
    expect(flow.nonce).not.toBe(flow.state)
    expect(flow.returnTo).toBe('/dashboard')
  })

  it('builds an authorize URL with state, nonce, PKCE and OIDC scope', () => {
    const flow = generateOidcFlow('/repos/acme/proj')
    const url = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: `${TEST_ISSUER}/login/oauth/authorize`,
        clientId: TEST_CLIENT_ID,
        redirectUri: TEST_REDIRECT_URI,
        flow,
      }),
    )
    expect(url.origin + url.pathname).toBe(`${TEST_ISSUER}/login/oauth/authorize`)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe(TEST_CLIENT_ID)
    expect(url.searchParams.get('redirect_uri')).toBe(TEST_REDIRECT_URI)
    expect(url.searchParams.get('scope')).toBe('openid profile email')
    expect(url.searchParams.get('state')).toBe(flow.state)
    expect(url.searchParams.get('nonce')).toBe(flow.nonce)
    expect(url.searchParams.get('code_challenge')).toBe(pkceChallenge(flow.codeVerifier))
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('round-trips the flow payload and rejects malformed ones', () => {
    const flow = generateOidcFlow('https://evil.example/steal')
    expect(flow.returnTo).toBe('/')
    const parsed = parseOidcFlow(serializeOidcFlow(flow))
    expect(parsed).toEqual(flow)
    expect(parseOidcFlow('not json')).toBeNull()
    expect(parseOidcFlow('{"state":"x"}')).toBeNull()
    expect(normalizeIssuer('https://git.example.test/')).toBe('https://git.example.test')
  })
})

describe('id_token verification', () => {
  const nonce = 'nonce-abc-123'
  const base = {
    nonce,
    expectedIssuer: TEST_ISSUER,
    clientId: TEST_CLIENT_ID,
    clientSecret: TEST_CLIENT_SECRET,
  }

  it('accepts a valid HS256 id_token and extracts preferred_username', async () => {
    const idToken = await signIdToken({ nonce })
    const claims = await verifyIdToken(idToken, base)
    expect(claims.username).toBe('alice')
    expect(claims.subject).toBe('42')
    expect(claims.email).toBe('alice@example.test')
    expect(claims.name).toBe('Alice Example')
    expect(claims.issuer).toBe(TEST_ISSUER)
  })

  it('accepts a trailing slash difference in the expected issuer', async () => {
    const idToken = await signIdToken({ nonce })
    const claims = await verifyIdToken(idToken, { ...base, expectedIssuer: `${TEST_ISSUER}/` })
    expect(claims.username).toBe('alice')
  })

  it('rejects wrong nonce, audience, issuer, signature and expiry', async () => {
    const validToken = await signIdToken({ nonce })
    await expect(verifyIdToken(validToken, { ...base, nonce: 'other-nonce' })).rejects.toMatchObject({
      code: 'invalid_id_token',
    })
    await expect(
      verifyIdToken(validToken, { ...base, clientId: 'another-client' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' })
    await expect(
      verifyIdToken(validToken, { ...base, expectedIssuer: 'https://evil.example' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' })
    await expect(
      verifyIdToken(validToken, { ...base, clientSecret: 'wrong-secret-wrong-secret-1234567890' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' })

    const expired = await signIdToken({ nonce, expiresInSeconds: -10 })
    await expect(verifyIdToken(expired, base)).rejects.toBeInstanceOf(OidcError)

    const tampered = `${validToken.slice(0, -2)}xx`
    await expect(verifyIdToken(tampered, base)).rejects.toBeInstanceOf(OidcError)
  })

  it('fails closed when preferred_username is missing', async () => {
    const idToken = await signIdToken({ nonce, username: null })
    await expect(verifyIdToken(idToken, base)).rejects.toMatchObject({ code: 'missing_username' })
  })

  it('requires a JWKS for asymmetric signatures (never downgrades to the client secret)', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256')
    const rsToken = await new SignJWT({ preferred_username: 'alice', nonce })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_CLIENT_ID)
      .setSubject('42')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey)

    await expect(verifyIdToken(rsToken, base)).rejects.toMatchObject({ code: 'invalid_id_token' })

    const jwk = await exportJWK(publicKey)
    const jwks = createLocalJWKSet({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] })
    const claims = await verifyIdToken(rsToken, { ...base, jwks })
    expect(claims.username).toBe('alice')
  })
})

describe('authorization code exchange (id_token only)', () => {
  const tokenEndpoint = 'http://forgejo.internal:3000/login/oauth/access_token'

  it('returns only the id_token and never surfaces access/refresh tokens', async () => {
    const idToken = await signIdToken({ nonce: 'nonce-1' })
    const fake = createFakeForgejo([
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: () =>
          jsonResponse({
            access_token: 'SECRET-ACCESS-TOKEN',
            refresh_token: 'SECRET-REFRESH-TOKEN',
            token_type: 'bearer',
            expires_in: 3600,
            id_token: idToken,
          }),
      },
    ])

    const result = await exchangeCodeForIdToken({
      tokenEndpoint,
      clientId: TEST_CLIENT_ID,
      clientSecret: TEST_CLIENT_SECRET,
      redirectUri: TEST_REDIRECT_URI,
      code: 'auth-code',
      codeVerifier: RFC_VERIFIER,
      fetchImpl: fake.fetchImpl,
    })

    expect(result).toEqual({ idToken })
    expect(Object.keys(result)).toEqual(['idToken'])
    expect(JSON.stringify(result)).not.toContain('SECRET-ACCESS-TOKEN')
    expect(JSON.stringify(result)).not.toContain('SECRET-REFRESH-TOKEN')

    const call = fake.calls[0]!
    expect(call.method).toBe('POST')
    expect(call.headers['content-type']).toBe('application/x-www-form-urlencoded')
    const body = new URLSearchParams(call.body ?? '')
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('auth-code')
    expect(body.get('code_verifier')).toBe(RFC_VERIFIER)
    expect(body.get('redirect_uri')).toBe(TEST_REDIRECT_URI)
    expect(body.get('client_id')).toBe(TEST_CLIENT_ID)
  })

  it('fails closed when the token response has no id_token', async () => {
    const fake = createFakeForgejo([
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: () => jsonResponse({ access_token: 'SECRET-ACCESS-TOKEN' }),
      },
    ])
    await expect(
      exchangeCodeForIdToken({
        tokenEndpoint,
        clientId: TEST_CLIENT_ID,
        clientSecret: TEST_CLIENT_SECRET,
        redirectUri: TEST_REDIRECT_URI,
        code: 'auth-code',
        codeVerifier: RFC_VERIFIER,
        fetchImpl: fake.fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'missing_id_token' })
  })

  it('does not leak token endpoint response bodies in errors', async () => {
    const fake = createFakeForgejo([
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: () =>
          jsonResponse(
            { error: 'invalid_grant', access_token: 'SECRET-ACCESS-TOKEN' },
            { status: 400 },
          ),
      },
    ])
    let caught: unknown
    try {
      await exchangeCodeForIdToken({
        tokenEndpoint,
        clientId: TEST_CLIENT_ID,
        clientSecret: TEST_CLIENT_SECRET,
        redirectUri: TEST_REDIRECT_URI,
        code: 'bad-code',
        codeVerifier: RFC_VERIFIER,
        fetchImpl: fake.fetchImpl,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OidcError)
    expect((caught as OidcError).code).toBe('token_exchange_failed')
    expect((caught as Error).message).not.toContain('SECRET-ACCESS-TOKEN')
  })
})

describe('OidcService', () => {
  it('falls back to Forgejo OAuth endpoints when discovery is unavailable', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
    ])
    const service = new OidcService({ settings, fetchImpl: fake.fetchImpl })
    const metadata = await service.getMetadata()
    expect(metadata.discovered).toBe(false)
    expect(metadata.authorizationEndpoint).toBe(`${TEST_ISSUER}/login/oauth/authorize`)
    expect(metadata.tokenEndpoint).toBe('http://forgejo.internal:3000/login/oauth/access_token')
    // Forgejo's default JWT_SIGNING_ALGORITHM is RS256, so the internal JWKS
    // path is the normal verification path even without discovery.
    expect(metadata.jwksUri).toBe('http://forgejo.internal:3000/login/oauth/keys')
    expect(metadata.expectedIssuer).toBe(TEST_ISSUER)

    const { url } = await service.createLoginRequest('/repos/acme/proj')
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(`${TEST_ISSUER}/login/oauth/authorize`)
    expect(parsed.searchParams.get('scope')).toBe('openid profile email')
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('completes login end to end with a verified id_token', async () => {
    let nonce = ''
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () => jsonResponse({ message: 'not found' }, { status: 404 }),
      },
      {
        method: 'POST',
        path: '/login/oauth/access_token',
        respond: async () =>
          jsonResponse({
            access_token: 'SECRET-ACCESS-TOKEN',
            id_token: await signIdToken({ nonce }),
          }),
      },
    ])
    const service = new OidcService({ settings, fetchImpl: fake.fetchImpl })
    const { flow } = await service.createLoginRequest('/')
    nonce = flow.nonce

    const claims = await service.completeLogin({ code: 'auth-code', flow })
    expect(claims.username).toBe('alice')
    expect(fake.calls.some((call) => call.url.pathname === '/login/oauth/access_token')).toBe(true)
  })

  it('uses discovered endpoints and issuer, honouring an explicit issuer override', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () =>
          jsonResponse({
            issuer: TEST_ISSUER,
            authorization_endpoint: 'https://discovered.example/authorize',
            token_endpoint: 'http://forgejo.internal:3000/oauth/token',
            jwks_uri: 'https://discovered.example/keys',
          }),
      },
    ])
    const service = new OidcService({ settings, fetchImpl: fake.fetchImpl })
    const metadata = await service.getMetadata()
    expect(metadata.discovered).toBe(true)
    expect(metadata.authorizationEndpoint).toBe('https://discovered.example/authorize')
    expect(metadata.tokenEndpoint).toBe('http://forgejo.internal:3000/oauth/token')
    expect(metadata.jwksUri).toBe('https://discovered.example/keys')
    expect(metadata.expectedIssuer).toBe(TEST_ISSUER)

    const overrideService = new OidcService({
      settings: { ...settings, issuerOverride: 'https://identity.example.test' },
      fetchImpl: fake.fetchImpl,
    })
    const overrideMetadata = await overrideService.getMetadata()
    expect(overrideMetadata.expectedIssuer).toBe('https://identity.example.test')
  })
})

describe('endpoint routing for the private API network', () => {
  it('rewrites discovered public token/JWKS URLs to the internal origin, keeping authorization public', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () =>
          jsonResponse({
            issuer: TEST_ISSUER,
            authorization_endpoint: 'https://git.example.test/login/oauth/authorize',
            token_endpoint: 'https://git.example.test/login/oauth/access_token',
            jwks_uri: 'https://git.example.test/login/oauth/keys',
          }),
      },
    ])
    const service = new OidcService({ settings, fetchImpl: fake.fetchImpl })
    const metadata = await service.getMetadata()
    expect(metadata.discovered).toBe(true)
    // Browser redirect stays on the public host.
    expect(metadata.authorizationEndpoint).toBe('https://git.example.test/login/oauth/authorize')
    // Server-to-server calls use the private API origin with the same paths.
    expect(metadata.tokenEndpoint).toBe('http://forgejo.internal:3000/login/oauth/access_token')
    expect(metadata.jwksUri).toBe('http://forgejo.internal:3000/login/oauth/keys')

    const { url } = await service.createLoginRequest('/')
    expect(new URL(url).origin).toBe(TEST_ISSUER)
  })

  it('lets explicit OIDC_TOKEN_ENDPOINT and OIDC_JWKS_URI overrides win over discovery', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () =>
          jsonResponse({
            issuer: TEST_ISSUER,
            authorization_endpoint: 'https://git.example.test/login/oauth/authorize',
            token_endpoint: 'https://git.example.test/login/oauth/access_token',
            jwks_uri: 'https://git.example.test/login/oauth/keys',
          }),
      },
    ])
    const pinned = new OidcService({
      settings: {
        ...settings,
        tokenEndpointOverride: 'http://pinned.internal:9000/oauth/token',
        jwksUri: 'http://pinned.internal:9000/keys',
      },
      fetchImpl: fake.fetchImpl,
    })
    const metadata = await pinned.getMetadata()
    expect(metadata.tokenEndpoint).toBe('http://pinned.internal:9000/oauth/token')
    expect(metadata.jwksUri).toBe('http://pinned.internal:9000/keys')
  })

  it('rewrites an internal authorization endpoint back to the public origin', async () => {
    const fake = createFakeForgejo([
      {
        method: 'GET',
        path: '/.well-known/openid-configuration',
        respond: () =>
          jsonResponse({
            issuer: TEST_ISSUER,
            authorization_endpoint: 'http://forgejo.internal:3000/login/oauth/authorize',
            token_endpoint: 'http://forgejo.internal:3000/login/oauth/access_token',
          }),
      },
    ])
    const service = new OidcService({ settings, fetchImpl: fake.fetchImpl })
    const metadata = await service.getMetadata()
    expect(metadata.authorizationEndpoint).toBe('https://git.example.test/login/oauth/authorize')
    expect(metadata.tokenEndpoint).toBe('http://forgejo.internal:3000/login/oauth/access_token')
  })

  it('exposes the endpoint rewriting helpers', () => {
    expect(
      toInternalEndpoint('https://git.example.test/login/oauth/keys?x=1', settings),
    ).toBe('http://forgejo.internal:3000/login/oauth/keys?x=1')
    expect(
      toInternalEndpoint('https://other.example/keys', settings),
    ).toBe('https://other.example/keys')
    expect(
      toPublicEndpoint('http://forgejo.internal:3000/login/oauth/authorize', settings),
    ).toBe('https://git.example.test/login/oauth/authorize')
  })
})
