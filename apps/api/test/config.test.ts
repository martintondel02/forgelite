import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.js'
import { testConfig, testEnv } from './helpers.js'

describe('loadConfig', () => {
  it('applies safe defaults and derives deployment settings', () => {
    const config = loadConfig(testEnv())
    expect(config.port).toBe(8787)
    expect(config.host).toBe('127.0.0.1')
    const defaults = loadConfig({ ...testEnv(), HOST: undefined } as NodeJS.ProcessEnv)
    expect(defaults.host).toBe('0.0.0.0')
    expect(config.publicSshPort).toBe(2222)
    expect(config.cookieSecure).toBe(false)
    expect(config.sessionIdleTtlMs).toBe(720 * 60_000)
    expect(config.sessionAbsoluteTtlMs).toBe(168 * 3_600_000)
    expect(config.forgejoInternalUrl).toBe('http://forgejo.internal:3000')
    expect(config.oidcIssuer).toBe('https://git.example.test')
    expect(config.oidcIssuerOverride).toBeNull()
    expect(config.oidcTokenEndpoint).toBeNull()
    expect(config.oidcJwksUri).toBeNull()
    expect(config.oidcDiscoveryUrl).toBe(
      'http://forgejo.internal:3000/.well-known/openid-configuration',
    )
    expect(config.appOrigin).toBe('https://app.example.test')
    expect(config.allowedOrigins).toContain('https://app.example.test')
  })

  it('fails fast naming missing required variables without echoing values', () => {
    const env = testEnv()
    delete env.FORGEJO_INTERNAL_URL
    delete env.OIDC_CLIENT_SECRET
    let caught: unknown
    try {
      loadConfig(env)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ConfigError)
    const message = (caught as ConfigError).message
    expect(message).toContain('FORGEJO_INTERNAL_URL')
    expect(message).toContain('OIDC_CLIENT_SECRET')
    expect(message).not.toContain('test-client-secret')
  })

  it('rejects malformed URLs and short session secrets', () => {
    expect(() => loadConfig(testEnv({ FORGEJO_PUBLIC_URL: 'not-a-url' }))).toThrow(ConfigError)
    expect(() => loadConfig(testEnv({ SESSION_SECRET: 'too-short' }))).toThrow(ConfigError)
    expect(() => loadConfig(testEnv({ PUBLIC_SSH_PORT: '99999' }))).toThrow(ConfigError)
  })

  it('applies production hardening defaults and rejects placeholders', () => {
    const production = loadConfig(
      testEnv({
        NODE_ENV: 'production',
        SESSION_SECRET: 'a-very-long-production-session-secret-value-0123456789',
        OIDC_CLIENT_SECRET: 'a-real-looking-client-secret-value',
        COOKIE_SECURE: undefined,
      }),
    )
    expect(production.isProduction).toBe(true)
    expect(production.cookieSecure).toBe(true)

    expect(() =>
      loadConfig(
        testEnv({
          NODE_ENV: 'production',
          SESSION_SECRET: 'change-me-change-me-change-me-change-me',
          OIDC_CLIENT_SECRET: 'a-real-looking-client-secret-value',
          COOKIE_SECURE: 'true',
        }),
      ),
    ).toThrow(/placeholder/i)

    expect(() =>
      loadConfig(
        testEnv({
          NODE_ENV: 'production',
          SESSION_SECRET: 'a-very-long-production-session-secret-value-0123456789',
          COOKIE_SECURE: 'false',
        }),
      ),
    ).toThrow(/COOKIE_SECURE/)
  })

  it('honours OIDC issuer, jwks and explicit web dist overrides', () => {
    const config = loadConfig(
      testEnv({
        OIDC_ISSUER: 'https://identity.example.test',
        OIDC_TOKEN_ENDPOINT: 'http://forgejo-api:3000/login/oauth/access_token',
        OIDC_JWKS_URI: 'http://forgejo-api:3000/login/oauth/keys',
        WEB_DIST: '/srv/opengit/web',
        APP_ORIGIN: 'https://app.example.test',
        TRUST_PROXY: 'true',
      }),
    )
    expect(config.oidcIssuer).toBe('https://identity.example.test')
    expect(config.oidcIssuerOverride).toBe('https://identity.example.test')
    expect(config.oidcTokenEndpoint).toBe(
      'http://forgejo-api:3000/login/oauth/access_token',
    )
    expect(config.oidcJwksUri).toBe('http://forgejo-api:3000/login/oauth/keys')
    expect(config.webDist).toBe('/srv/opengit/web')
    expect(config.trustProxy).toBe(true)
  })

  it('derives APP_ORIGIN from the Vite dev callback and accepts the proxy origin', () => {
    const config = loadConfig(
      testEnv({
        OIDC_REDIRECT_URI: 'http://127.0.0.1:5173/auth/callback',
        COOKIE_SECURE: 'false',
      }),
    )
    expect(config.oidcRedirectUri).toBe('http://127.0.0.1:5173/auth/callback')
    expect(config.appOrigin).toBe('http://127.0.0.1:5173')
    expect(config.allowedOrigins).toContain('http://127.0.0.1:5173')
  })

  it('accepts booleans or pinned IP/CIDR values for TRUST_PROXY', () => {
    expect(loadConfig(testEnv({ TRUST_PROXY: '172.31.0.2/32' })).trustProxy).toBe('172.31.0.2/32')
    expect(loadConfig(testEnv({ TRUST_PROXY: '127.0.0.1' })).trustProxy).toBe('127.0.0.1')
    expect(loadConfig(testEnv({ TRUST_PROXY: '2001:db8::/32' })).trustProxy).toBe('2001:db8::/32')
    expect(loadConfig(testEnv({ TRUST_PROXY: 'true' })).trustProxy).toBe(true)
    expect(loadConfig(testEnv({ TRUST_PROXY: 'false' })).trustProxy).toBe(false)

    let caught: unknown
    try {
      loadConfig(testEnv({ TRUST_PROXY: 'not-a-proxy' }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ConfigError)
    expect((caught as ConfigError).message).toContain('TRUST_PROXY')
    // Out-of-range prefixes are rejected as well.
    expect(() => loadConfig(testEnv({ TRUST_PROXY: '172.31.0.2/64' }))).toThrow(ConfigError)
  })

  it('defaults the global API read limiter and accepts an override', () => {
    expect(testConfig().rateLimitApiMaxPerMinute).toBe(300)
    expect(
      loadConfig(testEnv({ RATE_LIMIT_API_MAX_PER_MINUTE: '60' })).rateLimitApiMaxPerMinute,
    ).toBe(60)
    expect(() => loadConfig(testEnv({ RATE_LIMIT_API_MAX_PER_MINUTE: '0' }))).toThrow(ConfigError)
  })

  it('defaults the agent command limiter and accepts an override', () => {
    expect(testConfig().rateLimitAgentCommandMaxPerMinute).toBe(240)
    expect(
      loadConfig(testEnv({ RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '120' }))
        .rateLimitAgentCommandMaxPerMinute,
    ).toBe(120)
    expect(() =>
      loadConfig(testEnv({ RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '0' })),
    ).toThrow(ConfigError)
    expect(() =>
      loadConfig(testEnv({ RATE_LIMIT_AGENT_COMMAND_MAX_PER_MINUTE: '1000001' })),
    ).toThrow(ConfigError)
  })

  it('adds Vite dev origins only for non-secure cookies', () => {
    const dev = loadConfig(testEnv({ COOKIE_SECURE: 'false' }))
    expect(dev.allowedOrigins).toContain('http://127.0.0.1:5173')
    expect(dev.allowedOrigins).toContain('http://localhost:4173')

    const secure = loadConfig(
      testEnv({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        SESSION_SECRET: 'a-very-long-production-session-secret-value-0123456789',
      }),
    )
    expect(secure.allowedOrigins).not.toContain('http://127.0.0.1:5173')
  })
})
