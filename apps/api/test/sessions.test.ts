import { describe, expect, it } from 'vitest'
import {
  deriveCsrfToken,
  generateSessionId,
  hashCsrfToken,
  hashSessionId,
  InMemorySessionStore,
  SessionManager,
  sessionCookieName,
  oidcFlowCookieName,
  sessionUser,
  timingSafeEqualString,
} from '../src/auth/sessions.js'
import { createTestSession, testConfig } from './helpers.js'

function makeManager(overrides: { now?: () => number; idleTtlMs?: number; absoluteTtlMs?: number } = {}) {
  const store = new InMemorySessionStore({
    sweepIntervalMs: 0,
    ...(overrides.now ? { now: overrides.now } : {}),
  })
  const manager = new SessionManager({
    store,
    sessionSecret: 'unit-test-secret-unit-test-secret-unit-test-secret',
    idleTtlMs: overrides.idleTtlMs ?? 60_000,
    absoluteTtlMs: overrides.absoluteTtlMs ?? 3_600_000,
    cookieSecure: true,
    ...(overrides.now ? { now: overrides.now } : {}),
  })
  return { store, manager }
}

const identity = {
  login: 'alice',
  forgejoUserId: 42,
  name: 'Alice Example',
  email: 'alice@example.test',
  avatarUrl: 'https://git.example.test/avatars/alice',
  isAdmin: false,
}

describe('session ids and cookies', () => {
  it('generates high-entropy, unique opaque ids', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateSessionId()))
    expect(ids.size).toBe(100)
    for (const id of ids) {
      expect(id.length).toBeGreaterThanOrEqual(43)
      expect(id).toMatch(/^[A-Za-z0-9_-]+$/)
    }
  })

  it('never uses the raw session id as the store key', () => {
    const id = generateSessionId()
    const hashed = hashSessionId(id)
    expect(hashed).not.toBe(id)
    expect(hashSessionId(id)).toBe(hashed)
  })

  it('uses __Host- cookie names only with Secure cookies', () => {
    expect(sessionCookieName(true)).toBe('__Host-forgelite_session')
    expect(sessionCookieName(false)).toBe('forgelite_session')
    expect(oidcFlowCookieName(true)).toBe('__Host-forgelite_oidc')
    expect(oidcFlowCookieName(false)).toBe('forgelite_oidc')
  })

  it('sets hardened cookie attributes', () => {
    const { manager } = makeManager()
    const options = manager.cookieOptions()
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
    expect(options.maxAge).toBe(3600)
    expect(manager.clearCookieOptions().maxAge).toBe(0)
  })
})

describe('SessionManager', () => {
  it('creates, loads and validates a session', async () => {
    const { manager } = makeManager()
    const created = await manager.create(identity)
    expect(created.cookie.maxAge).toBe(3600)

    const loaded = await manager.load(created.sessionId)
    expect(loaded).not.toBeNull()
    expect(loaded?.record.login).toBe('alice')
    expect(loaded?.record.forgejoUserId).toBe(42)
    expect(loaded?.csrfToken).toBe(created.csrfToken)
    expect(manager.verifyCsrf(loaded!, created.csrfToken)).toBe(true)
    expect(manager.verifyCsrf(loaded!, 'wrong-token')).toBe(false)
    expect(manager.verifyCsrf(loaded!, undefined)).toBe(false)
    expect(manager.verifyCsrf(loaded!, '')).toBe(false)
  })

  it('stores only hashes: a raw id is not a key and no plaintext token is stored', async () => {
    const { store, manager } = makeManager()
    const created = await manager.create(identity)
    expect(await store.find(created.sessionId)).not.toBeNull()
    // Looking up by the hash of the id must fail — the store hashes internally.
    expect(await store.find(hashSessionId(created.sessionId))).toBeNull()
    const record = await store.find(created.sessionId)
    expect(record?.csrfTokenHash).toBe(hashCsrfToken(created.csrfToken))
    expect(record?.csrfTokenHash).not.toBe(created.csrfToken)
  })

  it('rejects expired sessions and destroys them', async () => {
    let now = 1_000_000
    const { manager, store } = makeManager({ now: () => now, idleTtlMs: 1_000, absoluteTtlMs: 60_000 })
    const created = await manager.create(identity)

    now += 1_500 // idle timeout
    expect(await manager.load(created.sessionId)).toBeNull()
    expect(store.size()).toBe(0)
  })

  it('enforces the absolute lifetime even when the session is active', async () => {
    let now = 1_000_000
    const { manager } = makeManager({ now: () => now, idleTtlMs: 10_000, absoluteTtlMs: 20_000 })
    const created = await manager.create(identity)
    for (let step = 0; step < 9; step += 1) {
      now += 1_900
      expect(await manager.load(created.sessionId)).not.toBeNull()
    }
    now += 5_000 // past absolute expiry
    expect(await manager.load(created.sessionId)).toBeNull()
  })

  it('touches lastSeenAt on load and refuses malformed ids', async () => {
    let now = 1_000_000
    const { manager, store } = makeManager({ now: () => now })
    const created = await manager.create(identity)
    now += 30_000
    await manager.load(created.sessionId)
    expect((await store.find(created.sessionId))?.lastSeenAt).toBe(now)
    expect(await manager.load('short')).toBeNull()
    expect(await manager.load('x'.repeat(500))).toBeNull()
  })

  it('reports store health for readiness', async () => {
    const store = new InMemorySessionStore({ sweepIntervalMs: 0 })
    await expect(store.checkHealth()).resolves.toBe('ok')
    store.dispose()
  })

  it('destroys sessions on logout', async () => {
    const { manager } = makeManager()
    const created = await manager.create(identity)
    await manager.destroy(created.sessionId)
    expect(await manager.load(created.sessionId)).toBeNull()
  })
})

describe('CSRF derivation and mapping', () => {
  it('derives deterministic, session-bound CSRF tokens', () => {
    const secret = 'unit-test-secret-unit-test-secret'
    const id = generateSessionId()
    const token = deriveCsrfToken(secret, id)
    expect(token).toBe(deriveCsrfToken(secret, id))
    expect(token).not.toBe(deriveCsrfToken(secret, generateSessionId()))
    expect(token).not.toBe(deriveCsrfToken('another-secret-another-secret-123456', id))
    expect(timingSafeEqualString(token, token)).toBe(true)
    expect(timingSafeEqualString(token, `${token}x`)).toBe(false)
  })

  it('maps the session identity to the shared ForgeLite user contract', () => {
    expect(sessionUser(identity)).toEqual({
      login: 'alice',
      name: 'Alice Example',
      email: 'alice@example.test',
      avatarUrl: 'https://git.example.test/avatars/alice',
      isAdmin: false,
    })
  })

  it('creates a usable session for integration tests', async () => {
    const config = testConfig()
    const store = new InMemorySessionStore({ sweepIntervalMs: 0 })
    const session = await createTestSession(config, store)
    expect(store.size()).toBe(1)
    expect(session.cookieName).toBe('forgelite_session')
    expect(session.csrfToken.length).toBeGreaterThan(20)
  })
})
