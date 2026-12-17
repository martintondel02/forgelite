import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  BookMarked,
  CircleDot,
  Clock3,
  Database,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  PlayCircle,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  UserRound,
  WifiOff,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  ActivityItem,
  DashboardResponse,
  DashboardStats,
  OpenGitUser,
  InstanceInfo,
} from '@opengit/shared';
import {
  Badge,
  Button,
  EmptyState,
  RelativeTime,
  SegmentedControl,
  Skeleton,
} from '../components/ui';
import { cn, formatDateTime, plural } from '../lib/utils';
import { ApiError, errorMessage, fetchDashboard } from './api';
import { LiveAvatar, forgejoVersionLabel } from './identity';
import { useLiveQuery } from './useLiveQuery';

type ActivityKind = ActivityItem['kind'];
type ActivityFilter = 'all' | ActivityKind;
type StatTone = 'success' | 'info' | 'warning' | 'accent' | 'purple';

interface LiveStat {
  id: string;
  label: string;
  value: number;
  detail: string;
  icon: LucideIcon;
  tone: StatTone;
}

const KIND_VISUALS: Record<
  ActivityKind,
  { icon: LucideIcon; tone: string; action: string; label: string }
> = {
  commit: { icon: GitCommitHorizontal, tone: 'accent', action: 'pushed', label: 'Commit' },
  pull: { icon: GitPullRequest, tone: 'purple', action: 'opened', label: 'Pull request' },
  issue: { icon: CircleDot, tone: 'success', action: 'updated', label: 'Issue' },
  run: { icon: PlayCircle, tone: 'warning', action: 'ran', label: 'Workflow run' },
};

const ACTIVITY_FILTERS: Array<{ value: ActivityFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'commit', label: 'Commits' },
  { value: 'pull', label: 'Pulls' },
  { value: 'issue', label: 'Issues' },
  { value: 'run', label: 'Runs' },
];

function greetingFor(name: string): string {
  const hour = new Date().getHours();
  const first = name.trim().split(/\s+/)[0] || name;
  if (hour < 5) return `Still up, ${first}?`;
  if (hour < 12) return `Good morning, ${first}`;
  if (hour < 18) return `Good afternoon, ${first}`;
  return `Good evening, ${first}`;
}

function dashboardSummary(stats: DashboardStats): string {
  if (stats.repositories === 0) {
    return 'No repositories are visible to your account yet. Create a new repository to get started — or wait for Forgejo to report repositories you already have access to.';
  }
  const repoLabel = plural(stats.repositories, 'repository', 'repositories');
  const runNote =
    stats.activeRuns > 0
      ? ` ${stats.activeRuns} ${plural(
          stats.activeRuns,
          'workflow run is',
          'workflow runs are',
        )} active in your recently updated repositories.`
      : '';
  if (stats.openPulls + stats.openIssues === 0) {
    return `Nothing is open right now across ${stats.repositories} ${repoLabel} you can access.${runNote}`;
  }
  return `${stats.openPulls} open ${plural(stats.openPulls, 'pull request')} and ${
    stats.openIssues
  } open ${plural(stats.openIssues, 'issue')} across ${stats.repositories} ${repoLabel} you can access.${runNote}`;
}

function buildStats(stats: DashboardStats, user: OpenGitUser): LiveStat[] {
  return [
    {
      id: 'pulls',
      label: 'Open pull requests',
      value: stats.openPulls,
      detail: 'Across repositories you can access',
      icon: GitPullRequest,
      tone: 'success',
    },
    {
      id: 'issues',
      label: 'Open issues',
      value: stats.openIssues,
      detail: 'Live from Forgejo issue search',
      icon: CircleDot,
      tone: 'info',
    },
    {
      id: 'runs',
      label: 'Active runs in recent repos',
      value: stats.activeRuns,
      detail:
        stats.activeRuns > 0
          ? 'Recent repositories only; queued or running'
          : 'No runs queued or running in recent repositories',
      icon: PlayCircle,
      tone: stats.activeRuns > 0 ? 'warning' : 'accent',
    },
    {
      id: 'repos',
      label: 'Repositories',
      value: stats.repositories,
      detail: `Visible to @${user.login}`,
      icon: BookMarked,
      tone: 'purple',
    },
  ];
}

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function ActivityTarget({ href, children }: { href: string; children: ReactNode }) {
  if (!href) return <span className="activity-subject">{children}</span>;
  if (isExternalHref(href)) {
    return (
      <a
        className="activity-subject"
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        title="Open on the Git host (new tab)"
      >
        {children}
      </a>
    );
  }
  return (
    <a className="activity-subject" href={href}>
      {children}
    </a>
  );
}

function LiveActivityRow({ item }: { item: ActivityItem }) {
  const visual = KIND_VISUALS[item.kind];
  const Icon = visual.icon;
  const actor = item.actor;

  return (
    <div className="activity-row live-activity-row">
      <span className={cn('activity-kind', `activity-kind--${visual.tone}`)} title={visual.label}>
        <Icon />
      </span>
      <LiveAvatar user={actor} size="sm" className="activity-avatar" />
      <div className="activity-main grow">
        <div className="activity-line">
          <span className="activity-actor" title={`@${actor.login}`}>
            {actor.name || actor.login}
          </span>{' '}
          <span className="activity-action">{visual.action}</span>{' '}
          <ActivityTarget href={item.href}>{item.title}</ActivityTarget>
        </div>
        <div className="activity-meta">
          <span className="live-activity__repo mono">{item.repo}</span>
          {item.detail && (
            <>
              <span>·</span>
              <span className="live-activity__detail">{item.detail}</span>
            </>
          )}
          <span>·</span>
          <span className="live-activity__kind">{visual.label}</span>
        </div>
      </div>
      <RelativeTime value={item.createdAt} className="activity-time" />
    </div>
  );
}

function SessionCard({ user }: { user: OpenGitUser }) {
  return (
    <section className="dash-side-card live-side-card">
      <div className="dash-side-card__head">
        <h2>
          <UserRound />
          Live session
        </h2>
        <span className="live-side-card__tag">Authenticated</span>
      </div>
      <div className="live-profile">
        <LiveAvatar user={user} size="lg" />
        <div className="live-profile__copy">
          <div className="live-profile__name">{user.name || user.login}</div>
          <div className="live-profile__login">@{user.login}</div>
          {user.email && <div className="live-profile__email">{user.email}</div>}
          <div className="live-profile__badges">
            {user.isAdmin ? (
              <Badge variant="accent" square>
                <ShieldCheck />
                Site admin
              </Badge>
            ) : (
              <Badge variant="muted" square>
                Member
              </Badge>
            )}
            <Badge variant="info" square outline>
              Live session
            </Badge>
          </div>
        </div>
      </div>
      <p className="live-side-card__note">
        Signed in through Forgejo. The browser holds only the HttpOnly session cookie — no
        identity or OAuth tokens are kept in JavaScript.
      </p>
    </section>
  );
}

function InstanceCard({ instance }: { instance: InstanceInfo | null }) {
  return (
    <section className="dash-side-card live-side-card">
      <div className="dash-side-card__head">
        <h2>
          <Server />
          Instance
        </h2>
        <span className="live-side-card__tag">Self-hosted</span>
      </div>
      <div className="live-detail-rows">
        <div>
          <span>Forgejo</span>
          <span className="mono">{forgejoVersionLabel(instance?.forgejoVersion)}</span>
        </div>
        <div>
          <span>Git URL</span>
          <span className="mono truncate" title={instance?.publicGitUrl ?? undefined}>
            {instance?.publicGitUrl ?? 'Not configured'}
          </span>
        </div>
        <div>
          <span>SSH port</span>
          <span className="mono">{instance ? String(instance.publicSshPort) : '—'}</span>
        </div>
        <div>
          <span>Data source</span>
          <span className="mono">BFF · Forgejo</span>
        </div>
      </div>
      {instance?.publicGitUrl && (
        <a
          className="live-side-link"
          href={instance.publicGitUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          <GitBranch />
          Open the Git host
          <ExternalLink />
        </a>
      )}
    </section>
  );
}

function LiveSliceCard() {
  return (
    <section className="dash-side-card live-side-card">
      <div className="dash-side-card__head">
        <h2>
          <Database />
          Live coverage
        </h2>
        <span className="live-side-card__tag">This build</span>
      </div>
      <p className="live-side-card__note">
        Sign-in, session, header, this dashboard, pull requests (list, conversation, commits,
        checks, files, inline review threads with replies/resolve/edit/delete, review, merge
        and close/reopen), issues, Actions (run list, run detail and job logs), the code
        explorer, commit history, branch compare and open PR, repository creation, general
        settings and webhooks, user profiles, the read-only admin overview and the command
        palette (global search plus repo file search) read from the OpenGit API. Admin runner
        and audit views plus the remaining repository settings sections are not wired yet.
      </p>
      <div className="live-detail-rows">
        <div>
          <span>Session · dashboard</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Pull requests</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Inline review threads</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Issues · Actions</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>People · palette search</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Code explorer</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Commits · compare · open PR</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Repository creation · settings</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Admin overview</span>
          <span className="live-detail-rows__live">live</span>
        </div>
        <div>
          <span>Admin runners · audit</span>
          <span className="live-detail-rows__demo">not wired</span>
        </div>
      </div>
    </section>
  );
}

function LiveDashboardError({
  error,
  onRetry,
  retrying,
}: {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  const apiError = error instanceof ApiError ? error : null;

  return (
    <div className="page-wrap dash live-dash route-enter">
      <div className="panel live-state">
        <span className="live-state__icon live-state__icon--danger">
          <WifiOff />
        </span>
        <h1 className="live-state__title">The live dashboard didn’t load</h1>
        <p className="live-state__body">{errorMessage(error)}</p>
        {apiError && (
          <p className="live-state__meta mono">
            {apiError.status > 0 ? `HTTP ${apiError.status} · ` : ''}
            {apiError.code}
          </p>
        )}
        <div className="live-state__actions">
          <Button variant="primary" loading={retrying} onClick={onRetry}>
            <RefreshCw />
            Try again
          </Button>
        </div>
        <p className="live-state__hint">
          The dashboard is read from <span className="mono">GET /api/dashboard</span>. If this
          keeps failing, check <span className="mono">/api/health</span> on this instance.
        </p>
      </div>
    </div>
  );
}

function LiveDashboardSkeleton() {
  return (
    <div
      className="page-wrap dash live-dash"
      aria-busy="true"
      aria-label="Loading the live dashboard"
    >
      <header className="dash-head">
        <div className="dash-head__copy">
          <Skeleton width={230} height={10} />
          <Skeleton width="46%" height={27} className="live-skeleton__title" />
          <Skeleton width="58%" height={10} className="live-skeleton__line" />
        </div>
        <div className="dash-head__actions">
          <Skeleton width={132} height={32} />
          <Skeleton width={180} height={9} />
        </div>
      </header>
      <div className="dash-stats">
        {[0, 1, 2, 3].map((index) => (
          <div className="stat-card live-stat-card" key={index}>
            <Skeleton width={128} height={10} />
            <Skeleton width={52} height={27} className="live-skeleton__value" />
            <Skeleton width="70%" height={9} />
          </div>
        ))}
      </div>
      <div className="dash-grid">
        <div className="dash-main">
          <Skeleton width={170} height={12} />
          <div className="panel live-skeleton__panel">
            {[0, 1, 2, 3, 4].map((index) => (
              <div className="live-skeleton__row" key={index}>
                <Skeleton width={25} height={25} />
                <Skeleton width={22} height={22} circle />
                <div className="live-skeleton__row-copy">
                  <Skeleton width={`${48 + index * 6}%`} height={10} />
                  <Skeleton width={`${28 + index * 4}%`} height={8} />
                </div>
                <Skeleton width={34} height={8} />
              </div>
            ))}
          </div>
        </div>
        <div className="dash-side">
          <Skeleton height={138} className="live-skeleton__side" />
          <Skeleton height={152} className="live-skeleton__side" />
          <Skeleton height={132} className="live-skeleton__side" />
        </div>
      </div>
    </div>
  );
}

/**
 * The only fully live product surface in this slice. Everything rendered here
 * comes from `GET /api/dashboard`: no fixture fallbacks, no invented numbers.
 */
export function LiveDashboard({
  user,
  instance,
}: {
  user: OpenGitUser;
  instance: InstanceInfo | null;
}) {
  const load = useCallback((signal: AbortSignal) => fetchDashboard(signal), []);
  const { state, isRefreshing, refreshError, reload } = useLiveQuery(load);
  const [filter, setFilter] = useState<ActivityFilter>('all');

  /* Keep relative timestamps honest without refetching. */
  const [, setClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setClock((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  /* Gentle refresh so "Updated …" stays meaningful; paused in hidden tabs. */
  const canPoll = state.status === 'success';
  useEffect(() => {
    if (!canPoll) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [canPoll, reload]);

  if (state.status === 'loading') return <LiveDashboardSkeleton />;
  if (state.status === 'error') {
    return (
      <LiveDashboardError error={state.error} onRetry={reload} retrying={isRefreshing} />
    );
  }

  const data: DashboardResponse = state.data;
  const stats: DashboardStats = data.stats ?? {
    openIssues: 0,
    openPulls: 0,
    activeRuns: 0,
    repositories: 0,
  };
  const activity = Array.isArray(data.activity) ? data.activity : [];
  const generatedAt = data.generatedAt;
  const filteredActivity =
    filter === 'all' ? activity : activity.filter((item) => item.kind === filter);
  const statsCards = buildStats(stats, user);
  const dateLabel = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  return (
    <div className="page-wrap dash live-dash route-enter">
      <header className="dash-head">
        <div className="dash-head__copy">
          <div className="dash-eyebrow">
            <span className="live-mode-chip live-mode-chip--inline">
              <span className="status-dot status-dot--success status-dot--pulse" />
              Live
            </span>
            <span className="dash-eyebrow__dot">·</span>
            <span>
              {instance
                ? `Self-hosted · ${forgejoVersionLabel(instance.forgejoVersion)}`
                : 'Self-hosted instance'}
            </span>
            <span className="dash-eyebrow__dot">·</span>
            <span>{dateLabel}</span>
          </div>
          <h1 className="dash-title">{greetingFor(user.name || user.login)}</h1>
          <p className="dash-subtitle">{dashboardSummary(stats)}</p>
        </div>
        <div className="dash-head__actions">
          <div className="live-head__actions">
            <span
              className="live-freshness"
              title={`Dashboard generated ${formatDateTime(generatedAt)}`}
            >
              <Clock3 />
              Updated <RelativeTime value={generatedAt} />
            </span>
            <Button
              size="md"
              onClick={reload}
              loading={isRefreshing}
              title="Re-fetch the live dashboard"
            >
              <RefreshCw />
              Refresh
            </Button>
            <a
              className="btn btn-primary"
              href="/new"
              title="Create a new repository"
            >
              <Plus />
              New repository
            </a>
          </div>
          <span className="live-head__source">Source: OpenGit API · Forgejo</span>
        </div>
      </header>

      {refreshError != null && (
        <div className="live-banner live-banner--warning" role="status">
          <AlertTriangle />
          <span>
            Couldn’t refresh live data: {errorMessage(refreshError)} Showing the last snapshot
            from {formatDateTime(generatedAt)}.
          </span>
          <button type="button" className="live-banner__action" onClick={reload}>
            Retry
          </button>
        </div>
      )}

      <div className="dash-stats">
        {statsCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              className={cn('stat-card', 'live-stat-card', `stat-card--${stat.tone}`)}
              key={stat.id}
            >
              <div className="stat-card__head">
                <span className="stat-card__icon">
                  <Icon />
                </span>
                <span className="stat-card__label">{stat.label}</span>
              </div>
              <div className="stat-card__value">
                {String(stat.value).padStart(2, '0')}
              </div>
              <div className="stat-card__detail">{stat.detail}</div>
            </div>
          );
        })}
      </div>

      <div className="dash-grid">
        <div className="dash-main">
          <section className="dash-section">
            <div className="dash-section__head">
              <div>
                <h2 className="dash-section__title">
                  <Activity />
                  Recent activity
                </h2>
                <p className="dash-section__sub">
                  Live events across repositories your Forgejo account can access.
                </p>
              </div>
              <SegmentedControl
                value={filter}
                onChange={setFilter}
                options={ACTIVITY_FILTERS}
                ariaLabel="Filter live activity"
              />
            </div>

            {filteredActivity.length > 0 ? (
              <div className="panel activity-panel">
                {filteredActivity.map((item) => (
                  <LiveActivityRow key={item.id} item={item} />
                ))}
              </div>
            ) : (
              <div className="panel">
                <EmptyState
                  icon={Activity}
                  title={filter === 'all' ? 'No activity yet' : 'No activity in this filter'}
                  body={
                    filter === 'all'
                      ? stats.repositories === 0
                        ? 'Create your first repository to get started. Commits, pull requests, issues and workflow runs will appear here as your team uses the instance.'
                        : 'Commits, pull requests, issues and workflow runs will appear here as your team uses the instance.'
                      : 'Try another filter to see the rest of the live feed.'
                  }
                  actions={
                    stats.repositories === 0 ? (
                      <a className="btn btn-primary" href="/new">
                        <Plus /> New repository
                      </a>
                    ) : undefined
                  }
                />
              </div>
            )}
          </section>
        </div>

        <aside className="dash-side">
          <SessionCard user={user} />
          <InstanceCard instance={instance} />
          <LiveSliceCard />
        </aside>
      </div>

      <footer className="dash-footer">
        <span>
          <span className="status-dot status-dot--success" />
          Live data from this instance
        </span>
        <span className="dash-footer__sep">·</span>
        <span>
          Generated <RelativeTime value={generatedAt} />
        </span>
        <span className="dash-footer__spacer" />
        <span className="dash-footer__hint">No demo fixtures are loaded in live mode</span>
      </footer>
    </div>
  );
}
