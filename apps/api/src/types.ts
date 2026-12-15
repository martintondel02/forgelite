import type { RepoSummary } from '@forgelite/shared'

/**
 * ForgeLite BFF DTOs that are not yet part of `@forgelite/shared`.
 *
 * Integration note for the Lead: the shared contract only covers session,
 * user, instance, repo summary, tree, file, dashboard and health. The BFF needs
 * local shapes for repo overview, notifications, config and readiness. These
 * should move into `packages/shared` once the web slice consumes them.
 */

export interface ConfigResponse {
  appName: string
  version: string
  forgejoVersion: string
  publicGitUrl: string
  publicSshPort: number
  forgejoPublicUrl: string
  features: {
    oidcLogin: true
    reverseProxyAuth: true
    dashboard: true
    notifications: true
  }
}

export interface BranchInfo {
  name: string
  sha: string
  isProtected: boolean
  /** Commit timestamp of the branch head, ISO-8601 when known. */
  updatedAt: string | null
}

export interface TagInfo {
  name: string
  sha: string
  createdAt: string | null
}

export interface CommitInfo {
  sha: string
  shortSha: string
  /** First line of the commit message. */
  message: string
  authorName: string
  authorEmail: string
  authorLogin: string | null
  avatarUrl: string | null
  committedAt: string | null
  /** App-relative deep link, e.g. `/repos/o/r/commit/<sha>`. */
  href: string | null
}

export interface RepoOverviewResponse {
  repo: RepoSummary
  defaultBranch: string
  branches: BranchInfo[]
  tags: TagInfo[]
  latestCommit: CommitInfo | null
  generatedAt: string
}

export interface NotificationItem {
  id: string
  unread: boolean
  pinned: boolean
  subjectType: string
  title: string
  repoFullName: string | null
  repoOwner: string | null
  repoName: string | null
  /** App-relative deep link. */
  href: string
  updatedAt: string
}

export interface NotificationsResponse {
  items: NotificationItem[]
  unreadCount: number
  generatedAt: string
}

/**
 * Readiness covers the BFF and its own persistence only (spec 6.9 / 7.4): a
 * Forgejo outage must not remove the BFF from the load balancer. Upstream
 * state is reported separately by `GET /api/health/upstream`.
 */
export interface ReadyResponse {
  ready: boolean
  checks: {
    bff: 'ok'
    /**
     * `SessionStore.checkHealth()`: the in-memory development store always
     * reports 'ok'; a PostgreSQL store must implement a real ping.
     */
    sessionStore: 'ok' | 'unavailable'
  }
}

export interface UpstreamStatusResponse {
  upstream: 'ok' | 'degraded' | 'unavailable'
  forgejoVersion: string | null
  checkedAt: string
}

/** Response for `GET /api/repos` (newer shared contracts may absorb this). */
export interface RepoListResponse {
  items: RepoSummary[]
  generatedAt: string
}
