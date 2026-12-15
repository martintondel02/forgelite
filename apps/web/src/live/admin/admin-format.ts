import type {
  AdminOverview,
  AdminRunnerListResponse,
  AdminRunnerSummary,
  AdminUserListResponse,
  AdminUserSummary,
} from '@forgelite/shared';

/**
 * Pure mapping for the live admin slice.
 *
 * Every number rendered by the admin surface comes from `AdminOverview` or the
 * paginated user/runner responses — there are no derived trends, fake gauges
 * or demo fallbacks. React-free, so Node's test runner imports it directly.
 */

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

export function normalizeAdminOverview(raw: unknown): AdminOverview | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  return {
    users: count(record.users),
    repositories: count(record.repositories),
    issues: count(record.issues),
    pullRequests: count(record.pullRequests),
    activeRunners: count(record.activeRunners),
    queuedJobs: count(record.queuedJobs),
    generatedAt: trimmedString(record.generatedAt),
  };
}

export function normalizeAdminUserSummary(raw: unknown): AdminUserSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id =
    typeof record.id === 'number' && Number.isFinite(record.id)
      ? Math.trunc(record.id)
      : null;
  const login = trimmedString(record.login).trim();
  if (id === null || id < 0 || login.length === 0) return null;
  return {
    id,
    login,
    fullName: trimmedString(record.fullName).trim() || login,
    isAdmin: record.isAdmin === true,
    active: record.active === true,
    createdAt: trimmedString(record.createdAt),
  };
}

export function normalizeAdminUserList(raw: unknown): AdminUserListResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  const items = record.items
    .map((item) => normalizeAdminUserSummary(item))
    .filter((item): item is AdminUserSummary => item !== null);
  const total =
    typeof record.total === 'number' && Number.isFinite(record.total) && record.total >= 0
      ? Math.trunc(record.total)
      : items.length;
  return {
    items,
    total,
    generatedAt: trimmedString(record.generatedAt),
  };
}

export function normalizeAdminRunnerSummary(raw: unknown): AdminRunnerSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id =
    typeof record.id === 'number' && Number.isFinite(record.id)
      ? Math.trunc(record.id)
      : null;
  const name = trimmedString(record.name).trim();
  if (id === null || id < 0 || name.length === 0) return null;
  const rawStatus = record.status;
  const status: AdminRunnerSummary['status'] =
    rawStatus === 'online' || rawStatus === 'offline' || rawStatus === 'unknown'
      ? rawStatus
      : 'unknown';
  return {
    id,
    name,
    status,
    labels: Array.isArray(record.labels)
      ? record.labels.filter((label): label is string => typeof label === 'string')
      : [],
    lastOnlineAt: stringOrNull(record.lastOnlineAt),
    version: stringOrNull(record.version),
  };
}

export function normalizeAdminRunnerList(raw: unknown): AdminRunnerListResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  return {
    items: record.items
      .map((item) => normalizeAdminRunnerSummary(item))
      .filter((item): item is AdminRunnerSummary => item !== null),
    generatedAt: trimmedString(record.generatedAt),
  };
}

/* ------------------------------------------------------------------ */
/* Presentation mapping                                                */
/* ------------------------------------------------------------------ */

export type AdminStatIcon =
  | 'users'
  | 'repositories'
  | 'issues'
  | 'pull-requests'
  | 'runners'
  | 'queued-jobs';

export type AdminStatTone = 'default' | 'success' | 'warning' | 'danger' | 'accent';

export interface AdminStatDescriptor {
  id: AdminStatIcon;
  label: string;
  value: number;
  hint: string;
  tone: AdminStatTone;
}

/** The six instance counters, straight from `AdminOverview`. */
export function buildAdminStats(overview: AdminOverview): AdminStatDescriptor[] {
  return [
    {
      id: 'users',
      label: 'Users',
      value: overview.users,
      hint: 'Accounts known to Forgejo',
      tone: 'default',
    },
    {
      id: 'repositories',
      label: 'Repositories',
      value: overview.repositories,
      hint: 'Across users and organizations',
      tone: 'default',
    },
    {
      id: 'issues',
      label: 'Issues',
      value: overview.issues,
      hint: 'Open and closed',
      tone: 'default',
    },
    {
      id: 'pull-requests',
      label: 'Pull requests',
      value: overview.pullRequests,
      hint: 'Open, closed and merged',
      tone: 'default',
    },
    {
      id: 'runners',
      label: 'Active runners',
      value: overview.activeRunners,
      hint: 'Reported by the runner controller',
      tone: overview.activeRunners > 0 ? 'success' : 'warning',
    },
    {
      id: 'queued-jobs',
      label: 'Queued jobs',
      value: overview.queuedJobs,
      hint: 'Waiting for a runner',
      tone: overview.queuedJobs > 0 ? 'warning' : 'default',
    },
  ];
}

export interface RunnerStatusView {
  label: string;
  tone: 'success' | 'danger' | 'muted';
}

export function runnerStatusView(status: AdminRunnerSummary['status']): RunnerStatusView {
  if (status === 'online') return { label: 'Online', tone: 'success' };
  if (status === 'offline') return { label: 'Offline', tone: 'danger' };
  return { label: 'Unknown', tone: 'muted' };
}

export function runnerStatusCounts(runners: ReadonlyArray<AdminRunnerSummary>): {
  total: number;
  online: number;
  offline: number;
  unknown: number;
} {
  return {
    total: runners.length,
    online: runners.filter((runner) => runner.status === 'online').length,
    offline: runners.filter((runner) => runner.status === 'offline').length,
    unknown: runners.filter((runner) => runner.status === 'unknown').length,
  };
}

export interface AdminUsersRange {
  start: number;
  end: number;
  page: number;
  pageCount: number;
}

/** 1-based range label for the user pager, clamped to the real page count. */
export function adminUsersRange(
  page: number,
  limit: number,
  total: number,
): AdminUsersRange {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 1;
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  const pageCount = Math.max(1, Math.ceil(safeTotal / safeLimit));
  const safePage = clampAdminPage(page, pageCount);
  const start = safeTotal === 0 ? 0 : (safePage - 1) * safeLimit + 1;
  const end = safeTotal === 0 ? 0 : Math.min(safeTotal, start + safeLimit - 1);
  return { start, end, page: safePage, pageCount };
}

export function clampAdminPage(page: number, pageCount: number): number {
  const safePageCount = Number.isFinite(pageCount) && pageCount > 0 ? Math.trunc(pageCount) : 1;
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(1, safePage), Math.max(1, safePageCount));
}
