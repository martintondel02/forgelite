/**
 * Raw Forgejo API DTOs (Forgejo 17.x, API v1).
 *
 * These are intentionally permissive: only the fields the BFF actually reads
 * are declared, and every field is optional because Forgejo guarantees API
 * compatibility within a major rather than a byte-exact shape. The mappers in
 * `mappers.ts` are the only place these types may leak into ForgeLite DTOs.
 */

export interface ForgejoUser {
  id?: number
  login?: string
  full_name?: string
  email?: string
  avatar_url?: string
  is_admin?: boolean
}

export interface ForgejoRepository {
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

export interface ForgejoCommitListItem {
  sha?: string
  html_url?: string
  commit?: {
    message?: string
    author?: {
      name?: string
      email?: string
      date?: string
    } | null
  } | null
  author?: ForgejoUser | null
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
