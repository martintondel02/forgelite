import { useState } from 'react';
import {
  ChevronDown,
  GitCommitHorizontal,
  ShieldCheck,
} from 'lucide-react';
import type { Commit } from '../../types';
import { user as findUser } from '../../data/users';
import { Avatar, Badge, Button, CopyButton, Markdown, RelativeTime } from '../ui';
import { cn } from '../../lib/utils';
import { FileIcon } from './FileIcon';
import { filesChangedByCommit, repoHref, type Snapshot } from './meta';

interface CommitBannerProps {
  commit: Commit;
  snapshot: Snapshot;
  owner: string;
  repoName: string;
  refName: string;
  refKind: 'branch' | 'tag';
  onOpenHistory: () => void;
}

export function CommitBanner({
  commit,
  snapshot,
  owner,
  repoName,
  refName,
  refKind,
  onOpenHistory,
}: CommitBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const author = findUser(commit.author);
  const changedPaths = filesChangedByCommit(snapshot, commit.sha);
  const totalAdditions = commit.additions ?? 0;
  const totalDeletions = commit.deletions ?? 0;

  return (
    <section className={cn('code-commit card', expanded && 'code-commit--expanded')} aria-label="Latest commit">
      <div className="code-commit__main">
        <Avatar login={commit.author} size="sm" />
        <div className="code-commit__content">
          <button
            type="button"
            className="code-commit__message"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            title={expanded ? 'Hide commit details' : 'Show commit details'}
          >
            <span className="truncate">{commit.message}</span>
          </button>
          <div className="code-commit__meta">
            <span className="code-commit__author">{author.name ?? commit.author}</span>
            <span className="code-commit__sep" aria-hidden="true">
              ·
            </span>
            <span title={new Date(commit.date).toLocaleString()}>
              committed <RelativeTime value={commit.date} />
            </span>
            <span className="code-commit__sep" aria-hidden="true">
              ·
            </span>
            <span className="row gap-4">
              <span className="hash">{commit.shortSha}</span>
              <CopyButton value={commit.sha} label="Copy commit SHA" className="code-commit__copy" />
            </span>
            {commit.verified && (
              <Badge variant="success" outline title="Commit signature verified by ForgeLite">
                <ShieldCheck />
                Verified
              </Badge>
            )}
            {totalAdditions + totalDeletions > 0 && (
              <span className="code-commit__stats mono">
                <span className="text-success">+{totalAdditions}</span>
                <span className="text-danger">−{totalDeletions}</span>
              </span>
            )}
            {refKind === 'tag' && (
              <Badge variant="warning" square title="You are viewing a tag. Branch to make changes.">
                detached at {refName}
              </Badge>
            )}
          </div>
        </div>
        <div className="code-commit__actions">
          <Button size="sm" variant="ghost" onClick={onOpenHistory} aria-label="Open commit history">
            <GitCommitHorizontal />
            History
          </Button>
          <button
            type="button"
            className="icon-btn icon-btn--sm code-commit__chevron"
            aria-label={expanded ? 'Hide commit details' : 'Show commit details'}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="code-commit__details">
          <div className="code-commit__body">
            {commit.body ? (
              <Markdown content={commit.body} compact className="code-commit__markdown" />
            ) : (
              <p className="text-secondary">No additional description.</p>
            )}
            {commit.coAuthors && commit.coAuthors.length > 0 && (
              <p className="code-commit__coauthors">
                Co-authored by{' '}
                {commit.coAuthors.map((login, index) => (
                  <span key={login}>
                    {index > 0 && ', '}
                    <span className="font-medium">{findUser(login).name ?? login}</span>
                  </span>
                ))}
              </p>
            )}
          </div>

          <dl className="code-commit__grid">
            <div>
              <dt>Commit</dt>
              <dd className="row gap-6">
                <span className="mono code-commit__sha">{commit.sha}</span>
                <CopyButton value={commit.sha} label="Copy commit SHA" />
              </dd>
            </div>
            <div>
              <dt>Author</dt>
              <dd>
                {author.name ?? commit.author}{' '}
                <span className="text-tertiary">@{commit.author}</span>
              </dd>
            </div>
            <div>
              <dt>Committed</dt>
              <dd>
                <RelativeTime value={commit.date} />{' '}
                <span className="text-tertiary">
                  ({new Date(commit.date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })})
                </span>
              </dd>
            </div>
            <div>
              <dt>Parent</dt>
              <dd className="mono">
                {commit.parents && commit.parents.length > 0 ? commit.parents[0].slice(0, 10) : 'root commit'}
              </dd>
            </div>
          </dl>

          <div className="code-commit__files">
            <div className="code-commit__files-head">
              <span className="font-medium">
                {commit.filesChanged ?? changedPaths.length ?? 0} file
                {(commit.filesChanged ?? changedPaths.length) === 1 ? '' : 's'} changed
              </span>
              <span className="mono code-commit__stats">
                <span className="text-success">+{totalAdditions}</span>{' '}
                <span className="text-danger">−{totalDeletions}</span>
              </span>
            </div>
            {changedPaths.length > 0 ? (
              <ul className="code-commit__file-list">
                {changedPaths.slice(0, 14).map((path) => (
                  <li key={path}>
                    <a
                      href={repoHref(owner, repoName, refName, 'blob', path)}
                      data-internal
                      className="code-commit__file"
                    >
                      <FileIcon name={path.split('/').pop() ?? path} type="file" />
                      <span className="truncate">{path}</span>
                    </a>
                  </li>
                ))}
                {changedPaths.length > 14 && (
                  <li className="code-commit__file code-commit__file--more">
                    +{changedPaths.length - 14} more files in this commit
                  </li>
                )}
              </ul>
            ) : (
              <p className="text-tertiary code-commit__no-files">
                File-level attribution is not recorded for this commit.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
