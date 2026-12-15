import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildApp } from './app.js'
import { ConfigError, loadConfig } from './config.js'

/**
 * Local development convenience: load `apps/api/.env` (or a `.env` in the
 * working directory) before validation. Never runs in production, where the
 * environment is supplied by the deployment platform.
 */
function loadLocalEnvFiles(): void {
  if (process.env.NODE_ENV === 'production') return
  const candidates = [
    fileURLToPath(new URL('../.env', import.meta.url)), // apps/api/.env (src/ and dist/ are one level deep)
    resolve(process.cwd(), '.env'),
  ]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      process.loadEnvFile(candidate)
      return
    } catch {
      // Ignore unreadable/partial dotenv files; config validation remains authoritative.
    }
  }
}

/**
 * Process entry point. Validates configuration before binding a port so a
 * misconfigured deployment fails fast and loudly instead of serving partially.
 */
export async function start(): Promise<void> {
  loadLocalEnvFiles()
  const config = loadConfig(process.env)
  const app = await buildApp({ config })

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    app.log.info({ signal }, 'shutting down')
    try {
      await app.close()
    } finally {
      process.exit(0)
    }
  }
  process.once('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM')
  })

  try {
    await app.listen({ port: config.port, host: config.host })
  } catch (error) {
    app.log.error({ err: error }, 'failed to start the HTTP server')
    await app.close().catch(() => undefined)
    process.exitCode = 1
  }
}

const entryUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (entryUrl === import.meta.url) {
  start().catch((error: unknown) => {
    if (error instanceof ConfigError) {
      // Configuration errors name variables, never values.
      console.error(error.message)
    } else {
      console.error(
        'ForgeLite API failed to start:',
        error instanceof Error ? error.message : String(error),
      )
    }
    process.exitCode = 1
  })
}
