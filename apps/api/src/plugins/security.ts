import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import type { SessionManager } from '../auth/sessions.js'
import { ApiError } from '../errors.js'
import { getSession } from './session.js'

/**
 * Browser-facing hardening (spec 5.5, 6.5):
 *  - security headers on every response;
 *  - strict same-origin check for state-changing requests;
 *  - CSRF token check for every mutating request that has a session;
 *  - `Cache-Control: no-store` for API/auth responses.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const CSRF_HEADER = 'x-csrf-token'

/**
 * Agent task routes authenticate with a Forgejo PAT in `Authorization: Bearer`
 * and deliberately ignore session cookies (see routes/agents.ts). Coding
 * agents have no browser session or CSRF token, so these — and only these —
 * paths are exempt from the session + CSRF preHandler; each route enforces the
 * Bearer token itself. `/api/agents/*` browser routes remain protected. The
 * Origin and Sec-Fetch-Site checks above still run for agent mutations.
 */
function isAgentTaskPath(pathname: string): boolean {
  // Match only one opaque id segment under the agent route so adjacent,
  // encoded or dot-segment paths can never inherit the exemption. The route
  // validates the exact `agt_` id shape and returns 400 for malformed ids.
  return (
    pathname === '/api/agent/tasks' ||
    /^\/api\/agent\/tasks\/[A-Za-z0-9_-]+$/.test(pathname)
  )
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ')

export function registerSecurityHooks(
  app: FastifyInstance,
  config: Config,
  sessions: SessionManager,
): void {
  app.addHook('onRequest', async (request: FastifyRequest) => {
    if (SAFE_METHODS.has(request.method)) return

    const origin = request.headers.origin
    if (typeof origin === 'string' && origin.length > 0 && !config.allowedOrigins.includes(origin)) {
      throw new ApiError(
        403,
        'origin_not_allowed',
        'This request did not come from the OpenGit app origin.',
      )
    }

    // Sec-Fetch-Site is set by modern browsers and cannot be spoofed by page JS.
    const fetchSite = request.headers['sec-fetch-site']
    if (fetchSite === 'cross-site') {
      throw new ApiError(403, 'origin_not_allowed', 'Cross-site requests are not allowed.')
    }
  })

  app.addHook('preHandler', async (request: FastifyRequest) => {
    if (SAFE_METHODS.has(request.method)) return
    const pathname = (request.raw.url ?? request.url).split('?')[0] ?? ''
    if (isAgentTaskPath(pathname)) return

    const session = getSession(request)
    if (!session) {
      throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
    }
    const token = request.headers[CSRF_HEADER]
    if (!sessions.verifyCsrf(session, token)) {
      throw new ApiError(
        403,
        'csrf_invalid',
        'The CSRF token is missing or invalid. Reload the page and try again.',
      )
    }
  })

  app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload) => {
    applySecurityHeaders(config, request, reply)
    return payload
  })
}

function applySecurityHeaders(config: Config, request: FastifyRequest, reply: FastifyReply): void {
  reply.header('x-content-type-options', 'nosniff')
  reply.header('x-frame-options', 'DENY')
  reply.header('referrer-policy', 'strict-origin-when-cross-origin')
  reply.header(
    'permissions-policy',
    'accelerometer=(), camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  )
  reply.header('cross-origin-opener-policy', 'same-origin')
  // Routes may set a stricter, response-specific CSP (e.g. the sandbox policy
  // on untrusted raw downloads); never widen it here.
  if (reply.getHeader('content-security-policy') === undefined) {
    reply.header('content-security-policy', CONTENT_SECURITY_POLICY)
  }
  if (config.cookieSecure) {
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains')
  }

  const pathname = (request.raw.url ?? request.url).split('?')[0] ?? '/'
  if (pathname.startsWith('/api') || pathname.startsWith('/auth')) {
    // Routes may opt into a private cache policy (e.g. raw downloads); the
    // default for authenticated API traffic is no-store.
    if (reply.getHeader('cache-control') === undefined) {
      reply.header('cache-control', 'no-store')
    }
  }
}
