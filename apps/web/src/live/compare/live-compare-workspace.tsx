import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Info,
  RefreshCw,
} from 'lucide-react';
import type { RepoCompareResponse } from '@opengit/shared';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { registerLiveUsers } from '../../data/users';
import { ApiError, errorMessage } from '../api';
import {
  fetchRepoOverview,
  type RepoOverviewResponse,
} from '../code/live-code-api.ts';
import { useLiveResource } from '../code/live-code-query.ts';
import { isNotFoundError } from '../code/code-adapter.ts';
import { LiveRepoHeader } from '../code/live-repo-header.tsx';
import {
  collectCommitUsers,
  commitAuthorUser,
  commitHref,
  formatCommitStats,
  messageCleanup,
  repoHref,
  shortSha,
} from '../commits/commits-format.ts';
import {
  MAX_PULL_BODY_LENGTH,
  MAX_PULL_TITLE_LENGTH,
  compareBranchCount,
  compareFileStatusMeta,
  compareHref,
  comparePullBlocker,
  defaultPullTitle,
  existingPullHref,
  existingPullLabel,
  hasPullFormErrors,
  headTreeHref,
  pullWebHref,
  resolveCompareSelection,
  summarizeCompare,
  swapCompareRefs,
  validatePullRequestInput,
  type PullFormErrors,
} from './compare-format.ts';
import { createPullRequest, fetchCompare } from './compare-api.ts';
import {
  CompareErrorState,
  handleCompareLink,
  type CompareNavigation,
} from './compare-ui.tsx';
import './live-compare.css';

/**
 * Live branch comparison + open-pull-request workspace.
 *
 * The URL is the source of truth for `base`/`head`: selector changes call
 * `onNavigate(compareHref(...), { replace: true })`, so refresh, browser Back
 * and deep links all land on the same comparison. Defaults are derived from
 * the repository overview only when a query parameter is absent, then written
 * back to the URL once.
 */
export interface LiveCompareWorkspaceProps {
  owner: string;
  repo: string;
  base?: string;
  head?: string;
  onNavigate: CompareNavigation;
}

export function LiveCompareWorkspace({
  owner,
  repo,
  base,
  head,
  onNavigate,
}: LiveCompareWorkspaceProps) {
  const overviewResource = useLiveResource<RepoOverviewResponse>(
    `overview:${owner}/${repo}`,
    (signal) => fetchRepoOverview(owner, repo, signal),
  );
  const overview =
    overviewResource.state.status === 'success' ? overviewResource.state.data : null;

  const selection = useMemo(
    () => resolveCompareSelection(overview, base, head),
    [overview, base, head],
  );
  const branchCount = overview ? compareBranchCount(overview) : 0;
  const canCompare = branchCount >= 2;

  /* Write resolved defaults back to the URL (replace) so the address bar can
   * be shared and refresh keeps the same pair. Explicit refs are never
   * rewritten unless they were missing. The last-synced ref guards against
   * looping if a parent's `onNavigate` does not immediately update our props. */
  const lastSyncedCompareRef = useRef<string | null>(null);
  useEffect(() => {
    if (!overview || !canCompare) return;
    if (!selection.base || !selection.head) return;
    if ((base ?? '') === selection.base && (head ?? '') === selection.head) return;
    const canonical = compareHref(owner, repo, selection.base, selection.head);
    if (lastSyncedCompareRef.current === canonical) return;
    lastSyncedCompareRef.current = canonical;
    onNavigate(canonical, {
      replace: true,
      keepScroll: true,
    });
  }, [
    overview,
    canCompare,
    selection.base,
    selection.head,
    base,
    head,
    owner,
    repo,
    onNavigate,
  ]);

  const compareKey =
    overview && canCompare && selection.base && selection.head
      ? `compare:${owner}/${repo}:${selection.base}:${selection.head}`
      : null;
  const requestedCompareKeyRef = useRef<string | null>(null);
  const compareResource = useLiveResource<RepoCompareResponse>(
    compareKey,
    (signal) => {
      requestedCompareKeyRef.current = compareKey;
      return fetchCompare(owner, repo, {
        base: selection.base,
        head: selection.head,
        signal,
      });
    },
  );
  /* The hook keeps the previous snapshot during a same-key reload. On a key
   * change it only flips to loading inside its effect, which can leave one
   * painted frame of the previous comparison under the new selectors. Gate
   * the data on the key that produced it so the swap is immediate. */
  const compareStateCurrent = requestedCompareKeyRef.current === compareKey;
  const compare =
    compareResource.state.status === 'success' && compareStateCurrent
      ? compareResource.state.data
      : null;
  const compareError =
    compareResource.state.status === 'error' && compareStateCurrent
      ? compareResource.state.error
      : null;
  const compareLoading =
    canCompare && compareKey !== null && compare === null && compareError === null;

  /* The compare response carries commit authors; registering them lets the
   * shared Avatar resolve names/avatars in the compact commit rows. */
  useEffect(() => {
    if (compare) registerLiveUsers(collectCommitUsers(compare.commits));
  }, [compare]);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<PullFormErrors>({});
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const initializedKeyRef = useRef<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const submitErrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!compare) return;
    const key = `${compare.base}\u0000${compare.head}`;
    if (initializedKeyRef.current === key) return;
    initializedKeyRef.current = key;
    setTitle(defaultPullTitle(compare));
    setBody('');
    setErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [compare]);

  useEffect(() => {
    if (submitError != null) submitErrorRef.current?.focus?.();
  }, [submitError]);

  if (overviewResource.state.status === 'loading') {
    return <ComparePageSkeleton />;
  }

  if (overviewResource.state.status === 'error') {
    const notFound = isNotFoundError(overviewResource.state.error);
    return (
      <div className="lcp-page">
        <div className="page-wrap lcp-content">
          <CompareErrorState
            title={notFound ? 'Repository not found' : 'Couldn’t load this repository'}
            error={overviewResource.state.error}
            onRetry={notFound ? undefined : overviewResource.reload}
            actions={
              notFound ? (
                <Button variant="primary" onClick={() => onNavigate('/')}>
                  Back to dashboard
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  if (!overview) {
    return <ComparePageSkeleton />;
  }

  const header = (
    <LiveRepoHeader
      overview={overview}
      active={null}
      onNavigateRoot={() => onNavigate(repoHref(owner, repo))}
      onNavigateRepo={(surface) => onNavigate(`${repoHref(owner, repo)}/${surface}`)}
      onOpenCompare={() =>
        onNavigate(compareHref(owner, repo, selection.base, selection.head))
      }
      onOpenCommit={(sha) => onNavigate(commitHref(owner, repo, sha))}
    />
  );

  function changeBase(nextBase: string) {
    if (!nextBase || nextBase === selection.base || submitting) return;
    onNavigate(compareHref(owner, repo, nextBase, selection.head), { replace: true });
  }

  function changeHead(nextHead: string) {
    if (!nextHead || nextHead === selection.head || submitting) return;
    onNavigate(compareHref(owner, repo, selection.base, nextHead), { replace: true });
  }

  function swapRefs() {
    if (submitting) return;
    const swapped = swapCompareRefs({ base: selection.base, head: selection.head });
    onNavigate(compareHref(owner, repo, swapped.base, swapped.head), { replace: true });
  }

  function refreshComparison() {
    setSubmitError(null);
    compareResource.reload();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      submitting ||
      compareResource.isRefreshing ||
      !compare ||
      !compare.canOpenPullRequest ||
      compare.existingPull
    ) {
      return;
    }
    const nextErrors = validatePullRequestInput({ title, body });
    setErrors(nextErrors);
    setSubmitError(null);
    if (hasPullFormErrors(nextErrors)) {
      if (nextErrors.title) titleRef.current?.focus();
      else if (nextErrors.body) bodyRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const trimmedTitle = title.trim();
      const trimmedBody = body.trim();
      const created = await createPullRequest(owner, repo, {
        title: trimmedTitle,
        ...(trimmedBody ? { body: trimmedBody } : {}),
        base: compare.base,
        head: compare.head,
      });
      onNavigate(pullWebHref(owner, repo, created.number));
    } catch (error: unknown) {
      setSubmitting(false);
      setSubmitError(error);
      if (
        error instanceof ApiError &&
        error.code === 'validation_failed' &&
        error.fieldErrors
      ) {
        setErrors({
          title: error.fieldErrors.title,
          body: error.fieldErrors.body,
        });
      }
    }
  }

  const summary = compare ? summarizeCompare(compare) : null;
  const blocker = compare ? comparePullBlocker(compare) : null;
  const pullExists =
    submitError instanceof ApiError &&
    (submitError.status === 409 || submitError.code === 'pull_request_exists');

  return (
    <div className="lcp-page">
      {header}

      <div className="page-wrap lcp-content">
        <div className="lcp-heading">
          <div className="lcp-heading__main">
            <h1 className="lcp-heading__title">Compare branches</h1>
            <p className="lcp-heading__subtitle">
              Review commits and changed files, then open a pull request against{' '}
              <span className="mono">{selection.base || overview.defaultBranch || 'the base branch'}</span>.
            </p>
          </div>
          {canCompare && (
            <div className="lcp-heading__actions">
              {compareResource.isRefreshing && (
                <span className="lcp-updating">
                  <RefreshCw aria-hidden="true" />
                  Updating
                </span>
              )}
              <Button
                size="sm"
                onClick={() => {
                  overviewResource.reload();
                  refreshComparison();
                }}
                loading={compareResource.isRefreshing}
                disabled={overviewResource.isRefreshing || submitting}
                title="Refresh branches and comparison"
              >
                <RefreshCw aria-hidden="true" />
                Refresh
              </Button>
            </div>
          )}
        </div>

        {!canCompare ? (
          <div className="panel lcp-empty lcp-empty--page">
            {overview.repo.empty ? (
              <EmptyState
                icon={GitBranch}
                title="No branches to compare yet"
                body="This repository is empty. Push at least two branches to Forgejo, then come back to compare them and open a pull request."
                actions={
                  <Button onClick={() => onNavigate(repoHref(owner, repo))}>
                    Back to repository
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={GitBranch}
                title="Nothing to compare yet"
                body={
                  <>
                    Comparisons need at least two branches. This repository has only{' '}
                    <span className="mono">{overview.defaultBranch || 'one branch'}</span>{' '}
                    so far — create another branch in Forgejo, then return here to compare it and
                    open a pull request.
                  </>
                }
                actions={
                  <Button onClick={() => onNavigate(repoHref(owner, repo))}>
                    Back to repository
                  </Button>
                }
              />
            )}
          </div>
        ) : (
          <>
            <div className="panel lcp-switcher" aria-label="Comparison branches">
              <label className="lcp-ref">
                <span className="lcp-ref__label">base</span>
                <span className="lcp-ref__control">
                  <GitBranch aria-hidden="true" />
                  <select
                    className="lcp-ref__select"
                    value={selection.base}
                    onChange={(event) => changeBase(event.target.value)}
                    aria-label="Base branch to compare from"
                    disabled={submitting}
                  >
                    {selection.branches.map((option) => (
                      <option key={`base:${option.value}`} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="lcp-ref__chevron" aria-hidden="true" />
                </span>
              </label>

              <button
                type="button"
                className="lcp-swap"
                aria-label="Swap base and compare branches"
                title="Swap base and compare branches"
                onClick={swapRefs}
                disabled={submitting || selection.base === selection.head}
              >
                <ArrowLeftRight aria-hidden="true" />
              </button>

              <label className="lcp-ref">
                <span className="lcp-ref__label">compare</span>
                <span className="lcp-ref__control">
                  <GitBranch aria-hidden="true" />
                  <select
                    className="lcp-ref__select"
                    value={selection.head}
                    onChange={(event) => changeHead(event.target.value)}
                    aria-label="Compare branch (head)"
                    disabled={submitting}
                  >
                    {selection.branches.map((option) => (
                      <option key={`head:${option.value}`} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="lcp-ref__chevron" aria-hidden="true" />
                </span>
              </label>
            </div>

            {compareLoading && <CompareResultSkeleton />}

            {compareError !== null && (
              <CompareErrorState
                title="Couldn’t compare these branches"
                error={compareError}
                onRetry={refreshComparison}
                actions={
                  <>
                    <Button variant="primary" onClick={refreshComparison}>
                      <RefreshCw aria-hidden="true" />
                      Try again
                    </Button>
                    <Button onClick={() => onNavigate(repoHref(owner, repo))}>
                      Back to repository
                    </Button>
                  </>
                }
              />
            )}

            {compare && summary && (
              <>
                <div className="lcp-summary">
                  <div className="lcp-summary__refs">
                    <span className="lcp-summary__label">Comparing</span>
                    <span className="lcp-ref-chip">
                      <span className="lcp-ref-chip__label">base</span>
                      <span className="mono">{compare.base}</span>
                    </span>
                    <ArrowLeftRight aria-hidden="true" />
                    <span className="lcp-ref-chip">
                      <span className="lcp-ref-chip__label">compare</span>
                      <span className="mono">{compare.head}</span>
                    </span>
                  </div>
                  <div className="lcp-summary__stats">
                    <span>{summary.commitsLabel}</span>
                    <span>{summary.filesLabel}</span>
                  </div>
                </div>

                {compare.existingPull && (
                  <div className="panel lcp-existing" role="status">
                    <span className="lcp-existing__icon">
                      <GitPullRequest aria-hidden="true" />
                    </span>
                    <div className="lcp-existing__body">
                      <p className="lcp-existing__label">
                        {existingPullLabel(compare.existingPull)}
                      </p>
                      <p className="lcp-existing__hint">
                        {(compare.blockedReason ?? '').trim() ||
                          'A pull request already targets these branches, so a new one can’t be opened from this comparison.'}
                      </p>
                    </div>
                    <a
                      className="btn btn-primary"
                      href={existingPullHref(compare.existingPull, owner, repo)}
                      onClick={(event) =>
                        handleCompareLink(
                          event,
                          existingPullHref(compare.existingPull!, owner, repo),
                          onNavigate,
                        )
                      }
                    >
                      View pull request #{compare.existingPull.number}
                    </a>
                  </div>
                )}

                {!compare.canOpenPullRequest && !compare.existingPull && blocker && (
                  <div className="lcp-blocked" role="status">
                    <AlertTriangle aria-hidden="true" />
                    <div className="lcp-blocked__text">
                      <strong>Can’t open a pull request from this comparison</strong>
                      <span>{blocker}</span>
                    </div>
                  </div>
                )}

                {compare.canOpenPullRequest && !compare.existingPull && (
                  <form className="panel lcp-form" onSubmit={handleSubmit} noValidate>
                    <div className="lcp-form__head">
                      <h2 className="lcp-form__title">Open pull request</h2>
                      <p className="lcp-form__subtitle">
                        Merge <span className="mono">{compare.head}</span> into{' '}
                        <span className="mono">{compare.base}</span>.
                      </p>
                    </div>

                    <div className="lcp-field">
                      <label className="lcp-field__label" htmlFor="lcp-pr-title">
                        Title
                      </label>
                      <input
                        id="lcp-pr-title"
                        ref={titleRef}
                        className="input lcp-input"
                        type="text"
                        value={title}
                        onChange={(event) => {
                          setTitle(event.target.value);
                          if (errors.title) {
                            setErrors((previous) => ({ ...previous, title: undefined }));
                          }
                        }}
                        placeholder="Pull request title"
                        autoComplete="off"
                        disabled={submitting}
                        aria-invalid={errors.title ? 'true' : undefined}
                        aria-describedby={
                          errors.title ? 'lcp-pr-title-error' : 'lcp-pr-title-hint'
                        }
                      />
                      {errors.title ? (
                        <p
                          id="lcp-pr-title-error"
                          className="lcp-field__error"
                          role="alert"
                        >
                          {errors.title}
                        </p>
                      ) : (
                        <p id="lcp-pr-title-hint" className="lcp-field__hint">
                          Required · up to {MAX_PULL_TITLE_LENGTH} characters ·{' '}
                          {title.trim().length}/{MAX_PULL_TITLE_LENGTH}
                        </p>
                      )}
                    </div>

                    <div className="lcp-field">
                      <label className="lcp-field__label" htmlFor="lcp-pr-body">
                        Description <span className="lcp-field__optional">optional</span>
                      </label>
                      <textarea
                        id="lcp-pr-body"
                        ref={bodyRef}
                        className="input lcp-textarea"
                        value={body}
                        onChange={(event) => {
                          setBody(event.target.value);
                          if (errors.body) {
                            setErrors((previous) => ({ ...previous, body: undefined }));
                          }
                        }}
                        placeholder="Add context for reviewers…"
                        rows={5}
                        disabled={submitting}
                        aria-invalid={errors.body ? 'true' : undefined}
                        aria-describedby={
                          errors.body ? 'lcp-pr-body-error' : 'lcp-pr-body-hint'
                        }
                      />
                      {errors.body ? (
                        <p id="lcp-pr-body-error" className="lcp-field__error" role="alert">
                          {errors.body}
                        </p>
                      ) : (
                        <p id="lcp-pr-body-hint" className="lcp-field__hint">
                          Optional · up to {MAX_PULL_BODY_LENGTH.toLocaleString('en-US')}{' '}
                          characters · {body.trim().length.toLocaleString('en-US')} used
                        </p>
                      )}
                    </div>

                    {submitError != null && (
                      <div
                        className="lcp-submit-error"
                        role="alert"
                        ref={submitErrorRef}
                        tabIndex={-1}
                      >
                        <AlertTriangle aria-hidden="true" />
                        <div className="lcp-submit-error__text">
                          <p>{pullSubmitErrorMessage(submitError)}</p>
                          {pullExists && (
                            <p className="lcp-submit-error__hint">
                              Refresh the comparison to see and link the existing pull request
                              instead of opening another one.
                            </p>
                          )}
                        </div>
                        {pullExists && (
                          <button
                            type="button"
                            className="lcp-submit-error__action"
                            onClick={refreshComparison}
                          >
                            Refresh comparison
                          </button>
                        )}
                      </div>
                    )}

                    <div className="lcp-form__actions">
                      <Button
                        type="submit"
                        variant="primary"
                        loading={submitting}
                        disabled={submitting || compareResource.isRefreshing}
                      >
                        <GitPullRequest aria-hidden="true" />
                        {submitting ? 'Creating pull request…' : 'Create pull request'}
                      </Button>
                      {submitting && (
                        <span className="lcp-form__hint" role="status">
                          Creating the pull request in Forgejo…
                        </span>
                      )}
                    </div>
                  </form>
                )}

                <section className="lcp-section" aria-labelledby="lcp-commits-title">
                  <div className="lcp-section__head">
                    <h2 id="lcp-commits-title" className="lcp-section__title">
                      Commits
                    </h2>
                    <span className="lcp-section__count">{summary.commitsLabel}</span>
                    {summary.truncatedCommits && (
                      <span className="lcp-section__note">{summary.truncationNotice}</span>
                    )}
                  </div>
                  {compare.commits.length === 0 ? (
                    <div className="panel lcp-empty-row">
                      <GitCommit aria-hidden="true" />
                      <span>
                        No commits between <span className="mono">{compare.base}</span> and{' '}
                        <span className="mono">{compare.head}</span>.
                      </span>
                    </div>
                  ) : (
                    <div className="panel lcp-list-panel">
                      <ul className="lcp-commits" role="list" aria-label="Commits in comparison">
                        {compare.commits.map((commit) => (
                          <CompareCommitRow
                            key={commit.sha}
                            commit={commit}
                            owner={owner}
                            repo={repo}
                            onNavigate={onNavigate}
                          />
                        ))}
                      </ul>
                      {summary.truncatedCommits && (
                        <div className="lcp-truncated" role="status">
                          <Info aria-hidden="true" />
                          <span>{summary.truncationNotice}</span>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                <section className="lcp-section" aria-labelledby="lcp-files-title">
                  <div className="lcp-section__head">
                    <h2 id="lcp-files-title" className="lcp-section__title">
                      Files changed
                    </h2>
                    <span className="lcp-section__count">{summary.filesLabel}</span>
                    {summary.filesTruncated ? (
                      <span className="lcp-section__note" role="status">
                        {summary.fileTruncationNotice}
                      </span>
                    ) : (
                      <span className="lcp-section__note">
                        Forgejo reports paths and status here. Line-by-line diffs are available
                        in the pull request after you open it.
                      </span>
                    )}
                  </div>
                  {compare.files.length === 0 ? (
                    <div className="panel lcp-empty-row">
                      <Info aria-hidden="true" />
                      <span>No files changed between these branches.</span>
                    </div>
                  ) : (
                    <div className="panel lcp-list-panel">
                      <ul className="lcp-files" role="list" aria-label="Files changed">
                        {compare.files.map((file) => {
                          const meta = compareFileStatusMeta(file.status);
                          const href = headTreeHref(owner, repo, compare.head, file.path);
                          return (
                            <li className="lcp-file" key={file.path}>
                              <Badge
                                variant={meta.tone}
                                square
                                title={`Status: ${meta.label}`}
                                className="lcp-status"
                              >
                                {meta.letter}
                              </Badge>
                              <a
                                className="lcp-file__path mono"
                                href={href}
                                title={`View ${file.path} at ${compare.head}`}
                                onClick={(event) => handleCompareLink(event, href, onNavigate)}
                              >
                                {file.path}
                              </a>
                              <Badge variant="muted" outline className="lcp-file__status">
                                {meta.label}
                              </Badge>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function pullSubmitErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409 || error.code === 'pull_request_exists') {
      return 'A pull request already exists for these branches.';
    }
    if (error.status === 422) {
      return error.message || 'Check the title and description and try again.';
    }
    if (error.status === 404) {
      return 'The repository or branch no longer exists. Refresh the comparison and try again.';
    }
    return error.message;
  }
  return errorMessage(error);
}

function CompareCommitRow({
  commit,
  owner,
  repo,
  onNavigate,
}: {
  commit: RepoCompareResponse['commits'][number];
  owner: string;
  repo: string;
  onNavigate: CompareNavigation;
}) {
  const href = commitHref(owner, repo, commit.sha);
  const author = commitAuthorUser(commit);
  const stats = formatCommitStats(commit.stats);
  const displaySha = commit.shortSha || shortSha(commit.sha);
  return (
    <li className="lcp-commit">
      <a
        className="lcp-commit__link"
        href={href}
        title={`Open commit ${displaySha}`}
        onClick={(event) => handleCompareLink(event, href, onNavigate)}
      >
        <Avatar
          login={author.login}
          name={author.name}
          initials={author.initials}
          hue={author.hue}
          size="xs"
        />
        <span className="lcp-commit__main">
          <span className="lcp-commit__subject">{messageCleanup(commit.message)}</span>
          <span className="lcp-commit__meta">
            <span className="lcp-commit__author">{commit.authorName || author.name}</span>
            {commit.authorLogin && (
              <span className="lcp-commit__login mono">@{commit.authorLogin}</span>
            )}
            {commit.committedAt ? (
              <RelativeTime value={commit.committedAt} />
            ) : (
              <span>Unknown date</span>
            )}
            <span className="lcp-commit__sha mono" title={commit.sha}>
              {displaySha}
            </span>
          </span>
        </span>
        {stats && (
          <span
            className="lcp-commit__stats"
            aria-label={`${stats.additions} additions, ${stats.deletions} deletions`}
          >
            <span className="lcp-stat lcp-stat--add">{stats.additions}</span>
            <span className="lcp-stat lcp-stat--del">{stats.deletions}</span>
          </span>
        )}
      </a>
    </li>
  );
}

function ComparePageSkeleton() {
  return (
    <div className="lcp-page" aria-busy="true" aria-label="Loading compare page">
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
      <div className="page-wrap lcp-content">
        <div className="lcp-heading">
          <div className="grow stack gap-8">
            <Skeleton width={200} height={20} />
            <Skeleton width={380} height={12} />
          </div>
          <Skeleton width={92} height={30} />
        </div>
        <div className="panel lcp-switcher">
          <Skeleton width={190} height={32} />
          <Skeleton width={30} height={30} circle />
          <Skeleton width={190} height={32} />
        </div>
        <CompareResultSkeleton />
      </div>
    </div>
  );
}

function CompareResultSkeleton() {
  return (
    <div className="lcp-skeleton" aria-busy="true" aria-label="Loading comparison">
      <div className="lcp-skeleton__summary">
        <Skeleton width={190} height={16} />
        <Skeleton width={120} height={12} />
      </div>
      <div className="panel lcp-skeleton__panel">
        <div className="lcp-skeleton__heading">
          <Skeleton width={90} height={15} />
          <Skeleton width={70} height={11} />
        </div>
        {[0, 1, 2].map((index) => (
          <div className="lcp-skeleton__row" key={index}>
            <Skeleton width={22} height={22} circle />
            <div className="grow stack gap-8">
              <Skeleton width={`${58 - index * 8}%`} height={12} />
              <Skeleton width={`${34 - index * 4}%`} height={10} />
            </div>
            <Skeleton width={46} height={11} />
          </div>
        ))}
      </div>
    </div>
  );
}
