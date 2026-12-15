import {
  ArrowLeft,
  Check,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../app-context';
import { repoCode } from '../data/code';
import { user as getUser } from '../data/users';
import { Avatar, Badge, Button, CopyButton, EmptyState, RelativeTime } from '../components/ui';
import { cn, formatCompact } from '../lib/utils';
import '../styles/commit.css';

export function CommitDetailView({ repoId, sha }: { repoId: string; sha: string }) {
  const { repos, pulls, navigate } = useApp();
  const repo = repos.find((entry) => entry.id === repoId);
  const code = repoCode[repoId];
  const exactCommit = code?.commits.find((commit) => commit.sha === sha || commit.sha.startsWith(sha));
  const prWithCommit = pulls.find(
    (pr) =>
      pr.repoId === repoId &&
      (pr.commits.some((commit) => commit.sha === sha || commit.sha.startsWith(sha)) ||
        pr.headSha === sha),
  );
  const commit = exactCommit ?? prWithCommit?.commits.find((entry) => entry.sha === sha || entry.sha.startsWith(sha));

  if (!repo) return null;

  if (!commit) {
    return (
      <div className="page-wrap commit-page">
        <EmptyState
          icon={GitCommitHorizontal}
          title="Commit not found"
          body="This commit may have been garbage collected or belongs to a branch you don't have access to."
          actions={
            <Button onClick={() => navigate(`/repos/${repo.owner}/${repo.name}`)}>
              <ArrowLeft />
              Back to {repo.name}
            </Button>
          }
        />
      </div>
    );
  }

  const changedFiles = prWithCommit?.diff ?? [];
  const additions = commit.additions ?? prWithCommit?.additions ?? 0;
  const deletions = commit.deletions ?? prWithCommit?.deletions ?? 0;
  const parents = commit.parents ?? [];
  const commitAuthor = getUser(commit.author);
  const base = `/repos/${repo.owner}/${repo.name}`;

  return (
    <div className="page-wrap commit-page">
      <a className="commit-back" href={prWithCommit ? `${base}/pull/${prWithCommit.number}/commits` : base}>
        <ArrowLeft />
        {prWithCommit ? `Back to pull request #${prWithCommit.number}` : `Back to ${repo.name}`}
      </a>

      <div className="commit-heading">
        <div className="commit-heading__icon">
          <GitCommitHorizontal />
        </div>
        <div className="grow">
          <div className="commit-heading__eyebrow">
            <span className="mono">{commit.shortSha}</span>
            <span>on</span>
            <span className="commit-branch">
              <GitBranch />
              {prWithCommit?.headRef ?? repo.defaultBranch}
            </span>
            {commit.verified && (
              <Badge variant="success" square>
                <ShieldCheck />
                Verified
              </Badge>
            )}
          </div>
          <h1 className="commit-heading__title">{commit.message.split('\n')[0]}</h1>
          <div className="commit-heading__meta">
            <span>
              {commitAuthor.name} committed <RelativeTime value={commit.date} />
            </span>
            <span>·</span>
            <span>
              {changedFiles.length || commit.filesChanged || 0} files changed
            </span>
          </div>
        </div>
        <CopyButton value={commit.sha} label="Copy full commit hash" showLabel />
      </div>

      <div className="commit-layout">
        <article className="commit-card">
          <header className="commit-card__head">
            <div>
              <div className="commit-card__title">
                <GitCommitHorizontal />
                Commit
                <span className="mono commit-card__sha">{commit.shortSha}</span>
              </div>
              <p className="commit-card__byline">
                {commit.author} committed <RelativeTime value={commit.date} />
              </p>
            </div>
            <span className={cn('commit-stat', 'commit-stat--add')}>+{additions}</span>
            <span className={cn('commit-stat', 'commit-stat--del')}>−{deletions}</span>
          </header>

          <div className="commit-card__message">
            <h2>{commit.message.split('\n')[0]}</h2>
            {commit.body && <pre className="commit-card__body">{commit.body}</pre>}
            {commit.coAuthors && commit.coAuthors.length > 0 && (
              <p className="commit-card__coauthors">
                Co-authored-by: {commit.coAuthors.join(', ')}
              </p>
            )}
          </div>

          <div className="commit-card__parents">
            <span className="commit-label">Parent{parents.length > 1 ? 's' : ''}</span>
            {parents.length > 0 && (
              <>
                {parents.map((parent) => (
                  <span className="commit-parent mono" key={parent}>
                    {parent.slice(0, 7)}
                  </span>
                ))}
              </>
            )}
            <span className="commit-label">Commit</span>
            <span className="commit-parent mono commit-parent--current">{commit.shortSha}</span>
          </div>

          {prWithCommit && changedFiles.length > 0 ? (
            <div className="commit-files">
              <div className="commit-files__head">
                <span>
                  <FileCode2 />
                  Files changed
                  <span className="commit-files__count">{changedFiles.length}</span>
                </span>
                <a href={`${base}/pull/${prWithCommit.number}/files`} className="link">
                  Review these changes
                </a>
              </div>
              {changedFiles.map((file) => (
                <a
                  key={file.path}
                  className="commit-file-row"
                  href={`${base}/pull/${prWithCommit.number}/files`}
                >
                  <FileCode2 />
                  <span className="mono grow truncate">{file.path}</span>
                  <span className="commit-file-row__stat commit-file-row__stat--add">
                    +{file.additions}
                  </span>
                  <span className="commit-file-row__stat commit-file-row__stat--del">
                    −{file.deletions}
                  </span>
                  <span className={`commit-file-row__status commit-file-row__status--${file.status}`}>
                    {file.status}
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <div className="commit-no-files">
              <FileCode2 />
              <div>
                <div className="commit-no-files__title">
                  {formatCompact(commit.filesChanged ?? 0)} files changed in this commit
                </div>
                <p>
                  This commit was pushed directly to <span className="mono">{repo.defaultBranch}</span>.
                  Open the repository tree to inspect the current state of the code.
                </p>
              </div>
              <Button size="sm" onClick={() => navigate(base)}>
                Browse files
              </Button>
            </div>
          )}
        </article>

        <aside className="commit-side">
          <section className="commit-side__card">
            <h3>Author</h3>
            <div className="commit-author">
              <Avatar login={commit.author} size="sm" />
              <div>
                <div className="commit-author__name">{commitAuthor.name}</div>
                <div className="commit-author__meta">{commitAuthor.role ?? 'Nimbus Labs'}</div>
              </div>
            </div>
            <div className="commit-side__row">
              <span>Committed</span>
              <RelativeTime value={commit.date} />
            </div>
            <div className="commit-side__row">
              <span>Verified signature</span>
              <span className="text-success commit-verified">
                <Check /> yes
              </span>
            </div>
          </section>

          {prWithCommit && (
            <a className="commit-pr-card" href={`${base}/pull/${prWithCommit.number}`}>
              <span className="commit-pr-card__icon">
                <GitPullRequest />
              </span>
              <span className="grow">
                <span className="commit-pr-card__eyebrow">Part of</span>
                <span className="commit-pr-card__title">
                  #{prWithCommit.number} {prWithCommit.title}
                </span>
                <span className="commit-pr-card__meta">
                  {prWithCommit.state === 'merged' ? 'Merged' : prWithCommit.state === 'open' ? 'Open pull request' : 'Closed'}
                </span>
              </span>
            </a>
          )}

          <div className="commit-side__note">
            <ShieldCheck />
            <p>
              Every commit on protected branches requires a verified signature in this
              organization.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
