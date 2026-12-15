import { createHash, randomBytes } from 'node:crypto'
import type { FastifyBaseLogger } from 'fastify'
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload,
} from 'jose'
import { isAsymmetricAlgorithm } from '../forgejo/client.js'
import { safeReturnTo, stripTrailingSlash } from '../lib/url.js'
import { timingSafeEqualString } from './sessions.js'

/**
 * OIDC login: id_token only (spec 5.5, flow diagram 5.4).
 *
 * The BFF requests an `id_token` from Forgejo's OAuth/OIDC provider, verifies
 * issuer, audience, expiry, nonce and signature, reads `preferred_username`
 * and then DISCARDS the token. `access_token` and `refresh_token` from the
 * token endpoint are never read, stored, logged or forwarded. All subsequent
 * Forgejo calls authenticate with the reverse-proxy identity header instead.
 */

export type OidcErrorCode =
  | 'state_mismatch'
  | 'missing_code'
  | 'provider_error'
  | 'missing_id_token'
  | 'invalid_id_token'
  | 'missing_username'
  | 'identity_mismatch'
  | 'session_failed'
  | 'token_exchange_failed'
  | 'discovery_failed'
  | 'unexpected_error'

export class OidcError extends Error {
  override readonly name = 'OidcError'

  constructor(
    readonly code: OidcErrorCode,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message)
  }
}

export const OIDC_FLOW_TTL_MS = 10 * 60 * 1000
export const OIDC_SCOPE = 'openid profile email'

const SYMMETRIC_ALGORITHMS = ['HS256', 'HS384', 'HS512'] as const
const USER_AGENT = 'ForgeLite-BFF'
const MAX_TOKEN_RESPONSE_CHARS = 64 * 1024
const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

export interface OidcFlowPayload {
  state: string
  nonce: string
  codeVerifier: string
  returnTo: string
  createdAt: number
}

export interface OidcSettings {
  /** Public Forgejo URL (no trailing slash); used for the browser authorize redirect. */
  publicBaseUrl: string
  /** Internal Forgejo URL (no trailing slash); used for server-to-server token calls. */
  internalBaseUrl: string
  clientId: string
  clientSecret: string
  redirectUri: string
  /** Configured default issuer (FORGEJO_PUBLIC_URL unless overridden). */
  issuer: string
  /** OIDC_ISSUER override; wins over a discovered issuer. */
  issuerOverride: string | null
  discoveryUrl: string
  /** Explicit token endpoint override; otherwise discovery/internal routing applies. */
  tokenEndpointOverride: string | null
  /** Explicit internal JWKS URL override; otherwise discovery/internal routing applies. */
  jwksUri: string | null
}

export interface OidcMetadata {
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string | null
  /** Issuer the id_token must claim. */
  expectedIssuer: string
  discovered: boolean
}

export interface VerifiedIdTokenClaims {
  subject: string
  /** Forgejo login from `preferred_username`. */
  username: string
  name: string | null
  email: string | null
  picture: string | null
  issuer: string
}

export interface OidcServiceOptions {
  settings: OidcSettings
  fetchImpl?: typeof fetch
  logger?: Pick<FastifyBaseLogger, 'warn'>
  now?: () => number
  discoveryTimeoutMs?: number
  tokenTimeoutMs?: number
}

export function normalizeIssuer(value: string): string {
  return stripTrailingSlash(value.trim())
}

function urlOrigin(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

/**
 * Rewrite an endpoint's origin when it matches `fromOrigin`, keeping path,
 * query and hash. Used to translate Forgejo endpoints generated from the public
 * ROOT_URL into the private API origin (or back for the browser flow).
 */
export function rewriteEndpointOrigin(
  endpoint: string,
  fromOrigin: string | null,
  toOrigin: string | null,
): string {
  if (!fromOrigin || !toOrigin || fromOrigin === toOrigin) return endpoint
  try {
    const url = new URL(endpoint)
    if (url.origin !== fromOrigin) return endpoint
    return `${toOrigin}${url.pathname}${url.search}${url.hash}`
  } catch {
    return endpoint
  }
}

/**
 * Forgejo derives OAuth/OIDC endpoints from ROOT_URL, i.e. the public
 * `https://git.example.com` host. The BFF sits on the private API network and
 * must not hairpin through the public edge, so server-to-server endpoints are
 * always normalized onto FORGEJO_INTERNAL_URL.
 */
export function toInternalEndpoint(
  endpoint: string,
  settings: Pick<OidcSettings, 'publicBaseUrl' | 'internalBaseUrl'>,
): string {
  return rewriteEndpointOrigin(
    endpoint,
    urlOrigin(settings.publicBaseUrl),
    urlOrigin(settings.internalBaseUrl),
  )
}

/** Browser redirects must stay on the public origin, never the private API host. */
export function toPublicEndpoint(
  endpoint: string,
  settings: Pick<OidcSettings, 'publicBaseUrl' | 'internalBaseUrl'>,
): string {
  return rewriteEndpointOrigin(
    endpoint,
    urlOrigin(settings.internalBaseUrl),
    urlOrigin(settings.publicBaseUrl),
  )
}

export function generateState(): string {
  return randomBytes(32).toString('base64url')
}

export function generateNonce(): string {
  return randomBytes(32).toString('base64url')
}

export function generatePkceVerifier(): string {
  // RFC 7636: 43-128 characters from the unreserved set; base64url of 48 bytes is 64.
  return randomBytes(48).toString('base64url')
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function buildAuthorizationUrl(input: {
  authorizationEndpoint: string
  clientId: string
  redirectUri: string
  flow: Pick<OidcFlowPayload, 'state' | 'nonce' | 'codeVerifier'>
  scope?: string
}): string {
  const url = new URL(input.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('scope', input.scope ?? OIDC_SCOPE)
  url.searchParams.set('state', input.flow.state)
  url.searchParams.set('nonce', input.flow.nonce)
  url.searchParams.set('code_challenge', pkceChallenge(input.flow.codeVerifier))
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

export function serializeOidcFlow(flow: OidcFlowPayload): string {
  return JSON.stringify(flow)
}

export function parseOidcFlow(raw: string): OidcFlowPayload | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  const { state, nonce, codeVerifier, returnTo, createdAt } = record
  if (
    typeof state !== 'string' ||
    typeof nonce !== 'string' ||
    typeof codeVerifier !== 'string' ||
    typeof createdAt !== 'number'
  ) {
    return null
  }
  if (state.length === 0 || nonce.length === 0 || codeVerifier.length < 43 || codeVerifier.length > 128) {
    return null
  }
  return {
    state,
    nonce,
    codeVerifier,
    returnTo: safeReturnTo(returnTo),
    createdAt,
  }
}

export function generateOidcFlow(returnTo: string, now: number = Date.now()): OidcFlowPayload {
  return {
    state: generateState(),
    nonce: generateNonce(),
    codeVerifier: generatePkceVerifier(),
    returnTo: safeReturnTo(returnTo),
    createdAt: now,
  }
}

function parseTokenResponse(text: string): Record<string, unknown> {
  const trimmed = text.trim()
  if (trimmed.length === 0) return {}
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Fall through to form-encoded parsing.
    }
  }
  const params = new URLSearchParams(trimmed)
  const result: Record<string, unknown> = {}
  params.forEach((value, key) => {
    result[key] = value
  })
  return result
}

/**
 * Exchange the authorization code and return ONLY the id_token.
 *
 * SECURITY: the response also carries `access_token`/`refresh_token`; those
 * fields are deliberately never read into a variable, stored, logged or
 * forwarded. The returned object contains the id_token only and the caller
 * discards it after verification.
 */
export async function exchangeCodeForIdToken(input: {
  tokenEndpoint: string
  clientId: string
  clientSecret: string
  redirectUri: string
  code: string
  codeVerifier: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ idToken: string }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code_verifier: input.codeVerifier,
  })

  let response: Response
  try {
    response = await fetchImpl(input.tokenEndpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs ?? 8_000),
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const timedOut = name === 'TimeoutError' || name === 'AbortError'
    throw new OidcError(
      'token_exchange_failed',
      timedOut ? 'The identity provider timed out during code exchange.' : 'The identity provider is unreachable.',
      error,
    )
  }

  if (!response.ok) {
    // Do not include the response body: it could contain credentials.
    throw new OidcError('token_exchange_failed', `The identity provider rejected the code exchange (HTTP ${response.status}).`)
  }

  const raw = (await response.text()).slice(0, MAX_TOKEN_RESPONSE_CHARS)
  const parsed = parseTokenResponse(raw)
  const idToken = typeof parsed.id_token === 'string' ? parsed.id_token.trim() : ''
  if (idToken.length === 0) {
    // Fail closed: without an id_token there is no verified identity.
    throw new OidcError('missing_id_token', 'The identity provider did not return an id_token.')
  }
  return { idToken }
}

export interface VerifyIdTokenOptions {
  nonce: string
  expectedIssuer: string
  clientId: string
  clientSecret: string
  jwks?: JWTVerifyGetKey | null
  clockToleranceSeconds?: number
  now?: () => number
}

/**
 * Verify an id_token end to end: supported algorithm + signature, audience,
 * expiry, issuer and nonce. Fails closed on any missing claim.
 */
export async function verifyIdToken(
  idToken: string,
  options: VerifyIdTokenOptions,
): Promise<VerifiedIdTokenClaims> {
  if (typeof idToken !== 'string' || idToken.length === 0) {
    throw new OidcError('missing_id_token', 'No id_token was presented.')
  }

  let algorithm = ''
  try {
    const header = decodeProtectedHeader(idToken)
    algorithm = typeof header.alg === 'string' ? header.alg : ''
  } catch {
    throw new OidcError('invalid_id_token', 'The identity provider returned a malformed id_token.')
  }

  let key: Uint8Array | JWTVerifyGetKey
  let algorithms: string[]
  if (isAsymmetricAlgorithm(algorithm)) {
    if (!options.jwks) {
      throw new OidcError(
        'invalid_id_token',
        'The id_token uses an asymmetric signature but no JWKS is configured for this deployment.',
      )
    }
    key = options.jwks
    algorithms = [algorithm]
  } else if ((SYMMETRIC_ALGORITHMS as readonly string[]).includes(algorithm)) {
    key = new TextEncoder().encode(options.clientSecret)
    algorithms = [algorithm]
  } else {
    throw new OidcError('invalid_id_token', 'The id_token uses an unsupported signing algorithm.')
  }

  let payload: JWTPayload
  try {
    const result = await jwtVerify(idToken, key, {
      algorithms,
      audience: options.clientId,
      clockTolerance: options.clockToleranceSeconds ?? 30,
    })
    payload = result.payload
  } catch (error) {
    throw new OidcError(
      'invalid_id_token',
      'The id_token signature, audience or expiry could not be verified.',
      error,
    )
  }

  const issuerClaim = typeof payload.iss === 'string' ? payload.iss : ''
  if (issuerClaim.length === 0 || normalizeIssuer(issuerClaim) !== normalizeIssuer(options.expectedIssuer)) {
    throw new OidcError('invalid_id_token', 'The id_token issuer is not trusted.')
  }

  const nonceClaim = typeof payload.nonce === 'string' ? payload.nonce : ''
  if (nonceClaim.length === 0 || !timingSafeEqualString(nonceClaim, options.nonce)) {
    throw new OidcError('invalid_id_token', 'The id_token nonce does not match this login attempt.')
  }

  // OIDC requires an expiry; jose already rejected it if present and expired.
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= (options.now ?? Date.now)()) {
    throw new OidcError('invalid_id_token', 'The id_token has expired or does not expire.')
  }

  const subject = typeof payload.sub === 'string' ? payload.sub.trim() : ''
  if (subject.length === 0) {
    throw new OidcError('invalid_id_token', 'The id_token does not identify a subject.')
  }

  const username = typeof payload.preferred_username === 'string' ? payload.preferred_username.trim() : ''
  if (username.length === 0) {
    throw new OidcError('missing_username', 'The id_token does not contain a preferred_username claim.')
  }
  if (!LOGIN_PATTERN.test(username)) {
    throw new OidcError('invalid_id_token', 'The id_token preferred_username is not a valid Forgejo login.')
  }

  return {
    subject,
    username,
    name: readOptionalClaim(payload, 'name'),
    email: readOptionalClaim(payload, 'email'),
    picture: readOptionalClaim(payload, 'picture'),
    issuer: issuerClaim,
  }
}

function readOptionalClaim(payload: JWTPayload, key: string): string | null {
  const value = payload[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 512 ? trimmed : null
}

export class OidcService {
  private readonly settings: OidcSettings
  private readonly fetchImpl: typeof fetch
  private readonly logger: Pick<FastifyBaseLogger, 'warn'> | undefined
  private readonly now: () => number
  private readonly discoveryTimeoutMs: number
  private readonly tokenTimeoutMs: number

  private metadataCache: { value: OidcMetadata; expiresAt: number } | null = null
  private metadataInflight: Promise<OidcMetadata> | null = null
  private jwksCache: { uri: string; key: JWTVerifyGetKey } | null = null

  constructor(options: OidcServiceOptions) {
    this.settings = options.settings
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.logger = options.logger
    this.now = options.now ?? Date.now
    this.discoveryTimeoutMs = options.discoveryTimeoutMs ?? 2_500
    this.tokenTimeoutMs = options.tokenTimeoutMs ?? 8_000
  }

  getSettings(): OidcSettings {
    return this.settings
  }

  private fallbackMetadata(): OidcMetadata {
    const expectedIssuer = this.settings.issuerOverride ?? this.settings.issuer
    return {
      authorizationEndpoint: `${this.settings.publicBaseUrl}/login/oauth/authorize`,
      // Server-to-server calls always use the private API origin.
      tokenEndpoint:
        this.settings.tokenEndpointOverride ??
        `${this.settings.internalBaseUrl}/login/oauth/access_token`,
      // Forgejo signs id_tokens with JWT_SIGNING_ALGORITHM (RS256 by default),
      // so the JWKS path is the normal verification path. The internal default
      // keeps login working even when discovery is unavailable.
      jwksUri:
        this.settings.jwksUri ?? `${this.settings.internalBaseUrl}/login/oauth/keys`,
      expectedIssuer,
      discovered: false,
    }
  }

  async getMetadata(): Promise<OidcMetadata> {
    const now = this.now()
    if (this.metadataCache && this.metadataCache.expiresAt > now) {
      return this.metadataCache.value
    }
    if (this.metadataInflight) return this.metadataInflight

    this.metadataInflight = this.discover()
      .then((metadata) => {
        this.metadataCache = {
          value: metadata,
          expiresAt: this.now() + (metadata.discovered ? 10 * 60_000 : 2 * 60_000),
        }
        return metadata
      })
      .finally(() => {
        this.metadataInflight = null
      })
    return this.metadataInflight
  }

  private async discover(): Promise<OidcMetadata> {
    const fallback = this.fallbackMetadata()
    try {
      const response = await this.fetchImpl(this.settings.discoveryUrl, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        redirect: 'error',
        signal: AbortSignal.timeout(this.discoveryTimeoutMs),
      })
      if (!response.ok) {
        throw new OidcError('discovery_failed', `Discovery endpoint returned HTTP ${response.status}.`)
      }
      const body: unknown = await response.json()
      if (typeof body !== 'object' || body === null) {
        throw new OidcError('discovery_failed', 'Discovery response was not a JSON object.')
      }
      const record = body as Record<string, unknown>
      const authorizationEndpoint = readUrlField(record.authorization_endpoint)
      const tokenEndpoint = readUrlField(record.token_endpoint)
      if (!authorizationEndpoint || !tokenEndpoint) {
        throw new OidcError('discovery_failed', 'Discovery response was missing OAuth endpoints.')
      }
      const discoveredIssuer = readUrlField(record.issuer)
      const configuredIssuer = this.settings.issuerOverride ?? this.settings.issuer
      const expectedIssuer =
        this.settings.issuerOverride ?? (discoveredIssuer ? normalizeIssuer(discoveredIssuer) : configuredIssuer)

      if (
        this.settings.issuerOverride &&
        discoveredIssuer &&
        normalizeIssuer(discoveredIssuer) !== this.settings.issuerOverride
      ) {
        this.logger?.warn(
          { configuredIssuer: this.settings.issuerOverride, discoveredIssuer },
          'OIDC discovery issuer differs from OIDC_ISSUER; using OIDC_ISSUER',
        )
      }

      const discoveredJwksUri = readUrlField(record.jwks_uri)
      return {
        // The browser must hit the public host for the consent redirect.
        authorizationEndpoint: toPublicEndpoint(authorizationEndpoint, this.settings),
        // Server-to-server calls must hit the private API network, never the
        // public edge. Explicit overrides win over discovery.
        tokenEndpoint:
          this.settings.tokenEndpointOverride ??
          toInternalEndpoint(tokenEndpoint, this.settings),
        jwksUri:
          this.settings.jwksUri ??
          (discoveredJwksUri ? toInternalEndpoint(discoveredJwksUri, this.settings) : null),
        expectedIssuer,
        discovered: true,
      }
    } catch (error) {
      const reason =
        error instanceof OidcError ? error.code : error instanceof Error ? error.name : 'unknown'
      this.logger?.warn(
        { reason },
        'OIDC discovery unavailable; falling back to Forgejo OAuth endpoints and client-secret id_token verification',
      )
      return fallback
    }
  }

  async createLoginRequest(returnTo: string): Promise<{ url: string; flow: OidcFlowPayload }> {
    const metadata = await this.getMetadata()
    const flow = generateOidcFlow(safeReturnTo(returnTo), this.now())
    const url = buildAuthorizationUrl({
      authorizationEndpoint: metadata.authorizationEndpoint,
      clientId: this.settings.clientId,
      redirectUri: this.settings.redirectUri,
      flow,
    })
    return { url, flow }
  }

  async completeLogin(input: { code: string; flow: OidcFlowPayload }): Promise<VerifiedIdTokenClaims> {
    const metadata = await this.getMetadata()
    const { idToken } = await exchangeCodeForIdToken({
      tokenEndpoint: metadata.tokenEndpoint,
      clientId: this.settings.clientId,
      clientSecret: this.settings.clientSecret,
      redirectUri: this.settings.redirectUri,
      code: input.code,
      codeVerifier: input.flow.codeVerifier,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.tokenTimeoutMs,
    })

    const jwks = this.getJwks(metadata.jwksUri)
    // The id_token is verified here and then dropped; it is never stored in the
    // session or forwarded to the browser or to Forgejo.
    return verifyIdToken(idToken, {
      nonce: input.flow.nonce,
      expectedIssuer: metadata.expectedIssuer,
      clientId: this.settings.clientId,
      clientSecret: this.settings.clientSecret,
      jwks,
    })
  }

  private getJwks(uri: string | null): JWTVerifyGetKey | null {
    if (!uri) return null
    if (this.jwksCache && this.jwksCache.uri === uri) return this.jwksCache.key
    const key = createRemoteJWKSet(new URL(uri))
    this.jwksCache = { uri, key }
    return key
  }
}

function readUrlField(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 2048) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : null
  } catch {
    return null
  }
}
