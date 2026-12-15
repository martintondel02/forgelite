import Fastify, { type FastifyInstance } from 'fastify'
import cookie from '@fastify/cookie'
import type { Config } from '../src/config.js'
import { Services } from '../src/context.js'
import { InMemorySessionStore } from '../src/auth/sessions.js'
import { registerSessionPlugin } from '../src/plugins/session.js'
import { registerSecurityHooks } from '../src/plugins/security.js'
import { registerErrorHandler } from '../src/errors.js'
import {
  createFakeForgejo,
  testConfig,
  type FakeForgejo,
  type FakeRoute,
} from './helpers.js'

/**
 * Build a minimal Fastify instance that mirrors the production app's
 * request pipeline (cookie signing, session loading, Origin/CSRF hardening,
 * shared error contract) but registers only the route modules under test.
 *
 * The Phase 3 issue/search/notification modules are new files that the Lead
 * registers in `src/app.ts`; testing them through this harness keeps the route
 * suites runnable before/after that registration without editing shared files.
 * The harness is test-only and never shipped.
 */

export type RouteRegistrar = (app: FastifyInstance, services: Services) => void

export interface MinimalTestApp {
  app: FastifyInstance
  config: Config
  store: InMemorySessionStore
  fake: FakeForgejo
  services: Services
}

export async function buildMinimalTestApp(
  routes: FakeRoute[],
  register: RouteRegistrar | readonly RouteRegistrar[],
  overrides: Record<string, string | undefined> = {},
): Promise<MinimalTestApp> {
  const store = new InMemorySessionStore({ sweepIntervalMs: 0 })
  const config = testConfig(overrides)
  const fake = createFakeForgejo(routes)

  const app = Fastify({ logger: false })

  await app.register(cookie, {
    secret: config.sessionSecret,
    hook: 'onRequest',
    parseOptions: {},
  })

  const services = new Services(config, {
    sessionStore: store,
    forgejoFetch: fake.fetchImpl,
    oidcFetch: fake.fetchImpl,
    logger: app.log,
  })
  await services.initialize()
  app.addHook('onClose', async () => {
    await services.dispose()
  })

  registerSessionPlugin(app, services.sessions)
  registerSecurityHooks(app, config, services.sessions)
  registerErrorHandler(app)

  for (const registrar of Array.isArray(register) ? register : [register]) {
    registrar(app, services)
  }

  return { app, config, store, fake, services }
}
