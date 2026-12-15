import { ApiError } from '../errors.js'

/**
 * Input validation for path/query values that are interpolated into Forgejo
 * API URLs. Forgejo remains the authority for permissions; these checks only
 * stop malformed or header/URL-injection-shaped input from reaching upstream.
 */

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const REF_FORBIDDEN = /[\s\u0000-\u001f\u007f]/

export function assertOwnerName(value: unknown): string {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_owner', 'The repository owner is not valid.')
  }
  return value
}

export function assertRepoName(value: unknown): string {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_repo', 'The repository name is not valid.')
  }
  return value
}

/** Branch, tag or commit SHA supplied by the client. */
export function assertGitRef(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'invalid_ref', 'The ref is not valid.')
  }
  const ref = value.trim()
  if (
    ref.length === 0 ||
    ref.length > 255 ||
    REF_FORBIDDEN.test(ref) ||
    ref.startsWith('-') ||
    ref.includes('..') ||
    ref.includes('//') ||
    ref.endsWith('/') ||
    ref.endsWith('.lock')
  ) {
    throw new ApiError(400, 'invalid_ref', 'The ref is not valid.')
  }
  return ref
}

/**
 * Normalize an in-repository path: no leading/trailing slashes, no traversal,
 * no control characters. Returns '' for the repository root.
 */
export function normalizeRepoPath(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new ApiError(400, 'invalid_path', 'The file path is not valid.')
  }
  const raw = value.trim()
  if (raw.length > 4096) {
    throw new ApiError(400, 'invalid_path', 'The file path is too long.')
  }
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) {
    throw new ApiError(400, 'invalid_path', 'The file path is not valid.')
  }
  const segments = raw.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.some((segment) => segment === '..')) {
    throw new ApiError(400, 'invalid_path', 'The file path is not valid.')
  }
  return segments.join('/')
}

/** Percent-encode each path segment while keeping the hierarchy separators. */
export function encodeRepoPath(path: string): string {
  if (path.length === 0) return ''
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/** Encode a single owner/repo/ref path segment for a Forgejo URL. */
export function encodePathSegment(value: string): string {
  return encodeURIComponent(value)
}

/** Safe inline filename for `Content-Disposition`. */
export function safeFilename(path: string): string {
  const base = path.split('/').pop() ?? 'download'
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return cleaned.length > 0 ? cleaned : 'download'
}

/** Read a scalar query-string value from Fastify's untyped `request.query`. */
export function readQueryString(query: unknown, key: string): string | undefined {
  if (typeof query !== 'object' || query === null) return undefined
  const value = (query as Record<string, unknown>)[key]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const first = value[0]
    if (typeof first === 'string') return first
  }
  return undefined
}

/** Read a route parameter from Fastify's `request.params`. */
export function readParam(params: unknown, key: string): string | undefined {
  if (typeof params !== 'object' || params === null) return undefined
  const value = (params as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

/** Read and validate the `:owner`/`:repo` route params used by repo-scoped APIs. */
export function readRepoParams(params: unknown): { owner: string; repo: string } {
  return {
    owner: assertOwnerName(readParam(params, 'owner')),
    repo: assertRepoName(readParam(params, 'repo')),
  }
}

/** Build the Forgejo API base path for a repository. */
export function repoApiPath(owner: string, repo: string): string {
  return `/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}`
}

/** Read and validate the `:number` route param for pull requests/issues. */
export function readPullNumber(params: unknown): number {
  const value = readParam(params, 'number')
  if (value === undefined || !/^\d{1,9}$/.test(value)) {
    throw new ApiError(400, 'invalid_pull_number', 'The pull request number is not valid.')
  }
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new ApiError(400, 'invalid_pull_number', 'The pull request number is not valid.')
  }
  return number
}

/** Read a positive integer query param with a default and an upper bound. */
export function readPositiveIntQuery(
  query: unknown,
  key: string,
  options: { fallback: number; max?: number },
): number {
  const raw = readQueryString(query, key)
  if (raw === undefined || raw.trim().length === 0) return options.fallback
  if (!/^\d{1,9}$/.test(raw.trim())) {
    throw new ApiError(400, 'invalid_query', `The "${key}" query parameter is not valid.`)
  }
  const value = Number.parseInt(raw, 10)
  if (value < 1) {
    throw new ApiError(400, 'invalid_query', `The "${key}" query parameter is not valid.`)
  }
  const max = options.max ?? Number.MAX_SAFE_INTEGER
  return Math.min(value, max)
}

const THREAD_ID_PATTERN = /^(?:th_)?[A-Za-z0-9_-]{20,80}$/

/** Read and validate the opaque `:threadId` route param (URL-safe hash). */
export function readThreadId(params: unknown): string {
  const value = readParam(params, 'threadId')
  if (value === undefined || !THREAD_ID_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_thread_id', 'The review thread id is not valid.')
  }
  return value
}

/** Read and validate the `:commentId` route param for review comments. */
export function readCommentId(params: unknown): number {
  const value = readParam(params, 'commentId')
  if (value === undefined || !/^\d{1,15}$/.test(value)) {
    throw new ApiError(400, 'invalid_comment_id', 'The review comment id is not valid.')
  }
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new ApiError(400, 'invalid_comment_id', 'The review comment id is not valid.')
  }
  return number
}

const USER_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** Validate a public Forgejo user/org login used in `/api/users/:login`. */
export function assertUserLogin(value: unknown): string {
  if (typeof value !== 'string' || !USER_LOGIN_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_login', 'The user login is not valid.')
  }
  return value
}
