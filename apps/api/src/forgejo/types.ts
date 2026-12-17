/**
 * Raw Forgejo API DTOs (Forgejo 17.x, API v1).
 *
 * These are intentionally permissive: only the fields the BFF actually reads
 * are declared, and every field is optional because Forgejo guarantees API
 * compatibility within a major rather than a byte-exact shape. The mappers in
 * `mappers.ts` are the only place these types may leak into OpenGit DTOs.
 */

export interface ForgejoUser {
  id?: number
  login?: string
  login_name?: string
  full_name?: string
  email?: string
  avatar_url?: string
  is_admin?: boolean
  /** Forgejo exposes free-text profile fields; visibility is enforced upstream. */
  description?: string | null
  company?: string | null
  location?: string | null
  website?: string | null
  followers_count?: number
  following_count?: number
  starred_repos_count?: number
}

export interface ForgejoOrganization {
  id?: number
  username?: string
  full_name?: string
  avatar_url?: string
}

export interface ForgejoRepositoryPermissions {
  admin?: boolean
  push?: boolean
  pull?: boolean
}

export interface ForgejoRepository {
  id?: number
  owner?: ForgejoUser
  name?: string
  full_name?: string
  description?: string | null
  website?: string
  private?: boolean
  empty?: boolean
  archived?: boolean
  default_branch?: string
  has_issues?: boolean
  has_pull_requests?: boolean
  has_wiki?: boolean
  permissions?: ForgejoRepositoryPermissions | null
  html_url?: string
  updated_at?: string
}

export interface ForgejoBranch {
  name?: string
  commit?: {
    id?: string
    message?: string
    timestamp?: string
  } | null
  protected?: boolean
}

export interface ForgejoTag {
  name?: string
  id?: string
  commit?: {
    sha?: string
    created?: string
  } | null
}

export interface ForgejoCommitFile {
  filename?: string
  status?: string
  additions?: number
  deletions?: number
  changes?: number
}

export interface ForgejoCommitStats {
  total?: number
  additions?: number
  deletions?: number
}

export interface ForgejoCommitListItem {
  sha?: string
  created?: string
  html_url?: string
  commit?: {
    message?: string
    author?: {
      name?: string
      email?: string
      date?: string
    } | null
    committer?: {
      name?: string
      email?: string
      date?: string
    } | null
    verification?: {
      verified?: boolean
      reason?: string
    } | null
  } | null
  author?: ForgejoUser | null
  committer?: ForgejoUser | null
  files?: ForgejoCommitFile[] | null
  stats?: ForgejoCommitStats | null
  parents?: Array<{ sha?: string }> | null
}

/** `GET /repos/{owner}/{repo}/compare/{base}...{head}` (no hunks or per-file stats). */
export interface ForgejoCompare {
  total_commits?: number
  commits?: ForgejoCommitListItem[] | null
  files?: ForgejoCommitFile[] | null
}

/** `POST /repos/{owner}/{repo}/pulls` body. Forgejo has no `draft` field here. */
export interface ForgejoCreatePullRequestOption {
  title: string
  body: string
  base: string
  head: string
}

export interface ForgejoContentEntry {
  name?: string
  path?: string
  sha?: string
  size?: number
  type?: string
}

export interface ForgejoFileContent extends ForgejoContentEntry {
  content?: string
  encoding?: string
  download_url?: string
}

export interface ForgejoIssueSearchItem {
  id?: number
  number?: number
  title?: string
  html_url?: string
  state?: string
  user?: ForgejoUser | null
  pull_request?: {
    merged?: boolean
    merged_at?: string | null
  } | null
  repository?: ForgejoRepository | null
  created_at?: string
  updated_at?: string
}

export interface ForgejoActionRun {
  id?: number
  name?: string
  display_title?: string
  status?: string
  conclusion?: string | null
  html_url?: string
  event?: string
  created_at?: string
  updated_at?: string
  run_started_at?: string
  trigger_user?: ForgejoUser | null
  actor?: ForgejoUser | null
}

export interface ForgejoNotificationSubject {
  title?: string
  url?: string
  latest_comment_url?: string
  type?: string
  state?: string
}

export interface ForgejoNotificationThread {
  id?: number
  unread?: boolean
  pinned?: boolean
  subject?: ForgejoNotificationSubject | null
  repository?: ForgejoRepository | null
  updated_at?: string
}

export interface ForgejoVersionResponse {
  version?: string
}

export interface ForgejoNewNotificationCount {
  new?: number
}

// ── Pull requests, reviews, comments, checks ────────────────────────────────

export interface ForgejoLabel {
  id?: number
  name?: string
  color?: string
  description?: string
}

export interface ForgejoPullRef {
  ref?: string
  sha?: string
  label?: string
  /** Head/base repository on Forgejo; a fork PR has a different head repo. */
  repo?: {
    full_name?: string
    name?: string
    owner?: ForgejoUser | null
  } | null
}

export interface ForgejoPullRequest {
  id?: number
  number?: number
  title?: string
  body?: string
  state?: string
  draft?: boolean
  user?: ForgejoUser | null
  assignee?: ForgejoUser | null
  assignees?: ForgejoUser[] | null
  requested_reviewers?: ForgejoUser[] | null
  labels?: ForgejoLabel[] | null
  created_at?: string
  updated_at?: string
  closed_at?: string | null
  merged_at?: string | null
  merged?: boolean
  merged_by?: ForgejoUser | null
  mergeable?: boolean
  mergeable_state?: string | null
  base?: ForgejoPullRef | null
  head?: ForgejoPullRef | null
  additions?: number
  deletions?: number
  changed_files?: number
  comments?: number
  html_url?: string
  diff_url?: string
  merge_commit_sha?: string | null
  merged_commit_sha?: string | null
}

export interface ForgejoPullReview {
  id?: number
  user?: ForgejoUser | null
  reviewer?: ForgejoUser | null
  body?: string
  state?: string
  submitted_at?: string | null
  commit_id?: string
  comments_count?: number
  stale?: boolean
  official?: boolean
}

export interface ForgejoIssueComment {
  id?: number
  user?: ForgejoUser | null
  body?: string
  created_at?: string
  updated_at?: string
}

export interface ForgejoCommitStatus {
  id?: number
  status?: string
  sha?: string
  context?: string
  description?: string
  target_url?: string
  created_at?: string
  updated_at?: string
}

export interface ForgejoCombinedCommitStatus {
  state?: string
  sha?: string
  total_count?: number
  statuses?: ForgejoCommitStatus[] | null
}

export interface ForgejoCreateReviewComment {
  path: string
  body: string
  new_position?: number
  old_position?: number
  extra_lines_count?: number
}

export interface ForgejoCreatePullReview {
  event?: string
  body?: string
  commit_id?: string
  comments?: ForgejoCreateReviewComment[]
}

/**
 * Inline review comment. Forgejo historically exposes `position` (new side)
 * and `original_position`; newer versions add explicit `line`/`original_line`,
 * `side` and start-line fields, which are preferred when present.
 */
export interface ForgejoReviewComment {
  id?: number
  review_id?: number
  pull_request_review_id?: number
  user?: ForgejoUser | null
  body?: string
  path?: string
  position?: number | null
  original_position?: number | null
  new_position?: number | null
  old_position?: number | null
  line?: number | null
  original_line?: number | null
  start_line?: number | null
  start_original_line?: number | null
  side?: string | null
  diff_hunk?: string
  commit_id?: string
  created_at?: string
  updated_at?: string
  /** Present on Forgejo builds with native resolve support. */
  resolver?: ForgejoUser | null
}

export interface ForgejoMergePullRequestOption {
  Do: 'merge' | 'squash' | 'rebase'
  delete_branch_after_merge?: boolean
  MergeTitleField?: string
  MergeMessageField?: string
  head_commit_id?: string
}

export interface ForgejoGitTree {
  sha?: string
  url?: string
  entries?: ForgejoContentEntry[] | null
  truncated?: boolean
  page?: number
  total_count?: number
}
