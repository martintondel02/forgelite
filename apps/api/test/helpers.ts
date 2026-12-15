import { SignJWT } from 'jose'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import type { AppDependencies } from '../src/context.js'
import {
  InMemorySessionStore,
  SessionManager,
  type SessionIdentity,
  type SessionStore,
} from '../src/auth/sessions.js'

export const TEST_SESSION_SECRET = 'test-session-secret-0123456789abcdefghijklmnopqrstuvwxyz'
export const TEST_CLIENT_SECRET = 'test-client-secret-0123456789'
export const TEST_ISSUER = 'https://git.example.test'
export const TEST_CLIENT_ID = 'opengit-app'
export const TEST_REDIRECT_URI = 'https://app.example.test/auth/callback'

export function testEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PORT: '8787',
    HOST: '127.0.0.1',
    LOG_LEVEL: 'silent',
    FORGEJO_PUBLIC_URL: TEST_ISSUER,
    FORGEJO_INTERNAL_URL: 'http://forgejo.internal:3000',
    FORGEJO_TIMEOUT_MS: '2000',
    OIDC_CLIENT_ID: TEST_CLIENT_ID,
    OIDC_CLIENT_SECRET: TEST_CLIENT_SECRET,
    OIDC_REDIRECT_URI: TEST_REDIRECT_URI,
    SESSION_SECRET: TEST_SESSION_SECRET,
    COOKIE_SECURE: 'false',
    PUBLIC_GIT_URL: 'https://git.example.test',
    PUBLIC_SSH_PORT: '2222',
    WEBHOOK_DNS_CHECK: 'false',
    WEBHOOK_ALLOW_INSECURE_HTTP: 'true',
    ...overrides,
  }
}

export function testConfig(overrides: Record<string, string | undefined> = {}): Config {
  return loadConfig(testEnv(overrides))
}

export interface FakeCall {
  url: URL
  method: string
  headers: Record<string, string>
  body: string | null
}

export interface FakeRoute {
  method: string
  /** Exact pathname or a predicate over the URL. */
  path: string | ((url: URL) => boolean)
  /** Receives the recorded call so handlers can assert on headers/body. */
  respond: (url: URL, call: FakeCall) => Response | Promise<Response>
}

export interface FakeForgejo {
  fetchImpl: typeof fetch
  calls: FakeCall[]
}

/**
 * Tiny routing fetch stub. Records every outbound call so tests can assert on
 * URLs and headers (especially the absence of browser credentials/tokens).
 */
export function createFakeForgejo(routes: FakeRoute[]): FakeForgejo {
  const calls: FakeCall[] = []

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(rawUrl)
    const method = (init?.method ?? 'GET').toUpperCase()

    const headers: Record<string, string> = {}
    const initHeaders = init?.headers
    if (initHeaders instanceof Headers) {
      initHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    } else if (Array.isArray(initHeaders)) {
      for (const [key, value] of initHeaders) headers[key.toLowerCase()] = String(value)
    } else if (initHeaders && typeof initHeaders === 'object') {
      for (const [key, value] of Object.entries(initHeaders)) {
        headers[key.toLowerCase()] = String(value)
      }
    }

    const body =
      typeof init?.body === 'string'
        ? init.body
        : init?.body instanceof URLSearchParams
          ? init.body.toString()
          : null
    const call: FakeCall = { url, method, headers, body }
    calls.push(call)

    const route = routes.find((candidate) => {
      if (candidate.method !== method) return false
      if (typeof candidate.path === 'string') return candidate.path === url.pathname
      return candidate.path(url)
    })
    if (!route) {
      throw new Error(`Unexpected upstream call: ${method} ${url.toString()}`)
    }
    return route.respond(url, call)
  }) as typeof fetch

  return { fetchImpl, calls }
}

export function jsonResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...options.headers,
    },
  })
}

export async function signIdToken(options: {
  issuer?: string
  audience?: string
  nonce: string
  username?: string | null
  subject?: string
  expiresInSeconds?: number
  secret?: string
}): Promise<string> {
  const payload: Record<string, unknown> = {
    nonce: options.nonce,
    email: 'alice@example.test',
    name: 'Alice Example',
  }
  if (options.username !== null) {
    payload.preferred_username = options.username ?? 'alice'
  }

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(options.issuer ?? TEST_ISSUER)
    .setAudience(options.audience ?? TEST_CLIENT_ID)
    .setSubject(options.subject ?? '42')
    .setIssuedAt()
    .setExpirationTime(`${options.expiresInSeconds ?? 300}s`)
    .sign(new TextEncoder().encode(options.secret ?? TEST_CLIENT_SECRET))
}

export async function createTestSession(
  config: Config,
  store: SessionStore,
  identity: Partial<SessionIdentity> = {},
): Promise<{ cookieName: string; cookieValue: string; csrfToken: string; login: string }> {
  const manager = new SessionManager({
    store,
    sessionSecret: config.sessionSecret,
    idleTtlMs: config.sessionIdleTtlMs,
    absoluteTtlMs: config.sessionAbsoluteTtlMs,
    cookieSecure: config.cookieSecure,
  })
  const login = identity.login ?? 'alice'
  const created = await manager.create({
    login,
    forgejoUserId: 42,
    name: 'Alice Example',
    email: 'alice@example.test',
    avatarUrl: 'https://git.example.test/avatars/alice',
    isAdmin: false,
    ...identity,
  })
  return {
    cookieName: manager.cookieName,
    cookieValue: created.sessionId,
    csrfToken: created.csrfToken,
    login,
  }
}

export function sessionCookieHeader(session: { cookieName: string; cookieValue: string }): string {
  return `${session.cookieName}=${session.cookieValue}`
}

/** Normalize Fastify `set-cookie` headers to a string array. */
export function cookiesFromHeaders(headers: Record<string, unknown>): string[] {
  const raw = headers['set-cookie']
  if (Array.isArray(raw)) return raw.map((value) => String(value))
  if (typeof raw === 'string') return [raw]
  return []
}

/** `name=value` pair from a Set-Cookie header, suitable for a Cookie header. */
export function cookiePairFromSetCookie(setCookie: string): string {
  return setCookie.split(';')[0] ?? ''
}

/** Extract a cookie value by name from a Set-Cookie header list. */
export function readSetCookie(setCookies: string[], name: string): string | null {
  for (const setCookie of setCookies) {
    const pair = cookiePairFromSetCookie(setCookie)
    if (pair.startsWith(`${name}=`)) return pair
  }
  return null
}

/**
 * Build the BFF against a fake Forgejo upstream, with an isolated in-memory
 * session store. Shared by the route test suites.
 */
export async function buildTestApp(
  routes: FakeRoute[],
  overrides: Record<string, string | undefined> = {},
  extraDeps: Partial<AppDependencies> = {},
): Promise<{
  app: Awaited<ReturnType<typeof buildApp>>
  config: Config
  store: InMemorySessionStore
  fake: FakeForgejo
}> {
  const store = new InMemorySessionStore({ sweepIntervalMs: 0 })
  const config = testConfig(overrides)
  const fake = createFakeForgejo(routes)
  const app = await buildApp({
    config,
    deps: {
      sessionStore: store,
      forgejoFetch: fake.fetchImpl,
      oidcFetch: fake.fetchImpl,
      ...extraDeps,
    },
    logger: false,
  })
  return { app, config, store, fake }
}
