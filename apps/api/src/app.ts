import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify'
import cookie from '@fastify/cookie'
import type { Config } from './config.js'
import { describeConfig } from './config.js'
import { Services, type AppDependencies } from './context.js'
import { registerSessionPlugin } from './plugins/session.js'
import { registerSecurityHooks } from './plugins/security.js'
import { registerApiRateLimit } from './plugins/rate-limit.js'
import { registerStaticServing } from './plugins/static.js'
import { registerErrorHandler } from './errors.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerSessionRoutes } from './routes/session.js'
import { registerUserRoutes } from './routes/users.js'
import { registerConfigRoutes } from './routes/config.js'
import { registerDashboardRoutes } from './routes/dashboard.js'
import { registerRepoRoutes } from './routes/repos.js'
import { registerRepoManagementRoutes } from './routes/repo-management.js'
import { registerIssueRoutes } from './routes/issues.js'
import { registerSearchRoutes } from './routes/search.js'
import { registerPullRoutes } from './routes/pulls.js'
import { registerActionRoutes } from './routes/actions.js'
import { registerNotificationRoutes } from './routes/notifications.js'
import { registerSettingsRoutes } from './routes/settings.js'
import { registerWebhookRoutes } from './routes/webhooks.js'
import { registerAdminRoutes } from './routes/admin.js'
import { registerAgentRoutes } from './routes/agents.js'
import { API_SERVICE_NAME, APP_VERSION } from './version.js'

export interface BuildAppOptions {
  config: Config
  /** Test seams: fake upstream fetch, custom store and clock. */
  deps?: AppDependencies
  /** Pass `false` in tests to silence logs. */
  logger?: FastifyServerOptions['logger']
}

/**
 * Compose the OpenGit BFF. Kept separate from `server.ts` so tests can build
 * an instance with a fake Forgejo upstream and use `app.inject`.
 */
export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options

  const logger: FastifyServerOptions['logger'] = options.logger ?? {
    level: config.logLevel,
    // Defence in depth: tokens and cookies never belong in logs, even if some
    // future code path logs request/response objects.
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        'headers.cookie',
        'headers.authorization',
      ],
      censor: '[redacted]',
    },
  }

  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
  })

  app.log.info(describeConfig(config), `Starting ${API_SERVICE_NAME} ${APP_VERSION}`)

  // Cookie parsing + HMAC signing for the short-lived OIDC flow cookie.
  await app.register(cookie, {
    secret: config.sessionSecret,
    hook: 'onRequest',
    parseOptions: {},
  })

  const services = new Services(config, { ...options.deps, logger: app.log })
  await services.initialize()
  app.addHook('onClose', async () => {
    await services.dispose()
  })

  registerSessionPlugin(app, services.sessions)
  registerSecurityHooks(app, config, services.sessions)
  registerApiRateLimit(app, config)
  registerErrorHandler(app)

  registerAuthRoutes(app, services)
  registerHealthRoutes(app, services)
  registerSessionRoutes(app, services)
  registerUserRoutes(app, services)
  registerConfigRoutes(app, services)
  registerDashboardRoutes(app, services)
  registerRepoRoutes(app, services)
  registerRepoManagementRoutes(app, services)
  registerIssueRoutes(app, services)
  registerSearchRoutes(app, services)
  registerPullRoutes(app, services)
  registerActionRoutes(app, services)
  registerNotificationRoutes(app, services)
  registerSettingsRoutes(app, services)
  registerWebhookRoutes(app, services)
  registerAdminRoutes(app, services)
  registerAgentRoutes(app, services)

  // Static serving is registered last: it installs the SPA fallback not-found
  // handler, and the API routes above always win route matching.
  await registerStaticServing(app, config)

  return app
}
