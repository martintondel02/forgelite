import { useMemo, useState } from 'react';
import { ChevronDown, Search, ShieldCheck } from 'lucide-react';
import type { Commit } from '../../types';
import { user as findUser } from '../../data/users';
import { useApp } from '../../app-context';
import { Avatar, Badge, Button, CopyButton, Drawer, Markdown, RelativeTime } from '../ui';
import { cn } from '../../lib/utils';
import { FileIcon } from './FileIcon';
import { filesChangedByCommit, repoHref, type Snapshot } from './meta';

interface CommitHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  commits: Commit[];
  refName: string;
  snapshot: Snapshot;
  owner: string;
  repoName: string;
}

export function CommitHistoryDrawer({
  open,
  onClose,
  commits,
  refName,
  snapshot,
  owner,
  repoName,
}: CommitHistoryDrawerProps) {
  const { navigate } = useApp();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(commits[0]?.sha ?? null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commits;
    return commits.filter((commit) => {
      const author = findUser(commit.author);
      return (
        commit.message.toLowerCase().includes(needle) ||
        commit.sha.startsWith(needle) ||
        commit.author.toLowerCase().includes(needle) ||
        (author.name ?? '').toLowerCase().includes(needle)
      );
    });
  }, [commits, query]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      wide
      title={
        <span className="row gap-8">
          Commit history
          <Badge variant="muted" square>
            {commits.length}
          </Badge>
        </span>
      }
      footer={
        <div className="row gap-8">
          <span className="text-xs text-tertiary grow truncate">
            Newest first · branch <span className="mono">{refName}</span>
          </span>
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="code-history">
        <div className="code-history__search search-shell">
          <Search aria-hidden="true" />
          <input
            className="input input--sm"
            placeholder="Filter by message, author or SHA"
            aria-label="Filter commits"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <div className="code-history__list">
          {filtered.length === 0 ? (
            <div className="code-history__empty">
              <p className="font-medium">No commits match “{query.trim()}”</p>
              <Button size="sm" variant="ghost" onClick={() => setQuery('')}>
                Clear filter
              </Button>
            </div>
          ) : (
            filtered.map((commit) => {
              const author = findUser(commit.author);
              const isOpen = expanded === commit.sha;
              const changed = filesChangedByCommit(snapshot, commit.sha);
              return (
                <article key={commit.sha} className={cn('code-history__item', isOpen && 'code-history__item--open')}>
                  <div className="code-history__row">
                    <Avatar login={commit.author} size="sm" />
                    <button
                      type="button"
                      className="code-history__toggle grow"
                      onClick={() => setExpanded(isOpen ? null : commit.sha)}
                      aria-expanded={isOpen}
                    >
                      <span className="code-history__message truncate">{commit.message}</span>
                      <span className="code-history__meta">
                        <span>{author.name ?? commit.author}</span>
                        <span className="code-history__sep" aria-hidden="true">
                          ·
                        </span>
                        <span title={new Date(commit.date).toLocaleString()}>
                          <RelativeTime value={commit.date} />
                        </span>
                        <span className="code-history__sep" aria-hidden="true">
                          ·
                        </span>
                        <span className="hash">{commit.shortSha}</span>
                        {commit.verified && (
                          <ShieldCheck className="text-success" aria-label="Verified commit" />
                        )}
                      </span>
                    </button>
                    <span className="mono code-history__stats">
                      <span className="text-success">+{commit.additions ?? 0}</span>{' '}
                      <span className="text-danger">−{commit.deletions ?? 0}</span>
                    </span>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-label={isOpen ? 'Collapse commit' : 'Expand commit'}
                      aria-expanded={isOpen}
                      onClick={() => setExpanded(isOpen ? null : commit.sha)}
                    >
                      <ChevronDown className={cn('code-history__chevron', isOpen && 'code-history__chevron--open')} />
                    </button>
                  </div>

                  {isOpen && (
                    <div className="code-history__details">
                      <div className="row gap-8 code-history__sha-row">
                        <span className="mono code-history__sha">{commit.sha}</span>
                        <CopyButton value={commit.sha} label="Copy commit SHA" />
                      </div>
                      {commit.body && <Markdown content={commit.body} compact />}
                      <div className="code-history__files">
                        <div className="eyebrow">
                          {commit.filesChanged ?? changed.length} file
                          {(commit.filesChanged ?? changed.length) === 1 ? '' : 's'} changed
                        </div>
                        {changed.length > 0 ? (
                          <ul>
                            {changed.map((path) => (
                              <li key={path}>
                                <button
                                  type="button"
                                  className="code-history__file"
                                  onClick={() => {
                                    onClose();
                                    navigate(repoHref(owner, repoName, refName, 'blob', path));
                                  }}
                                >
                                  <FileIcon name={path.split('/').pop() ?? path} type="file" />
                                  <span className="truncate">{path}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-tertiary">
                            File-level attribution is not recorded for this commit.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </Drawer>
  );
}
