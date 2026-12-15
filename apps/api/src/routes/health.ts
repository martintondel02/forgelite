import type { FastifyInstance } from 'fastify'
import type { HealthResponse } from '@forgelite/shared'
import type { Services } from '../context.js'
import type { ReadyResponse, UpstreamStatusResponse } from '../types.js'
import { API_SERVICE_NAME, APP_VERSION } from '../version.js'

/**
 * Health endpoints.
 *
 * - `GET /api/health` — liveness. Always 200 while the process is serving;
 *   includes the current upstream state so dashboards can show a banner.
 * - `GET /api/ready` — readiness for the load balancer: BFF + BFF persistence
 *   only. A Forgejo outage must NOT take the BFF out of rotation (spec 7.4:
 *   the SPA keeps serving cached/read-only data and shows the upstream banner).
 * - `GET /api/health/upstream` — explicit Forgejo reachability, 200 with
 *   `{ upstream, forgejoVersion, checkedAt }`; never used for load-balancer
 *   decisions.
 */
export function registerHealthRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/health', async () => {
    const upstream = await services.upstreamStatus()
    const body: HealthResponse = {
      ok: true,
      service: API_SERVICE_NAME,
      version: APP_VERSION,
      upstream,
    }
    return body
  })

  app.get('/api/ready', async (_request, reply) => {
    // Readiness is intentionally independent of Forgejo: only the BFF process
    // and its own persistence determine it.
    const checks: ReadyResponse['checks'] = {
      bff: 'ok',
      sessionStore: services.sessionStoreStatus(),
    }
    const ready = checks.sessionStore === 'ok'
    const body: ReadyResponse = { ready, checks }
    reply.code(ready ? 200 : 503)
    return body
  })

  app.get('/api/health/upstream', async () => {
    const state = await services.probeVersion()
    const body: UpstreamStatusResponse = {
      upstream: state.status,
      forgejoVersion: state.version,
      checkedAt: new Date(state.checkedAt).toISOString(),
    }
    return body
  })
}
