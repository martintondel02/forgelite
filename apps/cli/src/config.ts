/**
 * Environment parsing and validation.
 *
 * Everything here is pure: functions take an environment object so tests can
 * exercise validation without touching `process.env`. Error messages name the
 * offending variable but never echo its value (tokens and credential-bearing
 * URLs must not leak).
 */

import { ConfigError } from './errors.ts'
import type { Connection, GitAuth, RawEnv } from './types.ts'

/** Same bounds as the BFF repo schema. */
export const REPO_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** Safe branch/topic characters accepted by the BFF plus git ref shape checks. */
export const BRANCH_CHARACTERS = /^[A-Za-z0-9._/@+-]+$/
export const MAX_BRANCH_LENGTH = 200

/** Client-side guard for task ids used in paths and usage records. */
export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/** Printable ASCII, no whitespace: the shape of a Bearer PAT. */
export const TOKEN_PATTERN = /^[\x21-\x7e]+$/

/** Any Unicode control character (newlines, NUL, DEL, C1). */
export const CONTROL_CHARACTERS = /[\p{Cc}]/u

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value)
}

export function isSafeRepoName(value: string): boolean {
  return REPO_PATTERN.test(value)
}

export function isSafeTaskId(value: string): boolean {
  return TASK_ID_PATTERN.test(value)
}

export function isSafeBranchName(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= MAX_BRANCH_LENGTH &&
    BRANCH_CHARACTERS.test(value) &&
    !value.startsWith('-') &&
    !value.startsWith('.') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.endsWith('.') &&
    !value.endsWith('.lock') &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.includes('@{') &&
    value !== '@'
  )
}

/** Topic is one safe path component in `refs/for/<base>/<topic>`. */
export function isSafeTopic(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= 80 &&
    /^[A-Za-z0-9._-]+$/.test(value) &&
    !value.startsWith('.') &&
    !value.endsWith('.') &&
    !value.includes('..') &&
    !value.endsWith('.lock')
  )
}

export function isSafeAgentName(value: string): boolean {
  return value.length >= 1 && value.length <= 60 && !hasControlCharacters(value)
}

/** `1` and `true` (case-insensitive, trimmed) are the documented truthy values. */
export function readTruthyEnv(env: RawEnv, name: string): boolean {
  const raw = env[name]
  if (raw === undefined) return false
  const normalized = raw.trim().toLowerCase()
  return normalized === '1' || normalized === 'true'
}

/**
 * Validate and normalize an http(s) base URL. Rejects credentials, query
 * strings and fragments (all would be surprising when paths are appended) and
 * strips trailing slashes.
 */
export function normalizeHttpUrl(rawValue: string, variableName: string): string {
  const value = rawValue.trim()
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ConfigError(
      `${variableName} must be a valid http(s) URL, for example https://app.example.com.`,
    )
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`${variableName} must use http:// or https://.`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigError(
      `${variableName} must not contain credentials; use OPENGIT_TOKEN instead.`,
    )
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new ConfigError(`${variableName} must not include a query string or fragment.`)
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${path}`
}

export function validateAgentName(value: string, source: string): string {
  const name = value.trim()
  if (name.length < 1 || name.length > 60) {
    throw new ConfigError(`${source} must be 1-60 characters long.`)
  }
  if (hasControlCharacters(name)) {
    throw new ConfigError(`${source} must not contain control characters.`)
  }
  return name
}

/**
 * Resolve the agent name: `--agent` overrides `OPENGIT_AGENT`. An invalid env
 * value fails loudly instead of silently misattributing usage (a valid flag
 * override wins).
 */
export function resolveAgentName(env: RawEnv, flagValue: string | undefined): string | undefined {
  if (flagValue !== undefined) return validateAgentName(flagValue, '--agent')
  const raw = env.OPENGIT_AGENT
  if (raw === undefined || raw === '') return undefined
  return validateAgentName(raw, 'OPENGIT_AGENT')
}

function missingConnectionMessage(names: string[]): string {
  const detail = names
    .map((name) => {
      if (name === 'OPENGIT_URL') {
        return 'OPENGIT_URL is the OpenGit app URL, for example https://app.example.com'
      }
      return 'OPENGIT_TOKEN is a Forgejo personal access token from the Agents page'
    })
    .join('; ')
  const noun = names.length === 1 ? 'variable' : 'variables'
  return `Missing required environment ${noun}: ${names.join(', ')}. ${detail}.`
}

/** Read and validate the token value (trimmed); undefined when unset/blank. */
export function resolveTokenValue(env: RawEnv): string | undefined {
  const raw = env.OPENGIT_TOKEN
  if (raw === undefined) return undefined
  const token = raw.trim()
  if (token === '') return undefined
  if (!TOKEN_PATTERN.test(token)) {
    throw new ConfigError(
      'OPENGIT_TOKEN contains invalid characters (expected a single-line personal access token without whitespace).',
    )
  }
  return token
}

/**
 * Resolve the BFF connection. With `require: true`, missing or invalid values
 * throw actionable errors; with `require: false`, an incomplete pair returns
 * undefined (used for best-effort usage reporting and server-less git commands).
 */
export function resolveConnection(
  env: RawEnv,
  options: { require: boolean },
): Connection | undefined {
  const rawUrl = (env.OPENGIT_URL ?? '').trim()
  const token = resolveTokenValue(env)
  const missing: string[] = []
  if (rawUrl === '') missing.push('OPENGIT_URL')
  if (token === undefined) missing.push('OPENGIT_TOKEN')
  if (options.require && missing.length > 0) {
    throw new ConfigError(missingConnectionMessage(missing))
  }
  if (rawUrl === '' || token === undefined) return undefined
  const url = normalizeHttpUrl(rawUrl, 'OPENGIT_URL')
  return { url, token }
}

/** Validate OPENGIT_GIT_URL; required only for clone. */
export function resolveGitUrl(
  env: RawEnv,
  options: { require: boolean },
): string | undefined {
  const raw = (env.OPENGIT_GIT_URL ?? '').trim()
  if (raw === '') {
    if (options.require) {
      throw new ConfigError(
        'Missing required environment variable: OPENGIT_GIT_URL. Set OPENGIT_GIT_URL to the Git host base URL, for example https://git.example.com.',
      )
    }
    return undefined
  }
  return normalizeHttpUrl(raw, 'OPENGIT_GIT_URL')
}

/** Validate an optional `owner/name` setting. */
export function resolveRepoEnv(env: RawEnv): string | undefined {
  const raw = (env.OPENGIT_REPO ?? '').trim()
  if (raw === '') return undefined
  if (!isSafeRepoName(raw)) {
    throw new ConfigError('OPENGIT_REPO must be "owner/name" using safe repository name characters.')
  }
  return raw
}

/** Validate the optional task id override. */
export function resolveTaskIdEnv(env: RawEnv): string | undefined {
  const raw = (env.OPENGIT_TASK_ID ?? '').trim()
  if (raw === '') return undefined
  if (!isSafeTaskId(raw)) {
    throw new ConfigError('OPENGIT_TASK_ID is not a valid task id.')
  }
  return raw
}

/** Validate the optional git HTTP username. */
export function resolveGitUserName(env: RawEnv): string | undefined {
  const raw = env.OPENGIT_USER
  if (raw === undefined) return undefined
  const user = raw.trim()
  if (user === '') return undefined
  if (hasControlCharacters(user)) {
    throw new ConfigError('OPENGIT_USER must not contain control characters.')
  }
  return user
}

/**
 * Auth inputs for git HTTP. The helper itself only references `$OPENGIT_USER`
 * and `$OPENGIT_TOKEN`; the values are passed in the child environment, never
 * in argv, URLs or files.
 */
export function resolveGitAuth(
  env: RawEnv,
  options: { requireToken?: boolean } = {},
): GitAuth {
  const token = resolveTokenValue(env)
  if (options.requireToken === true && token === undefined) {
    throw new ConfigError(
      'Missing required environment variable: OPENGIT_TOKEN. Set OPENGIT_TOKEN to a Forgejo personal access token.',
    )
  }
  const user = resolveGitUserName(env)
  const auth: GitAuth = {}
  if (user !== undefined) auth.user = user
  if (token !== undefined) auth.token = token
  return auth
}

export function isNoUsage(
  env: RawEnv,
  noUsageFlag: boolean,
): boolean {
  return noUsageFlag || readTruthyEnv(env, 'OPENGIT_NO_USAGE')
}

export function isDebug(env: RawEnv): boolean {
  return readTruthyEnv(env, 'OPENGIT_DEBUG')
}
