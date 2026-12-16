import { readFileSync } from 'node:fs'

let cachedVersion: string | undefined

/**
 * Read the package version from the nearest package.json. Both `src/cli.ts`
 * (dev/tests via Node's TypeScript support) and `dist/cli.js` (published
 * tarball) live one directory below the package root, so `../package.json`
 * resolves in both layouts.
 */
export function getVersion(): string {
  if (cachedVersion !== undefined) return cachedVersion
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      cachedVersion = parsed.version
      return cachedVersion
    }
  } catch {
    // Fall through to the fallback below; --version should never crash.
  }
  cachedVersion = '0.0.0'
  return cachedVersion
}
