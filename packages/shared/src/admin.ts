/** Admin-only read surfaces. */

export interface AdminOverview {
  users: number
  repositories: number
  issues: number
  pullRequests: number
  activeRunners: number
  queuedJobs: number
  generatedAt: string
}

export interface AdminUserSummary {
  id: number
  login: string
  fullName: string
  isAdmin: boolean
  active: boolean
  createdAt: string
}

export interface AdminUserListResponse {
  items: AdminUserSummary[]
  total: number
  generatedAt: string
}

export interface AdminRunnerSummary {
  id: number
  name: string
  status: 'online' | 'offline' | 'unknown'
  labels: string[]
  lastOnlineAt: string | null
  version: string | null
}

export interface AdminRunnerListResponse {
  items: AdminRunnerSummary[]
  generatedAt: string
}
