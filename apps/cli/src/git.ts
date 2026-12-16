/**
 * Git helpers: argv builders, process execution, repository inference and
 * AGit push/PR helpers.
 *
 * The token never appears in argv or in a URL. The credential helper is a
 * one-shot `-c credential.helper=...` entry whose command only refers to the
 * `OPENGIT_USER` and `OPENGIT_TOKEN` environment variables; the values are
 * inherited by the child git process. `GIT_TERMINAL_PROMPT=0` prevents git
 * from prompting.
 */

import { execFile } from 'node:child_process'
import { hasControlCharacters, isSafeBranchName, isSafeRepoName } from './config.ts'
import type { RawEnv } from './types.ts'

export const CREDENTIAL_HELPER =
  '!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f'

export interface GitResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Convert the CLI env object into a child-process environment. */
export function toChildEnv(
  env: RawEnv,
  overrides: Record<string, string> = {},
): Record<string, string> {
  const output: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) output[key] = value
  }
  for (const [key, value] of Object.entries(overrides)) output[key] = value
  return output
}

/**
 * Child environment for git. When auth is supplied, export the trimmed token
 * and username under the exact names the credential helper reads. If no user
 * is configured, `opengit` is used as the HTTP basic username: Forgejo accepts
 * a PAT as the password with any username.
 */
export function buildGitEnv(
  env: RawEnv,
  auth?: { token?: string; user?: string },
): Record<string, string> {
  const overrides: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' }
  if (auth?.token !== undefined && auth.token.length > 0) {
    overrides.OPENGIT_TOKEN = auth.token
    overrides.OPENGIT_USER =
      auth.user !== undefined && auth.user.length > 0 ? auth.user : 'opengit'
  } else if (auth?.user !== undefined && auth.user.length > 0) {
    overrides.OPENGIT_USER = auth.user
  }
  return toChildEnv(env, overrides)
}

export interface RunGitOptions {
  cwd: string
  env: Record<string, string>
  maxBuffer?: number
}

/** Run git with an argv array (no shell). Never rejects for non-zero exits. */
export function runGit(args: readonly string[], options: RunGitOptions): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      args.slice(),
      {
        cwd: options.cwd,
        env: options.env,
        encoding: 'utf8',
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const stdoutText = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const stderrText = typeof stderr === 'string' ? stderr : String(stderr ?? '')
        if (error === null) {
          resolve({ stdout: stdoutText, stderr: stderrText, exitCode: 0 })
          return
        }
        const rawCode = (error as NodeJS.ErrnoException).code
        const exitCode =
          typeof rawCode === 'number' ? rawCode : rawCode === 'ENOENT' ? 127 : 1
        const fallback = exitCode === 127 ? 'git executable not found on PATH.' : ''
        resolve({
          stdout: stdoutText,
          stderr: stderrText.length > 0 ? stderrText : fallback,
          exitCode,
        })
      },
    )
    // Closed stdin guarantees git cannot wait for interactive input.
    child.stdin?.end()
  })
}

export interface CloneArgsOptions {
  url: string
  dir?: string
  useCredentials: boolean
}

/** `git [-c credential.helper=...] clone -- <url> [dir]` (token never here). */
export function buildCloneArgs(options: CloneArgsOptions): string[] {
  const args: string[] = []
  if (options.useCredentials) args.push('-c', `credential.helper=${CREDENTIAL_HELPER}`)
  args.push('clone', '--', options.url)
  if (options.dir !== undefined) args.push(options.dir)
  return args
}

export interface AgitPushOptions {
  remote: string
  base: string
  topic: string
  title: string
  description?: string
  force?: boolean
  useCredentials: boolean
}

export function agitRefspec(base: string, topic: string): string {
  return `HEAD:refs/for/${base}/${topic}`
}

/**
 * Encode a PR description for AGit push options. Empty descriptions are
 * omitted; multiline descriptions are base64-encoded with the `{base64}`
 * marker on a single line, per the Forgejo AGit documentation.
 */
export function encodeAgitDescription(
  description: string | undefined,
): string | undefined {
  if (description === undefined || description === '') return undefined
  if (/[\r\n]/.test(description)) {
    return `{base64}${Buffer.from(description, 'utf8').toString('base64')}`
  }
  return description
}

/** Build the AGit push argv. `--force` is never passed to git itself. */
export function buildAgitPushArgs(options: AgitPushOptions): string[] {
  const args: string[] = []
  if (options.useCredentials) args.push('-c', `credential.helper=${CREDENTIAL_HELPER}`)
  args.push('push', options.remote, agitRefspec(options.base, options.topic))
  args.push('-o', `title=${options.title}`)
  const description = encodeAgitDescription(options.description)
  if (description !== undefined) args.push('-o', `description=${description}`)
  if (options.force === true) args.push('-o', 'force-push=true')
  return args
}

/** Extract the PR number from AGit/git output containing `/pulls/<n>`. */
export function parsePrNumber(output: string): number | null {
  const match = /\/pulls\/(\d+)/.exec(output)
  if (match === null) return null
  const value = Number(match[1])
  if (!Number.isSafeInteger(value) || value < 1) return null
  return value
}

/**
 * Sanitize a branch/topic into one safe AGit topic component:
 * `[A-Za-z0-9._-]`, non-empty (returns '' when nothing safe remains), max 80.
 */
export function sanitizeTopic(input: string): string {
  let value = input.trim()
  value = value.replace(/[^A-Za-z0-9._-]+/g, '-')
  value = value.replace(/\.{2,}/g, '-')
  value = value.replace(/-{2,}/g, '-')
  value = value.replace(/^[-.]+/, '').replace(/[-.]+$/, '')
  if (value.length > 80) value = value.slice(0, 80).replace(/[-.]+$/, '')
  while (value.endsWith('.lock')) value = value.slice(0, -5).replace(/[-.]+$/, '')
  if (value === '.' || value === '..') return ''
  return value
}

/** Generated fallback topic when no usable branch/topic is available. */
export function generateTopic(now: number = Date.now()): string {
  return `opengit-${now.toString(36)}`
}

export interface CommitArgsOptions {
  messages: string[]
  all?: boolean
  paths?: string[]
}

/** Build `git commit [-m msg]... [-a] [-- path...]`. */
export function buildCommitArgs(options: CommitArgsOptions): string[] {
  const args: string[] = ['commit']
  for (const message of options.messages) args.push('-m', message)
  if (options.all === true) args.push('-a')
  if (options.paths !== undefined && options.paths.length > 0) {
    args.push('--', ...options.paths)
  }
  return args
}

/** True when any message already has an `OpenGit-Agent: <name>` trailer line. */
export function hasAgentTrailer(messages: readonly string[], agentName: string): boolean {
  const escaped = agentName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^[ \\t]*OpenGit-Agent:[ \\t]*${escaped}[ \\t\\r]*$`, 'm')
  return messages.some((message) => pattern.test(message))
}

/**
 * Append the agent trailer as an extra `-m` unless a trailer for the same
 * agent is already present in the supplied messages.
 */
export function buildCommitMessages(messages: readonly string[], agentName: string | undefined): string[] {
  const output = messages.slice()
  if (agentName !== undefined && !hasAgentTrailer(output, agentName)) {
    output.push(`OpenGit-Agent: ${agentName}`)
  }
  return output
}

/** Parse `owner/name` from an http(s)/ssh/scp-style remote URL. */
export function parseRepoFromRemoteUrl(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim()
  if (trimmed === '') return undefined
  let repoPath: string | undefined
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return undefined
    }
    // Local file URLs/paths have no host and are not useful for inference.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') {
      return undefined
    }
    repoPath = parsed.pathname
  } else {
    const scp = /^(?:[^@\s/:]+@)?[^:\s/]+:(.+)$/.exec(trimmed)
    if (scp === null) return undefined
    repoPath = scp[1]
  }
  if (repoPath === undefined) return undefined
  const segments = repoPath.split('/').filter((segment) => segment.length > 0)
  if (segments.length < 2) return undefined
  let owner = segments[segments.length - 2] ?? ''
  let name = segments[segments.length - 1] ?? ''
  try {
    owner = decodeURIComponent(owner)
    name = decodeURIComponent(name)
  } catch {
    return undefined
  }
  if (name.endsWith('.git')) name = name.slice(0, -4)
  const repo = `${owner}/${name}`
  return isSafeRepoName(repo) ? repo : undefined
}

/** `git remote get-url <remote>` -> owner/name, if it can be inferred. */
export async function inferRepoFromRemote(
  cwd: string,
  env: RawEnv,
  remote = 'origin',
): Promise<string | undefined> {
  const result = await runGit(['remote', 'get-url', remote], {
    cwd,
    env: buildGitEnv(env),
  })
  if (result.exitCode !== 0) return undefined
  return parseRepoFromRemoteUrl(result.stdout.trim())
}

/** Read one git config value (local + global + system); undefined when unset. */
export async function getGitConfigValue(
  cwd: string,
  env: RawEnv,
  key: string,
): Promise<string | undefined> {
  const result = await runGit(['config', '--get', key], { cwd, env: buildGitEnv(env) })
  if (result.exitCode !== 0) return undefined
  const value = result.stdout.trim()
  return value.length > 0 ? value : undefined
}

/**
 * Fallback commit identity for agents on fresh machines without a git
 * user.name/user.email. Derived from OPENGIT_USER (or "opengit") and the Git
 * host's Forgejo noreply address; OPENGIT_EMAIL overrides the address. Never
 * involves the token.
 */
export function fallbackGitIdentity(env: RawEnv): { name: string; email: string } {
  const configured = (env.OPENGIT_USER ?? '').trim()
  // Reject control characters/whitespace-only names rather than writing them
  // into git config or argv; an unusable value falls back to "opengit".
  const name = configured.length > 0 && !hasControlCharacters(configured) ? configured : 'opengit'
  let host = 'opengit.local'
  if (env.OPENGIT_GIT_URL !== undefined) {
    try {
      host = new URL(env.OPENGIT_GIT_URL).hostname || host
    } catch {
      /* keep the safe default */
    }
  }
  const emailOverride = (env.OPENGIT_EMAIL ?? '').trim()
  const safeEmail =
    emailOverride.length > 0 &&
    !hasControlCharacters(emailOverride) &&
    !/\s/.test(emailOverride)
      ? emailOverride
      : undefined
  return { name, email: safeEmail ?? `${name}@noreply.${host}` }
}

/**
 * Configure a repository-local fallback identity after `opengit clone` when
 * the user has no git identity configured. Existing (global/local) values are
 * preserved; only missing fields are set locally.
 */
export async function ensureLocalGitIdentity(cwd: string, env: RawEnv): Promise<void> {
  const identity = fallbackGitIdentity(env)
  const envForGit = buildGitEnv(env)
  if ((await getGitConfigValue(cwd, env, 'user.name')) === undefined) {
    await runGit(['config', 'user.name', identity.name], { cwd, env: envForGit })
  }
  if ((await getGitConfigValue(cwd, env, 'user.email')) === undefined) {
    await runGit(['config', 'user.email', identity.email], { cwd, env: envForGit })
  }
}

/** Current branch name, or undefined on a detached HEAD. */
export async function getCurrentBranch(cwd: string, env: RawEnv): Promise<string | undefined> {
  const result = await runGit(['symbolic-ref', '--short', 'HEAD'], {
    cwd,
    env: buildGitEnv(env),
  })
  if (result.exitCode !== 0) return undefined
  const branch = result.stdout.trim()
  return isSafeBranchName(branch) ? branch : undefined
}

/** Default branch from `<remote>/HEAD`, without the `<remote>/` prefix. */
export async function getDefaultBase(
  cwd: string,
  env: RawEnv,
  remote = 'origin',
): Promise<string | undefined> {
  const result = await runGit(['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`], {
    cwd,
    env: buildGitEnv(env),
  })
  if (result.exitCode !== 0) return undefined
  const ref = result.stdout.trim()
  const prefix = `${remote}/`
  const base = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref
  return isSafeBranchName(base) ? base : undefined
}


