import type { FastifyInstance } from 'fastify'
import type { Services } from '../context.js'
import type { ConfigResponse } from '../types.js'
import { APP_NAME, APP_VERSION } from '../version.js'

/**
 * Public instance configuration the SPA needs before login: clone URLs come
 * from deployment config, never from the browser location (spec 5.3).
 */
export function registerConfigRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/config', async () => {
    // Warm the version cache in the background; never block /api/config on it.
    if (services.cachedVersion() === null) {
      void services.probeVersion().catch(() => undefined)
    }
    const body: ConfigResponse = {
      appName: APP_NAME,
      version: APP_VERSION,
      forgejoVersion: services.cachedVersion() ?? 'unknown',
      publicGitUrl: services.config.publicGitUrl,
      publicSshPort: services.config.publicSshPort,
      forgejoPublicUrl: services.config.forgejoPublicUrl,
      features: {
        oidcLogin: true,
        reverseProxyAuth: true,
        dashboard: true,
        notifications: true,
      },
    }
    return body
  })
}
