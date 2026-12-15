import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { SessionManager, AuthenticatedSession } from '../auth/sessions.js'
import { ApiError } from '../errors.js'

/** Request shape after the session plugin has run. */
interface SessionfulRequest extends FastifyRequest {
  session: AuthenticatedSession | null
}

export function getSession(request: FastifyRequest): AuthenticatedSession | null {
  return (request as SessionfulRequest).session ?? null
}

/**
 * Loads the server-side session from the opaque HttpOnly cookie on every
 * request. Routes declare their own auth requirement via `requireSession`.
 */
export function registerSessionPlugin(app: FastifyInstance, sessions: SessionManager): void {
  app.decorateRequest('session', null)

  app.addHook('onRequest', async (request: FastifyRequest) => {
    const raw = request.cookies[sessions.cookieName]
    if (typeof raw !== 'string' || raw.length === 0) return
    const loaded = await sessions.load(raw)
    if (loaded) (request as SessionfulRequest).session = loaded
  })
}

/** Throws the contract-shaped 401 unless the request has a valid session. */
export function requireSession(request: FastifyRequest): AuthenticatedSession {
  const session = getSession(request)
  if (!session) {
    throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
  }
  return session
}

/** Attach the session cookie to a reply (called from the auth callback). */
export function setSessionCookie(
  reply: FastifyReply,
  sessions: SessionManager,
  sessionId: string,
): void {
  reply.setCookie(sessions.cookieName, sessionId, sessions.cookieOptions())
}

export function clearSessionCookie(reply: FastifyReply, sessions: SessionManager): void {
  reply.clearCookie(sessions.cookieName, sessions.clearCookieOptions())
}
