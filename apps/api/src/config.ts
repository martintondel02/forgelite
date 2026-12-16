import { isIP } from 'node:net'
import { z } from 'zod'
import { originOf, stripTrailingSlash } from './lib/url.js'

export class ConfigError extends Error {
  override readonly name = 'ConfigError'
  readonly issues: string[]

  constructor(issues: string[]) {
    super(`Invalid OpenGit API configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`)
    this.issues = issues
  }
}

const booleanish = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'])])
  .transform((value) => {
    if (typeof value === 'boolean') return value
    return value === 'true' || value === '1' || value === 'yes' || value === 'on'
  })

const BOOLEANISH_TEXT = /^(true|false|1|0|yes|no|on|off)$/i

/**
 * Fastify `trustProxy` accepts booleans, IPs/CIDRs, arrays of them or a
 * function. OpenGit deployments pin the exact reverse-proxy address
 * (e.g. `172.31.0.2/32`) so `X-Forwarded-For` is trusted from that hop only —
 * never from arbitrary clients or the whole private range.
 */
function isIpOrCidr(value: string): boolean {
  const slash = value.indexOf('/')
  if (slash === -1) return isIP(value) !== 0
  const address = value.slice(0, slash)
  const prefixText = value.slice(slash + 1)
  if (!/^\d{1,3}$/.test(prefixText)) return false
  const version = isIP(address)
  if (version === 0) return false
  const prefix = Number(prefixText)
  return version === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128
}

function parseTrustProxy(value: string): boolean | string {
  const normalized = value.trim()
  if (BOOLEANISH_TEXT.test(normalized)) {
    return ['true', '1', 'yes', 'on'].includes(normalized.toLowerCase())
  }
  if (isIpOrCidr(normalized)) return normalized
  throw new Error('invalid trust proxy value')
}

const trustProxySchema = z
  .union([z.boolean(), z.string().trim().min(1).max(200)])
  .default(false)
  .superRefine((value, ctx) => {
    if (
      typeof value === 'string' &&
      !BOOLEANISH_TEXT.test(value.trim()) &&
      !isIpOrCidr(value.trim())
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'expected a boolean or an IP/CIDR such as "172.31.0.2/32" or "127.0.0.1/32"',
      })
    }
  })
  .transform((value) => (typeof value === 'string' ? parseTrustProxy(value) : value))

/**
 * Environment schema. Required variables are deployment facts; anything with
 * a default is documented in README.md and apps/api/.env.example.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  TRUST_PROXY: trustProxySchema,
  RATE_LIMIT_API_MAX_PER_MINUTE: z.coerce.number().int().min(1).max(1_000_000).default(300),
  RATE_LIMIT_MUTATION_MAX_PER_MINUTE: z.coerce.number().int().min(1).max(1_000_000).default(60),
  RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: z.coerce.number().int().min(1).max(1_000_000).default(240),

  FORGEJO_PUBLIC_URL: z.url(),
  FORGEJO_INTERNAL_URL: z.url(),
  FORGEJO_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(8_000),

  OIDC_CLIENT_ID: z.string().trim().min(1),
  OIDC_CLIENT_SECRET: z.string().trim().min(1),
  OIDC_REDIRECT_URI: z.url(),
  OIDC_ISSUER: z.url().optional(),
  OIDC_DISCOVERY_URL: z.url().optional(),
  OIDC_TOKEN_ENDPOINT: z.url().optional(),
  OIDC_JWKS_URI: z.url().optional(),

  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_IDLE_TTL_MINUTES: z.coerce.number().int().min(5).max(10_080).default(720),
  SESSION_ABSOLUTE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  COOKIE_SECURE: booleanish.optional(),
  APP_ORIGIN: z.url().optional(),
  DATABASE_URL: z.string().trim().min(1).url().optional(),

  PUBLIC_GIT_URL: z.url(),
  PUBLIC_SSH_PORT: z.coerce.number().int().min(1).max(65_535).default(22),
  WEB_DIST: z.string().trim().min(1).optional(),

  // Repository-webhook SSRF guard. Forgejo performs the actual delivery, so
  // this only gates what the BFF will send to Forgejo. Keep false in
  // production: loopback/private/link-local targets (including compose service
  // names such as "forgejo" or "db") are rejected by default.
  WEBHOOK_ALLOW_PRIVATE_TARGETS: booleanish.default(false),
  // Webhook URLs must use HTTPS unless the operator explicitly opts into
  // cleartext delivery (e.g. a local test receiver).
  WEBHOOK_ALLOW_INSECURE_HTTP: booleanish.default(false),
  // Resolve webhook hostnames at write time and reject private addresses.
  // Tests disable this to stay offline; production must keep it enabled.
  WEBHOOK_DNS_CHECK: booleanish.default(true),
})

export type Config = {
  nodeEnv: 'development' | 'test' | 'production'
  isProduction: boolean
  port: number
  host: string
  logLevel: string
  /** Fastify trustProxy: boolean or a pinned IP/CIDR of the reverse proxy. */
  trustProxy: boolean | string
  rateLimitApiMaxPerMinute: number
  rateLimitMutationMaxPerMinute: number
  rateLimitAgentCommandMaxPerMinute: number

  forgejoPublicUrl: string
  forgejoInternalUrl: string
  forgejoTimeoutMs: number

  oidcClientId: string
  oidcClientSecret: string
  oidcRedirectUri: string
  oidcIssuer: string
  /** Issuer explicitly pinned via OIDC_ISSUER; wins over discovery. */
  oidcIssuerOverride: string | null
  oidcDiscoveryUrl: string
  /** Explicit server-to-server token endpoint (wins over discovery). */
  oidcTokenEndpoint: string | null
  /** Explicit internal JWKS URL (wins over discovery). */
  oidcJwksUri: string | null

  sessionSecret: string
  sessionIdleTtlMs: number
  sessionAbsoluteTtlMs: number
  cookieSecure: boolean
  appOrigin: string
  /** PostgreSQL session-store connection string; null keeps the in-memory dev store. */
  databaseUrl: string | null
  allowedOrigins: string[]

  publicGitUrl: string
  publicSshPort: number

  webDist: string | null
  /**
   * Opt-in escape hatch for webhook URLs that target loopback/private/link-local
   * hosts or single-label container names. Default false; enabling it weakens
   * the BFF's SSRF first layer (Forgejo's egress policy remains the final one).
   */
  webhookAllowPrivateTargets: boolean
  webhookAllowInsecureHttp: boolean
  webhookDnsCheck: boolean
}

/** Placeholder secrets must never reach production. */
const PLACEHOLDER_SECRET = /(change[-_]?me|replace[-_]?me|placeholder|example|secret[-_]?here|generate[-_]?me)/i

/**
 * Validate configuration once at startup. Error messages name the offending
 * variables but never echo their values (they may be secrets).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const key = issue.path.map(String).join('.') || '(root)'
      return `${key}: ${issue.message}`
    })
    throw new ConfigError(issues)
  }

  const raw = parsed.data
  const isProduction = raw.NODE_ENV === 'production'
  const cookieSecure = raw.COOKIE_SECURE ?? isProduction

  const productionIssues: string[] = []
  if (isProduction) {
    if (!cookieSecure) {
      productionIssues.push('COOKIE_SECURE: must be true in production (TLS terminates at the edge)')
    }
    if (PLACEHOLDER_SECRET.test(raw.SESSION_SECRET)) {
      productionIssues.push('SESSION_SECRET: placeholder value rejected in production')
    }
    if (PLACEHOLDER_SECRET.test(raw.OIDC_CLIENT_SECRET)) {
      productionIssues.push('OIDC_CLIENT_SECRET: placeholder value rejected in production')
    }
  }
  if (productionIssues.length > 0) {
    throw new ConfigError(productionIssues)
  }

  const appOrigin = raw.APP_ORIGIN ? originOf(raw.APP_ORIGIN) : originOf(raw.OIDC_REDIRECT_URI)

  const allowedOrigins = new Set<string>([appOrigin, originOf(raw.OIDC_REDIRECT_URI)])
  if (!cookieSecure) {
    // Local development: the Vite dev server proxies /api and /auth, so the
    // browser Origin is the Vite port, not the BFF port.
    for (const host of ['127.0.0.1', 'localhost']) {
      for (const port of [raw.PORT, 5173, 4173]) {
        allowedOrigins.add(`http://${host}:${port}`)
      }
    }
  }

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    port: raw.PORT,
    host: raw.HOST,
    logLevel: raw.LOG_LEVEL,
    trustProxy: raw.TRUST_PROXY,
    rateLimitApiMaxPerMinute: raw.RATE_LIMIT_API_MAX_PER_MINUTE,
    rateLimitMutationMaxPerMinute: raw.RATE_LIMIT_MUTATION_MAX_PER_MINUTE,
    rateLimitAgentCommandMaxPerMinute: raw.RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE,

    forgejoPublicUrl: stripTrailingSlash(raw.FORGEJO_PUBLIC_URL),
    forgejoInternalUrl: stripTrailingSlash(raw.FORGEJO_INTERNAL_URL),
    forgejoTimeoutMs: raw.FORGEJO_TIMEOUT_MS,

    oidcClientId: raw.OIDC_CLIENT_ID,
    oidcClientSecret: raw.OIDC_CLIENT_SECRET,
    oidcRedirectUri: raw.OIDC_REDIRECT_URI,
    oidcIssuer: stripTrailingSlash(raw.OIDC_ISSUER ?? raw.FORGEJO_PUBLIC_URL),
    oidcIssuerOverride: raw.OIDC_ISSUER ? stripTrailingSlash(raw.OIDC_ISSUER) : null,
    oidcDiscoveryUrl:
      raw.OIDC_DISCOVERY_URL ??
      `${stripTrailingSlash(raw.FORGEJO_INTERNAL_URL)}/.well-known/openid-configuration`,
    oidcTokenEndpoint: raw.OIDC_TOKEN_ENDPOINT ?? null,
    oidcJwksUri: raw.OIDC_JWKS_URI ?? null,

    sessionSecret: raw.SESSION_SECRET,
    sessionIdleTtlMs: raw.SESSION_IDLE_TTL_MINUTES * 60_000,
    sessionAbsoluteTtlMs: raw.SESSION_ABSOLUTE_TTL_HOURS * 3_600_000,
    cookieSecure,
    appOrigin,
    databaseUrl: raw.DATABASE_URL ?? null,
    allowedOrigins: [...allowedOrigins],

    publicGitUrl: stripTrailingSlash(raw.PUBLIC_GIT_URL),
    publicSshPort: raw.PUBLIC_SSH_PORT,

    webDist: raw.WEB_DIST ?? null,
    webhookAllowPrivateTargets: raw.WEBHOOK_ALLOW_PRIVATE_TARGETS,
    webhookAllowInsecureHttp: raw.WEBHOOK_ALLOW_INSECURE_HTTP,
    webhookDnsCheck: raw.WEBHOOK_DNS_CHECK,
  }
}

/** Non-secret configuration summary safe to log at startup. */
export function describeConfig(config: Config): Record<string, unknown> {
  return {
    nodeEnv: config.nodeEnv,
    host: config.host,
    port: config.port,
    forgejoInternalUrl: config.forgejoInternalUrl,
    forgejoPublicUrl: config.forgejoPublicUrl,
    oidcIssuer: config.oidcIssuer,
    oidcRedirectUri: config.oidcRedirectUri,
    trustProxy: config.trustProxy,
    cookieSecure: config.cookieSecure,
    publicGitUrl: config.publicGitUrl,
    publicSshPort: config.publicSshPort,
    webDist: config.webDist,
    webhookAllowPrivateTargets: config.webhookAllowPrivateTargets,
  }
}
