import type { FastifyInstance } from 'fastify'
import type { ActivityItem, DashboardResponse, DashboardStats } from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { TimedCache } from '../lib/cache.js'
import { mapWithConcurrency } from '../lib/concurrency.js'
import { encodePathSegment } from '../lib/validation.js'
import {
  ACTIVE_RUN_STATUSES,
  nonEmptyString,
  toActivityFromCommit,
  toActivityFromIssue,
  toActivityFromRun,
} from '../forgejo/mappers.js'
import type { ForgejoClient } from '../forgejo/client.js'
import type {
  ForgejoActionRun,
  ForgejoCommitListItem,
  ForgejoIssueSearchItem,
  ForgejoRepository,
} from '../forgejo/types.js'

/**
 * Dashboard aggregation (spec 5.6 responsibility 3, 5.10 cache table).
 *
 * - `repositories`, `openIssues`, `openPulls` are exact totals reported by
 *   Forgejo list endpoints (X-Total-Count).
 * - `activeRuns` is a bounded recent-repository scan: the user's 5 most
 *   recently updated repositories, up to 20 runs each, because Forgejo has no
 *   repo-less Actions endpoint. It is a "active in recent repositories" figure
 *   (a lower bound), not an instance-wide count — UI copy must say so.
 * - `activity` is best-effort recent commits/issues/PRs/runs.
 *
 * Cached per user for 20 s; every value comes from Forgejo, nothing is
 * synthesised.
 */

const DASHBOARD_CACHE_TTL_MS = 20_000
const DASHBOARD_CACHE_MAX_USERS = 1_000
const RECENT_REPO_LIMIT = 5
const RUNS_PER_REPO = 20
const COMMITS_PER_REPO = 3
const ACTIVITY_LIMIT = 20

interface RepoActivitySource {
  owner: string
  repo: string
  runs: ForgejoActionRun[]
  commits: ForgejoCommitListItem[]
}

export function registerDashboardRoutes(app: FastifyInstance, services: Services): void {
  const cache = new TimedCache<DashboardResponse>(DASHBOARD_CACHE_TTL_MS, DASHBOARD_CACHE_MAX_USERS)

  app.get('/api/dashboard', async (request) => {
    const session = requireSession(request)
    const login = session.record.login
    const cached = cache.get(login)
    if (cached) return cached

    const dashboard = await buildDashboard(services, login)
    cache.set(login, dashboard)
    return dashboard
  })
}

async function buildDashboard(services: Services, login: string): Promise<DashboardResponse> {
  const client = services.forgejo({ login })

  const [repositories, openIssues, openPulls, recentRepos] = await Promise.all([
    client.getWithMeta<ForgejoRepository[]>('/user/repos', { limit: 1, page: 1 }),
    client.getWithMeta<ForgejoIssueSearchItem[]>('/repos/issues/search', {
      state: 'open',
      type: 'issues',
      limit: 1,
    }),
    client.getWithMeta<ForgejoIssueSearchItem[]>('/repos/issues/search', {
      state: 'open',
      type: 'pulls',
      limit: 1,
    }),
    client.get<ForgejoRepository[]>('/user/repos', {
      limit: RECENT_REPO_LIMIT,
      page: 1,
      sort: 'updated',
      order: 'desc',
    }),
  ])

  const repos = (Array.isArray(recentRepos) ? recentRepos : [])
    .filter((repo) => nonEmptyString(repo.owner?.login) !== null && nonEmptyString(repo.name) !== null)
    .slice(0, RECENT_REPO_LIMIT)

  const [issueActivity, repoActivity] = await Promise.all([
    // Activity is best-effort: a search failure must not blank the dashboard.
    client
      .get<ForgejoIssueSearchItem[]>('/repos/issues/search', {
        state: 'all',
        limit: 8,
        sort: 'recentupdate',
      })
      .then((items) => (Array.isArray(items) ? items : []))
      .catch(() => [] as ForgejoIssueSearchItem[]),
    collectRepoActivity(client, repos),
  ])

  const activity: ActivityItem[] = []
  for (const issue of issueActivity) {
    const item = toActivityFromIssue(issue, null)
    if (item) activity.push(item)
  }
  for (const source of repoActivity) {
    for (const commit of source.commits) {
      const item = toActivityFromCommit(commit, source.owner, source.repo)
      if (item) activity.push(item)
    }
    for (const run of source.runs) {
      const item = toActivityFromRun(run, source.owner, source.repo)
      if (item) activity.push(item)
    }
  }

  activity.sort((left, right) => right.createdAt.localeCompare(left.createdAt))

  // Bounded scope: only the recent-repo sample below, not the whole instance.
  const activeRuns = repoActivity.reduce((total, source) => {
    const active = source.runs.filter((run) =>
      ACTIVE_RUN_STATUSES.has(nonEmptyString(run.status) ?? ''),
    ).length
    return total + active
  }, 0)

  const stats: DashboardStats = {
    openIssues: tally(openIssues),
    openPulls: tally(openPulls),
    activeRuns,
    repositories: tally(repositories),
  }

  return {
    stats,
    activity: activity.slice(0, ACTIVITY_LIMIT),
    generatedAt: new Date().toISOString(),
  }
}

async function collectRepoActivity(
  client: ForgejoClient,
  repos: ForgejoRepository[],
): Promise<RepoActivitySource[]> {
  return mapWithConcurrency(repos, 3, async (repo) => {
    const owner = nonEmptyString(repo.owner?.login) ?? ''
    const name = nonEmptyString(repo.name) ?? ''
    const base = `/repos/${encodePathSegment(owner)}/${encodePathSegment(name)}`
    const [runs, commits] = await Promise.all([
      client
        .get<ForgejoActionRun[]>(`${base}/actions/runs`, { limit: RUNS_PER_REPO })
        .then((value) => (Array.isArray(value) ? value : []))
        .catch(() => [] as ForgejoActionRun[]),
      client
        .get<ForgejoCommitListItem[]>(`${base}/commits`, { limit: COMMITS_PER_REPO })
        .then((value) => (Array.isArray(value) ? value : []))
        .catch(() => [] as ForgejoCommitListItem[]),
    ])
    return { owner, repo: name, runs, commits }
  })
}

function tally(response: { data: unknown; totalCount: number | null }): number {
  if (typeof response.totalCount === 'number') return response.totalCount
  return Array.isArray(response.data) ? response.data.length : 0
}
