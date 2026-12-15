/**
 * Public surface of the live admin read slice.
 *
 * Integration (live shell):
 *   import { LiveAdminWorkspace } from './admin';
 *   <LiveAdminWorkspace section={route.settingsSection ?? 'overview'} isAdmin={user.isAdmin} />
 *
 * The workspace refuses to mount its data components for a non-admin session,
 * so a forbidden route performs no `/api/admin/*` requests.
 */

export {
  LiveAdminWorkspace,
  type LiveAdminWorkspaceProps,
} from './live-admin-workspace';

export {
  ADMIN_OVERVIEW_PATH,
  ADMIN_RUNNERS_PATH,
  ADMIN_USERS_DEFAULT_LIMIT,
  ADMIN_USERS_PATH,
  buildAdminUsersUrl,
  fetchAdminOverview,
  fetchAdminRunners,
  fetchAdminUsers,
  type FetchAdminUsersOptions,
} from './admin-api';

export {
  adminUsersRange,
  buildAdminStats,
  clampAdminPage,
  normalizeAdminOverview,
  normalizeAdminRunnerList,
  normalizeAdminRunnerSummary,
  normalizeAdminUserList,
  normalizeAdminUserSummary,
  runnerStatusCounts,
  runnerStatusView,
  type AdminStatDescriptor,
  type AdminStatIcon,
  type AdminStatTone,
  type AdminUsersRange,
  type RunnerStatusView,
} from './admin-format';
