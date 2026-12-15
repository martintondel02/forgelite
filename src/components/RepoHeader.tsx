import { useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  CircleDot,
  Code2,
  Eye,
  GitPullRequest,
  Lock,
  PlayCircle,
  Settings,
  Star,
  Users,
} from 'lucide-react';
import type { Repo } from '../types';
import { useApp } from '../app-context';
import { Avatar, Badge, Dropdown, LanguageDot, RelativeTime } from './ui';
import { cn, formatCompact } from '../lib/utils';

type RepoTab = 'code' | 'issues' | 'pulls' | 'actions' | 'settings';

export function RepoHeader({
  repo,
  activeTab,
  issueCount,
  pullCount,
}: {
  repo: Repo;
  activeTab: RepoTab;
  issueCount: number;
  pullCount: number;
}) {
  const { pushToast } = useApp();
  const [starred, setStarred] = useState(false);
  const [watchMode, setWatchMode] = useState<'participating' | 'all' | 'ignore'>('participating');
  const base = `/repos/${repo.owner}/${repo.name}`;
  const starCount = repo.stars + (starred ? 1 : 0);

  const tabs: Array<{
    id: RepoTab;
    label: string;
    href: string;
    icon: typeof Code2;
    count?: number;
  }> = [
    { id: 'code', label: 'Code', href: base, icon: Code2 },
    { id: 'issues', label: 'Issues', href: `${base}/issues`, icon: CircleDot, count: issueCount },
    { id: 'pulls', label: 'Pull requests', href: `${base}/pulls`, icon: GitPullRequest, count: pullCount },
    { id: 'actions', label: 'Actions', href: `${base}/actions`, icon: PlayCircle },
    { id: 'settings', label: 'Settings', href: `${base}/settings/general`, icon: Settings },
  ];

  return (
    <>
      <div className="repo-masthead page-wrap">
        <div className="repo-masthead__top">
          <div className="repo-symbol" aria-hidden="true">
            <BookMarked />
          </div>
          <div className="repo-heading grow">
            <div className="repo-title-row">
              <span className="repo-title-owner">{repo.owner}</span>
              <span className="repo-title-slash">/</span>
              <a href={base} className="repo-title-name">
                {repo.name}
              </a>
              <Badge
                variant={repo.visibility === 'public' ? 'success' : 'muted'}
                square
                className="repo-visibility"
              >
                {repo.visibility === 'private' ? <Lock /> : <Eye />}
                {repo.visibility}
              </Badge>
              {repo.archived && <Badge variant="warning">Archived</Badge>}
            </div>
            <p className="repo-description">{repo.description}</p>
            <div className="repo-meta-row">
              {repo.empty ? (
                <span className="repo-meta-item">No language yet</span>
              ) : (
                <LanguageDot color={repo.languageColor} name={repo.language} />
              )}
              <a href={`${base}/stargazers`} className="repo-meta-item" onClick={(event) => { event.preventDefault(); pushToast({ title: 'Stargazers', description: `${formatCompact(starCount)} people have starred this repository.` }); }}>
                <Star />
                {formatCompact(starCount)}
              </a>
              <span className="repo-meta-item">
                <Users />
                {formatCompact(repo.forks)} forks
              </span>
              <span className="repo-meta-item">
                {repo.license}
              </span>
              <span className="repo-meta-item repo-meta-item--update">
                Updated <RelativeTime value={repo.pushedAt} />
              </span>
              {repo.topics.slice(0, 3).map((topic) => (
                <span className="repo-topic" key={topic}>
                  {topic}
                </span>
              ))}
            </div>
          </div>

          <div className="repo-actions">
            <Dropdown
              align="end"
              width={260}
              trigger={({ toggle }) => (
                <button type="button" className="btn btn-sm repo-action-btn" onClick={toggle} aria-haspopup="menu">
                  <Eye />
                  {watchMode === 'ignore' ? 'Ignored' : watchMode === 'all' ? 'Watching all' : 'Watch'}
                  <ChevronDown />
                </button>
              )}
            >
              {(close) => (
                <>
                  <div className="menu-label">Notifications</div>
                  {[
                    { id: 'participating' as const, label: 'Participating and @mentions', hint: 'Only conversations you are in' },
                    { id: 'all' as const, label: 'All activity', hint: 'Every issue and pull request' },
                    { id: 'ignore' as const, label: 'Ignore', hint: 'Mute this repository' },
                  ].map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className="menu-item repo-watch-item"
                      onClick={() => {
                        setWatchMode(option.id);
                        close();
                        pushToast({
                          title: `Notifications ${option.id === 'ignore' ? 'muted' : 'updated'}`,
                          description: option.label,
                          variant: 'info',
                        });
                      }}
                    >
                      <span className="repo-watch-mark">
                        {watchMode === option.id && <Check />}
                      </span>
                      <span className="grow">
                        <span className="repo-watch-label">{option.label}</span>
                        <span className="repo-watch-hint">{option.hint}</span>
                      </span>
                    </button>
                  ))}
                </>
              )}
            </Dropdown>

            <button
              type="button"
              className={cn('btn btn-sm repo-action-btn', starred && 'repo-star--active')}
              onClick={() => {
                setStarred((value) => !value);
                pushToast({
                  title: starred ? 'Removed from starred' : 'Repository starred',
                  description: `${repo.owner}/${repo.name}`,
                  variant: starred ? 'default' : 'success',
                });
              }}
              aria-pressed={starred}
            >
              <Star className={starred ? 'star-fill' : undefined} />
              {starred ? 'Starred' : 'Star'}
              <span className="repo-star-count">{formatCompact(starCount)}</span>
            </button>
          </div>
        </div>

        <div className="repo-contributors">
          <Avatar login="elena-k" size="xs" />
          <Avatar login="kenji-s" size="xs" />
          <Avatar login="priya-d" size="xs" />
          <Avatar login="rafael-m" size="xs" />
          <span className="repo-contributors__label">
            {repo.watchers} {repo.watchers === 1 ? 'watcher' : 'watchers'} ·{' '}
            {repo.sizeKb === 0 ? '0 B' : `${(repo.sizeKb / 1024).toFixed(1)} MB`}
          </span>
        </div>
      </div>

      <div className="repo-nav-shell">
        <div className="page-wrap repo-nav">
          <nav className="repo-nav__links" aria-label="Repository">
            {tabs.slice(0, 4).map((tab) => {
              const Icon = tab.icon;
              return (
                <a
                  key={tab.id}
                  href={tab.href}
                  className={cn('repo-nav__link', activeTab === tab.id && 'repo-nav__link--active')}
                  aria-label={tab.count !== undefined ? `${tab.label}, ${tab.count}` : tab.label}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  title={tab.label}
                >
                  <Icon />
                  <span>{tab.label}</span>
                  {tab.count !== undefined && <span className="repo-nav__count">{tab.count}</span>}
                </a>
              );
            })}
          </nav>
          <a
            href={`${base}/settings/general`}
            className={cn(
              'repo-nav__link repo-nav__settings',
              activeTab === 'settings' && 'repo-nav__link--active',
            )}
            aria-label="Repository settings"
            aria-current={activeTab === 'settings' ? 'page' : undefined}
            title="Repository settings"
          >
            <Settings />
            <span>Settings</span>
          </a>
        </div>
      </div>
    </>
  );
}
