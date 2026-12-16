import { createHash } from 'node:crypto'
import { APP_VERSION } from '../version.js'

/**
 * Live verification of Forgejo personal access tokens presented by coding
 * agents on the Bearer-only `/api/agent/*` routes.
 *
 * The BFF never stores or logs the token. Each cache miss verifies it against
 * `GET {baseUrl}/api/v1/user` with `Authorization: token <pat>` (the upstream
 * check itself, never forwarded to other Forgejo calls). Only a positive
 * `{ login }` result is cached, keyed by the SHA-256 hash of the token so the
 * raw secret is not kept in memory. Mutations pass `{ fresh: true }` to bypass
 * the cache so a revoked PAT cannot create or modify tasks during the TTL.
 * Malformed tokens never reach the network and every failure mode returns
 * `null` (fail closed).
 */

/** Forgejo login shape accepted from the verified `/user` response. */
const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/**
 * Forgejo PATs are opaque printable tokens. Bound them and reject whitespace
 * and control characters first so a malformed `Authorization` header value can
 * never be interpolated into the upstream request.
 */
const TOKEN_PATTERN = /^[\x21-\x7e]{16,256}$/

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_CACHE_MAX_ENTRIES = 1_000

export interface AgentTokenVerifierOptions {
  /** Forgejo API origin reachable by the BFF (internal URL). */
  baseUrl: string
  fetchImpl: typeof fetch
  timeoutMs?: number
  now?: () => number
  cacheTtlMs?: number
  cacheMaxEntries?: number
}

export interface VerifiedAgentToken {
  login: string
}

interface CacheEntry {
  login: string
  expiresAt: number
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export class AgentTokenVerifier {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly cacheTtlMs: number
  private readonly cacheMaxEntries: number
  /** sha256(token) -> positive verification; raw tokens are never keys/values. */
  private readonly cache = new Map<string, CacheEntry>()

  constructor(options: AgentTokenVerifierOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.now = options.now ?? Date.now
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES

    if (typeof this.fetchImpl !== 'function') {
      throw new Error('AgentTokenVerifier requires a fetch implementation')
    }
  }

  async verify(
    token: string,
    options: { fresh?: boolean } = {},
  ): Promise<VerifiedAgentToken | null> {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null

    const cacheKey = hashToken(token)
    if (options.fresh !== true) {
      const cached = this.readCache(cacheKey)
      if (cached !== null) return { login: cached }
    }

    const login = await this.verifyUpstream(token)
    if (login === null) return null
    this.writeCache(cacheKey, login)
    return { login }
  }

  private async verifyUpstream(token: string): Promise<string | null> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/v1/user`, {
        method: 'GET',
        headers: {
          // The only place a Forgejo PAT is sent; identity-scoped API calls
          // use X-WEBAUTH-USER from the resulting login instead.
          Authorization: `token ${token}`,
          Accept: 'application/json',
          'User-Agent': `OpenGit-BFF/${APP_VERSION}`,
        },
        // No cookies/credentials. Refuse redirects so the token cannot follow
        // an unexpected upstream Location.
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch {
      // Network error/timeout: fail closed, never include the token in an error.
      return null
    }

    if (response.status !== 200) {
      try {
        await response.body?.cancel()
      } catch {
        // Ignore body cleanup failures; the result is still a rejection.
      }
      return null
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      return null
    }
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
    const login = (payload as { login?: unknown }).login
    if (typeof login !== 'string' || !LOGIN_PATTERN.test(login)) return null
    return login
  }

  private readCache(key: string): string | null {
    const entry = this.cache.get(key)
    if (!entry) return null
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key)
      return null
    }
    return entry.login
  }

  private writeCache(key: string, login: string): void {
    if (this.cacheMaxEntries <= 0) return
    this.cache.delete(key)
    this.cache.set(key, { login, expiresAt: this.now() + this.cacheTtlMs })
    while (this.cache.size > this.cacheMaxEntries) {
      const oldest = this.cache.keys().next()
      if (oldest.done === true) break
      this.cache.delete(oldest.value)
    }
  }
}
