import type { FastifyInstance } from 'fastify'
import type { HealthResponse } from '@forgelite/shared'
import type { Services } from '../context.js'
import { getSession } from '../plugins/session.js'
import type { ReadyResponse, UpstreamStatusResponse } from '../types.js'
import { API_SERVICE_NAME, APP_VERSION } from '../version.js'

/**
 * Health endpoints.
 *
 * - `GET /api/health` — liveness. Always 200 while the process is serving. It
 *   returns the **last cached** upstream snapshot immediately and never awaits
 *   a Forgejo probe, so a Docker/Caddy healthcheck with a short timeout cannot
 *   be blocked by a hung upstream (a refresh is kicked off in the background).
 * - `GET /api/ready` — readiness for the load balancer: BFF process + the
 *   configured session store (`SessionStore.checkHealth()`) only. A Forgejo
 *   outage must NOT take the BFF out of rotation (spec 7.4: the SPA keeps
 *   serving cached/read-only data and shows the upstream banner).
 * - `GET /api/health/upstream` — the real Forgejo probe, 200 with
 *   `{ upstream, forgejoVersion, checkedAt }`; never used for load-balancer
 *   decisions.
 */
export function registerHealthRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/health', async () => {
    // Never await the probe here: healthchecks have hard timeouts. Report the
    // cached snapshot (which may be 'unavailable' before the first probe) and
    // refresh in the background for the next call / UI banner.
    const upstream = services.cachedUpstreamStatus()
    void services.probeVersion().catch(() => undefined)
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
    // and the configured session store determine it.
    const checks: ReadyResponse['checks'] = await services.checkReadiness()
    const ready = checks.sessionStore === 'ok'
    const body: ReadyResponse = { ready, checks }
    reply.code(ready ? 200 : 503)
    return body
  })

  app.get('/api/health/upstream', async (request) => {
    const state = await services.probeVersion()
    // Public availability for monitoring, but the exact Forgejo version is
    // reconnaissance data: only a signed-in operator gets it.
    const session = getSession(request)
    const body: UpstreamStatusResponse = {
      upstream: state.status,
      forgejoVersion: session ? state.version : null,
      checkedAt: new Date(state.checkedAt).toISOString(),
    }
    return body
  })
}
