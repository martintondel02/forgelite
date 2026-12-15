/**
 * URL helpers. Deliberately free of API errors so they can be reused in
 * config validation and tests.
 */

/** Remove one or more trailing slashes from a URL-ish string. */
export function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

/** Best-effort origin (`scheme://host[:port]`) extraction. */
export function originOf(value: string): string {
  try {
    return new URL(value).origin
  } catch {
    return stripTrailingSlash(value)
  }
}

export interface CloneUrlSettings {
  publicGitUrl: string
  publicSshPort: number
}

export interface CloneUrls {
  cloneUrl: string
  sshUrl: string
}

/**
 * Build clone URLs from deployment configuration, never from the request Host
 * or `window.location` (spec 5.3). Owner/repo are validated upstream, but they
 * are still percent-encoded defensively.
 */
export function buildCloneUrls(
  settings: CloneUrlSettings,
  owner: string,
  repo: string,
): CloneUrls {
  const base = stripTrailingSlash(settings.publicGitUrl)
  const path = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`

  let sshHost = 'localhost'
  try {
    sshHost = new URL(base).hostname
  } catch {
    // Keep the localhost fallback; config validation rejects malformed URLs.
  }

  const port = settings.publicSshPort === 22 ? '' : `:${settings.publicSshPort}`

  return {
    cloneUrl: `${base}/${path}`,
    sshUrl: `ssh://git@${sshHost}${port}/${path}`,
  }
}

/**
 * Only allow same-origin, relative return targets. This blocks open redirects
 * through `/auth/login?returnTo=...` and `/auth/callback`.
 */
export function safeReturnTo(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string') return fallback
  const candidate = value.trim()
  if (candidate.length === 0 || candidate.length > 2048) return fallback
  if (!candidate.startsWith('/')) return fallback
  if (candidate.startsWith('//')) return fallback
  if (candidate.includes('\\')) return fallback
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return fallback
  // Reject auth/API endpoints as return targets to avoid redirect loops.
  if (candidate === '/auth' || candidate.startsWith('/auth/')) return fallback
  if (candidate === '/api' || candidate.startsWith('/api/')) return fallback
  try {
    const parsed = new URL(candidate, 'http://forgelite.invalid')
    if (parsed.origin !== 'http://forgelite.invalid') return fallback
  } catch {
    return fallback
  }
  return candidate
}

/**
 * Turn a Forgejo HTML/API URL into an app-relative pathname. Used for activity
 * and notification deep links; never returns an absolute URL.
 */
export function toAppRelativePath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  if (value.length > 4096) return null
  let pathname: string
  try {
    pathname = new URL(value).pathname
  } catch {
    if (value.startsWith('/') && !value.startsWith('//')) pathname = value
    else return null
  }
  // Forgejo sometimes emits API URLs in notification subjects.
  if (pathname.startsWith('/api/v1/repos/')) {
    pathname = `/${pathname.slice('/api/v1/repos/'.length)}`
  }
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return null
  if (/[\u0000-\u001f\u007f]/.test(pathname)) return null
  return pathname
}

/** Join an owner/repo pair into Forgejo's `full_name` form with a safe fallback. */
export function repoFullName(owner: string, repo: string): string {
  return `${owner}/${repo}`
}

/** Split `owner/repo` into its parts, returning `null` when malformed. */
export function splitRepoFullName(value: string): { owner: string; repo: string } | null {
  const parts = value.split('/')
  if (parts.length !== 2) return null
  const [owner, repo] = parts
  if (!owner || !repo) return null
  return { owner, repo }
}
