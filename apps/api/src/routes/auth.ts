import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Services } from '../context.js'
import { ForgejoHttpError } from '../forgejo/client.js'
import type { ForgejoUser } from '../forgejo/types.js'
import { nonEmptyString } from '../forgejo/mappers.js'
import {
  OIDC_FLOW_TTL_MS,
  OidcError,
  parseOidcFlow,
  serializeOidcFlow,
  type OidcErrorCode,
} from '../auth/oidc.js'
import {
  oidcFlowCookieName,
  timingSafeEqualString,
  type SessionIdentity,
} from '../auth/sessions.js'
import { clearSessionCookie, getSession, setSessionCookie } from '../plugins/session.js'
import { FixedWindowRateLimiter, rateLimitPreHandler } from '../plugins/rate-limit.js'
import { safeReturnTo } from '../lib/url.js'
import { readQueryString } from '../lib/validation.js'

/**
 * OIDC login routes. These are the only routes that ever see an id_token, and
 * only in memory during the callback. They never touch `/admin/*`, never use
 * the OAuth access token and never leak provider payloads to logs or redirects.
 */

/** Error codes the SPA renders on its sign-in screen via `?auth_error=`. */
type AuthErrorCode =
  | 'state_mismatch'
  | 'missing_code'
  | 'provider_error'
  | 'missing_id_token'
  | 'invalid_id_token'
  | 'identity_mismatch'
  | 'session_failed'
  | 'unexpected_error'

export function registerAuthRoutes(app: FastifyInstance, services: Services): void {
  const { config } = services
  const flowCookieName = oidcFlowCookieName(config.cookieSecure)

  const loginLimiter = new FixedWindowRateLimiter({
    name: 'auth-login',
    windowMs: 60_000,
    max: 30,
  })
  const callbackLimiter = new FixedWindowRateLimiter({
    name: 'auth-callback',
    windowMs: 60_000,
    max: 60,
  })

  app.get(
    '/auth/login',
    { preHandler: rateLimitPreHandler(loginLimiter) },
    async (request, reply) => {
      const returnTo = safeReturnTo(readQueryString(request.query, 'returnTo'))
      try {
        const { url, flow } = await services.oidc.createLoginRequest(returnTo)
        reply.setCookie(flowCookieName, serializeOidcFlow(flow), {
          signed: true,
          httpOnly: true,
          secure: config.cookieSecure,
          sameSite: 'lax',
          path: '/',
          maxAge: Math.floor(OIDC_FLOW_TTL_MS / 1000),
        })
        reply.header('cache-control', 'no-store')
        return reply.redirect(url)
      } catch (error) {
        request.log.warn(
          { reason: error instanceof Error ? error.name : 'unknown' },
          'could not start OIDC login',
        )
        return redirectWithAuthError(reply, 'unexpected_error')
      }
    },
  )

  app.get(
    '/auth/callback',
    { preHandler: rateLimitPreHandler(callbackLimiter) },
    async (request, reply) => {
      // The flow cookie is single-use regardless of outcome.
      reply.clearCookie(flowCookieName, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'lax',
        path: '/',
      })

      const fail = (code: AuthErrorCode): FastifyReply => {
        // Log the code only: never log tokens, authorization codes or claims.
        request.log.warn({ authError: code }, 'OIDC callback rejected')
        return redirectWithAuthError(reply, code)
      }

      const rawFlowCookie = request.cookies[flowCookieName]
      if (typeof rawFlowCookie !== 'string' || rawFlowCookie.length === 0) {
        return fail('state_mismatch')
      }
      const unsigned = request.unsignCookie(rawFlowCookie)
      if (!unsigned.valid || typeof unsigned.value !== 'string') {
        return fail('state_mismatch')
      }
      const flow = parseOidcFlow(unsigned.value)
      if (!flow) return fail('state_mismatch')

      const now = Date.now()
      if (now - flow.createdAt > OIDC_FLOW_TTL_MS || flow.createdAt > now + 60_000) {
        return fail('state_mismatch')
      }

      const providerError = readQueryString(request.query, 'error')
      if (providerError !== undefined) {
        request.log.info(
          { providerError: providerError.slice(0, 64) },
          'identity provider returned an OAuth error',
        )
        return fail('provider_error')
      }

      const state = readQueryString(request.query, 'state')
      if (state === undefined || !timingSafeEqualString(state, flow.state)) {
        return fail('state_mismatch')
      }

      const code = readQueryString(request.query, 'code')
      if (code === undefined || code.length === 0) {
        return fail('missing_code')
      }

      try {
        const claims = await services.oidc.completeLogin({ code, flow })

        // Resolve identity through Forgejo using the reverse-proxy header, not
        // the OAuth token. This also proves reverse-proxy API auth is working.
        const user = await services.forgejo({ login: claims.username }).get<ForgejoUser>('/user')
        const login = nonEmptyString(user?.login)
        if (login === null || login.toLowerCase() !== claims.username.toLowerCase()) {
          return fail('identity_mismatch')
        }

        const identity: SessionIdentity = {
          login,
          forgejoUserId: typeof user?.id === 'number' ? user.id : 0,
          name: nonEmptyString(user?.full_name) ?? login,
          email: nonEmptyString(user?.email),
          avatarUrl: nonEmptyString(user?.avatar_url) ?? '',
          isAdmin: user?.is_admin === true,
        }

        const created = await services.sessions.create(identity)
        setSessionCookie(reply, services.sessions, created.sessionId)
        reply.header('cache-control', 'no-store')
        return reply.redirect(safeReturnTo(flow.returnTo))
      } catch (error) {
        if (error instanceof OidcError) {
          return fail(mapOidcErrorToAuthError(error.code))
        }
        if (error instanceof ForgejoHttpError) {
          request.log.warn(
            { status: error.status },
            'identity resolution through the Forgejo API failed',
          )
          return fail(error.status === 401 || error.status === 403 ? 'identity_mismatch' : 'unexpected_error')
        }
        request.log.error({ err: error }, 'OIDC callback failed unexpectedly')
        return fail('unexpected_error')
      }
    },
  )

  const logoutHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | void> => {
    const session = getSession(request)
    if (session) {
      await services.sessions.destroy(session.rawId)
      request.log.info({ login: session.record.login }, 'session destroyed')
    }
    clearSessionCookie(reply, services.sessions)
    if (request.method === 'GET') {
      return reply.redirect('/')
    }
    return reply.code(204).send()
  }

  // Canonical logout for the SPA; the /api alias matches the BFF contract table
  // in spec 5.8. GET is supported as a no-JS fallback for the same session.
  app.post('/auth/logout', logoutHandler)
  app.post('/api/auth/logout', logoutHandler)
  app.get('/auth/logout', logoutHandler)
}

function redirectWithAuthError(reply: FastifyReply, code: AuthErrorCode): FastifyReply {
  return reply.redirect(`/?auth_error=${encodeURIComponent(code)}`)
}

function mapOidcErrorToAuthError(code: OidcErrorCode): AuthErrorCode {
  switch (code) {
    case 'state_mismatch':
    case 'missing_code':
    case 'provider_error':
    case 'missing_id_token':
    case 'identity_mismatch':
    case 'session_failed':
    case 'unexpected_error':
      return code
    case 'invalid_id_token':
    case 'missing_username':
      return 'invalid_id_token'
    case 'token_exchange_failed':
    case 'discovery_failed':
      return 'provider_error'
  }
}
