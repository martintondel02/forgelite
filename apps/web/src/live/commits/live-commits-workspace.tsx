import { useEffect, useState } from 'react';
import { GitCommit } from 'lucide-react';
import { Button, EmptyState, Skeleton } from '../../components/ui';
import { useLiveResource } from '../code/live-code-query.ts';
import {
  fetchRepoOverview,
  type RepoOverviewResponse,
} from '../code/live-code-api.ts';
import { isNotFoundError } from '../code/code-adapter.ts';
import { LiveRepoHeader } from '../code/live-repo-header.tsx';
import {
  commitHref,
  compareHrefForRepo,
  defaultCommitRef,
  repoHref,
} from './commits-format.ts';
import { CommitErrorState, type LiveNavigation } from './commits-ui.tsx';
import { LiveCommitDetail } from './live-commit-detail.tsx';
import { LiveCommitList } from './live-commit-list.tsx';
import './live-commits.css';

/**
 * Live commit history workspace.
 *
 * `/repos/:owner/:repo/commits` shows the history for a selectable ref;
 * `/repos/:owner/:repo/commit/:sha` shows one commit with its parsed diff.
 * Both are backed by the BFF commit endpoints and share the repository masthead
 * (including the Commits tab and Compare shortcut).
 */
export interface LiveCommitsWorkspaceProps {
  owner: string;
  repo: string;
  /** Present on `/repos/:owner/:repo/commit/:sha`; absent on the commit list. */
  sha?: string;
  onNavigate: LiveNavigation;
  onBackToRepo: () => void;
}

export function LiveCommitsWorkspace({
  owner,
  repo,
  sha,
  onNavigate,
  onBackToRepo,
}: LiveCommitsWorkspaceProps) {
  const overviewResource = useLiveResource<RepoOverviewResponse>(
    `overview:${owner}/${repo}`,
    (signal) => fetchRepoOverview(owner, repo, signal),
  );
  const overview =
    overviewResource.state.status === 'success' ? overviewResource.state.data : null;
  const [selectedRef, setSelectedRef] = useState('');

  useEffect(() => {
    if (!overview) return;
    setSelectedRef((current) => current || defaultCommitRef(overview));
  }, [overview]);

  if (overviewResource.state.status === 'loading') {
    return <CommitsPageSkeleton sha={sha} />;
  }

  if (overviewResource.state.status === 'error') {
    const notFound = isNotFoundError(overviewResource.state.error);
    return (
      <div className="lcm-page">
        <div className="page-wrap lcm-content">
          <CommitErrorState
            title={notFound ? 'Repository not found' : 'Couldn’t load this repository'}
            error={overviewResource.state.error}
            onRetry={notFound ? undefined : overviewResource.reload}
            actions={
              notFound ? (
                <>
                  <Button variant="primary" onClick={onBackToRepo}>
                    Back to repository
                  </Button>
                  <a className="btn" href="/">
                    Dashboard
                  </a>
                </>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  if (!overview) {
    return <CommitsPageSkeleton sha={sha} />;
  }

  const defaultRef = defaultCommitRef(overview);
  const activeRef = selectedRef || defaultRef;
  const header = (
    <LiveRepoHeader
      overview={overview}
      active="commits"
      onNavigateRoot={onBackToRepo}
      onNavigateRepo={(surface) => onNavigate(`${repoHref(owner, repo)}/${surface}`)}
      onOpenCompare={() => onNavigate(compareHrefForRepo(owner, repo))}
      onOpenCommit={(nextSha) => onNavigate(commitHref(owner, repo, nextSha))}
    />
  );

  if (sha) {
    return (
      <div className="lcm-page">
        {header}
        <LiveCommitDetail
          owner={owner}
          repo={repo}
          sha={sha}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  if (overview.repo.empty) {
    return (
      <div className="lcm-page">
        {header}
        <div className="page-wrap lcm-content">
          <div className="panel lcm-empty lcm-empty--page">
            <EmptyState
              icon={GitCommit}
              title="No commits yet"
              body="This repository doesn’t have any commits. Once the first commit is pushed to Forgejo it will appear here."
              actions={<Button onClick={onBackToRepo}>Back to repository</Button>}
            />
          </div>
        </div>
      </div>
    );
  }

  if (!activeRef) {
    return (
      <div className="lcm-page">
        {header}
        <div className="page-wrap lcm-content">
          <div className="panel lcm-empty lcm-empty--page">
            <EmptyState
              icon={GitCommit}
              title="No branches to show"
              body="This repository doesn’t report a default branch or any branches yet. Push a branch to Forgejo and refresh."
              actions={
                <Button onClick={overviewResource.reload}>Refresh repository</Button>
              }
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lcm-page">
      {header}
      <LiveCommitList
        owner={owner}
        repo={repo}
        overview={overview}
        selectedRef={activeRef}
        onSelectRef={setSelectedRef}
        onRefreshOverview={overviewResource.reload}
        onNavigate={onNavigate}
        onBackToRepo={onBackToRepo}
      />
    </div>
  );
}

/** Full-page skeleton while the repository overview loads. */
function CommitsPageSkeleton({ sha }: { sha?: string }) {
  return (
    <div
      className="lcm-page"
      aria-busy="true"
      aria-label={sha ? 'Loading commit' : 'Loading commits'}
    >
      <div className="repo-masthead page-wrap">
        <div className="repo-masthead__top">
          <Skeleton width={38} height={38} />
          <div className="grow stack gap-8">
            <Skeleton width="34%" height={18} />
            <Skeleton width="52%" height={12} />
            <Skeleton width="26%" height={10} />
          </div>
          <Skeleton width={86} height={30} />
        </div>
      </div>
      <div className="repo-nav-shell">
        <div className="page-wrap">
          <Skeleton width="46%" height={16} />
        </div>
      </div>
      <div className="page-wrap lcm-content">
        <div className="lcm-toolbar">
          <div className="lcm-toolbar__main">
            <Skeleton width={170} height={32} />
            <Skeleton width={120} height={14} />
          </div>
          <Skeleton width={92} height={30} />
        </div>
        <div className="panel lcm-panel">
          <div className="lcm-skeleton" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6].map((index) => (
              <div className="lcm-skeleton__row" key={index}>
                <Skeleton width={26} height={26} circle />
                <div className="lcm-skeleton__main">
                  <Skeleton width={`${58 - index * 4}%`} height={13} />
                  <Skeleton width={`${34 - index * 2}%`} height={10} />
                </div>
                <Skeleton width={54} height={12} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
