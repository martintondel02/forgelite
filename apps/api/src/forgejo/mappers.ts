import type {
  ActivityItem,
  FileResponse,
  ForgeLiteUser,
  RepoOwner,
  RepoSummary,
  TreeEntry,
} from '@forgelite/shared'
import type {
  BranchInfo,
  CommitInfo,
  NotificationItem,
  TagInfo,
} from '../types.js'
import {
  buildCloneUrls,
  repoFullName as joinRepoFullName,
  splitRepoFullName,
  toAppRelativePath,
  type CloneUrlSettings,
} from '../lib/url.js'
import { decodeUtf8, detectLanguage, looksBinary } from '../lib/language.js'
import type {
  ForgejoBranch,
  ForgejoCommitListItem,
  ForgejoContentEntry,
  ForgejoFileContent,
  ForgejoIssueSearchItem,
  ForgejoTag,
  ForgejoUser,
  ForgejoActionRun,
  ForgejoNotificationThread,
} from './types.js'

/** Forgejo run statuses that count as "active" for dashboard stats. */
export const ACTIVE_RUN_STATUSES = new Set(['running', 'queued', 'waiting', 'in_progress', 'blocked'])

export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function toForgeLiteUser(
  user: ForgejoUser | null | undefined,
  fallback?: { login?: string; name?: string; email?: string; avatarUrl?: string },
): ForgeLiteUser {
  const login = nonEmptyString(user?.login) ?? nonEmptyString(fallback?.login) ?? 'unknown'
  const name = nonEmptyString(user?.full_name) ?? nonEmptyString(fallback?.name) ?? login
  const email = nonEmptyString(user?.email) ?? nonEmptyString(fallback?.email)
  const avatarUrl = nonEmptyString(user?.avatar_url) ?? nonEmptyString(fallback?.avatarUrl) ?? ''
  return {
    login,
    name,
    email,
    avatarUrl,
    isAdmin: user?.is_admin === true,
  }
}

export function toRepoOwner(user: ForgejoUser | null | undefined, type: 'user' | 'organization'): RepoOwner {
  const login = nonEmptyString(user?.login) ?? 'unknown'
  return {
    login,
    type,
    avatarUrl: nonEmptyString(user?.avatar_url) ?? '',
  }
}

export function toRepoSummary(
  raw: {
    id?: number
    owner?: ForgejoUser
    name?: string
    full_name?: string
    description?: string | null
    private?: boolean
    empty?: boolean
    default_branch?: string
    html_url?: string
    updated_at?: string
  },
  settings: CloneUrlSettings & { publicGitUrl: string },
  ownerType: 'user' | 'organization' = 'user',
): RepoSummary {
  const owner = toRepoOwner(raw.owner, ownerType)
  const name = nonEmptyString(raw.name) ?? 'unknown'
  const fullName = nonEmptyString(raw.full_name) ?? joinRepoFullName(owner.login, name)
  const { cloneUrl, sshUrl } = buildCloneUrls(settings, owner.login, name)
  return {
    id: typeof raw.id === 'number' ? raw.id : 0,
    owner,
    name,
    fullName,
    description: nonEmptyString(raw.description),
    private: raw.private === true,
    empty: raw.empty === true,
    defaultBranch: nonEmptyString(raw.default_branch) ?? 'main',
    htmlUrl: nonEmptyString(raw.html_url) ?? `${settings.publicGitUrl}/${fullName}`,
    cloneUrl,
    sshUrl,
    updatedAt: nonEmptyString(raw.updated_at) ?? '',
  }
}

const TREE_TYPE_BY_FORGEJO_TYPE: Record<string, TreeEntry['type']> = {
  file: 'file',
  blob: 'file',
  symlink: 'file',
  dir: 'dir',
  tree: 'dir',
  submodule: 'submodule',
  commit: 'submodule',
}

export function toTreeEntries(entries: readonly ForgejoContentEntry[]): TreeEntry[] {
  const mapped: TreeEntry[] = []
  for (const entry of entries) {
    const path = nonEmptyString(entry.path)
    const name = nonEmptyString(entry.name) ?? (path ? (path.split('/').pop() ?? path) : '')
    if (name.length === 0) continue
    const type = TREE_TYPE_BY_FORGEJO_TYPE[nonEmptyString(entry.type) ?? 'file'] ?? 'file'
    mapped.push({
      name,
      path: path ?? name,
      type,
      size: type === 'dir' ? null : typeof entry.size === 'number' ? entry.size : null,
      sha: nonEmptyString(entry.sha) ?? '',
    })
  }
  return mapped.sort((left, right) => {
    const leftRank = left.type === 'dir' ? 0 : 1
    const rightRank = right.type === 'dir' ? 0 : 1
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.name.localeCompare(right.name)
  })
}

export interface FileMappingInput {
  ref: string
  commitSha: string
  path: string
  raw: ForgejoFileContent
  rawUrl: string
  maxContentBytes: number
}

/** Map Forgejo contents metadata + base64 content to the shared FileResponse. */
export function toFileResponse(input: FileMappingInput): FileResponse {
  const { raw, path } = input
  const name = nonEmptyString(raw.name) ?? (path.split('/').pop() ?? path)
  const declaredSize = typeof raw.size === 'number' ? raw.size : null

  let buffer = Buffer.alloc(0)
  if (typeof raw.content === 'string' && raw.content.length > 0) {
    const encoding = (nonEmptyString(raw.encoding) ?? 'base64').toLowerCase()
    buffer =
      encoding === 'base64'
        ? Buffer.from(raw.content, 'base64')
        : Buffer.from(raw.content, 'utf8')
  }

  const size = declaredSize ?? buffer.byteLength
  const truncated = size > input.maxContentBytes || buffer.byteLength > input.maxContentBytes
  const binary = looksBinary(buffer)
  const content = truncated || binary ? null : decodeUtf8(buffer)

  return {
    ref: input.ref,
    commitSha: input.commitSha,
    path,
    name,
    size,
    language: detectLanguage(path),
    binary,
    truncated,
    content,
    rawUrl: input.rawUrl,
  }
}

export function toBranchInfo(raw: ForgejoBranch): BranchInfo | null {
  const name = nonEmptyString(raw.name)
  const sha = nonEmptyString(raw.commit?.id)
  if (!name || !sha) return null
  return {
    name,
    sha,
    isProtected: raw.protected === true,
    updatedAt: nonEmptyString(raw.commit?.timestamp),
  }
}

export function toTagInfo(raw: ForgejoTag): TagInfo | null {
  const name = nonEmptyString(raw.name)
  const sha = nonEmptyString(raw.commit?.sha) ?? nonEmptyString(raw.id)
  if (!name || !sha) return null
  return {
    name,
    sha,
    createdAt: nonEmptyString(raw.commit?.created),
  }
}

export function toCommitInfo(raw: ForgejoCommitListItem, owner: string, repo: string): CommitInfo | null {
  const sha = nonEmptyString(raw.sha)
  if (!sha) return null
  const message = nonEmptyString(raw.commit?.message) ?? ''
  const firstLine = message.split('\n')[0] ?? ''
  const author = raw.author ?? null
  const authorName = nonEmptyString(author?.login) ?? nonEmptyString(raw.commit?.author?.name) ?? 'unknown'
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message: firstLine,
    authorName,
    authorEmail: nonEmptyString(raw.commit?.author?.email) ?? '',
    authorLogin: nonEmptyString(author?.login),
    avatarUrl: nonEmptyString(author?.avatar_url),
    committedAt: nonEmptyString(raw.commit?.author?.date) ?? null,
    href: sha ? `/repos/${owner}/${repo}/commit/${sha}` : null,
  }
}

export function toActivityFromIssue(
  raw: ForgejoIssueSearchItem,
  fallbackRepoFullName: string | null,
): ActivityItem | null {
  const number = typeof raw.number === 'number' ? raw.number : typeof raw.id === 'number' ? raw.id : null
  if (number === null) return null

  const repository =
    nonEmptyString(raw.repository?.full_name) ??
    toAppRelativePath(raw.html_url)?.split('/').slice(1, 3).join('/') ??
    fallbackRepoFullName
  const split = repository ? splitRepoFullName(repository) : null
  const owner = split?.owner ?? 'unknown'
  const repo = split?.repo ?? 'unknown'
  const fullName = split ? joinRepoFullName(owner, repo) : (repository ?? 'unknown/unknown')

  const isPull = raw.pull_request !== undefined && raw.pull_request !== null
  const kind: ActivityItem['kind'] = isPull ? 'pull' : 'issue'
  const title = nonEmptyString(raw.title) ?? `#${number}`
  const createdAt = nonEmptyString(raw.updated_at) ?? nonEmptyString(raw.created_at) ?? new Date().toISOString()

  return {
    id: `issue:${fullName}#${number}`,
    kind,
    actor: toForgeLiteUser(raw.user ?? null),
    repo: fullName,
    title,
    detail: `#${number} · ${isPull ? 'pull request' : 'issue'}`,
    createdAt,
    href: isPull ? `/repos/${owner}/${repo}/pull/${number}` : `/repos/${owner}/${repo}/issues/${number}`,
  }
}

export function toActivityFromCommit(
  raw: ForgejoCommitListItem,
  owner: string,
  repo: string,
): ActivityItem | null {
  const sha = nonEmptyString(raw.sha)
  if (!sha) return null
  const fullName = joinRepoFullName(owner, repo)
  const message = nonEmptyString(raw.commit?.message) ?? ''
  const title = message.split('\n')[0] ?? ''
  if (title.length === 0) return null
  const authorName = nonEmptyString(raw.author?.login) ?? nonEmptyString(raw.commit?.author?.name) ?? 'unknown'
  return {
    id: `commit:${fullName}@${sha}`,
    kind: 'commit',
    actor: toForgeLiteUser(raw.author ?? null, {
      login: nonEmptyString(raw.commit?.author?.name) ?? 'unknown',
      name: nonEmptyString(raw.commit?.author?.name) ?? 'unknown',
      email: nonEmptyString(raw.commit?.author?.email) ?? undefined,
    }),
    repo: fullName,
    title,
    detail: `${sha.slice(0, 7)} · ${authorName}`,
    createdAt: nonEmptyString(raw.commit?.author?.date) ?? new Date().toISOString(),
    href: `/repos/${owner}/${repo}/commit/${sha}`,
  }
}

export function toActivityFromRun(
  raw: ForgejoActionRun,
  owner: string,
  repo: string,
): ActivityItem | null {
  const runId = typeof raw.id === 'number' ? raw.id : null
  if (runId === null) return null
  const actor = raw.trigger_user ?? raw.actor ?? null
  // Activity needs a real actor; skip runs whose trigger user is not exposed.
  if (!actor || nonEmptyString(actor.login) === null) return null
  const fullName = joinRepoFullName(owner, repo)
  const title = nonEmptyString(raw.display_title) ?? nonEmptyString(raw.name) ?? `Run #${runId}`
  const status = nonEmptyString(raw.status) ?? 'unknown'
  const event = nonEmptyString(raw.event)
  return {
    id: `run:${fullName}#${runId}`,
    kind: 'run',
    actor: toForgeLiteUser(actor),
    repo: fullName,
    title,
    detail: event ? `${event} · ${status}` : status,
    createdAt: nonEmptyString(raw.run_started_at) ?? nonEmptyString(raw.created_at) ?? new Date().toISOString(),
    href: `/repos/${owner}/${repo}/actions/runs/${runId}`,
  }
}

export function toNotificationItem(raw: ForgejoNotificationThread): NotificationItem | null {
  const id = typeof raw.id === 'number' ? String(raw.id) : nonEmptyString(raw.id as unknown as string)
  if (!id) return null
  const repository = raw.repository ?? null
  const repoOwner = nonEmptyString(repository?.owner?.login)
  const repoName = nonEmptyString(repository?.name)
  const repoFullName = nonEmptyString(repository?.full_name)
  const subject = raw.subject ?? {}
  const href =
    toAppRelativePath(subject.url) ??
    toAppRelativePath(repository?.html_url) ??
    (repoOwner && repoName ? `/repos/${repoOwner}/${repoName}` : '/')
  return {
    id,
    unread: raw.unread !== false,
    pinned: raw.pinned === true,
    subjectType: nonEmptyString(subject.type) ?? 'unknown',
    title: nonEmptyString(subject.title) ?? 'Notification',
    repoFullName,
    repoOwner,
    repoName,
    href,
    updatedAt: nonEmptyString(raw.updated_at) ?? new Date().toISOString(),
  }
}

/** Read nested object arrays without trusting upstream JSON shapes. */
export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}
