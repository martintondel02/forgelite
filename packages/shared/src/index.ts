/** Shared, transport-safe OpenGit API contracts. */

export type ApiErrorBody = {
  error: {
    code: string
    message: string
    fieldErrors?: Record<string, string>
    upstreamStatus?: number
  }
}

export type OpenGitUser = {
  login: string
  name: string
  email: string | null
  avatarUrl: string
  isAdmin: boolean
}

export type InstanceInfo = {
  forgejoVersion: string
  publicGitUrl: string
  publicSshPort: number
}

export type SessionResponse = {
  authenticated: boolean
  user?: OpenGitUser
  csrfToken?: string
  instance?: InstanceInfo
}

export type RepoOwner = {
  login: string
  type: 'user' | 'organization'
  avatarUrl: string
}

export type RepoListResponse = {
  items: RepoSummary[]
  generatedAt: string
}

export type RepoSummary = {
  id: number
  owner: RepoOwner
  name: string
  fullName: string
  description: string | null
  private: boolean
  empty: boolean
  defaultBranch: string
  htmlUrl: string
  cloneUrl: string
  sshUrl: string
  updatedAt: string
}

export type TreeEntry = {
  name: string
  path: string
  type: 'file' | 'dir' | 'submodule'
  size: number | null
  sha: string
}

export type TreeResponse = {
  ref: string
  commitSha: string
  path: string
  entries: TreeEntry[]
}

export type FileResponse = {
  ref: string
  commitSha: string
  path: string
  name: string
  size: number
  language: string | null
  binary: boolean
  truncated: boolean
  content: string | null
  rawUrl: string
}

export type DashboardStats = {
  openIssues: number
  openPulls: number
  activeRuns: number
  repositories: number
}

export type ActivityItem = {
  id: string
  kind: 'commit' | 'pull' | 'issue' | 'run'
  actor: OpenGitUser
  repo: string
  title: string
  detail: string
  createdAt: string
  href: string
}

export type DashboardResponse = {
  stats: DashboardStats
  activity: ActivityItem[]
  generatedAt: string
}

export type HealthResponse = {
  ok: boolean
  service: string
  version: string
  upstream: 'ok' | 'degraded' | 'unavailable'
}

export * from './pulls.js'
export * from './repos.js'
export * from './actions.js'
export * from './threads.js'
export * from './issues.js'
export * from './search.js'
export type OpenGitUserProfile = {
  user: OpenGitUser
  bio: string | null
  company: string | null
  location: string | null
  website: string | null
  followers: number
  following: number
  publicRepos: number
  repositories: RepoSummary[]
}
export * from './settings.js'
export * from './webhooks.js'
export * from './admin.js'
export * from './agents.js'
export * from './cli.js'
