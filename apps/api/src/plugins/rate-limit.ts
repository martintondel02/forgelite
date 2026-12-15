import type { FastifyReply, FastifyRequest } from 'fastify'
import { ApiError } from '../errors.js'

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
