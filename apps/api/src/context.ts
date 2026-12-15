import type { FastifyBaseLogger } from 'fastify'
import type { InstanceInfo } from '@forgelite/shared'
import type { Config } from './config.js'
import { OidcService, type OidcSettings } from './auth/oidc.js'
import {
  InMemorySessionStore,
  SessionManager,
  type SessionStore,
} from './auth/sessions.js'
import {
  ForgejoClient,
  ForgejoHttpError,
  ForgejoNetworkError,
  type ForgejoIdentity,
} from './forgejo/client.js'
import type { ForgejoVersionResponse } from './forgejo/types.js'
import { nonEmptyString } from './forgejo/mappers.js'
import { APP_VERSION } from './version.js'

export interface AppDependencies {
  sessionStore?: SessionStore
  forgejoFetch?: typeof fetch
  oidcFetch?: typeof fetch
  now?: () => number
}

export type UpstreamStatus = 'ok' | 'degraded' | 'unavailable'

export interface VersionState {
  version: string | null
  status: UpstreamStatus
  checkedAt: number
}

/** Longest version-probe cache windows; a down upstream is retried sooner. */
const VERSION_CACHE_OK_MS = 30_000
const VERSION_CACHE_DEGRADED_MS = 15_000
const VERSION_CACHE_UNAVAILABLE_MS = 10_000

/**
 * Process-wide ForgeLite services: session manager, OIDC client and Forgejo
 * adapters. Identity is always supplied per request from the verified session.
 */
export class Services {
  readonly config: Config
  readonly sessions: SessionManager
  readonly oidc: OidcService

  private readonly logger: FastifyBaseLogger
  private readonly store: SessionStore
  private readonly forgejoFetch: typeof fetch
  private readonly now: () => number

  private versionState: VersionState | null = null
  private versionInflight: Promise<VersionState> | null = null

  constructor(config: Config, deps: AppDependencies & { logger: FastifyBaseLogger }) {
    this.config = config
    this.logger = deps.logger
    this.now = deps.now ?? Date.now
    this.forgejoFetch = deps.forgejoFetch ?? globalThis.fetch

    this.store = deps.sessionStore ?? new InMemorySessionStore({ now: this.now })
    this.sessions = new SessionManager({
      store: this.store,
      sessionSecret: config.sessionSecret,
      idleTtlMs: config.sessionIdleTtlMs,
      absoluteTtlMs: config.sessionAbsoluteTtlMs,
      cookieSecure: config.cookieSecure,
      now: this.now,
    })

    const oidcSettings: OidcSettings = {
      publicBaseUrl: config.forgejoPublicUrl,
      internalBaseUrl: config.forgejoInternalUrl,
      clientId: config.oidcClientId,
      clientSecret: config.oidcClientSecret,
      redirectUri: config.oidcRedirectUri,
      issuer: config.oidcIssuer,
      issuerOverride: config.oidcIssuerOverride,
      discoveryUrl: config.oidcDiscoveryUrl,
      tokenEndpointOverride: config.oidcTokenEndpoint,
      jwksUri: config.oidcJwksUri,
    }
    this.oidc = new OidcService({
      settings: oidcSettings,
      fetchImpl: deps.oidcFetch ?? globalThis.fetch,
      logger: deps.logger,
      now: this.now,
    })
  }

  /** Anonymous client (no reverse-proxy identity header). */
  forgejo(): ForgejoClient
  /** Session-derived identity client; the only way privileged calls are made. */
  forgejo(identity: ForgejoIdentity): ForgejoClient
  forgejo(identity?: ForgejoIdentity): ForgejoClient {
    return new ForgejoClient({
      baseUrl: this.config.forgejoInternalUrl,
      identity: identity ?? null,
      timeoutMs: this.config.forgejoTimeoutMs,
      fetchImpl: this.forgejoFetch,
      userAgent: `ForgeLite-BFF/${APP_VERSION}`,
    })
  }

  cachedVersion(): string | null {
    return this.versionState?.version ?? null
  }

  /**
   * BFF-owned persistence health for `/api/ready`. The in-memory store is
   * always available; a PostgreSQL store must ping the database here and
   * report 'unavailable' instead of leaking a connection error.
   */
  sessionStoreStatus(): 'ok' | 'unavailable' {
    // TODO(production): ping the PostgreSQL session store here and return
    // 'unavailable' when it cannot be reached.
    return 'ok'
  }

  instanceInfo(): InstanceInfo {
    return {
      // The version is filled in by the health/ready probes; "unknown" is a
      // valid contract value until the first successful upstream probe.
      forgejoVersion: this.cachedVersion() ?? 'unknown',
      publicGitUrl: this.config.publicGitUrl,
      publicSshPort: this.config.publicSshPort,
    }
  }

  async upstreamStatus(): Promise<UpstreamStatus> {
    const state = await this.probeVersion()
    return state.status
  }

  async probeVersion(force = false): Promise<VersionState> {
    const now = this.now()
    if (!force && this.versionState) {
      const ttl =
        this.versionState.status === 'ok'
          ? VERSION_CACHE_OK_MS
          : this.versionState.status === 'degraded'
            ? VERSION_CACHE_DEGRADED_MS
            : VERSION_CACHE_UNAVAILABLE_MS
      if (now - this.versionState.checkedAt < ttl) return this.versionState
    }
    if (this.versionInflight) return this.versionInflight

    this.versionInflight = this.fetchVersion()
      .then((state) => {
        this.versionState = state
        return state
      })
      .finally(() => {
        this.versionInflight = null
      })
    return this.versionInflight
  }

  private async fetchVersion(): Promise<VersionState> {
    const client = this.forgejo()
    const startedAt = this.now()
    try {
      const response = await client.get<ForgejoVersionResponse>('/version')
      const version = nonEmptyString(response?.version)
      return { version, status: 'ok', checkedAt: startedAt }
    } catch (error) {
      if (error instanceof ForgejoHttpError) {
        this.logger.warn({ status: error.status }, 'Forgejo version probe returned an HTTP error')
        return { version: null, status: 'degraded', checkedAt: startedAt }
      }
      if (error instanceof ForgejoNetworkError) {
        this.logger.warn({ kind: error.kind }, 'Forgejo version probe is unreachable')
        return { version: null, status: 'unavailable', checkedAt: startedAt }
      }
      this.logger.error({ err: error }, 'Forgejo version probe failed unexpectedly')
      return { version: null, status: 'unavailable', checkedAt: startedAt }
    }
  }

  dispose(): void {
    if (this.store instanceof InMemorySessionStore) this.store.dispose()
  }
}
