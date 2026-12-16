/**
 * Shared path classification for the coding-agent API.
 *
 * The CSRF/session exemption and the rate-limit keying must agree on which
 * paths belong to the Bearer-token agent surface. Keeping the patterns in one
 * module prevents the two hooks from drifting apart.
 *
 * Only exact, unencoded paths match. Dot segments, extra slashes, trailing
 * slashes and percent-encoded separators never inherit the exemption.
 */

const AGENT_TASK_ITEM_PATH = /^\/api\/agent\/tasks\/[A-Za-z0-9_-]+$/

/**
 * Mutating agent paths that are exempt from the session + CSRF preHandler.
 * These routes enforce `Authorization: Bearer <Forgejo PAT>` themselves.
 *
 * The exemption is keyed on method + path: only the exact Bearer-enabled
 * mutations are exempt. A future POST/PUT/DELETE added to an item path does
 * not inherit the exemption just because PATCH is exempt today.
 */
export function isAgentCsrfExemptPath(method: string, pathname: string): boolean {
  const normalized = method.toUpperCase()
  if (normalized === 'POST') {
    return pathname === '/api/agent/tasks' || pathname === '/api/agent/commands'
  }
  if (normalized === 'PATCH') return AGENT_TASK_ITEM_PATH.test(pathname)
  return false
}

/**
 * All `/api/agent/*` bearer routes. Rate limiting must key these by transport
 * IP even when a session cookie is also present, because the route ignores
 * the cookie and authenticates only the Bearer token. Keying is intentionally
 * method-agnostic (any method on these shapes is a bearer route).
 */
export function isAgentBearerPath(pathname: string): boolean {
  return (
    pathname === '/api/agent/tasks' ||
    pathname === '/api/agent/commands' ||
    pathname === '/api/agent/whoami' ||
    AGENT_TASK_ITEM_PATH.test(pathname)
  )
}
