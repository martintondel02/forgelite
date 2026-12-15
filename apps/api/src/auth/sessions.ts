import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ForgeLiteUser } from '@forgelite/shared'

/**
 * Server-side session storage.
 *
 * The browser only ever holds an opaque, high-entropy session id in an
 * HttpOnly cookie. The store is keyed by a SHA-256 hash of that id, so a
 * database dump does not yield immediately usable session cookies (spec 5.7).
 */

export interface SessionIdentity {
  /** Forgejo login; the only identity used for reverse-proxy API calls. */
  login: string
  forgejoUserId: number
  name: string
  email: string | null
  avatarUrl: string
  isAdmin: boolean
}

export interface SessionRecord extends SessionIdentity {
  /** SHA-256 (base64url) of the CSRF token; the token itself is derived from the session id. */
  csrfTokenHash: string
  createdAt: number
  lastSeenAt: number
  /** Absolute expiry. Idle expiry is enforced by SessionManager on load. */
  expiresAt: number
}

export interface SessionStore {
  create(sessionId: string, record: SessionRecord): Promise<void>
  find(sessionId: string): Promise<SessionRecord | null>
  touch(sessionId: string, lastSeenAt: number): Promise<void>
  destroy(sessionId: string): Promise<void>
  /**
   * Readiness probe for the backing store, surfaced by `GET /api/ready`. The
   * in-memory development store is always 'ok'; a PostgreSQL implementation
   * must issue a short-timeout ping and report 'unavailable' on failure.
   */
  checkHealth(): Promise<'ok' | 'unavailable'>
}

export interface CookieOptions {
  httpOnly: true
  secure: boolean
  sameSite: 'lax'
  path: '/'
  /** Seconds. */
  maxAge: number
}

export const SESSION_COOKIE_BASE = 'forgelite_session'
export const OIDC_FLOW_COOKIE_BASE = 'forgelite_oidc'

/** __Host- prefixed cookies require Secure + Path=/ and are never sent to subdomains. */
export function sessionCookieName(secure: boolean): string {
  return secure ? `__Host-${SESSION_COOKIE_BASE}` : SESSION_COOKIE_BASE
}

export function oidcFlowCookieName(secure: boolean): string {
  return secure ? `__Host-${OIDC_FLOW_COOKIE_BASE}` : OIDC_FLOW_COOKIE_BASE
}

export function generateSessionId(): string {
  return randomBytes(32).toString('base64url')
}

export function hashSessionId(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('base64url')
}

export function hashCsrfToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url')
}

/**
 * The CSRF token is deterministic per session so `/api/session` can return it
 * without storing plaintext. It is domain-separated from cookie signing.
 */
export function deriveCsrfToken(sessionSecret: string, sessionId: string): string {
  return createHmac('sha256', sessionSecret).update(`forgelite:csrf:${sessionId}`).digest('base64url')
}

export function timingSafeEqualString(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8')
  const rightBuffer = Buffer.from(right, 'utf8')
  if (leftBuffer.length !== rightBuffer.length) return false
  return timingSafeEqual(leftBuffer, rightBuffer)
}

export class InMemorySessionStore implements SessionStore {
  // TODO(production): replace with a PostgreSQL-backed SessionStore that
  // stores only id hashes in `web_session` (spec 5.7) and runs the cleanup
  // query below on a schedule. This in-memory store is for development and
  // single-instance operation only: sessions are lost on restart and are not
  // shared between BFF replicas.
  //   delete from web_session where expires_at < now();
  private readonly records = new Map<string, SessionRecord>()
  private readonly sweeper: NodeJS.Timeout | null
  private readonly now: () => number

  constructor(
    options: { sweepIntervalMs?: number; now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now
    const interval = options.sweepIntervalMs ?? 60_000
    if (interval > 0) {
      this.sweeper = setInterval(() => this.sweep(this.now()), interval)
      this.sweeper.unref()
    } else {
      this.sweeper = null
    }
  }

  async create(sessionId: string, record: SessionRecord): Promise<void> {
    this.records.set(hashSessionId(sessionId), { ...record })
  }

  async find(sessionId: string): Promise<SessionRecord | null> {
    const key = hashSessionId(sessionId)
    const record = this.records.get(key)
    if (!record) return null
    if (record.expiresAt <= this.now()) {
      this.records.delete(key)
      return null
    }
    return { ...record }
  }

  async touch(sessionId: string, lastSeenAt: number): Promise<void> {
    const record = this.records.get(hashSessionId(sessionId))
    if (record) record.lastSeenAt = lastSeenAt
  }

  async destroy(sessionId: string): Promise<void> {
    this.records.delete(hashSessionId(sessionId))
  }

  /** In-memory records cannot become unreachable, so readiness is always 'ok'. */
  async checkHealth(): Promise<'ok' | 'unavailable'> {
    return 'ok'
  }

  size(): number {
    return this.records.size
  }

  dispose(): void {
    if (this.sweeper) clearInterval(this.sweeper)
  }

  private sweep(now: number): void {
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key)
    }
  }
}

export interface AuthenticatedSession {
  rawId: string
  record: SessionRecord
  csrfToken: string
}

export interface SessionManagerOptions {
  store: SessionStore
  sessionSecret: string
  idleTtlMs: number
  absoluteTtlMs: number
  cookieSecure: boolean
  now?: () => number
}

export class SessionManager {
  readonly cookieName: string
  private readonly store: SessionStore
  private readonly sessionSecret: string
  private readonly idleTtlMs: number
  private readonly absoluteTtlMs: number
  private readonly cookieSecure: boolean
  private readonly now: () => number

  constructor(options: SessionManagerOptions) {
    this.store = options.store
    this.sessionSecret = options.sessionSecret
    this.idleTtlMs = options.idleTtlMs
    this.absoluteTtlMs = options.absoluteTtlMs
    this.cookieSecure = options.cookieSecure
    this.now = options.now ?? Date.now
    this.cookieName = sessionCookieName(options.cookieSecure)
  }

  async create(identity: SessionIdentity): Promise<{
    sessionId: string
    csrfToken: string
    record: SessionRecord
    cookie: CookieOptions
  }> {
    const sessionId = generateSessionId()
    const csrfToken = deriveCsrfToken(this.sessionSecret, sessionId)
    const now = this.now()
    const record: SessionRecord = {
      ...identity,
      csrfTokenHash: hashCsrfToken(csrfToken),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + this.absoluteTtlMs,
    }
    await this.store.create(sessionId, record)
    return {
      sessionId,
      csrfToken,
      record,
      cookie: this.cookieOptions(),
    }
  }

  async load(sessionId: string): Promise<AuthenticatedSession | null> {
    if (typeof sessionId !== 'string' || sessionId.length < 20 || sessionId.length > 200) {
      return null
    }
    const record = await this.store.find(sessionId)
    if (!record) return null
    const now = this.now()
    if (record.expiresAt <= now || now - record.lastSeenAt > this.idleTtlMs) {
      await this.store.destroy(sessionId)
      return null
    }
    await this.store.touch(sessionId, now)
    return {
      rawId: sessionId,
      record,
      csrfToken: deriveCsrfToken(this.sessionSecret, sessionId),
    }
  }

  async destroy(sessionId: string): Promise<void> {
    await this.store.destroy(sessionId)
  }

  verifyCsrf(session: AuthenticatedSession, token: unknown): boolean {
    if (typeof token !== 'string' || token.length === 0 || token.length > 512) return false
    return timingSafeEqualString(hashCsrfToken(token), session.record.csrfTokenHash)
  }

  cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(this.absoluteTtlMs / 1000),
    }
  }

  clearCookieOptions(): CookieOptions {
    return { ...this.cookieOptions(), maxAge: 0 }
  }
}

/** Map a stored session identity to the public ForgeLite user contract. */
export function sessionUser(identity: SessionIdentity): ForgeLiteUser {
  return {
    login: identity.login,
    name: identity.name,
    email: identity.email,
    avatarUrl: identity.avatarUrl,
    isAdmin: identity.isAdmin,
  }
}
