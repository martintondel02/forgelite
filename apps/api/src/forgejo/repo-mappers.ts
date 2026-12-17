import type {
  RepoBranchSummary,
  RepoCommitChangedFile,
  RepoCommitFileStatus,
  RepoCommitStats,
  RepoCommitSummary,
  RepoGeneralSettings,
  RepoOwner,
} from '@opengit/shared'
import type {
  ForgejoBranch,
  ForgejoCommitFile,
  ForgejoCommitListItem,
  ForgejoOrganization,
  ForgejoRepository,
} from './types.js'
import { nonEmptyString } from './mappers.js'

/**
 * Forgejo → shared contract mapping for repository management, commit history
 * and branch compare. The shared contracts are TypeScript-only source, so this
 * module must only type-import them; the compiled output has no runtime
 * dependency on the shared package.
 */

const OWNER_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/**
 * Map a `GET /user/orgs` entry. Forgejo exposes the organization login as
 * `username` (not `login`); invalid or missing logins are skipped rather than
 * allowed to reach a URL path.
 */
export function toRepoOwnerFromOrg(raw: ForgejoOrganization): RepoOwner | null {
  const login = nonEmptyString(raw.username)
  if (login === null || !OWNER_LOGIN_PATTERN.test(login)) return null
  return {
    login,
    type: 'organization',
    avatarUrl: nonEmptyString(raw.avatar_url) ?? '',
  }
}

/** Map a Forgejo branch DTO to the shared branch summary (drops unusable rows). */
export function toRepoBranchSummary(raw: ForgejoBranch): RepoBranchSummary | null {
  const name = nonEmptyString(raw.name)
  const sha = nonEmptyString(raw.commit?.id)
  if (name === null || sha === null) return null
  return {
    name,
    sha,
    isProtected: raw.protected === true,
    updatedAt: nonEmptyString(raw.commit?.timestamp),
  }
}

/**
 * Map repository general settings. `has_issues`/`has_pull_requests` default to
 * enabled when Forgejo omits them (the API omits them only on old fixtures);
 * an empty description/website is transported as `null`.
 */
export function toRepoGeneralSettings(raw: ForgejoRepository): RepoGeneralSettings {
  const owner = nonEmptyString(raw.owner?.login) ?? 'unknown'
  const name = nonEmptyString(raw.name) ?? 'unknown'
  return {
    owner,
    name,
    fullName: nonEmptyString(raw.full_name) ?? `${owner}/${name}`,
    description: nonEmptyString(raw.description),
    website: nonEmptyString(raw.website),
    private: raw.private === true,
    archived: raw.archived === true,
    defaultBranch: nonEmptyString(raw.default_branch) ?? 'main',
    hasIssues: raw.has_issues !== false,
    hasPullRequests: raw.has_pull_requests !== false,
    canAdmin: raw.permissions?.admin === true,
    updatedAt: nonEmptyString(raw.updated_at) ?? '',
  }
}

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const truncated = Math.trunc(value)
  return Number.isSafeInteger(truncated) ? truncated : null
}

/** Only accept a complete, numeric Forgejo `stats` object; otherwise `null`. */
function toCommitStats(value: unknown): RepoCommitStats | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const additions = toNonNegativeInt(record.additions)
  const deletions = toNonNegativeInt(record.deletions)
  const total = toNonNegativeInt(record.total)
  if (additions === null || deletions === null || total === null) return null
  return { additions, deletions, total }
}

const KNOWN_FILE_STATUSES = new Set<RepoCommitFileStatus>([
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'changed',
  'unknown',
])

/** Normalize Forgejo/Git file statuses (`removed` → `deleted`, etc.). */
export function normalizeCommitFileStatus(value: unknown): RepoCommitFileStatus {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (KNOWN_FILE_STATUSES.has(raw as RepoCommitFileStatus)) {
    return raw as RepoCommitFileStatus
  }
  switch (raw) {
    case 'add':
      return 'added'
    case 'modify':
      return 'modified'
    case 'remove':
    case 'removed':
    case 'delete':
      return 'deleted'
    case 'rename':
      return 'renamed'
    case 'copy':
      return 'copied'
    default:
      return 'unknown'
  }
}

/**
 * Dedupe Forgejo file entries to one row per path (the compare route resolves
 * duplicated per-commit compare entries against base/head existence before
 * calling this helper; commit `files` are already unique). When duplicates do
 * reach here, prefer the status that best describes a change (Added beats
 * Modified, Deleted beats Modified, and so on).
 */
const CHANGED_FILE_STATUS_PRIORITY: Record<RepoCommitFileStatus, number> = {
  added: 6,
  deleted: 5,
  renamed: 4,
  copied: 3,
  modified: 2,
  changed: 1,
  unknown: 0,
}

/** Map Forgejo's `files: [{filename, status}]` to the shared path/status shape. */
export function toRepoChangedFiles(
  files: readonly ForgejoCommitFile[] | null | undefined,
): RepoCommitChangedFile[] {
  if (!Array.isArray(files)) return []
  const byPath = new Map<string, RepoCommitFileStatus>()
  for (const file of files) {
    const path = nonEmptyString(file?.filename)
    if (path === null) continue
    const status = normalizeCommitFileStatus(file?.status)
    const existing = byPath.get(path)
    if (
      existing === undefined ||
      CHANGED_FILE_STATUS_PRIORITY[status] > CHANGED_FILE_STATUS_PRIORITY[existing]
    ) {
      byPath.set(path, status)
    }
  }
  return [...byPath.entries()].map(([path, status]) => ({ path, status }))
}

/**
 * Map a Forgejo commit (list, detail, compare or PR commits) to the shared
 * commit summary. Returns `null` only when the commit has no stable SHA.
 */
export function toRepoCommitSummary(
  raw: ForgejoCommitListItem,
  owner: string,
  repo: string,
): RepoCommitSummary | null {
  const sha = nonEmptyString(raw.sha)
  if (sha === null) return null

  const rawMessage = typeof raw.commit?.message === 'string' ? raw.commit.message : ''
  const lines = rawMessage.replace(/\r\n?/g, '\n').split('\n')
  const message = (lines[0] ?? '').trim()
  const body = lines.slice(1).join('\n').trim()

  const parents = Array.isArray(raw.parents)
    ? raw.parents
        .map((parent) => nonEmptyString(parent?.sha))
        .filter((parentSha): parentSha is string => parentSha !== null)
    : []

  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    body,
    authorName:
      nonEmptyString(raw.commit?.author?.name) ??
      nonEmptyString(raw.author?.login) ??
      nonEmptyString(raw.commit?.committer?.name) ??
      'unknown',
    authorEmail: nonEmptyString(raw.commit?.author?.email) ?? '',
    authorLogin: nonEmptyString(raw.author?.login),
    avatarUrl: nonEmptyString(raw.author?.avatar_url),
    committedAt:
      nonEmptyString(raw.commit?.author?.date) ??
      nonEmptyString(raw.commit?.committer?.date) ??
      nonEmptyString(raw.created) ??
      null,
    verified: raw.commit?.verification?.verified === true,
    parents,
    stats: toCommitStats(raw.stats),
    href: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${encodeURIComponent(sha)}`,
  }
}
