import { useMemo, useState } from 'react';
import { BadgeCheck, GitCommit, Search } from 'lucide-react';
import { Avatar, Badge, CopyButton, EmptyState, RelativeTime, UserLink } from '../ui';
import { cn } from '../../lib/utils';
import { usePR } from './context';
import { useApp } from '../../app-context';

export function CommitsTab() {
  const { pr } = usePR();
  const { currentUser } = useApp();
  const [query, setQuery] = useState('');

  const commits = useMemo(() => {
    const sorted = [...pr.commits].sort(
      (left, right) => new Date(right.date).getTime() - new Date(left.date).getTime(),
    );
    if (!query.trim()) return sorted;
    const needle = query.trim().toLowerCase();
    return sorted.filter(
      (commit) =>
        commit.message.toLowerCase().includes(needle) ||
        commit.author.toLowerCase().includes(needle) ||
        commit.sha.includes(needle),
    );
  }, [pr.commits, query]);

  if (pr.commits.length === 0) {
    return (
      <EmptyState
        icon={GitCommit}
        title="No commits yet"
        body={`Commits pushed to ${pr.headRef} will appear here, newest first.`}
      />
    );
  }

  return (
    <div className="pr-commits">
      <div className="pr-commits__head">
        <div>
          <span className="pr-commits__count">
            {pr.commits.length} {pr.commits.length === 1 ? 'commit' : 'commits'}
          </span>
          <span className="text-xs text-tertiary">
            {' '}
            on <span className="mono">{pr.headRef}</span> · head{' '}
            <span className="hash">{pr.headSha.slice(0, 7)}</span>
          </span>
        </div>
        <div className="search-shell pr-commits__search">
          <Search />
          <input
            className="input input--sm"
            type="search"
            value={query}
            placeholder="Filter commits"
            aria-label="Filter commits"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>

      {commits.length === 0 ? (
        <div className="pr-commits__empty">
          No commits match <span className="mono">{query}</span>.
        </div>
      ) : (
        <ul className="pr-commits__list">
          {commits.map((commit) => (
            <li className="pr-commit" key={commit.sha}>
              <Avatar login={commit.author} size="sm" className="pr-commit__avatar" />
              <div className="pr-commit__main">
                <div className="pr-commit__message">
                  <span className="truncate">{commit.message}</span>
                  {commit.verified && (
                    <Badge variant="success" title="Verified signature">
                      <BadgeCheck /> Verified
                    </Badge>
                  )}
                  {commit.author === currentUser.login && (
                    <span className="pr-commit__you">you</span>
                  )}
                </div>
                {commit.body && <p className="pr-commit__body">{commit.body}</p>}
                <div className="pr-commit__meta">
                  <UserLink login={commit.author} />
                  <span>committed</span>
                  <RelativeTime value={commit.date} />
                </div>
              </div>
              <div className="pr-commit__side">
                <div className="pr-commit__stats mono">
                  {commit.additions !== undefined && (
                    <span className="pr-stat pr-stat--add">+{commit.additions}</span>
                  )}
                  {commit.deletions !== undefined && (
                    <span className="pr-stat pr-stat--del">−{commit.deletions}</span>
                  )}
                  {commit.filesChanged !== undefined && (
                    <span className="pr-commit__files">
                      {commit.filesChanged} {commit.filesChanged === 1 ? 'file' : 'files'}
                    </span>
                  )}
                </div>
                <div className={cn('pr-commit__sha')}>
                  <span className="hash">{commit.shortSha}</span>
                  <CopyButton value={commit.sha} label="Copy full commit hash" />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
