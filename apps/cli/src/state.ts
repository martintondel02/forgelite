/**
 * Local task state in `<git-dir>/opengit/state.json`.
 *
 * The file contains only `{taskId?, repo?, base?, topic?, branch?, prNumber?}`
 * and is written atomically with mode 0600. It never stores the token, the
 * user or the server URL. Missing/unreadable/corrupt files are tolerated.
 */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  isSafeBranchName,
  isSafeRepoName,
  isSafeTaskId,
  isSafeTopic,
} from './config.ts'
import type { OpengitState, RawEnv } from './types.ts'

export interface StateLocation {
  gitDir: string
  file: string
}

export interface StateRead extends StateLocation {
  state: OpengitState
  /** Explanation when the file existed but could not be fully used. */
  warning: string | undefined
  existed: boolean
}

function childEnvFrom(env: RawEnv): Record<string, string> {
  const output: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) output[key] = value
  }
  return output
}

function readGitDir(cwd: string, env: RawEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['rev-parse', '--git-dir'],
      { cwd, env: childEnvFrom(env), encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error !== null) {
          resolve(null)
          return
        }
        const value = String(stdout ?? '').trim()
        resolve(value === '' ? null : value)
      },
    )
  })
}

/** Locate the state file via `git rev-parse --git-dir`; null outside git. */
export async function locateState(cwd: string, env: RawEnv): Promise<StateLocation | null> {
  const rawGitDir = await readGitDir(cwd, env)
  if (rawGitDir === null) return null
  const gitDir = path.resolve(cwd, rawGitDir)
  return { gitDir, file: path.join(gitDir, 'opengit', 'state.json') }
}

function parseStateValue(value: unknown): { state: OpengitState; warned: boolean } {
  const state: OpengitState = {}
  let warned = false
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { state, warned: true }
  }
  const record = value as Record<string, unknown>
  const strings: Array<[keyof OpengitState, (input: string) => boolean]> = [
    ['taskId', isSafeTaskId],
    ['repo', isSafeRepoName],
    ['base', isSafeBranchName],
    ['topic', isSafeTopic],
    ['branch', isSafeBranchName],
  ]
  for (const [key, isValid] of strings) {
    const raw = record[key]
    if (raw === undefined) continue
    if (typeof raw === 'string' && isValid(raw)) {
      if (key === 'taskId') state.taskId = raw
      else if (key === 'repo') state.repo = raw
      else if (key === 'base') state.base = raw
      else if (key === 'topic') state.topic = raw
      else state.branch = raw
    } else {
      warned = true
    }
  }
  const prNumber = record.prNumber
  if (prNumber !== undefined) {
    if (
      typeof prNumber === 'number' &&
      Number.isInteger(prNumber) &&
      prNumber >= 1 &&
      prNumber <= 9_999_999
    ) {
      state.prNumber = prNumber
    } else {
      warned = true
    }
  }
  return { state, warned }
}

/**
 * Read the local state. Returns null outside a git repository. A missing file
 * yields an empty state; a corrupt file yields an empty state plus a warning
 * (never the file's contents, which could contain anything).
 */
export async function readState(cwd: string, env: RawEnv): Promise<StateRead | null> {
  const location = await locateState(cwd, env)
  if (location === null) return null
  let text: string
  try {
    text = await fs.readFile(location.file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { ...location, state: {}, warning: undefined, existed: false }
    }
    return {
      ...location,
      state: {},
      warning: `Could not read local state file ${location.file}; ignoring it.`,
      existed: true,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return {
      ...location,
      state: {},
      warning: `Ignoring corrupt local state file ${location.file}.`,
      existed: true,
    }
  }
  const { state, warned } = parseStateValue(parsed)
  return {
    ...location,
    state,
    warning: warned ? `Ignoring invalid fields in local state file ${location.file}.` : undefined,
    existed: true,
  }
}

function serializeState(state: OpengitState): string {
  const output: OpengitState = {}
  if (state.taskId !== undefined) output.taskId = state.taskId
  if (state.repo !== undefined) output.repo = state.repo
  if (state.base !== undefined) output.base = state.base
  if (state.topic !== undefined) output.topic = state.topic
  if (state.branch !== undefined) output.branch = state.branch
  if (state.prNumber !== undefined) output.prNumber = state.prNumber
  return `${JSON.stringify(output, null, 2)}\n`
}

/** Atomically write the state file (tmp + rename) with mode 0600. */
export async function writeState(location: StateLocation, state: OpengitState): Promise<void> {
  const directory = path.dirname(location.file)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = `${location.file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.writeFile(temporary, serializeState(state), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await fs.chmod(temporary, 0o600)
    await fs.rename(temporary, location.file)
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined)
    throw error
  }
}

/** Remove the state file (idempotent); the `.git/opengit` directory may remain. */
export async function deleteState(location: StateLocation): Promise<void> {
  try {
    await fs.unlink(location.file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
