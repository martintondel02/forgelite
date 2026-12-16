import type { FastifyBaseLogger } from 'fastify'
import type { InstanceInfo } from '@opengit/shared'
import type { Config } from './config.js'
import { OidcService, type OidcSettings } from './auth/oidc.js'
import {
  InMemorySessionStore,
  SessionManager,
  type SessionStore,
} from './auth/sessions.js'
import { PostgresSessionStore } from './auth/postgres-store.js'
import {
  InMemoryThreadResolutionStore,
  PostgresThreadResolutionStore,
  type ThreadResolutionStore,
} from './auth/thread-resolution-store.js'
import {
  InMemoryAgentTaskStore,
  PostgresAgentTaskStore,
  type AgentTaskStore,
} from './auth/agent-task-store.js'
import {
  InMemoryCliCommandStore,
  PostgresCliCommandStore,
  type CliCommandStore,
} from './auth/cli-command-store.js'
import { AgentTokenVerifier } from './auth/agent-token.js'
import {
  ForgejoClient,
  ForgejoHttpError,
  ForgejoNetworkError,
  type ForgejoIdentity,
} from './forgejo/client.js'
import type { ForgejoVersionResponse } from './forgejo/types.js'
import { OwnerTypeResolver } from './forgejo/owner-type.js'
import { nonEmptyString } from './forgejo/mappers.js'
import { APP_VERSION } from './version.js'

export interface AppDependencies {
  sessionStore?: SessionStore
  /** Resolve-overlay store override (tests); derived from DATABASE_URL otherwise. */
  threadResolutionStore?: ThreadResolutionStore
  /** Agent task store override (tests); derived from DATABASE_URL otherwise. */
  agentTaskStore?: AgentTaskStore
  /** CLI usage store override (tests); derived from DATABASE_URL otherwise. */
  cliCommandStore?: CliCommandStore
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
 * Process-wide OpenGit services: session manager, OIDC client and Forgejo
 * adapters. Identity is always supplied per request from the verified session.
 */
export class Services {
  readonly config: Config
  readonly sessions: SessionManager
  readonly oidc: OidcService
  /** Resolves user-vs-organization owners with a short-lived cache. */
  readonly ownerTypes = new OwnerTypeResolver()
  /**
   * BFF-owned resolve overlay for inline review threads. PostgreSQL-backed when
   * DATABASE_URL is configured, in-memory otherwise.
   */
  readonly threadResolutions: ThreadResolutionStore
  /**
   * Coding-agent task reports. PostgreSQL-backed when DATABASE_URL is
   * configured, in-memory otherwise. Never stores agent tokens.
   */
  readonly agentTasks: AgentTaskStore
  /**
   * CLI usage reports. PostgreSQL-backed when DATABASE_URL is configured,
   * in-memory otherwise. Never stores agent tokens.
   */
  readonly cliCommands: CliCommandStore
  /** Verifies agent PATs live against Forgejo; caches only positive logins by token hash. */
  readonly agentTokens: AgentTokenVerifier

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

    this.store =
      deps.sessionStore ??
      (config.databaseUrl
        ? new PostgresSessionStore({
            connectionString: config.databaseUrl,
            now: this.now,
          })
        : new InMemorySessionStore({ now: this.now }))
    this.threadResolutions =
      deps.threadResolutionStore ??
      (config.databaseUrl
        ? new PostgresThreadResolutionStore({ connectionString: config.databaseUrl })
        : new InMemoryThreadResolutionStore())
    this.agentTasks =
      deps.agentTaskStore ??
      (config.databaseUrl
        ? new PostgresAgentTaskStore({ connectionString: config.databaseUrl })
        : new InMemoryAgentTaskStore())
    this.cliCommands =
      deps.cliCommandStore ??
      (config.databaseUrl
        ? new PostgresCliCommandStore({ connectionString: config.databaseUrl })
        : new InMemoryCliCommandStore())
    this.agentTokens = new AgentTokenVerifier({
      baseUrl: config.forgejoInternalUrl,
      fetchImpl: this.forgejoFetch,
      timeoutMs: config.forgejoTimeoutMs,
      now: this.now,
    })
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
      userAgent: `OpenGit-BFF/${APP_VERSION}`,
    })
  }

  cachedVersion(): string | null {
    return this.versionState?.version ?? null
  }

  /**
   * Readiness for `/api/ready`: BFF process + configured session store only.
   * The in-memory development store always reports 'ok' (it cannot become
   * unreachable); a PostgreSQL store must implement `checkHealth()` with a
   * short-timeout ping. Forgejo reachability is NOT part of readiness.
   */
  async checkReadiness(): Promise<{ bff: 'ok'; sessionStore: 'ok' | 'unavailable' }> {
    const sessionStore = await this.store.checkHealth()
    return { bff: 'ok', sessionStore }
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

  /**
   * Session bootstrap variant: wait briefly for the first version probe so the
   * first authenticated page can label the forge version instead of showing
   * "Version pending" forever. A slow or unreachable Forgejo falls back to the
   * cached/unknown value after `timeoutMs` and the probe continues in the
   * background; this is used only for authenticated session bootstrap so an
   * unauthenticated login page is never delayed by a dead upstream.
   */
  async instanceInfoWithVersion(timeoutMs = 500): Promise<InstanceInfo> {
    if (this.cachedVersion() !== null) return this.instanceInfo()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const state = await Promise.race([
        this.probeVersion(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs)
          timer.unref?.()
        }),
      ])
      const info = this.instanceInfo()
      if (state?.version) info.forgejoVersion = state.version
      return info
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  async upstreamStatus(): Promise<UpstreamStatus> {
    const state = await this.probeVersion()
    return state.status
  }

  /**
   * Last known Forgejo state without touching the network. `/api/health` uses
   * this so a Docker/Caddy healthcheck with a short timeout can never be
   * blocked by a slow upstream probe.
   */
  cachedUpstreamStatus(): UpstreamStatus {
    return this.versionState?.status ?? 'unavailable'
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

  /** Bootstrap the configured production stores before accepting traffic. */
  async initialize(): Promise<void> {
    if (this.store instanceof PostgresSessionStore) {
      await this.store.initialize()
    }
    if (this.threadResolutions instanceof PostgresThreadResolutionStore) {
      await this.threadResolutions.initialize()
    }
    if (this.agentTasks instanceof PostgresAgentTaskStore) {
      await this.agentTasks.initialize()
    }
    if (this.cliCommands instanceof PostgresCliCommandStore) {
      await this.cliCommands.initialize()
    }
  }

  async dispose(): Promise<void> {
    if (this.store instanceof InMemorySessionStore) this.store.dispose()
    if (this.store instanceof PostgresSessionStore) await this.store.dispose()
    await this.threadResolutions.dispose()
    await this.agentTasks.dispose()
    await this.cliCommands.dispose()
  }
}
