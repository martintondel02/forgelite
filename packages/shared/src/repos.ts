import type { RepoOwner } from './index.js'
import type { PullDiffFile } from './pulls.js'

/**
 * Repository management, commit history and branch-compare contracts shared by
 * the OpenGit BFF and SPA.
 *
 * These are transport shapes. The BFF talks to Forgejo and parses diffs; the
 * web app never needs to know which upstream endpoint produced a field.
 */

/* ------------------------------ Repository management --------------------- */

export interface CreateRepositoryRequest {
  /** Personal login or an organization the signed-in user belongs to. Defaults to the signed-in user. */
  owner?: string
  name: string
  description?: string
  /** Defaults to true (private) when omitted by the UI. */
  private?: boolean
  /** Initialize the repository with a default README and default branch. Defaults to true. */
  autoInit?: boolean
  /** Branch used when autoInit is true (for example `main` or `trunk`). */
  defaultBranch?: string
}

export interface RepoOwnersResponse {
  items: RepoOwner[]
  generatedAt: string
}

export interface RepoBranchSummary {
  name: string
  sha: string
  isProtected: boolean
  updatedAt: string | null
}

export interface RepoGeneralSettings {
  owner: string
  name: string
  fullName: string
  description: string | null
  website: string | null
  private: boolean
  archived: boolean
  defaultBranch: string
  hasIssues: boolean
  hasPullRequests: boolean
  /** True when the signed-in user has repository admin permission. */
  canAdmin: boolean
  updatedAt: string
}

export interface RepoGeneralSettingsResponse {
  settings: RepoGeneralSettings
  branches: RepoBranchSummary[]
  generatedAt: string
}

export interface UpdateRepoGeneralSettingsRequest {
  /** `null` or an empty string clears the description. */
  description?: string | null
  /** `null` or an empty string clears the website; otherwise an http(s) URL. */
  website?: string | null
  private?: boolean
  defaultBranch?: string
  archived?: boolean
  hasIssues?: boolean
  hasPullRequests?: boolean
}

export interface DeleteRepositoryRequest {
  /** Must equal `owner/name`; a deliberate typed confirmation for an irreversible action. */
  confirm: string
}

export interface DeleteRepositoryResponse {
  deleted: boolean
  fullName: string
}

/* ------------------------------ Commit history ---------------------------- */

export type RepoCommitFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'changed'
  | 'unknown'

export interface RepoCommitStats {
  additions: number
  deletions: number
  total: number
}

export interface RepoCommitSummary {
  sha: string
  shortSha: string
  /** First line of the commit message. */
  message: string
  /** Remainder of the commit message after the subject line. */
  body: string
  authorName: string
  authorEmail: string
  authorLogin: string | null
  avatarUrl: string | null
  committedAt: string | null
  verified: boolean
  parents: string[]
  stats: RepoCommitStats | null
  /** App-relative link to this commit's detail page. */
  href: string
}

export interface RepoCommitChangedFile {
  path: string
  status: RepoCommitFileStatus
}

export interface RepoCommitListResponse {
  /** Resolved ref the list was read from (defaults to the repository default branch). */
  ref: string
  items: RepoCommitSummary[]
  page: number
  perPage: number
  hasMore: boolean
  total: number | null
  generatedAt: string
}

export interface RepoCommitDetailResponse {
  commit: RepoCommitSummary
  /** Parsed unified diff (may be empty when the diff endpoint is unavailable). */
  files: PullDiffFile[]
  /** File list reported by Forgejo even when parsed hunks are unavailable. */
  changedFiles: RepoCommitChangedFile[]
  truncated: boolean
  generatedAt: string
}

/* ------------------------------ Compare / open PR ------------------------- */

export interface RepoCompareFile {
  path: string
  status: RepoCommitFileStatus
}

export interface RepoCompareExistingPull {
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  /** App-relative pull request link. */
  href: string
}

export interface RepoCompareResponse {
  base: string
  head: string
  baseSha: string | null
  headSha: string | null
  totalCommits: number
  commits: RepoCommitSummary[]
  /** Files affected between base and head (paths and status; Forgejo's compare API has no hunks). */
  files: RepoCompareFile[]
  /** True when more affected files exist than the bounded `files` list contains. */
  filesTruncated: boolean
  /** An open pull request already targeting this base/head pair, when one exists. */
  existingPull: RepoCompareExistingPull | null
  canOpenPullRequest: boolean
  /** Human-readable explanation when canOpenPullRequest is false. */
  blockedReason: string | null
  generatedAt: string
}

export interface CreatePullRequestRequest {
  title: string
  body?: string
  /** Branch/tag in this repository; must not equal head. */
  base: string
  head: string
}
