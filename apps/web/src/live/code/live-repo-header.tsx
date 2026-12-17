import {
  ArrowLeftRight,
  BookMarked,
  ChevronDown,
  CircleDot,
  Code2,
  Eye,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Lock,
  PlayCircle,
} from 'lucide-react';
import { Badge, Button, CopyButton, Dropdown, RelativeTime } from '../../components/ui';
import { cn } from '../../lib/utils';
import type { RepoOverviewResponse } from './live-code-api.ts';
import type { LiveRepoSurface } from './code-adapter.ts';
import { repoRootHref, repoSurfaceHref, repoVisibility } from './code-adapter.ts';

/**
 * Live repository chrome (masthead + repository tabs). Everything is rendered
 * from `RepoOverviewResponse`; clone URLs are copied verbatim and no metadata
 * (stars, watchers, topics) is invented because the overview contract has none.
 */
export interface LiveRepoHeaderProps {
  overview: RepoOverviewResponse;
  onNavigateRoot: () => void;
  onNavigateRepo?: (surface: LiveRepoSurface) => void;
  /** Active tab; defaults to Code. Pass null when no tab is active (for example Compare). */
  active?: 'code' | LiveRepoSurface | null;
  onOpenCompare?: () => void;
  onOpenCommit?: (sha: string) => void;
}

const TABS: Array<{ id: 'code' | LiveRepoSurface; label: string; icon: typeof Code2; surface?: LiveRepoSurface }> = [
  { id: 'code', label: 'Code', icon: Code2 },
  { id: 'issues', label: 'Issues', icon: CircleDot, surface: 'issues' },
  { id: 'pulls', label: 'Pull requests', icon: GitPullRequest, surface: 'pulls' },
  { id: 'actions', label: 'Actions', icon: PlayCircle, surface: 'actions' },
  { id: 'commits', label: 'Commits', icon: GitCommit, surface: 'commits' },
];

export function LiveRepoHeader({
  overview,
  onNavigateRoot,
  onNavigateRepo,
  active = 'code',
  onOpenCompare,
  onOpenCommit,
}: LiveRepoHeaderProps) {
  const { repo } = overview;
  const visibility = repoVisibility(repo);

  return (
    <>
      <div className="repo-masthead page-wrap lc-masthead">
        <div className="repo-masthead__top">
          <div className="repo-symbol" aria-hidden="true">
            <BookMarked />
          </div>
          <div className="repo-heading grow">
            <div className="repo-title-row">
              <span className="repo-title-owner">{repo.owner.login}</span>
              <span className="repo-title-slash">/</span>
              <a
                href={repoRootHref(repo.owner.login, repo.name)}
                className="repo-title-name"
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onNavigateRoot();
                }}
              >
                {repo.name}
              </a>
              <Badge
                variant={visibility.tone}
                square
                className="repo-visibility"
                title={repo.private ? 'Private repository' : 'Public repository'}
              >
                {repo.private ? <Lock aria-hidden="true" /> : <Eye aria-hidden="true" />}
                {visibility.label}
              </Badge>
              {repo.empty && <Badge variant="muted">Empty repository</Badge>}
            </div>
            <p className={cn('repo-description', !repo.description && 'lc-description--empty')}>
              {repo.description ?? 'No description provided.'}
            </p>
            <div className="repo-meta-row">
              <span className="repo-meta-item" title="Default branch">
                <GitBranch aria-hidden="true" />
                <span className="mono">{overview.defaultBranch}</span>
              </span>
              {overview.latestCommit ? (
                <a
                  className="repo-meta-item lc-commit"
                  title={`Open commit ${overview.latestCommit.sha}`}
                  href={overview.latestCommit.href ?? `/repos/${repo.owner.login}/${repo.name}/commit/${overview.latestCommit.sha}`}
                  onClick={(event) => {
                    if (!onOpenCommit) return;
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onOpenCommit(overview.latestCommit!.sha);
                  }}
                >
                  <GitCommit aria-hidden="true" />
                  <span className="mono">{overview.latestCommit.shortSha}</span>
                  <span className="lc-commit__message truncate">{overview.latestCommit.message}</span>
                  <span className="lc-commit__author">by {overview.latestCommit.authorName}</span>
                  {overview.latestCommit.committedAt && (
                    <RelativeTime value={overview.latestCommit.committedAt} />
                  )}
                </a>
              ) : (
                <span className="repo-meta-item">No commits yet</span>
              )}
              <span className="repo-meta-item repo-meta-item--update">
                Updated <RelativeTime value={repo.updatedAt} />
              </span>
            </div>
          </div>

          <div className="repo-actions lc-repo-actions">
            <Button
              size="sm"
              className="repo-action-btn"
              onClick={() => {
                if (onOpenCompare) onOpenCompare();
                else window.location.assign(`/repos/${repo.owner.login}/${repo.name}/compare`);
              }}
              title="Compare branches and open a pull request"
            >
              <ArrowLeftRight aria-hidden="true" />
              Compare
            </Button>
            <Dropdown
              align="end"
              width={390}
              trigger={({ open, toggle }) => (
                <Button
                  size="sm"
                  className="repo-action-btn"
                  onClick={toggle}
                  aria-haspopup="menu"
                  aria-expanded={open}
                >
                  <Code2 aria-hidden="true" />
                  Clone
                  <ChevronDown aria-hidden="true" />
                </Button>
              )}
            >
              <div className="lc-clone">
                <div className="lc-clone__group">
                  <span className="lc-clone__label">HTTPS</span>
                  <CopyButton
                    value={repo.cloneUrl}
                    label="Copy HTTPS clone URL"
                    showLabel
                    className="lc-clone__copy"
                  />
                </div>
                <code className="lc-clone__url mono">{repo.cloneUrl}</code>
                <div className="lc-clone__group">
                  <span className="lc-clone__label">SSH</span>
                  <CopyButton
                    value={repo.sshUrl}
                    label="Copy SSH clone URL"
                    showLabel
                    className="lc-clone__copy"
                  />
                </div>
                <code className="lc-clone__url mono">{repo.sshUrl}</code>
                <p className="lc-clone__hint">
                  URLs are provided by this OpenGit instance. Clone refs are not created from
                  this view.
                </p>
              </div>
            </Dropdown>
          </div>
        </div>
      </div>

      <div className="repo-nav-shell">
        <div className="page-wrap repo-nav">
          <nav className="repo-nav__links" aria-label="Repository">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = tab.id === (active ?? '');
              const href = tab.surface
                ? repoSurfaceHref(repo.owner.login, repo.name, tab.surface)
                : repoRootHref(repo.owner.login, repo.name);
              return (
                <a
                  key={tab.id}
                  href={href}
                  className={cn('repo-nav__link', isActive && 'repo-nav__link--active')}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={(event) => {
                    if (!onNavigateRepo) return;
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    if (tab.surface) onNavigateRepo(tab.surface);
                    else onNavigateRoot();
                  }}
                >
                  <Icon aria-hidden="true" />
                  <span>{tab.label}</span>
                </a>
              );
            })}
          </nav>
        </div>
      </div>
    </>
  );
}
