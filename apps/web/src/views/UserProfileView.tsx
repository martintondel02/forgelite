import { useMemo, useState } from 'react';
import {
  Building2,
  CalendarDays,
  Check,
  CircleDot,
  GitPullRequest,
  Link2,
  MapPin,
  Settings,
  Star,
  Users,
} from 'lucide-react';
import { useApp } from '../app-context';
import { activityEvents } from '../data/activity';
import { user as getUser } from '../data/users';
import type { PullRequest } from '../types';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  LanguageDot,
  RelativeTime,
  Tabs,
  UserLink,
} from '../components/ui';
import { cn, timeAgo } from '../lib/utils';
import '../styles/profile.css';

type ProfileTab = 'overview' | 'pulls' | 'issues';

export function UserProfileView({ login }: { login: string }) {
  const { currentUser, repos, pulls, issues, activeOrg, toggleTheme, theme, navigate } = useApp();
  const [tab, setTab] = useState<ProfileTab>('overview');
  const [following, setFollowing] = useState(false);
  const person = getUser(login);
  const isSelf = person.login === currentUser.login;

  const authoredPulls = useMemo(
    () => pulls.filter((pr) => pr.author === person.login),
    [person.login, pulls],
  );
  const authoredIssues = useMemo(
    () => issues.filter((issue) => issue.author === person.login),
    [issues, person.login],
  );
  const personActivity = useMemo(() => {
    const direct = activityEvents.filter((event) => event.actor === person.login);
    return direct.length > 0 ? direct : activityEvents.slice(0, 6);
  }, [person.login]);
  const visibleRepos = repos.filter((repo) => repo.owner === activeOrg.login);

  return (
    <div className="profile-page route-enter">
      <div className="profile-cover">
        <div className="profile-cover__grid" aria-hidden="true" />
        <div className="profile-cover__glow" aria-hidden="true" />
      </div>
      <div className="page-wrap profile-wrap">
        <header className="profile-head">
          <div className="profile-avatar">
            <Avatar login={person.login} size="xl" />
          </div>
          <div className="profile-identity grow">
            <div className="profile-name-row">
              <h1>{person.name}</h1>
              <span className="profile-login">@{person.login}</span>
              {person.isBot ? (
                <Badge variant="muted" square>
                  Bot
                </Badge>
              ) : (
                <Badge variant="success" square>
                  <Check />
                  Verified
                </Badge>
              )}
            </div>
            <p className="profile-bio">{person.bio}</p>
            <div className="profile-meta">
              {person.company && (
                <span>
                  <Building2 />
                  {person.company}
                </span>
              )}
              {person.location && (
                <span>
                  <MapPin />
                  {person.location}
                </span>
              )}
              <span>
                <CalendarDays />
                Joined {new Date('2023-02-09').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
              </span>
              {person.website && (
                <a href={`https://${person.website}`} target="_blank" rel="noreferrer">
                  <Link2 />
                  {person.website}
                </a>
              )}
            </div>
          </div>
          <div className="profile-actions">
            {isSelf ? (
              <Button size="sm" onClick={() => navigate('/settings/profile')}>
                <Settings />
                Edit profile
              </Button>
            ) : (
              <Button
                size="sm"
                variant={following ? 'default' : 'primary'}
                onClick={() => setFollowing((value) => !value)}
              >
                {following ? <Check /> : <Users />}
                {following ? 'Following' : 'Follow'}
              </Button>
            )}
            <button
              type="button"
              className="profile-theme-toggle tip"
              data-tip={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
              aria-label="Toggle theme"
              onClick={toggleTheme}
            >
              {theme === 'dark' ? '☀' : '☾'}
            </button>
          </div>
        </header>

        <div className="profile-stats">
          <div>
            <span className="profile-stats__value">{visibleRepos.length}</span>
            <span className="profile-stats__label">Repositories</span>
          </div>
          <div>
            <span className="profile-stats__value">{authoredPulls.length}</span>
            <span className="profile-stats__label">Pull requests</span>
          </div>
          <div>
            <span className="profile-stats__value">{authoredIssues.length}</span>
            <span className="profile-stats__label">Issues</span>
          </div>
          <div>
            <span className="profile-stats__value">186</span>
            <span className="profile-stats__label">Contributions</span>
          </div>
          <div>
            <span className="profile-stats__value">24</span>
            <span className="profile-stats__label">Reviews</span>
          </div>
        </div>

        <div className="profile-tabs">
          <Tabs
            value={tab}
            onChange={(value) => setTab(value as ProfileTab)}
            items={[
              { id: 'overview', label: 'Overview' },
              { id: 'pulls', label: 'Pull requests', count: authoredPulls.length },
              { id: 'issues', label: 'Issues', count: authoredIssues.length },
            ]}
          />
        </div>

        {tab === 'overview' && (
          <div className="profile-grid">
            <div className="profile-main">
              <section className="profile-section">
                <div className="profile-section__head">
                  <h2>Recent activity</h2>
                  <span className="profile-section__sub">Across {activeOrg.name}</span>
                </div>
                <div className="panel profile-activity">
                  {personActivity.map((event) => (
                    <div className="profile-activity__row" key={event.id}>
                      <Avatar login={event.actor} size="sm" />
                      <div className="grow">
                        <div className="profile-activity__line">
                          <strong>{getUser(event.actor).name}</strong>{' '}
                          {event.action}{' '}
                          <a href={event.href}>{event.subject}</a>
                        </div>
                        <div className="profile-activity__meta">
                          {event.repoId} {event.meta && `· ${event.meta}`}
                        </div>
                      </div>
                      <span className="profile-activity__time">{timeAgo(event.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="profile-section">
                <div className="profile-section__head">
                  <h2>Repositories</h2>
                  <span className="profile-section__sub">Visible to {person.login}</span>
                </div>
                <div className="profile-repo-list">
                  {visibleRepos.map((repo) => (
                    <a
                      className="profile-repo"
                      href={`/repos/${repo.owner}/${repo.name}`}
                      key={repo.id}
                    >
                      <span className="profile-repo__icon">
                        <Star />
                      </span>
                      <span className="grow">
                        <span className="profile-repo__name">
                          {repo.owner}/{repo.name}
                        </span>
                        <span className="profile-repo__desc">{repo.description}</span>
                      </span>
                      <span className="profile-repo__meta">
                        <LanguageDot color={repo.languageColor} name={repo.language} />
                        <RelativeTime value={repo.pushedAt} />
                      </span>
                    </a>
                  ))}
                </div>
              </section>
            </div>

            <aside className="profile-side">
              <section className="profile-side-card">
                <h3>Organizations</h3>
                <div className="profile-org">
                  <Avatar
                    login={activeOrg.login}
                    name={activeOrg.name}
                    initials={activeOrg.initials}
                    hue={activeOrg.hue}
                    size="md"
                    square
                  />
                  <div>
                    <div className="profile-org__name">{activeOrg.name}</div>
                    <div className="profile-org__meta">
                      {activeOrg.memberCount} members · {activeOrg.plan}
                    </div>
                  </div>
                </div>
              </section>
              <section className="profile-side-card">
                <h3>Highlights</h3>
                <div className="profile-highlight">
                  <span className="profile-highlight__icon profile-highlight__icon--success">
                    <GitPullRequest />
                  </span>
                  <span>
                    <strong>QUIC transport</strong>
                    <span>Shipped connection migration preview</span>
                  </span>
                </div>
                <div className="profile-highlight">
                  <span className="profile-highlight__icon profile-highlight__icon--accent">
                    <Star />
                  </span>
                  <span>
                    <strong>Maintainer</strong>
                    <span>nimbus · orbit-ui · atlas</span>
                  </span>
                </div>
              </section>
              <section className="profile-side-card">
                <h3>Status</h3>
                <p className="profile-status">
                  <span className="status-dot status-dot--success" />
                  {person.status ?? 'Available'}
                </p>
              </section>
            </aside>
          </div>
        )}

        {tab === 'pulls' && (
          <div className="panel profile-table">
            {authoredPulls.length > 0 ? (
              authoredPulls.map((pr: PullRequest) => {
                const repo = repos.find((entry) => entry.id === pr.repoId);
                return (
                  <a
                    className="profile-pr-row"
                    href={`/repos/${repo?.owner}/${repo?.name}/pull/${pr.number}`}
                    key={pr.id}
                  >
                    <span className={cn('profile-pr-row__state', pr.state === 'merged' ? 'merged' : pr.state)}>
                      <GitPullRequest />
                    </span>
                    <span className="grow">
                      <span className="profile-pr-row__title">{pr.title}</span>
                      <span className="profile-pr-row__meta">
                        {repo?.owner}/{repo?.name} · #{pr.number} · {pr.state}
                      </span>
                    </span>
                    <RelativeTime value={pr.updatedAt} className="text-tertiary text-xs" />
                  </a>
                );
              })
            ) : (
              <EmptyState
                icon={GitPullRequest}
                title="No pull requests authored"
                body="When this account opens a pull request, it will show up here."
              />
            )}
          </div>
        )}

        {tab === 'issues' && (
          <div className="panel profile-table">
            {authoredIssues.length > 0 ? (
              authoredIssues.map((issue) => {
                const repo = repos.find((entry) => entry.id === issue.repoId);
                return (
                  <a
                    className="profile-pr-row"
                    href={`/repos/${repo?.owner}/${repo?.name}/issues/${issue.number}`}
                    key={issue.id}
                  >
                    <span className={cn('profile-pr-row__state', issue.state === 'closed' ? 'merged' : 'open')}>
                      <CircleDot />
                    </span>
                    <span className="grow">
                      <span className="profile-pr-row__title">{issue.title}</span>
                      <span className="profile-pr-row__meta">
                        {repo?.owner}/{repo?.name} · #{issue.number} · {issue.state}
                      </span>
                    </span>
                    <RelativeTime value={issue.updatedAt} className="text-tertiary text-xs" />
                  </a>
                );
              })
            ) : (
              <EmptyState
                icon={CircleDot}
                title="No issues authored"
                body="This account hasn’t opened any issues yet."
              />
            )}
          </div>
        )}

        <footer className="profile-footer">
          <span>{person.name} · ForgeLite member since 2023</span>
          <span className="spacer" />
          <UserLink login={currentUser.login} showAvatar avatarSize="xs" />
          <span className="profile-footer__sep">·</span>
          <span className="mono">forge.nimbus.dev</span>
        </footer>
      </div>
    </div>
  );
}
