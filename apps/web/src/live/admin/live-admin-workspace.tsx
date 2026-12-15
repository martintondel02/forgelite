import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  CircleDot,
  Clock3,
  FolderGit2,
  GitPullRequest,
  LoaderCircle,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Shield,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type {
  AdminOverview,
  AdminRunnerListResponse,
  AdminUserListResponse,
  AdminUserSummary,
} from '@forgelite/shared';
import {
  Badge,
  Button,
  EmptyState,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { PageHeader, StatTile } from '../../components/ops/primitives';
import { cn, plural } from '../../lib/utils';
import {
  LiveErrorCard,
  LiveForbiddenCard,
  LiveUnavailableCard,
} from '../live-ui';
import { hueFor, initialsFor } from '../names';
import {
  fetchAdminOverview,
  fetchAdminRunners,
  fetchAdminUsers,
  ADMIN_USERS_DEFAULT_LIMIT,
} from './admin-api';
import {
  adminUsersRange,
  buildAdminStats,
  clampAdminPage,
  runnerStatusCounts,
  runnerStatusView,
  type AdminStatIcon,
} from './admin-format';
import '../../styles/ops.css';
import './live-admin.css';

/**
 * Read-only instance administration for `/admin/overview`.
 *
 * Admin gating happens before any data component mounts: a non-admin session
 * renders the forbidden card and performs zero `/api/admin/*` requests. Every
 * number, user row and runner row comes from the admin contracts — there are
 * no demo fixtures in this screen.
 */

export interface LiveAdminWorkspaceProps {
  /** Route section; only `overview` is wired in this slice. */
  section: string;
  /** From the live session (`user.isAdmin`). */
  isAdmin: boolean;
}

const ADMIN_NAV = [
  { id: 'overview', label: 'Overview', icon: Shield },
  { id: 'runners', label: 'Runners', icon: Server },
  { id: 'audit', label: 'Audit log', icon: ScrollText },
] as const;

const STAT_ICONS: Readonly<Record<AdminStatIcon, LucideIcon>> = {
  users: Users,
  repositories: FolderGit2,
  issues: CircleDot,
  'pull-requests': GitPullRequest,
  runners: Server,
  'queued-jobs': LoaderCircle,
};

const SEARCH_DEBOUNCE_MS = 280;

type QueryState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: unknown };

function AdminSidebar() {
  return (
    <aside className="admin-side">
      <div className="ops-settings-side__label">Instance admin</div>
      <nav className="ops-settings-nav" aria-label="Instance administration sections">
        {ADMIN_NAV.map((item) => {
          const Icon = item.icon;
          if (item.id === 'overview') {
            return (
              <a
                key={item.id}
                className="ops-settings-nav__item is-active"
                href="/admin/overview"
                aria-current="page"
              >
                <Icon />
                <span>{item.label}</span>
                <ChevronRight className="ops-settings-nav__chev" />
              </a>
            );
          }
          return (
            <span
              key={item.id}
              className="ops-settings-nav__item live-nav-disabled"
              aria-disabled="true"
              title="Not wired in the live slice yet"
            >
              <Icon />
              <span>{item.label}</span>
            </span>
          );
        })}
      </nav>
      <div className="ops-settings-side__note">
        <Shield />
        <span>
          This live slice is read-only. Instance configuration, upgrades and runner registration
          remain in Forgejo for now.
        </span>
      </div>
      <a className="ops-settings-nav__item" href="/">
        <ArrowLeft />
        <span>Back to dashboard</span>
      </a>
    </aside>
  );
}

function AdminUserAvatar({ user }: { user: AdminUserSummary }) {
  return (
    <span
      className="avatar avatar--sm live-admin-avatar"
      style={{ '--avatar-hue': hueFor(user.login) } as CSSProperties}
      title={user.fullName}
      aria-hidden="true"
    >
      {initialsFor(user.fullName, user.login)}
    </span>
  );
}

function StatsSkeleton() {
  return (
    <div className="admin-stats" aria-busy="true" aria-label="Loading instance counters">
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div className="admin-stat live-admin-stat-skeleton" key={index}>
          <Skeleton width={92} height={10} />
          <Skeleton width={64} height={24} style={{ marginTop: 12 }} />
          <Skeleton width="70%" height={9} style={{ marginTop: 12 }} />
        </div>
      ))}
    </div>
  );
}

function UsersSectionSkeleton() {
  return (
    <div className="live-admin-table-skeleton" aria-busy="true" aria-label="Loading users">
      {[0, 1, 2, 3, 4].map((index) => (
        <div className="live-admin-table-skeleton__row" key={index}>
          <Skeleton width={24} height={24} circle />
          <Skeleton width={`${26 + index * 5}%`} height={11} />
          <Skeleton width={`${18 + index * 3}%`} height={9} />
          <Skeleton width={60} height={18} />
        </div>
      ))}
    </div>
  );
}

function RunnersSectionSkeleton() {
  return (
    <div className="live-admin-table-skeleton" aria-busy="true" aria-label="Loading runners">
      {[0, 1, 2].map((index) => (
        <div className="live-admin-table-skeleton__row" key={index}>
          <Skeleton width={24} height={24} circle />
          <Skeleton width={`${30 + index * 6}%`} height={11} />
          <Skeleton width={78} height={18} />
          <Skeleton width={`${22 + index * 4}%`} height={9} />
        </div>
      ))}
    </div>
  );
}

function AdminOverviewScreen() {
  const [overview, setOverview] = useState<QueryState<AdminOverview>>({ status: 'loading' });
  const [overviewReload, setOverviewReload] = useState(0);

  const [runners, setRunners] = useState<QueryState<AdminRunnerListResponse>>({
    status: 'loading',
  });
  const [runnersReload, setRunnersReload] = useState(0);
  const [runnersRefreshing, setRunnersRefreshing] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [page, setPage] = useState(1);
  const [users, setUsers] = useState<QueryState<AdminUserListResponse>>({ status: 'loading' });
  const [usersReload, setUsersReload] = useState(0);
  const [usersRefreshing, setUsersRefreshing] = useState(false);
  const usersKey = `${userQuery}|${page}`;
  const previousUsersKey = useRef(usersKey);

  /* Counters. */
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setOverview({ status: 'loading' });
    fetchAdminOverview(controller.signal)
      .then((data) => {
        if (!active) return;
        setOverview({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setOverview({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [overviewReload]);

  /* Runners. */
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setRunners((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    setRunnersRefreshing(true);
    fetchAdminRunners(controller.signal)
      .then((data) => {
        if (!active) return;
        setRunners({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setRunners((current) =>
          current.status === 'ready'
            ? current
            : { status: 'error', error },
        );
      })
      .finally(() => {
        if (active) setRunnersRefreshing(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [runnersReload]);

  /* Debounced user search: typing resets pagination after the pause. */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setUserQuery(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  /* Users page + search. */
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const keyChanged = previousUsersKey.current !== usersKey;
    previousUsersKey.current = usersKey;
    if (keyChanged) setUsers({ status: 'loading' });
    setUsersRefreshing(true);
    fetchAdminUsers({
      query: userQuery,
      page,
      limit: ADMIN_USERS_DEFAULT_LIMIT,
      signal: controller.signal,
    })
      .then((data) => {
        if (!active) return;
        setUsers({ status: 'ready', data });
        const range = adminUsersRange(page, ADMIN_USERS_DEFAULT_LIMIT, data.total);
        if (range.page !== page) setPage(range.page);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setUsers((current) =>
          current.status === 'ready' && !keyChanged ? current : { status: 'error', error },
        );
      })
      .finally(() => {
        if (active) setUsersRefreshing(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [userQuery, page, usersReload, usersKey]);

  const stats = overview.status === 'ready' ? buildAdminStats(overview.data) : [];
  const runnerCounts =
    runners.status === 'ready' ? runnerStatusCounts(runners.data.items) : null;
  const userData = users.status === 'ready' ? users.data : null;
  const userRange = userData
    ? adminUsersRange(page, ADMIN_USERS_DEFAULT_LIMIT, userData.total)
    : adminUsersRange(page, ADMIN_USERS_DEFAULT_LIMIT, 0);
  const userItems = userData?.items ?? [];
  const generatedAt =
    overview.status === 'ready'
      ? overview.data.generatedAt
      : runners.status === 'ready'
        ? runners.data.generatedAt
        : undefined;

  function refreshAll() {
    setOverviewReload((value) => value + 1);
    setRunnersReload((value) => value + 1);
    setUsersReload((value) => value + 1);
  }

  function clearSearch() {
    setSearchInput('');
    setUserQuery('');
    setPage(1);
  }

  const pageCount = userRange.pageCount;

  return (
    <div className="page-wrap ops-page admin-page live-admin-page route-enter">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <Shield /> Instance administration
          </span>
        }
        title="Instance overview"
        description={
          <>
            Read-only instance counters, accounts and runner state for{' '}
            <span className="mono">this ForgeLite deployment</span>. Everything is read from the
            Forgejo API through the BFF.
          </>
        }
        meta={
          <>
            <span className="live-mode-chip live-mode-chip--inline">
              <span className="status-dot status-dot--success status-dot--pulse" />
              Live
            </span>
            <Badge variant="accent">Administrator</Badge>
            {generatedAt && (
              <span className="ops-muted">
                <Clock3 /> Generated <RelativeTime value={generatedAt} />
              </span>
            )}
          </>
        }
        actions={
          <Button onClick={refreshAll}>
            <RefreshCw /> Refresh
          </Button>
        }
      />

      <div className="admin-layout">
        <AdminSidebar />
        <main className="admin-main">
          <div className="admin-content">
            {overview.status === 'loading' ? (
              <StatsSkeleton />
            ) : overview.status === 'error' ? (
              <LiveErrorCard
                title="Couldn’t load the instance counters"
                error={overview.error}
                onRetry={() => setOverviewReload((value) => value + 1)}
                hint={<span className="mono">GET /api/admin/overview</span>}
              />
            ) : (
              <div className="admin-stats">
                {stats.map((stat) => (
                  <StatTile
                    key={stat.id}
                    label={stat.label}
                    value={stat.value.toLocaleString('en-GB')}
                    hint={stat.hint}
                    icon={STAT_ICONS[stat.id]}
                    tone={stat.tone === 'default' ? undefined : stat.tone}
                  />
                ))}
              </div>
            )}

            <section className="card live-admin-section" aria-labelledby="live-admin-users-title">
              <div className="admin-card-head">
                <div>
                  <h2 className="ops-section-title" id="live-admin-users-title">
                    Users
                  </h2>
                  <p className="ops-section-sub">
                    {userData
                      ? `${userData.total.toLocaleString('en-GB')} ${plural(
                          userData.total,
                          'account',
                        )} on this instance`
                      : 'Accounts known to Forgejo on this instance.'}
                  </p>
                </div>
                <div className="live-admin-search">
                  <div className="search-shell ops-search">
                    <Search />
                    <input
                      className="input"
                      type="search"
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                      placeholder="Search users by login or name…"
                      aria-label="Search users"
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() => setUsersReload((value) => value + 1)}
                    loading={usersRefreshing && users.status === 'ready'}
                    title="Reload this user list"
                  >
                    <RefreshCw />
                  </Button>
                </div>
              </div>

              {users.status === 'loading' ? (
                <UsersSectionSkeleton />
              ) : users.status === 'error' ? (
                <div className="live-admin-inline-state">
                  <LiveErrorCard
                    title="Couldn’t load the user list"
                    error={users.error}
                    onRetry={() => setUsersReload((value) => value + 1)}
                    hint={<span className="mono">GET /api/admin/users</span>}
                  />
                </div>
              ) : userItems.length === 0 ? (
                userQuery ? (
                  <EmptyState
                    icon={Search}
                    title={`No users match “${userQuery}”`}
                    body="Try a shorter search term or clear the filter to see every account on this instance."
                    actions={<Button onClick={clearSearch}>Clear search</Button>}
                  />
                ) : (
                  <EmptyState
                    icon={Users}
                    title="No user accounts yet"
                    body="Accounts appear here once users sign in through the identity provider and Forgejo creates their profile."
                  />
                )
              ) : (
                <>
                  <div className="live-admin-table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">User</th>
                          <th scope="col">Email</th>
                          <th scope="col">Role</th>
                          <th scope="col">State</th>
                          <th scope="col">Joined</th>
                        </tr>
                      </thead>
                      <tbody>
                        {userItems.map((user) => (
                          <tr key={user.id}>
                            <td>
                              <span className="live-admin-user-cell">
                                <AdminUserAvatar user={user} />
                                <span className="live-admin-user-copy">
                                  <span className="live-admin-user-name">
                                    {user.fullName || user.login}
                                  </span>
                                  <span className="live-admin-user-login mono">
                                    @{user.login}
                                  </span>
                                </span>
                              </span>
                            </td>
                            <td>
                              <Badge variant={user.isAdmin ? 'accent' : 'muted'}>
                                {user.isAdmin ? 'Admin' : 'Member'}
                              </Badge>
                            </td>
                            <td>
                              <Badge variant={user.active ? 'success' : 'warning'}>
                                {user.active ? 'Active' : 'Disabled'}
                              </Badge>
                            </td>
                            <td>
                              {user.createdAt ? (
                                <RelativeTime value={user.createdAt} />
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="live-admin-pager">
                    <span>
                      Showing {userRange.start}–{userRange.end} of{' '}
                      {userData?.total.toLocaleString('en-GB') ?? 0}{' '}
                      {plural(userData?.total ?? 0, 'account')}
                    </span>
                    <div className="live-admin-pager__controls">
                      <Button
                        size="sm"
                        disabled={page <= 1 || usersRefreshing}
                        onClick={() => setPage((value) => clampAdminPage(value - 1, pageCount))}
                      >
                        Previous
                      </Button>
                      <span className="mono live-admin-pager__label">
                        Page {userRange.page} of {pageCount}
                      </span>
                      <Button
                        size="sm"
                        disabled={page >= pageCount || usersRefreshing}
                        onClick={() => setPage((value) => clampAdminPage(value + 1, pageCount))}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </section>

            <section className="card live-admin-section" aria-labelledby="live-admin-runners-title">
              <div className="admin-card-head">
                <div>
                  <h2 className="ops-section-title" id="live-admin-runners-title">
                    Runners
                  </h2>
                  <p className="ops-section-sub">
                    {runnerCounts
                      ? `${runnerCounts.total} registered · ${runnerCounts.online} online · ${runnerCounts.offline} offline`
                      : 'Self-hosted machines reported by the runner controller.'}
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={() => setRunnersReload((value) => value + 1)}
                  loading={runnersRefreshing && runners.status === 'ready'}
                >
                  <RefreshCw /> Refresh
                </Button>
              </div>

              {runners.status === 'loading' ? (
                <RunnersSectionSkeleton />
              ) : runners.status === 'error' ? (
                <div className="live-admin-inline-state">
                  <LiveErrorCard
                    title="Couldn’t load the runner fleet"
                    error={runners.error}
                    onRetry={() => setRunnersReload((value) => value + 1)}
                    hint={<span className="mono">GET /api/admin/runners</span>}
                  />
                </div>
              ) : runners.data.items.length === 0 ? (
                <EmptyState
                  icon={Server}
                  title="No runners are registered"
                  body="Queued jobs stay queued until a self-hosted runner with matching labels is online. Register a runner in Forgejo, then refresh this list."
                />
              ) : (
                <div className="live-admin-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Runner</th>
                        <th scope="col">Status</th>
                        <th scope="col">Labels</th>
                        <th scope="col">Last online</th>
                        <th scope="col">Version</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runners.data.items.map((runner) => {
                        const status = runnerStatusView(runner.status);
                        return (
                          <tr key={runner.id}>
                            <td>
                              <span className="live-admin-user-cell">
                                <span
                                  className="live-admin-runner-glyph"
                                  aria-hidden="true"
                                >
                                  <Server />
                                </span>
                                <span className="live-admin-user-copy">
                                  <span className="live-admin-user-name">{runner.name}</span>
                                  <span className="live-admin-user-login mono">
                                    id {runner.id}
                                  </span>
                                </span>
                              </span>
                            </td>
                            <td>
                              <Badge variant={status.tone}>
                                <span
                                  className={cn(
                                    'status-dot',
                                    status.tone === 'success' && 'status-dot--success',
                                    status.tone === 'danger' && 'status-dot--danger',
                                  )}
                                />
                                {status.label}
                              </Badge>
                            </td>
                            <td>
                              <span className="live-admin-labels">
                                {runner.labels.length === 0 ? (
                                  <span className="ops-muted">No labels</span>
                                ) : (
                                  runner.labels.map((label) => (
                                    <span className="ops-event-chip mono" key={label}>
                                      {label}
                                    </span>
                                  ))
                                )}
                              </span>
                            </td>
                            <td>
                              {runner.lastOnlineAt ? (
                                <RelativeTime value={runner.lastOnlineAt} />
                              ) : (
                                'Never'
                              )}
                            </td>
                            <td className="mono">{runner.version ?? '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <p className="live-admin-foot">
              Counts are served by the BFF at <span className="mono">GET /api/admin/overview</span>.
              This screen performs no instance mutations and shows no fixture data.
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}

export function LiveAdminWorkspace({ section, isAdmin }: LiveAdminWorkspaceProps) {
  if (!isAdmin) {
    return (
      <LiveForbiddenCard
        body={
          <span>
            Your ForgeLite account is not a site administrator on this instance. The admin
            endpoints are gated by the BFF, and this screen deliberately makes no admin API
            requests for a non-admin session.
          </span>
        }
      />
    );
  }

  if (section !== 'overview') {
    return (
      <div className="page-wrap ops-page admin-page live-admin-page route-enter">
        <div className="admin-layout">
          <AdminSidebar />
          <main className="admin-main">
            <div className="admin-content">
              <LiveUnavailableCard
                title="This admin section isn’t wired yet"
                body={
                  <span>
                    The live slice currently serves{' '}
                    <span className="mono">/admin/overview</span>. Runner registration, audit
                    history and instance upgrades remain in Forgejo for now.
                  </span>
                }
                actions={
                  <a className="btn btn-primary" href="/admin/overview">
                    Open instance overview
                  </a>
                }
              />
            </div>
          </main>
        </div>
      </div>
    );
  }

  return <AdminOverviewScreen />;
}
