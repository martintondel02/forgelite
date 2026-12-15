import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bell,
  BookMarked,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock3,
  Eye,
  Flame,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  PlayCircle,
  Plus,
  Rocket,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Users,
} from 'lucide-react';
import { useApp } from '../app-context';
import { activityEvents, type ActivityCategory, type ActivityEvent } from '../data/activity';
import { user } from '../data/users';
import type { CheckRun, PullRequest, Repo } from '../types';
import {
  Avatar,
  Badge,
  Button,
  CheckStatusIcon,
  EmptyState,
  Kbd,
  LanguageDot,
  RelativeTime,
  SegmentedControl,
} from '../components/ui';
import { cn, formatCompact, timeAgo } from '../lib/utils';
import { modKey } from '../lib/platform';
import '../styles/dashboard.css';

const activityVisual: Record<ActivityEvent['kind'], { icon: typeof GitBranch; tone: string }> = {
  commit: { icon: GitCommitHorizontal, tone: 'accent' },
  review: { icon: Eye, tone: 'purple' },
  ci: { icon: PlayCircle, tone: 'warning' },
  merge: { icon: GitMerge, tone: 'purple' },
  comment: { icon: MessageSquare, tone: 'info' },
  release: { icon: Tag, tone: 'success' },
  issue: { icon: CircleDot, tone: 'success' },
  assigned: { icon: Users, tone: 'info' },
  branch: { icon: GitCommitHorizontal, tone: 'muted' },
};

const activityFilters: Array<{ value: 'all' | ActivityCategory; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'reviews', label: 'Reviews' },
  { value: 'commits', label: 'Commits' },
  { value: 'issues', label: 'Issues' },
];

function checksSummary(checks: CheckRun[]): {
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'cancelled' | 'skipped' | 'neutral';
  label: string;
} {
  if (checks.length === 0) return { status: 'queued', label: 'No checks' };
  if (checks.some((check) => check.conclusion === 'failure')) {
    return { status: 'completed', conclusion: 'failure', label: 'Checks failed' };
  }
  if (checks.some((check) => check.status !== 'completed')) {
    return { status: 'in_progress', label: 'Checks running' };
  }
  return { status: 'completed', conclusion: 'success', label: 'Checks passed' };
}

function repoRunState(repo: Repo, runs: ReturnType<typeof useApp>['runs']) {
  const latest = [...runs]
    .filter((run) => run.repoId === repo.id)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
  if (!latest) return { label: 'No runs yet', tone: 'muted' as const };
  if (latest.status === 'in_progress' || latest.status === 'queued') {
    return { label: 'CI running', tone: 'info' as const };
  }
  if (latest.conclusion === 'failure') return { label: 'CI failed', tone: 'danger' as const };
  return { label: 'CI passing', tone: 'success' as const };
}

export function DashboardView() {
  const {
    activeOrg,
    repos,
    pulls,
    issues,
    runs,
    runners,
    currentUser,
    navigate,
    openCommand,
    setCreateRepoOpen,
    openNewIssue,
  } = useApp();

  const [activityFilter, setActivityFilter] = useState<'all' | ActivityCategory>('all');
  const [hoveredContribution, setHoveredContribution] = useState<{
    count: number;
    label: string;
  } | null>(null);

  const orgRepos = useMemo(
    () => repos.filter((repo) => repo.owner === activeOrg.login),
    [activeOrg.login, repos],
  );
  const orgRepoIds = useMemo(() => new Set(orgRepos.map((repo) => repo.id)), [orgRepos]);
  const primary = orgRepos.find((repo) => repo.name === 'nimbus') ?? orgRepos[0];

  const orgPulls = useMemo(
    () => pulls.filter((pr) => orgRepoIds.has(pr.repoId)),
    [orgRepoIds, pulls],
  );
  const orgIssues = useMemo(
    () => issues.filter((issue) => orgRepoIds.has(issue.repoId)),
    [issues, orgRepoIds],
  );
  const orgRuns = useMemo(
    () => runs.filter((run) => orgRepoIds.has(run.repoId)),
    [orgRepoIds, runs],
  );

  const openPulls = orgPulls.filter((pr) => pr.state === 'open');
  const awaitingReview = openPulls.filter(
    (pr) =>
      pr.reviewers.some(
        (reviewer) =>
          reviewer.login === currentUser.login && reviewer.state === 'pending',
      ) || pr.reviewDecision === 'review_required',
  );
  const assignedIssues = orgIssues.filter(
    (issue) => issue.state === 'open' && issue.assignees.includes(currentUser.login),
  );
  const activeRuns = orgRuns.filter(
    (run) => run.status === 'in_progress' || run.status === 'queued',
  ).length;
  const failedRecent = orgRuns.filter((run) => run.conclusion === 'failure').length;

  const reviewQueue = useMemo(() => {
    const pool = awaitingReview.length
      ? awaitingReview
      : openPulls.filter((pr) => pr.state === 'open');
    return pool.slice(0, 3);
  }, [awaitingReview, openPulls]);

  const now = new Date();
  const hour = now.getHours();
  const greeting =
    hour < 5 ? `Still up, ${currentUser.name.split(' ')[0]}?` : hour < 12 ? `Good morning, ${currentUser.name.split(' ')[0]}` : hour < 18 ? `Good afternoon, ${currentUser.name.split(' ')[0]}` : `Good evening, ${currentUser.name.split(' ')[0]}`;
  const dateLabel = now.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  const primaryBase = primary ? `/repos/${primary.owner}/${primary.name}` : '';

  const stats = [
    {
      id: 'pulls',
      label: 'Open pull requests',
      value: openPulls.length,
      detail:
        awaitingReview.length > 0
          ? `${awaitingReview.length} waiting on your review`
          : 'Review queue is clear',
      icon: GitPullRequest,
      tone: 'success',
      href: primary ? `${primaryBase}/pulls` : '/',
      bars: [4, 7, 5, 8, 6, 9, 7, 11, 9, 12, 8, 10],
      delta: '+3 this week',
    },
    {
      id: 'reviews',
      label: 'Awaiting your review',
      value: awaitingReview.length,
      detail: awaitingReview[0]
        ? `Oldest: #${awaitingReview[0].number} · ${awaitingReview[0].headRef}`
        : 'All caught up',
      icon: Eye,
      tone: 'purple',
      href: reviewQueue[0] && primary
        ? `/repos/${primary.owner}/${primary.name}/pull/${reviewQueue[0].number}/files`
        : primary
          ? `${primaryBase}/pulls`
          : '/',
      bars: [2, 3, 1, 4, 2, 5, 3, 2, 4, 3, 1, 2],
      delta: 'SLA: 1 day',
    },
    {
      id: 'issues',
      label: 'Issues assigned to you',
      value: assignedIssues.length,
      detail: assignedIssues[0]
        ? `#${assignedIssues[0].number} · ${assignedIssues[0].title.slice(0, 30)}…`
        : 'Nothing assigned',
      icon: CircleDot,
      tone: 'info',
      href: primary ? `${primaryBase}/issues` : '/',
      bars: [3, 2, 5, 4, 6, 4, 3, 5, 7, 5, 4, 3],
      delta: '2 due this sprint',
    },
    {
      id: 'runs',
      label: 'Actions running now',
      value: activeRuns,
      detail:
        failedRecent > 0
          ? `${failedRecent} failed ${failedRecent === 1 ? 'run' : 'runs'} this week`
          : 'No failed runs this week',
      icon: PlayCircle,
      tone: failedRecent > 0 ? 'warning' : 'accent',
      href: primary ? `${primaryBase}/actions` : '/',
      bars: [6, 9, 7, 8, 5, 10, 6, 7, 9, 11, 8, 12],
      delta: `${orgRuns.length} runs today`,
    },
  ] as const;

  const visibleActivity = activityEvents
    .filter((event) => orgRepoIds.has(event.repoId))
    .filter((event) => activityFilter === 'all' || event.category === activityFilter)
    .slice(0, 8);

  const contributions = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dayIndex = (today.getDay() + 6) % 7;
    const start = new Date(today);
    start.setDate(start.getDate() - dayIndex - 19 * 7);
    const cells: Array<{ date: Date; count: number; level: number; label: string }> = [];
    for (let index = 0; index < 20 * 7; index += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      if (date.getTime() > today.getTime()) {
        cells.push({ date, count: 0, level: 0, label: '' });
        continue;
      }
      const seed =
        Math.sin(date.getTime() / 86_400_000 + 17.31) * 43758.5453;
      const random = seed - Math.floor(seed);
      const weekend = date.getDay() === 0 || date.getDay() === 6;
      let count = 0;
      if (random > (weekend ? 0.44 : 0.15)) {
        count = Math.max(1, Math.round(random * (weekend ? 5 : 12)));
      }
      const level = count === 0 ? 0 : count <= 2 ? 1 : count <= 4 ? 2 : count <= 7 ? 3 : 4;
      cells.push({
        date,
        count,
        level,
        label: date.toLocaleDateString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }),
      });
    }
    const total = cells.reduce((sum, cell) => sum + cell.count, 0);
    let streak = 0;
    let currentStreak = 0;
    let longest = 0;
    cells.forEach((cell) => {
      if (cell.count > 0) {
        currentStreak += 1;
        longest = Math.max(longest, currentStreak);
      } else if (cell.date.getTime() <= today.getTime()) {
        currentStreak = 0;
      }
    });
    for (let index = cells.length - 1; index >= 0; index -= 1) {
      const cell = cells[index];
      if (cell.date.getTime() > today.getTime()) continue;
      if (cell.count > 0) streak += 1;
      else break;
    }
    return { cells, total, longest, streak };
  }, []);

  const runnerOnline = runners.filter((runner) => runner.status !== 'offline').length;

  return (
    <div className="page-wrap dash route-enter">
      <header className="dash-head">
        <div className="dash-head__copy">
          <div className="dash-eyebrow">
            <Avatar
              login={activeOrg.login}
              name={activeOrg.name}
              initials={activeOrg.initials}
              hue={activeOrg.hue}
              size="xs"
              square
            />
            <span>{activeOrg.name}</span>
            <span className="dash-eyebrow__dot">·</span>
            <span>{dateLabel}</span>
            <Badge variant="accent" square className="dash-eyebrow__plan">
              {activeOrg.plan}
            </Badge>
          </div>
          <h1 className="dash-title">{greeting}</h1>
          <p className="dash-subtitle">
            {awaitingReview.length > 0 ? (
              <>
                <strong>{awaitingReview.length} review{awaitingReview.length === 1 ? '' : 's'}</strong>{' '}
                {awaitingReview.length === 1 ? 'is' : 'are'} waiting on you.
                {primary?.name === 'nimbus' && ' The QUIC transport work is close to landing.'}
              </>
            ) : (
              <>Your review queue is clear. A good moment to pick up an assigned issue.</>
            )}
          </p>
        </div>
        <div className="dash-head__actions">
          <button type="button" className="dash-jump" onClick={() => openCommand('global')}>
            <Search />
            <span>Jump to anything</span>
            <span className="dash-jump__keys">
              <Kbd>{modKey}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <div className="dash-head__buttons">
            <Button size="md" onClick={() => openNewIssue(primary?.id)}>
              <CircleDot />
              New issue
            </Button>
            <Button variant="primary" size="md" onClick={() => setCreateRepoOpen(true)}>
              <Plus />
              New repository
            </Button>
          </div>
        </div>
      </header>

      <div className="dash-stats">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <a
              className={cn('stat-card', `stat-card--${stat.tone}`)}
              href={stat.href}
              key={stat.id}
            >
              <div className="stat-card__head">
                <span className="stat-card__icon">
                  <Icon />
                </span>
                <span className="stat-card__label">{stat.label}</span>
                <ArrowUpRight className="stat-card__arrow" />
              </div>
              <div className="stat-card__value">{stat.value.toString().padStart(2, '0')}</div>
              <div className="stat-card__detail">{stat.detail}</div>
              <div className="stat-card__foot">
                <span className="stat-card__spark" aria-hidden="true">
                  {stat.bars.map((height, index) => (
                    <span
                      key={index}
                      style={{ height: `${Math.max(18, (height / 12) * 100)}%` }}
                    />
                  ))}
                </span>
                <span className="stat-card__delta">{stat.delta}</span>
              </div>
            </a>
          );
        })}
      </div>

      <div className="dash-grid">
        <div className="dash-main">
          <section className="dash-section">
            <div className="dash-section__head">
              <div>
                <h2 className="dash-section__title">
                  <BookMarked />
                  Pinned repositories
                </h2>
                <p className="dash-section__sub">
                  The repositories your team touches every day.
                </p>
              </div>
              <button
                type="button"
                className="dash-text-link"
                onClick={() => openCommand('global')}
              >
                Browse all <ChevronRight />
              </button>
            </div>

            {orgRepos.length > 0 ? (
              <div className="repo-grid">
                {orgRepos.slice(0, 4).map((repo) => {
                  const runState = repoRunState(repo, orgRuns);
                  const repoPulls = orgPulls.filter(
                    (pr) => pr.repoId === repo.id && pr.state === 'open',
                  ).length;
                  return (
                    <a
                      className={cn('repo-card', repo.empty && 'repo-card--empty')}
                      href={`/repos/${repo.owner}/${repo.name}`}
                      key={repo.id}
                    >
                      <div className="repo-card__head">
                        <span className="repo-card__icon">
                          <BookMarked />
                        </span>
                        <span className="repo-card__name grow truncate">
                          <span className="repo-card__owner">{repo.owner}/</span>
                          {repo.name}
                        </span>
                        {repo.visibility !== 'public' && (
                          <Badge variant="muted" square>
                            {repo.visibility}
                          </Badge>
                        )}
                        <span className="repo-card__stars">
                          <Star />
                          {formatCompact(repo.stars)}
                        </span>
                      </div>
                      <p className="repo-card__desc">{repo.description}</p>
                      {repo.topics.length > 0 && (
                        <div className="repo-card__topics">
                          {repo.topics.slice(0, 3).map((topic) => (
                            <span key={topic}>{topic}</span>
                          ))}
                        </div>
                      )}
                      <div className="repo-card__foot">
                        {repo.empty ? (
                          <span className="repo-card__empty">
                            <Sparkles /> Ready for a first commit
                          </span>
                        ) : (
                          <LanguageDot color={repo.languageColor} name={repo.language} />
                        )}
                        {!repo.empty && (
                          <>
                            <span className="repo-card__meta-dot" />
                            <span>{repoPulls} open {repoPulls === 1 ? 'PR' : 'PRs'}</span>
                            <span className="repo-card__meta-dot" />
                            <span>
                              Updated <RelativeTime value={repo.pushedAt} />
                            </span>
                          </>
                        )}
                        <span className={cn('repo-card__ci', `repo-card__ci--${runState.tone}`)}>
                          <span className="status-dot" />
                          {runState.label}
                        </span>
                      </div>
                    </a>
                  );
                })}
              </div>
            ) : (
              <div className="panel dash-empty-org">
                <EmptyState
                  icon={FolderGit2}
                  title={`No repositories are visible in ${activeOrg.login}`}
                  body="Nothing has been shared with your account yet. Create a repository to get the team started."
                  actions={
                    <Button variant="primary" size="sm" onClick={() => setCreateRepoOpen(true)}>
                      <Plus />
                      Create a repository
                    </Button>
                  }
                />
              </div>
            )}
          </section>

          <section className="dash-section">
            <div className="dash-section__head">
              <div>
                <h2 className="dash-section__title">
                  <Activity />
                  Activity
                </h2>
                <p className="dash-section__sub">
                  Recent work across {activeOrg.name}.
                </p>
              </div>
              <SegmentedControl
                value={activityFilter}
                onChange={setActivityFilter}
                options={activityFilters.map((filter) => ({
                  value: filter.value,
                  label: filter.label,
                }))}
                ariaLabel="Filter activity"
              />
            </div>

            <div className="panel activity-panel">
              {visibleActivity.length > 0 ? (
                visibleActivity.map((event) => {
                  const visual = activityVisual[event.kind];
                  const Icon = visual.icon;
                  const actor = user(event.actor);
                  const repo = repos.find((entry) => entry.id === event.repoId);
                  return (
                    <div className="activity-row" key={event.id}>
                      <span className={cn('activity-kind', `activity-kind--${visual.tone}`)}>
                        <Icon />
                      </span>
                      <Avatar login={event.actor} size="sm" className="activity-avatar" />
                      <div className="activity-main grow">
                        <div className="activity-line">
                          <a
                            href={`/users/${actor.login}`}
                            className="activity-actor"
                          >
                            {actor.name}
                          </a>{' '}
                          <span className="activity-action">{event.action}</span>{' '}
                          <a className="activity-subject" href={event.href}>
                            {event.subject}
                          </a>
                        </div>
                        <div className="activity-meta">
                          <a href={`/repos/${repo?.owner}/${repo?.name}`}>{event.repoId}</a>
                          {event.hash && (
                            <>
                              <span>·</span>
                              <span className="hash">{event.hash}</span>
                            </>
                          )}
                          {event.meta && !event.hash && (
                            <>
                              <span>·</span>
                              <span>{event.meta}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <time className="activity-time" title={new Date(event.createdAt).toLocaleString()}>
                        {timeAgo(event.createdAt)}
                      </time>
                    </div>
                  );
                })
              ) : (
                <EmptyState
                  icon={Activity}
                  title="No activity in this filter"
                  body="Try a different filter, or come back after someone pushes, reviews or opens an issue."
                />
              )}
            </div>
          </section>
        </div>

        <aside className="dash-side">
          <section className="dash-side-card">
            <div className="dash-side-card__head">
              <h2>
                <Eye />
                Review requested
                {reviewQueue.length > 0 && (
                  <span className="dash-side-card__count">{reviewQueue.length}</span>
                )}
              </h2>
              <a href={`${primaryBase}/pulls`} className="dash-side-card__more">
                View all
              </a>
            </div>
            {reviewQueue.length > 0 ? (
              <div className="review-queue">
                {reviewQueue.map((pr: PullRequest) => {
                  const repo = repos.find((entry) => entry.id === pr.repoId);
                  const checks = checksSummary(pr.checks);
                  return (
                    <a
                      className="review-queue__item"
                      key={pr.id}
                      href={`/repos/${repo?.owner}/${repo?.name}/pull/${pr.number}/files`}
                    >
                      <span className="review-queue__icon">
                        <GitPullRequest />
                      </span>
                      <span className="review-queue__main">
                        <span className="review-queue__title">{pr.title}</span>
                        <span className="review-queue__meta">
                          {repo?.name} #{pr.number}
                          <span>·</span>
                          {pr.author}
                          <span>·</span>
                          {timeAgo(pr.updatedAt)}
                        </span>
                        <span className="review-queue__stats">
                          <span className="add">+{pr.additions}</span>
                          <span className="del">−{pr.deletions}</span>
                          <span>{pr.changedFiles} files</span>
                        </span>
                      </span>
                      <span className="review-queue__checks">
                        <CheckStatusIcon status={checks.status} conclusion={checks.conclusion} size={14} />
                        <span>{checks.label.replace('Checks ', '')}</span>
                      </span>
                    </a>
                  );
                })}
              </div>
            ) : (
              <div className="dash-mini-empty">
                <CheckCircle2 />
                <div>
                  <div>Review queue clear</div>
                  <p>No pull requests are waiting on your review.</p>
                </div>
              </div>
            )}
          </section>

          <section className="dash-side-card">
            <div className="dash-side-card__head">
              <h2>
                <CircleDot />
                Assigned to you
                {assignedIssues.length > 0 && (
                  <span className="dash-side-card__count">{assignedIssues.length}</span>
                )}
              </h2>
              <a href={primary ? `${primaryBase}/issues` : '/'} className="dash-side-card__more">
                View all
              </a>
            </div>
            {assignedIssues.length > 0 ? (
              <div className="assigned-list">
                {assignedIssues.slice(0, 3).map((issue) => {
                  const repo = repos.find((entry) => entry.id === issue.repoId);
                  return (
                    <a
                      className="assigned-row"
                      key={issue.id}
                      href={`/repos/${repo?.owner}/${repo?.name}/issues/${issue.number}`}
                    >
                      <CircleDot className="assigned-row__icon" />
                      <span className="assigned-row__main">
                        <span className="assigned-row__title">{issue.title}</span>
                        <span className="assigned-row__meta">
                          {repo?.name} #{issue.number}
                          {issue.labels[0] && (
                            <span className="assigned-row__label">{issue.labels[0].name}</span>
                          )}
                        </span>
                      </span>
                      <span className="assigned-row__time">{timeAgo(issue.updatedAt)}</span>
                    </a>
                  );
                })}
              </div>
            ) : (
              <div className="dash-mini-empty">
                <CircleDot />
                <div>
                  <div>Nothing assigned</div>
                  <p>You have no open issues on your plate.</p>
                </div>
              </div>
            )}
            <button
              type="button"
              className="dash-side-card__action"
              onClick={() => openNewIssue(primary?.id)}
            >
              <Plus /> New issue
            </button>
          </section>

          <section className="dash-side-card contributions-card">
            <div className="dash-side-card__head">
              <h2>
                <Flame />
                Contribution activity
              </h2>
              <span className="contributions-total">{contributions.total}</span>
            </div>
            <div className="contributions-meta">
              {hoveredContribution ? (
                <span>
                  <strong>{hoveredContribution.count}</strong> contribution
                  {hoveredContribution.count === 1 ? '' : 's'} on {hoveredContribution.label}
                </span>
              ) : (
                <span>
                  {contributions.total} contributions in the last 20 weeks
                </span>
              )}
            </div>
            <div className="contribution-grid" aria-label="Contribution activity heatmap">
              {contributions.cells.map((cell, index) => (
                <span
                  key={`${cell.date.toISOString()}-${index}`}
                  className={`contribution-cell contribution-cell--${cell.level}`}
                  title={cell.label ? `${cell.count} contributions on ${cell.label}` : ''}
                  role="img"
                  aria-label={
                    cell.label ? `${cell.count} contributions on ${cell.label}` : undefined
                  }
                  onMouseEnter={() =>
                    cell.label && setHoveredContribution({ count: cell.count, label: cell.label })
                  }
                  onMouseLeave={() => setHoveredContribution(null)}
                />
              ))}
            </div>
            <div className="contributions-foot">
              <span>
                <Flame /> {contributions.streak} day streak
              </span>
              <span>Longest {contributions.longest} days</span>
              <span className="contribution-legend">
                Less
                <span className="contribution-legend__cells">
                  {[0, 1, 2, 3, 4].map((level) => (
                    <span key={level} className={`contribution-cell contribution-cell--${level}`} />
                  ))}
                </span>
                More
              </span>
            </div>
          </section>

          <section className="instance-mini">
            <div className="instance-mini__top">
              <span className="instance-mini__status">
                <span className="status-dot status-dot--warning status-dot--pulse" />
                Degraded performance
              </span>
              <span className="instance-mini__badge">Self-hosted</span>
            </div>
            <div className="instance-mini__rows">
              <div>
                <span>Version</span>
                <span className="mono">1.8.3</span>
              </div>
              <div>
                <span>Runners</span>
                <span>
                  {runnerOnline}/{runners.length || 4} online
                </span>
              </div>
              <div>
                <span>Active jobs</span>
                <span>{activeRuns}</span>
              </div>
              <div>
                <span>Services out of SLO</span>
                <span>2</span>
              </div>
            </div>
            <div className="instance-mini__services">
              <span className="service-dot service-dot--ok">git-http</span>
              <span className="service-dot service-dot--ok">actions</span>
              <span className="service-dot service-dot--ok">search</span>
              <span className="service-dot service-dot--warn">registry</span>
            </div>
            <a className="instance-mini__link" href="/admin/overview">
              <ShieldCheck />
              View instance health
              <ChevronRight />
            </a>
          </section>

          <a className="dash-shortcut-hint" href="/settings/tokens">
            <span className="dash-shortcut-hint__icon">
              <Settings2 />
            </span>
            <span>
              <strong>Developer settings</strong>
              <span>Tokens, integrations and SSH keys</span>
            </span>
            <ChevronRight />
          </a>
        </aside>
      </div>

      <footer className="dash-footer">
        <span>
          <span className="status-dot status-dot--warning" />
          forge.nimbus.dev · ForgeLite v1.8.3
        </span>
        <span className="dash-footer__sep">·</span>
        <a href="/admin/audit">Audit log</a>
        <span className="dash-footer__sep">·</span>
        <a href="/admin/runners">Runner fleet</a>
        <span className="spacer" />
        <span className="dash-footer__hint">
          <Kbd>?</Kbd> shortcuts
        </span>
      </footer>
    </div>
  );
}
