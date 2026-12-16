import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import { ApiError } from '../errors.js'
import { isAgentBearerPath } from '../lib/agent-paths.js'
import { getSession } from './session.js'

/**
 * In-memory fixed-window rate limiter for sensitive auth routes.
 *
 * This is intentionally a placeholder for the production edge/BFF limiter
 * (spec 5.8: rate-limit sensitive routes at Caddy and in the BFF). A real
 * deployment should back this with Redis/Valkey so multiple BFF replicas share
 * counters; per-process limiting would let a client multiply its quota by the
 * replica count.
 */
export interface RateLimitOptions {
  /** Human-readable name, used in headers for operability. */
  name: string
  windowMs: number
  max: number
  now?: () => number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetAt: number
}

const MAX_BUCKETS = 20_000

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>()
  private readonly options: RateLimitOptions
  private readonly now: () => number

  constructor(options: RateLimitOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  get max(): number {
    return this.options.max
  }

  check(key: string): RateLimitResult {
    const now = this.now()
    let bucket = this.buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + this.options.windowMs }
      this.buckets.set(key, bucket)
    }
    bucket.count += 1
    const remaining = Math.max(0, this.options.max - bucket.count)
    const allowed = bucket.count <= this.options.max
    if (this.buckets.size > MAX_BUCKETS) this.sweep(now)
    return { allowed, remaining, resetAt: bucket.resetAt }
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
  }
}

/** Fastify preHandler that rejects over-quota clients with `429 rate_limited`. */
export function rateLimitPreHandler(
  limiter: FixedWindowRateLimiter,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request, reply) => {
    const key = request.ip
    const result = limiter.check(key)
    reply.header('x-ratelimit-limit', String(limiter.max))
    reply.header('x-ratelimit-remaining', String(result.remaining))
    reply.header('x-ratelimit-reset', String(Math.ceil(result.resetAt / 1000)))
    if (!result.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000))
      reply.header('retry-after', String(retryAfterSeconds))
      throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.')
    }
  }
}

/**
 * Global read limiter for `/api/*` (spec 5.8/6.5): a conservative per-identity
 * cap on top of the per-route `/auth/*` limits. Authenticated requests are
 * keyed by the server-side session login (never by a client claim), anonymous
 * requests fall back to the transport-derived `request.ip` — which is only
 * meaningful when `TRUST_PROXY` pins the reverse proxy address. Health probes
 * are exempt so Docker/Caddy healthchecks are never throttled.
 *
 * TODO(production): move the counters to Redis/Valkey so multiple BFF replicas
 * share them (per-process limiting multiplies the effective quota).
 */
const API_RATE_LIMIT_SKIP_PATHS = new Set(['/api/health', '/api/ready'])
const AGENT_COMMAND_PATH = '/api/agent/commands'

export function registerApiRateLimit(app: FastifyInstance, config: Config): void {
  const limiter = new FixedWindowRateLimiter({
    name: 'api-read',
    windowMs: 60_000,
    max: config.rateLimitApiMaxPerMinute,
  })
  const mutationLimiter = new FixedWindowRateLimiter({
    name: 'api-mutation',
    windowMs: 60_000,
    max: config.rateLimitMutationMaxPerMinute,
  })
  // CLI usage reports can be much chattier than other mutations; give the
  // command endpoint its own IP-keyed bucket instead of sharing the normal
  // mutation limiter. All other agent mutations keep the mutation limiter.
  const agentCommandLimiter = new FixedWindowRateLimiter({
    name: 'agent-command',
    windowMs: 60_000,
    max: config.rateLimitAgentCommandMaxPerMinute,
  })

  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const pathname = (request.raw.url ?? request.url).split('?')[0] ?? ''
    const isRead = request.method === 'GET' || request.method === 'HEAD'
    const isMutation = !isRead
    const isApi = pathname.startsWith('/api/')
    const isLogout = pathname === '/auth/logout' || pathname === '/api/auth/logout'
    if (!isApi && !isLogout) return
    const isAgentCommandPost =
      request.method === 'POST' && pathname === AGENT_COMMAND_PATH
    const activeLimiter = isAgentCommandPost
      ? agentCommandLimiter
      : isMutation
        ? mutationLimiter
        : limiter
    if (isRead && !isApi) return
    if (API_RATE_LIMIT_SKIP_PATHS.has(pathname)) return

    // Agent routes authenticate per request with a Bearer token and ignore
    // session cookies; always key them by transport IP, never by a cookie
    // login. Other agent mutations share the default mutation cap; only
    // POST /api/agent/commands uses its separate command limiter.
    const session = isAgentBearerPath(pathname) ? null : getSession(request)
    const key = session ? `login:${session.record.login}` : `ip:${request.ip}`
    const result = activeLimiter.check(key)
    reply.header('x-ratelimit-limit', String(activeLimiter.max))
    reply.header('x-ratelimit-remaining', String(result.remaining))
    reply.header('x-ratelimit-reset', String(Math.ceil(result.resetAt / 1000)))
    if (!result.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000))
      reply.header('retry-after', String(retryAfterSeconds))
      throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.')
    }
  })
}
