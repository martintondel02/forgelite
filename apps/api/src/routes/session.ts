import type { FastifyInstance } from 'fastify'
import type { SessionResponse } from '@opengit/shared'
import type { Services } from '../context.js'
import { sessionUser } from '../auth/sessions.js'
import { getSession } from '../plugins/session.js'

/**
 * Session bootstrap for the SPA. Always 200: unauthenticated is a normal
 * state, not an error. Authenticated responses include the CSRF token the
 * client must echo in `X-CSRF-Token` for mutating requests.
 */
export function registerSessionRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/session', async (request) => {
    const session = getSession(request)
    if (!session) {
      // Never block the unauthenticated sign-in boot on a version probe; warm
      // the cache in the background so the post-login session usually has it.
      if (services.cachedVersion() === null) {
        void services.probeVersion().catch(() => undefined)
      }
      const body: SessionResponse = { authenticated: false, instance: services.instanceInfo() }
      return body
    }
    const instance = await services.instanceInfoWithVersion()
    const body: SessionResponse = {
      authenticated: true,
      user: sessionUser(session.record),
      csrfToken: session.csrfToken,
      instance,
    }
    return body
  })
}
