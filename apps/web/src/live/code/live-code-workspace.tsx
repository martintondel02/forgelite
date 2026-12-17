import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileQuestion,
  FolderOpen,
  FolderTree,
  RefreshCw,
} from 'lucide-react';
import type { FileResponse, TreeResponse } from '@opengit/shared';
import { Button, CopyButton, Drawer, Skeleton } from '../../components/ui';
import { cn } from '../../lib/utils';
import { errorMessage } from '../api';
import { fetchRepoFile, fetchRepoOverview, fetchRepoTree, type RepoOverviewResponse } from './live-code-api.ts';
import { useLiveResource } from './live-code-query.ts';
import {
  breadcrumbsForPath,
  effectiveRef,
  errorCode,
  findReadmeEntry,
  isNotFoundError,
  normalizeRepoPath,
  pathModeMismatch,
  type LiveCodeMode,
  type LiveRepoSurface,
} from './code-adapter.ts';
import { LiveCodeSkeleton } from './live-code-skeleton.tsx';
import { LiveRepoHeader } from './live-repo-header.tsx';
import { LiveRefSwitcher } from './live-ref-switcher.tsx';
import { LiveFileTree } from './live-file-tree.tsx';
import { LiveDirectoryView } from './live-directory-view.tsx';
import { LiveFileViewer } from './live-file-viewer.tsx';
import { LiveReadme } from './live-readme.tsx';
import '../../styles/code.css';
import './live-code.css';

export type { LiveCodeMode, LiveRepoSurface };

/**
 * Live repository code explorer.
 *
 * Backed exclusively by the BFF read endpoints (`overview`, `tree`, `file`);
 * there is no write, edit, blame or commit-history surface because no such
 * endpoint exists for this slice. The parent owns routing: every navigation is
 * expressed as `onNavigate(path, mode, ref)` and the Lead integrates the route
 * (`/repos/:owner/:repo/tree/:ref/*` and `/blob/:ref/*`).
 *
 * Loading, retry and 404 states are handled for the repository overview, the
 * tree (including path/mode mismatches) and the file. Directory pages are
 * loaded lazily as the tree expands, and the root README is fetched from the
 * file endpoint and rendered as Markdown.
 */
export interface LiveCodeWorkspaceProps {
  owner: string;
  repo: string;
  /** Decoded ref from the route; falls back to the repository default branch. */
  refName?: string;
  /** Decoded repository path; `''`/undefined for the root. */
  path?: string;
  mode: LiveCodeMode;
  onNavigate: (path: string, mode: LiveCodeMode, ref: string) => void;
  /** Optional callbacks for the repository tabs (fall back to real anchors). */
  onNavigateRepo?: (surface: LiveRepoSurface) => void;
  onOpenCompare?: () => void;
  onOpenCommit?: (sha: string) => void;
}

export function LiveCodeWorkspace({
  owner,
  repo,
  refName,
  path,
  mode,
  onNavigate,
  onNavigateRepo,
  onOpenCompare,
  onOpenCommit,
}: LiveCodeWorkspaceProps) {
  const decodedPath = normalizeRepoPath(path);
  const [filesOpen, setFilesOpen] = useState(false);

  const overviewResource = useLiveResource<RepoOverviewResponse>(
    `overview:${owner}/${repo}`,
    (signal) => fetchRepoOverview(owner, repo, signal),
  );
  const overview =
    overviewResource.state.status === 'success' ? overviewResource.state.data : null;
  const effectiveRefName = effectiveRef(refName, overview);
  const ready = overview !== null;
  const repoEmpty = overview?.repo.empty ?? false;

  /* Root tree doubles as the sidebar; directories are loaded per level inside
   * LiveFileTree, so a deep link only fetches the root page once. */
  const rootTreeKey = ready && !repoEmpty ? `tree:${owner}/${repo}:${effectiveRefName}:root` : null;
  const rootTreeResource = useLiveResource<TreeResponse>(
    rootTreeKey,
    (signal) => fetchRepoTree(owner, repo, { ref: effectiveRefName, path: '', signal }),
  );

  const directoryKey =
    ready && !repoEmpty && mode === 'tree' && decodedPath
      ? `tree:${owner}/${repo}:${effectiveRefName}:${decodedPath}`
      : null;
  const directoryResource = useLiveResource<TreeResponse>(
    directoryKey,
    (signal) => fetchRepoTree(owner, repo, { ref: effectiveRefName, path: decodedPath, signal }),
  );

  const fileKey =
    ready && !repoEmpty && mode === 'blob' && decodedPath
      ? `file:${owner}/${repo}:${effectiveRefName}:${decodedPath}`
      : null;
  const fileResource = useLiveResource<FileResponse>(
    fileKey,
    (signal) => fetchRepoFile(owner, repo, { ref: effectiveRefName, path: decodedPath, signal }),
  );

  const readmeEntry = useMemo(() => {
    if (mode !== 'tree' || decodedPath || rootTreeResource.state.status !== 'success') return null;
    return findReadmeEntry(rootTreeResource.state.data.entries);
  }, [mode, decodedPath, rootTreeResource.state]);

  const readmeKey =
    readmeEntry && !repoEmpty
      ? `file:${owner}/${repo}:${effectiveRefName}:${readmeEntry.path}`
      : null;
  const readmeResource = useLiveResource<FileResponse>(
    readmeKey,
    readmeEntry
      ? (signal) =>
          fetchRepoFile(owner, repo, { ref: effectiveRefName, path: readmeEntry.path, signal })
      : null,
  );

  const breadcrumbs = useMemo(
    () =>
      ready
        ? breadcrumbsForPath(owner, repo, effectiveRefName, decodedPath, mode, overview?.repo.name)
        : [],
    [ready, owner, repo, effectiveRefName, decodedPath, mode, overview?.repo.name],
  );

  function navigate(nextPath: string, nextMode: LiveCodeMode) {
    onNavigate(nextPath, nextMode, effectiveRefName);
  }

  function selectRef(nextRef: string) {
    if (nextRef === effectiveRefName) return;
    onNavigate(decodedPath, mode, nextRef);
  }

  function refresh() {
    overviewResource.reload();
    if (repoEmpty) return;
    rootTreeResource.reload();
    if (mode === 'tree' && decodedPath) directoryResource.reload();
    if (mode === 'blob' && decodedPath) fileResource.reload();
    if (readmeEntry) readmeResource.reload();
  }

  const isRefreshing =
    overviewResource.isRefreshing ||
    rootTreeResource.isRefreshing ||
    directoryResource.isRefreshing ||
    fileResource.isRefreshing ||
    readmeResource.isRefreshing;

  if (overviewResource.state.status === 'loading') {
    return <LiveCodeSkeleton />;
  }

  if (overviewResource.state.status === 'error') {
    const notFound = isNotFoundError(overviewResource.state.error);
    return (
      <div className="lc-page">
        <ContentState
          icon={notFound ? FileQuestion : AlertTriangle}
          title={notFound ? 'Repository not found' : 'Couldn’t load this repository'}
          body={
            notFound
              ? `The repository ${owner}/${repo} doesn’t exist on this OpenGit instance, or your account can’t see it.`
              : errorMessage(overviewResource.state.error)
          }
          code={errorCode(overviewResource.state.error)}
          actions={
            <>
              <Button variant="primary" onClick={() => overviewResource.reload()}>
                <RefreshCw aria-hidden="true" />
                Try again
              </Button>
              <a className="btn" href="/">
                Back to dashboard
              </a>
            </>
          }
        />
      </div>
    );
  }

  const treeRootStatus = rootTreeResource.state.status;
  const treeRootEntries =
    rootTreeResource.state.status === 'success' ? rootTreeResource.state.data.entries : null;

  const sidebarTree = (
    <LiveFileTree
      owner={owner}
      repo={repo}
      refName={effectiveRefName}
      currentPath={decodedPath}
      mode={mode}
      rootEntries={treeRootEntries}
      rootStatus={treeRootStatus}
      rootError={rootTreeResource.state.status === 'error' ? rootTreeResource.state.error : null}
      onRetryRoot={() => rootTreeResource.reload()}
      onNavigate={navigate}
    />
  );

  return (
    <div className="lc-page code-page">
      <LiveRepoHeader
        overview={overview as RepoOverviewResponse}
        onNavigateRoot={() => navigate('', 'tree')}
        onNavigateRepo={onNavigateRepo}
        onOpenCompare={onOpenCompare}
        onOpenCommit={onOpenCommit}
      />

      <div className="page-wrap code-toolbar lc-toolbar">
        {overview && (
          <LiveRefSwitcher
            branches={overview.branches}
            tags={overview.tags}
            currentRef={effectiveRefName}
            defaultBranch={overview.defaultBranch}
            onSelect={selectRef}
          />
        )}

        <nav className="code-breadcrumb lc-breadcrumb" aria-label="Breadcrumb">
          {breadcrumbs.map((crumb, index) => (
            <span key={crumb.path || 'root'} className="lc-breadcrumb__part">
              {index > 0 && <ChevronRight className="code-breadcrumb__sep" aria-hidden="true" />}
              {crumb.current ? (
                <span className="code-breadcrumb__item code-breadcrumb__item--current">
                  {crumb.label}
                </span>
              ) : (
                <a
                  href={crumb.href}
                  className={cn(
                    'code-breadcrumb__item',
                    index === 0 && 'code-breadcrumb__root',
                  )}
                  onClick={(event) => {
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    navigate(crumb.path, 'tree');
                  }}
                >
                  {crumb.label}
                </a>
              )}
            </span>
          ))}
        </nav>

        <div className="code-toolbar__actions">
          <Button
            size="sm"
            className="code-toolbar__files"
            onClick={() => setFilesOpen(true)}
            aria-label="Browse files"
          >
            <FolderTree aria-hidden="true" />
            Files
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={refresh}
            loading={isRefreshing}
            aria-label="Refresh repository"
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {repoEmpty ? (
        <ContentState
          icon={FolderOpen}
          title="This repository is empty"
          body="There are no commits on this repository yet. Push a first commit, then reload this page to browse its tree."
          actions={
            <>
              <CopyButton
                value={overview?.repo.cloneUrl ?? ''}
                label="Copy HTTPS clone URL"
                showLabel
              />
              <CopyButton
                value={overview?.repo.sshUrl ?? ''}
                label="Copy SSH clone URL"
                showLabel
              />
              <Button onClick={refresh}>
                <RefreshCw aria-hidden="true" />
                Reload
              </Button>
            </>
          }
        />
      ) : mode === 'blob' ? (
        <BlobContent
          owner={owner}
          repo={repo}
          refName={effectiveRefName}
          path={decodedPath}
          fileResource={fileResource}
          onNavigate={navigate}
          onRefresh={refresh}
        >
          {sidebarTree}
        </BlobContent>
      ) : (
        <TreeContent
          owner={owner}
          repo={repo}
          refName={effectiveRefName}
          path={decodedPath}
          rootTree={rootTreeResource.state}
          directoryTree={decodedPath ? directoryResource.state : null}
          onNavigate={navigate}
          onRetryRoot={() => rootTreeResource.reload()}
          onRetryDirectory={() => directoryResource.reload()}
          onRefresh={refresh}
          readme={
            decodedPath === '' && readmeEntry ? (
              <LiveReadme
                path={readmeEntry.path}
                owner={owner}
                repo={repo}
                refName={effectiveRefName}
                content={
                  readmeResource.state.status === 'success' ? readmeResource.state.data.content : null
                }
                loading={readmeResource.state.status === 'loading'}
                error={
                  readmeResource.state.status === 'error' ? readmeResource.state.error : undefined
                }
                onRetry={() => readmeResource.reload()}
              />
            ) : undefined
          }
        >
          {sidebarTree}
        </TreeContent>
      )}

      <Drawer open={filesOpen} onClose={() => setFilesOpen(false)} title="Files">
        <div className="code-drawer-tree">
          <LiveFileTree
            owner={owner}
            repo={repo}
            refName={effectiveRefName}
            currentPath={decodedPath}
            mode={mode}
            rootEntries={treeRootEntries}
            rootStatus={treeRootStatus}
            rootError={rootTreeResource.state.status === 'error' ? rootTreeResource.state.error : null}
            onRetryRoot={() => rootTreeResource.reload()}
            onNavigate={(nextPath, nextMode) => {
              setFilesOpen(false);
              navigate(nextPath, nextMode);
            }}
          />
        </div>
      </Drawer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Tree mode                                                           */
/* ------------------------------------------------------------------ */

function TreeContent({
  owner,
  repo,
  refName,
  path,
  rootTree,
  directoryTree,
  onNavigate,
  onRetryRoot,
  onRetryDirectory,
  onRefresh,
  readme,
  children,
}: {
  owner: string;
  repo: string;
  refName: string;
  path: string;
  rootTree: ReturnType<typeof useLiveResource<TreeResponse>>['state'];
  directoryTree: ReturnType<typeof useLiveResource<TreeResponse>>['state'] | null;
  onNavigate: (path: string, mode: LiveCodeMode) => void;
  onRetryRoot: () => void;
  onRetryDirectory: () => void;
  onRefresh: () => void;
  readme?: ReactNode;
  children: ReactNode;
}) {
  const listing = path ? directoryTree : rootTree;
  const state = listing ?? rootTree;

  return (
    <div className="page-wrap lc-body">
      <div className="code-layout">
        <aside className="code-sidebar lc-sidebar">{children}</aside>
        <div className="code-main">
          {state.status === 'loading' ? (
            <TreeMainSkeleton />
          ) : state.status === 'error' ? (
            <TreeError
              path={path}
              error={state.error}
              onNavigate={onNavigate}
              onRetry={path ? onRetryDirectory : onRetryRoot}
              onRefresh={onRefresh}
            />
          ) : (
            <LiveDirectoryView
              owner={owner}
              repo={repo}
              refName={refName}
              path={path}
              entries={state.data.entries}
              onNavigate={(nextPath, nextMode) => onNavigate(nextPath, nextMode)}
              readme={path ? undefined : readme}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function TreeMainSkeleton() {
  return (
    <div className="lc-main-skeleton" aria-busy="true" aria-label="Loading directory">
      <div className="lc-skeleton-table">
        <div className="code-table">
          <div className="code-table__head">
            <span>Name</span>
            <span>Type</span>
            <span>Size</span>
          </div>
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="code-table__row">
              <SkeletonRowName index={index} />
              <span className="code-table__message">
                <Skeleton width={52} height={10} />
              </span>
              <span className="code-table__age">
                <Skeleton width={38} height={10} />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SkeletonRowName({ index }: { index: number }) {
  return (
    <span className="code-table__name">
      <Skeleton width={14} height={14} circle />
      <Skeleton width={`${42 + ((index * 13) % 38)}%`} height={11} />
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Blob mode                                                           */
/* ------------------------------------------------------------------ */

function BlobContent({
  owner,
  repo,
  refName,
  path,
  fileResource,
  onNavigate,
  onRefresh,
  children,
}: {
  owner: string;
  repo: string;
  refName: string;
  path: string;
  fileResource: ReturnType<typeof useLiveResource<FileResponse>>;
  onNavigate: (path: string, mode: LiveCodeMode) => void;
  onRefresh: () => void;
  children: ReactNode;
}) {
  if (!path) {
    return (
      <ContentState
        icon={FileQuestion}
        title="No file selected"
        body="Choose a file from the repository tree to view its source."
        actions={
          <Button variant="primary" onClick={() => onNavigate('', 'tree')}>
            Browse repository
          </Button>
        }
      />
    );
  }

  if (fileResource.state.status === 'loading') {
    return (
      <div className="page-wrap lc-body">
        <div className="code-layout">
          <aside className="code-sidebar lc-sidebar">{children}</aside>
          <div className="code-main">
            <div className="lc-skeleton-file">
              <Skeleton height={40} />
              {Array.from({ length: 14 }, (_, index) => (
                <Skeleton key={index} width={`${54 + ((index * 17) % 38)}%`} height={13} />
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (fileResource.state.status === 'error') {
    const error = fileResource.state.error;
    const notFound = isNotFoundError(error);
    const mismatch = pathModeMismatch(error);
    if (mismatch === 'directory') {
      return (
        <ContentState
          icon={FolderOpen}
          title="This path is a directory"
          body={`${path} is a directory, not a file. Open it as a tree instead.`}
          actions={
            <Button variant="primary" onClick={() => onNavigate(path, 'tree')}>
              Browse directory
            </Button>
          }
        />
      );
    }
    return (
      <ContentState
        icon={notFound ? FileQuestion : AlertTriangle}
        title={notFound ? 'File not found' : 'Couldn’t load this file'}
        body={
          notFound
            ? `${path} doesn’t exist on ${refName}. It may have been removed or moved.`
            : errorMessage(error)
        }
        code={errorCode(error)}
        actions={
          <>
            <Button variant="primary" onClick={onRefresh}>
              <RefreshCw aria-hidden="true" />
              Try again
            </Button>
            <Button onClick={() => onNavigate('', 'tree')}>Browse files</Button>
          </>
        }
      />
    );
  }

  return (
    <div className="page-wrap lc-body">
      <div className="code-layout">
        <aside className="code-sidebar lc-sidebar">{children}</aside>
        <div className="code-main">
          <LiveFileViewer file={fileResource.state.data} onRetry={onRefresh} />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shared state card                                                   */
/* ------------------------------------------------------------------ */

function ContentState({
  icon: Icon,
  title,
  body,
  code,
  actions,
  contained = false,
}: {
  icon: typeof AlertTriangle;
  title: string;
  body: string;
  code?: string | null;
  actions?: ReactNode;
  contained?: boolean;
}) {
  return (
    <div className={cn('lc-content', !contained && 'page-wrap')}>
      <div className="panel lc-state-card">
        <div className="live-state">
          <span className={cn('live-state__icon', code && 'live-state__icon--danger')}>
            <Icon aria-hidden="true" />
          </span>
          <h2 className="live-state__title">{title}</h2>
          <p className="live-state__body">{body}</p>
          {code && <span className="live-state__meta mono">{code}</span>}
          {actions && <div className="live-state__actions">{actions}</div>}
        </div>
      </div>
    </div>
  );
}

function TreeError({
  path,
  error,
  onNavigate,
  onRetry,
  onRefresh,
}: {
  path: string;
  error: unknown;
  onNavigate: (path: string, mode: LiveCodeMode) => void;
  onRetry: () => void;
  onRefresh: () => void;
}) {
  const mismatch = pathModeMismatch(error);
  if (mismatch === 'file') {
    return (
      <ContentState
        icon={FileQuestion}
        title="This path is a file"
        body={`${path} is a file, not a directory. Open it as a file instead.`}
        contained
        actions={
          <Button variant="primary" onClick={() => onNavigate(path, 'blob')}>
            Open file
          </Button>
        }
      />
    );
  }
  const notFound = isNotFoundError(error);
  return (
    <ContentState
      icon={notFound ? FolderOpen : AlertTriangle}
      title={notFound ? 'Path not found' : 'Couldn’t load this directory'}
      body={
        notFound
          ? `${path || 'The repository root'} doesn’t exist on the selected ref. It may have been removed or renamed.`
          : errorMessage(error)
      }
      code={errorCode(error)}
      contained
      actions={
        <>
          <Button variant="primary" onClick={onRefresh}>
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
          <Button onClick={onRetry}>Reload directory</Button>
          <Button onClick={() => onNavigate('', 'tree')}>Repository root</Button>
        </>
      }
    />
  );
}
