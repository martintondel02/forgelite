import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  GitCommit,
  GitMerge,
  ShieldCheck,
} from 'lucide-react';
import type { RepoCommitDetailResponse } from '@opengit/shared';
import {
  Avatar,
  Badge,
  Button,
  CopyButton,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { registerLiveUsers } from '../../data/users';
import { isNotFoundError } from '../code/code-adapter.ts';
import { fetchCommitDetail } from './commits-api.ts';
import { CommitDiff } from './CommitDiff.tsx';
import {
  changedFileCount,
  collectCommitUsers,
  commitAuthorUser,
  commitBodyText,
  commitHref,
  commitsHref,
  formatCommitDate,
  formatCommitStats,
  messageCleanup,
  shortSha,
} from './commits-format.ts';
import { CommitErrorState, handleAppLink, type LiveNavigation } from './commits-ui.tsx';

export interface LiveCommitDetailProps {
  owner: string;
  repo: string;
  sha: string;
  onNavigate: LiveNavigation;
}

type DetailState =
  | { status: 'loading' }
  | { status: 'success'; data: RepoCommitDetailResponse }
  | { status: 'error'; error: unknown };

function useCommitDetail(owner: string, repo: string, sha: string) {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    fetchCommitDetail(owner, repo, sha, controller.signal)
      .then((data) => {
        if (!active || controller.signal.aborted) return;
        registerLiveUsers(collectCommitUsers([data.commit]));
        setState({ status: 'success', data });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, sha, tick]);

  return { state, reload: () => setTick((value) => value + 1) };
}

export function LiveCommitDetail({
  owner,
  repo,
  sha,
  onNavigate,
}: LiveCommitDetailProps) {
  const { state, reload } = useCommitDetail(owner, repo, sha);

  if (state.status === 'loading') {
    return <CommitDetailSkeleton />;
  }

  if (state.status === 'error') {
    if (isNotFoundError(state.error)) {
      return (
        <div className="page-wrap lcm-content">
          <div className="lcm-detail-nav">
            <a
              className="lcm-back"
              href={commitsHref(owner, repo)}
              onClick={(event) =>
                handleAppLink(event, commitsHref(owner, repo), onNavigate)
              }
            >
              <ArrowLeft aria-hidden="true" />
              All commits
            </a>
          </div>
          <CommitErrorState
            title="Commit not found"
            error={state.error}
            actions={
              <>
                <Button
                  variant="primary"
                  onClick={() => onNavigate(commitsHref(owner, repo))}
                >
                  Back to commits
                </Button>
                <Button onClick={reload}>Try again</Button>
              </>
            }
          />
        </div>
      );
    }
    return (
      <div className="page-wrap lcm-content">
        <div className="lcm-detail-nav">
          <a
            className="lcm-back"
            href={commitsHref(owner, repo)}
            onClick={(event) =>
              handleAppLink(event, commitsHref(owner, repo), onNavigate)
            }
          >
            <ArrowLeft aria-hidden="true" />
            All commits
          </a>
        </div>
        <CommitErrorState
          title="Couldn’t load this commit"
          error={state.error}
          onRetry={reload}
        />
      </div>
    );
  }

  const { commit, files, changedFiles, truncated } = state.data;
  const author = commitAuthorUser(commit);
  const stats = formatCommitStats(commit.stats);
  const body = commitBodyText(commit.body);
  const displaySha = commit.shortSha || shortSha(commit.sha);
  const fileCount = changedFileCount(state.data);
  const filesLabel = `${fileCount} ${fileCount === 1 ? 'file' : 'files'} changed`;

  return (
    <div className="page-wrap lcm-content">
      <div className="lcm-detail-nav">
        <a
          className="lcm-back"
          href={commitsHref(owner, repo)}
          onClick={(event) => handleAppLink(event, commitsHref(owner, repo), onNavigate)}
        >
          <ArrowLeft aria-hidden="true" />
          All commits
        </a>
      </div>

      <article className="panel lcm-commit-card">
        <header className="lcm-commit-head">
          <div className="lcm-commit-head__main">
            <h1 className="lcm-commit-head__title">{messageCleanup(commit.message)}</h1>
            <div className="lcm-commit-head__meta">
              <span className="lcm-chip lcm-chip--sha" title={commit.sha}>
                <GitCommit aria-hidden="true" />
                <span className="mono">{displaySha}</span>
              </span>
              <CopyButton
                value={commit.sha}
                label={`Copy full commit SHA ${commit.sha}`}
              />
              {commit.verified && (
                <Badge
                  variant="success"
                  outline
                  className="lcm-verified"
                  title="Verified commit signature"
                >
                  <ShieldCheck aria-hidden="true" />
                  Verified
                </Badge>
              )}
              {commit.parents.length > 1 && (
                <Badge variant="info" outline>
                  <GitMerge aria-hidden="true" />
                  Merge commit
                </Badge>
              )}
            </div>
          </div>
          {stats && (
            <div
              className="lcm-commit-head__stats"
              aria-label={`${stats.additions} additions, ${stats.deletions} deletions, ${stats.total} lines changed`}
            >
              <span className="lcm-stat lcm-stat--add">{stats.additions}</span>
              <span className="lcm-stat lcm-stat--del">{stats.deletions}</span>
              <span className="lcm-commit-head__stat-total">
                {stats.total} {stats.total === '1' ? 'line' : 'lines'} changed
              </span>
            </div>
          )}
        </header>

        <div className="lcm-commit-byline">
          <Avatar
            login={author.login}
            name={author.name}
            initials={author.initials}
            hue={author.hue}
            size="md"
          />
          <div className="lcm-commit-byline__text">
            <div className="lcm-commit-byline__primary">
              <span className="lcm-commit-byline__name">{commit.authorName || author.name}</span>
              {commit.authorLogin && (
                <span className="lcm-commit-byline__login mono">@{commit.authorLogin}</span>
              )}
              {commit.authorEmail && (
                <span className="lcm-commit-byline__email">{commit.authorEmail}</span>
              )}
            </div>
            <div className="lcm-commit-byline__secondary">
              {commit.committedAt ? (
                <>
                  <span>
                    committed <RelativeTime value={commit.committedAt} />
                  </span>
                  <span className="lcm-commit-byline__date" title={commit.committedAt}>
                    {formatCommitDate(commit.committedAt)}
                  </span>
                </>
              ) : (
                <span>Commit date unavailable</span>
              )}
            </div>
          </div>
        </div>

        {body && <div className="lcm-commit-body">{body}</div>}

        <div className="lcm-parents">
          <span className="lcm-parents__label">
            {commit.parents.length === 1 ? 'Parent' : 'Parents'}
          </span>
          {commit.parents.length === 0 ? (
            <span className="lcm-parents__empty">Initial commit — no parent</span>
          ) : (
            <span className="lcm-parents__list">
              {commit.parents.map((parent) => {
                const href = commitHref(owner, repo, parent);
                return (
                  <a
                    key={parent}
                    className="lcm-parent-chip mono"
                    href={href}
                    title={`Open parent commit ${parent}`}
                    onClick={(event) => handleAppLink(event, href, onNavigate)}
                  >
                    {shortSha(parent)}
                  </a>
                );
              })}
            </span>
          )}
        </div>
      </article>

      <section className="lcm-files-section" aria-labelledby="lcm-commit-files-title">
        <div className="lcm-section-head">
          <h2 id="lcm-commit-files-title" className="lcm-section-title">
            Files changed
          </h2>
          <span className="lcm-section-count">{filesLabel}</span>
          {files.length > 0 && changedFiles.length > files.length && (
            <span className="lcm-section-note">
              Showing parsed diffs for {files.length} of {changedFiles.length} files.
            </span>
          )}
        </div>
        <div className="panel lcm-diff-panel">
          <CommitDiff files={files} changedFiles={changedFiles} truncated={truncated} />
        </div>
      </section>
    </div>
  );
}

function CommitDetailSkeleton() {
  return (
    <div className="page-wrap lcm-content" aria-busy="true" aria-label="Loading commit">
      <div className="lcm-detail-nav">
        <Skeleton width={100} height={13} />
      </div>
      <div className="panel lcm-commit-card lcm-skeleton-card">
        <div className="lcm-skeleton-card__head">
          <div className="grow stack gap-8">
            <Skeleton width="52%" height={20} />
            <Skeleton width="30%" height={11} />
          </div>
          <Skeleton width={90} height={16} />
        </div>
        <div className="lcm-skeleton-card__byline">
          <Skeleton width={34} height={34} circle />
          <div className="grow stack gap-8">
            <Skeleton width={170} height={11} />
            <Skeleton width={120} height={10} />
          </div>
        </div>
        <div className="lcm-skeleton-card__body">
          <Skeleton width="82%" height={12} />
          <Skeleton width="64%" height={12} />
          <Skeleton width="45%" height={12} />
        </div>
      </div>
      <div className="lcm-files-section">
        <div className="lcm-section-head">
          <Skeleton width={130} height={15} />
          <Skeleton width={90} height={11} />
        </div>
        <div className="panel lcm-diff-panel">
          <div className="lcm-skeleton-diff">
            {[0, 1, 2].map((index) => (
              <div className="lcm-skeleton-diff__file" key={index}>
                <div className="lcm-skeleton-diff__head">
                  <Skeleton width={22} height={22} />
                  <Skeleton width="38%" height={12} />
                  <Skeleton width={60} height={11} />
                </div>
                <Skeleton height={18} />
                <Skeleton height={18} />
                <Skeleton height={18} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
