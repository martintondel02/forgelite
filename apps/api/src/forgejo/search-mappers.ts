import type { SearchResult } from '@forgelite/shared'
import type { ForgejoIssueSearchItem, ForgejoRepository, ForgejoUser } from './types.js'
import { nonEmptyString } from './mappers.js'
import { splitRepoFullName, toAppRelativePath } from '../lib/url.js'

/**
 * Mappers for the command-palette search aggregate.
 *
 * Search hits arrive in three different Forgejo envelopes (repository search,
 * issue search, user search). This module is the only place those raw payloads
 * are read; it drops elements it cannot identify instead of synthesising a
 * result, keeps every href app-relative, and never emits upstream HTML.
 */

/** Envelope used by Forgejo's search endpoints: `{ ok, data: [...] }` or a bare array. */
export function readSearchData(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value === 'object' && value !== null) {
    const data = (value as { data?: unknown }).data
    if (Array.isArray(data)) return data
  }
  return []
}

function enc(value: string): string {
  return encodeURIComponent(value)
}

/** `GET /repos/search` hit -> repository result. */
export function toRepositorySearchResult(raw: ForgejoRepository): SearchResult | null {
  if (typeof raw !== 'object' || raw === null) return null

  const ownerLogin = nonEmptyString(raw.owner?.login)
  const name = nonEmptyString(raw.name)
  const declaredFullName = nonEmptyString(raw.full_name)
  const candidate =
    declaredFullName ?? (ownerLogin !== null && name !== null ? `${ownerLogin}/${name}` : null)
  if (candidate === null) return null

  const split = splitRepoFullName(candidate)
  if (split === null) return null
  const { owner, repo } = split

  const result: SearchResult = {
    id: `repository:${candidate.toLowerCase()}`,
    kind: 'repository',
    title: candidate,
    href: `/repos/${enc(owner)}/${enc(repo)}`,
    meta: raw.private === true ? 'Private' : 'Public',
  }
  const description = nonEmptyString(raw.description)
  if (description !== null) result.subtitle = description
  const avatarUrl = nonEmptyString(raw.owner?.avatar_url)
  if (avatarUrl !== null) result.avatarUrl = avatarUrl
  return result
}

interface RepoIdentity {
  owner: string
  repo: string
  fullName: string
}

/** Resolve the repository of an issue-search hit from all the shapes Forgejo uses. */
function resolveIssueRepository(raw: ForgejoIssueSearchItem): RepoIdentity | null {
  const declaredFullName = nonEmptyString(raw.repository?.full_name)
  if (declaredFullName !== null) {
    const split = splitRepoFullName(declaredFullName)
    if (split !== null) return { ...split, fullName: declaredFullName }
  }

  const ownerLogin = nonEmptyString(raw.repository?.owner?.login)
  const name = nonEmptyString(raw.repository?.name)
  if (ownerLogin !== null && name !== null) {
    return { owner: ownerLogin, repo: name, fullName: `${ownerLogin}/${name}` }
  }

  // Last resort: derive `owner/repo` from the HTML URL path
  // (`/<owner>/<repo>/issues/<n>`). Anything else is dropped, not guessed.
  const path = toAppRelativePath(raw.html_url)
  if (path !== null) {
    const segments = path.split('/').filter((segment) => segment.length > 0)
    const owner = segments[0]
    const repo = segments[1]
    const marker = segments[2]
    if (
      owner !== undefined &&
      repo !== undefined &&
      (marker === 'issues' || marker === 'pulls' || marker === 'pull')
    ) {
      return { owner, repo, fullName: `${owner}/${repo}` }
    }
  }
  return null
}

/** `GET /repos/issues/search` hit -> issue or pull-request result. */
export function toIssueSearchResult(
  raw: ForgejoIssueSearchItem,
  kind: 'issue' | 'pull',
): SearchResult | null {
  if (typeof raw !== 'object' || raw === null) return null

  const repository = resolveIssueRepository(raw)
  if (repository === null) return null

  const number =
    typeof raw.number === 'number' && raw.number > 0
      ? raw.number
      : typeof raw.id === 'number' && raw.id > 0
        ? raw.id
        : null
  if (number === null) return null

  const title = nonEmptyString(raw.title)
  if (title === null) return null

  const state = nonEmptyString(raw.state)?.toLowerCase()
  const result: SearchResult = {
    id: `${kind}:${repository.fullName.toLowerCase()}#${number}`,
    kind,
    title,
    subtitle: `${repository.fullName}#${number}`,
    href:
      kind === 'pull'
        ? `/repos/${enc(repository.owner)}/${enc(repository.repo)}/pull/${number}`
        : `/repos/${enc(repository.owner)}/${enc(repository.repo)}/issues/${number}`,
  }
  if (state === 'closed') result.meta = 'Closed'
  else if (state === 'open') result.meta = 'Open'
  return result
}

/** `GET /users/search` hit -> person result. */
export function toUserSearchResult(raw: ForgejoUser): SearchResult | null {
  if (typeof raw !== 'object' || raw === null) return null
  const login = nonEmptyString(raw.login)
  if (login === null) return null

  const result: SearchResult = {
    id: `user:${login.toLowerCase()}`,
    kind: 'user',
    title: nonEmptyString(raw.full_name) ?? login,
    subtitle: `@${login}`,
    href: `/users/${enc(login)}`,
  }
  const avatarUrl = nonEmptyString(raw.avatar_url)
  if (avatarUrl !== null) result.avatarUrl = avatarUrl
  return result
}
