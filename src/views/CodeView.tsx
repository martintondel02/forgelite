import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileSearch,
  FolderTree,
  PanelLeft,
  Pencil,
  Plus,
  Search,
} from 'lucide-react';
import type { Branch, Commit, FileOverride } from '../types';
import { useApp } from '../app-context';
import { repoCode } from '../data/code';
import { Button, Drawer, Dropdown, EmptyState, Kbd } from '../components/ui';
import { cn, isTypingTarget } from '../lib/utils';
import { CommitBanner } from '../components/code/CommitBanner';
import { CommitHistoryDrawer } from '../components/code/CommitHistoryDrawer';
import { CodeViewer } from '../components/code/CodeViewer';
import { CodeSkeleton } from '../components/code/CodeSkeleton';
import { CreateBranchModal } from '../components/code/CreateBranchModal';
import { DirectoryTable } from '../components/code/DirectoryTable';
import { FileEditorModal, type FileCommitInput } from '../components/code/FileEditorModal';
import { FileTree } from '../components/code/FileTree';
import { ReadmeCard } from '../components/code/ReadmeCard';
import { RefSwitcher } from '../components/code/RefSwitcher';
import { RepoEmptyState } from '../components/code/RepoEmptyState';
import {
  addSessionBranch,
  useSessionBranches,
} from '../components/code/sessionBranches';
import {
  createCommit,
  findNode,
  isSnapshotEmpty,
  latestCommitForPath,
  makeSnapshot,
  repoHref,
} from '../components/code/meta';
import type { CodeViewProps } from './contracts';
import '../styles/code.css';

/* Repositories are only skeleton-loaded once per session, and never on hash
 * changes, so deep links and line selections never flicker. */
const loadedRepos = new Set<string>();

function useRepoLoading(repoId: string): boolean {
  const [loading, setLoading] = useState(
    () => typeof window !== 'undefined' && !loadedRepos.has(repoId),
  );

  useEffect(() => {
    if (loadedRepos.has(repoId)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      loadedRepos.add(repoId);
      setLoading(false);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [repoId]);

  return loading;
}

interface EditorState {
  open: boolean;
  mode: 'create' | 'edit';
  path: string;
  content: string;
}

const CLOSED_EDITOR: EditorState = { open: false, mode: 'create', path: '', content: '' };

function readmeTemplate(repoName: string): string {
  return `# ${repoName}

Describe what this repository is for, who it is for, and how to run it.

## Getting started

\`\`\`bash
# clone the repository
git clone https://forge.nimbus.dev/nimbus-labs/${repoName}.git
cd ${repoName}
\`\`\`

## Project layout

- Document the important directories here.
- Keep this section short; link to deeper docs instead.

## Contributing

Open an issue before starting on a large change. Pull requests are reviewed by the
maintainers listed in CODEOWNERS.

## License

Add a license before making the repository public.
`;
}

export function CodeView({ repoId, refName, path, mode, lineRange }: CodeViewProps) {
  const { repos, fileOverrides, setFileOverrides, navigate, pushToast, currentUser } = useApp();
  const repo = useMemo(() => repos.find((entry) => entry.id === repoId), [repos, repoId]);
  const loading = useRepoLoading(repoId);
  const sessionBranches = useSessionBranches(repoId);
  const snapshot = useMemo(() => makeSnapshot(repoId, repoCode[repoId], fileOverrides), [repoId, fileOverrides]);
  const commitBySha = useMemo(
    () => new Map(snapshot.commits.map((commit) => [commit.sha, commit] as const)),
    [snapshot.commits],
  );

  const [historyOpen, setHistoryOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [editor, setEditor] = useState<EditorState>(CLOSED_EDITOR);
  const searchRef = useRef<HTMLInputElement>(null);

  const pathString = path.join('/');
  const isEmpty = isSnapshotEmpty(snapshot);
  const activeNode = pathString ? findNode(snapshot.tree, pathString) : undefined;
  const file = mode === 'blob' && activeNode?.type === 'file' ? snapshot.files[pathString] : undefined;

  const branches = useMemo<Branch[]>(() => {
    if (!repo) return sessionBranches;
    const byName = new Map<string, Branch>();
    [...repo.branches, ...sessionBranches].forEach((branch) => byName.set(branch.name, branch));
    return [...byName.values()];
  }, [repo, sessionBranches]);

  const isTag = repo?.tags.some((tag) => tag.name === refName) ?? false;
  const allRefs = useMemo(
    () => [...branches.map((branch) => branch.name), ...(repo?.tags.map((tag) => tag.name) ?? [])],
    [branches, repo],
  );

  const viewCommit = useMemo<Commit | undefined>(() => {
    if (isEmpty) return undefined;
    if (!pathString) return snapshot.commits[0];
    return latestCommitForPath(pathString, snapshot, commitBySha) ?? snapshot.commits[0];
  }, [isEmpty, pathString, snapshot, commitBySha]);

  const currentSha =
    branches.find((branch) => branch.name === refName)?.sha ??
    repo?.tags.find((tag) => tag.name === refName)?.sha ??
    snapshot.commits[0]?.sha ??
    '';

  useEffect(() => {
    setFilesOpen(false);
    setHistoryOpen(false);
    setBranchModalOpen(false);
    setEditor(CLOSED_EDITOR);
  }, [repoId, refName]);

  /* Keyboard: `f` focuses the file finder unless the user is typing or an overlay is open. */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('.modal-shell, .drawer-shell, .code-ref-menu')) return;
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        focusFileFinder();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function focusFileFinder() {
    if (window.matchMedia('(max-width: 1023px)').matches) {
      setFilesOpen(true);
    } else {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }

  function openDir(targetPath: string) {
    if (!repo) return;
    navigate(repoHref(repo.owner, repo.name, refName, 'tree', targetPath));
  }

  function openBlob(targetPath: string) {
    if (!repo) return;
    navigate(repoHref(repo.owner, repo.name, refName, 'blob', targetPath));
  }

  function selectRef(name: string) {
    if (!repo) return;
    navigate(repoHref(repo.owner, repo.name, name, mode, pathString));
  }

  function startCreate(prefillPath = '') {
    setEditor({ open: true, mode: 'create', path: prefillPath, content: '' });
  }

  function startReadme(pathOverride?: string) {
    setEditor({
      open: true,
      mode: 'create',
      path: pathOverride ?? 'README.md',
      content: readmeTemplate(repo?.name ?? 'repository'),
    });
  }

  function startEdit(targetPath: string) {
    const targetFile = snapshot.files[targetPath];
    if (!targetFile) return;
    setEditor({
      open: true,
      mode: 'edit',
      path: targetPath,
      content: targetFile.content,
    });
  }

  function handleCommit(input: FileCommitInput) {
    if (!repo) return;
    const commit = createCommit(input.message, currentUser.login, input.content, input.path);
    const override: FileOverride = {
      repoId,
      path: input.path,
      content: input.content,
      created: input.created,
      commit,
    };
    setFileOverrides((current) => [...current, override]);
    setEditor(CLOSED_EDITOR);
    pushToast({
      title: input.created ? 'File created' : 'Changes committed',
      description: `${input.path} · ${commit.shortSha} on ${refName}`,
      variant: 'success',
      action: { label: 'View file', href: repoHref(repo.owner, repo.name, refName, 'blob', input.path) },
    });
    navigate(repoHref(repo.owner, repo.name, refName, 'blob', input.path));
  }

  function handleCreateBranch(name: string) {
    if (!repo) return;
    addSessionBranch(repoId, name, currentSha, currentUser.login);
    setBranchModalOpen(false);
    pushToast({
      title: 'Branch created',
      description: `${name} branched from ${refName}`,
      variant: 'success',
    });
    navigate(repoHref(repo.owner, repo.name, name, 'tree', ''));
  }

  if (!repo) {
    return (
      <div className="page-wrap code-page route-enter">
        <EmptyState
          icon={FolderTree}
          title="Repository not found"
          body="This repository is not available in the current session. It may have been removed or renamed."
          actions={<Button onClick={() => navigate('/')}>Back to dashboard</Button>}
        />
      </div>
    );
  }

  const segments = path.filter(Boolean);
  const currentDirPrefix = pathString.includes('/')
    ? `${pathString.slice(0, pathString.lastIndexOf('/'))}/`
    : '';

  function renderMain() {
    if (mode === 'blob') {
      if (file) {
        return (
          <CodeViewer
            key={`${refName}:${pathString}`}
            file={file}
            path={pathString}
            owner={repo!.owner}
            repoName={repo!.name}
            refName={refName}
            commits={snapshot.commits}
            initialRange={lineRange}
            onEdit={() => startEdit(pathString)}
          />
        );
      }
      if (activeNode?.type === 'dir') {
        return (
          <EmptyState
            icon={FolderTree}
            title="That path is a directory"
            body="The URL points at a directory. Open the directory listing to browse its files."
            actions={
              <>
                <Button variant="primary" onClick={() => openDir(pathString)}>
                  Open directory
                </Button>
                <Button onClick={() => openDir('')}>Repository root</Button>
              </>
            }
          />
        );
      }
      if (!pathString) {
        return (
          <EmptyState
            icon={FileSearch}
            title="No file selected"
            body={`Choose a file from the tree to view it on ${refName}.`}
            actions={
              <Button variant="primary" onClick={() => openDir('')}>
                Browse repository root
              </Button>
            }
          />
        );
      }
      return (
        <EmptyState
          icon={FileSearch}
          title="File not found"
          body={`“${pathString}” does not exist on ${refName}. It may have been renamed, removed, or created on a different branch.`}
          actions={
            <>
              <Button variant="primary" onClick={() => startCreate(pathString)}>
                <FilePlus />
                Create this file
              </Button>
              <Button onClick={() => openDir('')}>Repository root</Button>
            </>
          }
        />
      );
    }

    if (pathString && activeNode?.type !== 'dir') {
      return (
        <EmptyState
          icon={FolderTree}
          title="Directory not found"
          body={`There is no directory at “${pathString}” on ${refName}.`}
          actions={
            <Button variant="primary" onClick={() => openDir('')}>
              Repository root
            </Button>
          }
        />
      );
    }

    return (
      <div className="code-dir">
        <DirectoryTable
          snapshot={snapshot}
          commitBySha={commitBySha}
          owner={repo!.owner}
          repoName={repo!.name}
          refName={refName}
          dirPath={pathString}
          onCreateFile={() => startCreate(pathString ? `${pathString}/` : '')}
        />
        {!pathString &&
          (snapshot.readme ? (
            <ReadmeCard
              content={snapshot.readme}
              readmePath={snapshot.readmePath}
              owner={repo!.owner}
              repoName={repo!.name}
              refName={refName}
              onEdit={() => startEdit(snapshot.readmePath)}
            />
          ) : (
            <div className="code-readme code-readme--missing panel">
              <div>
                <div className="card-title">Help people understand this repository</div>
                <p className="text-secondary code-readme__missing-copy">
                  A README is the front page of the project. It should explain what this is, why it
                  exists, and how to get started.
                </p>
              </div>
              <Button variant="primary" size="sm" onClick={() => startReadme(snapshot.readmePath)}>
                <Plus />
                Add README
              </Button>
            </div>
          ))}
        {pathString && (
          <p className="code-dir__meta">
            {activeNode?.children?.length ?? 0} item
            {(activeNode?.children?.length ?? 0) === 1 ? '' : 's'} in this directory ·{' '}
            <button type="button" className="link link--muted code-dir__root-link" onClick={() => openDir('')}>
              go to repository root
            </button>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="page-wrap code-page route-enter">
      {loading ? (
        <CodeSkeleton />
      ) : (
        <>
          <div className="code-toolbar">
            {!isEmpty && (
              <RefSwitcher
                repo={repo}
                branches={branches}
                currentRef={refName}
                onSelect={selectRef}
                onCreate={() => setBranchModalOpen(true)}
              />
            )}

            {isEmpty ? (
              <span className="code-toolbar__empty-label">
                <FolderTree aria-hidden="true" />
                {repo.name}
              </span>
            ) : (
              <nav className="code-breadcrumb" aria-label="Breadcrumb">
                <a
                  href={repoHref(repo.owner, repo.name, refName, 'tree', '')}
                  data-internal
                  className="code-breadcrumb__item code-breadcrumb__root"
                >
                  {repo.name}
                </a>
                {segments.map((segment, index) => {
                  const target = segments.slice(0, index + 1).join('/');
                  const isLast = index === segments.length - 1;
                  return (
                    <Fragment key={target}>
                      <ChevronRight className="code-breadcrumb__sep" aria-hidden="true" />
                      {isLast ? (
                        <span className="code-breadcrumb__item code-breadcrumb__item--current" aria-current="page">
                          {segment}
                        </span>
                      ) : (
                        <a
                          href={repoHref(repo.owner, repo.name, refName, 'tree', target)}
                          data-internal
                          className="code-breadcrumb__item"
                        >
                          {segment}
                        </a>
                      )}
                    </Fragment>
                  );
                })}
              </nav>
            )}

            <div className="code-toolbar__actions">
              {!isEmpty && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="code-toolbar__files"
                  onClick={() => setFilesOpen(true)}
                  aria-label="Browse repository files"
                >
                  <PanelLeft />
                  Files
                </Button>
              )}
              {!isEmpty && (
                <Button
                  size="sm"
                  className="code-toolbar__search"
                  onClick={focusFileFinder}
                  title="Go to file (f)"
                >
                  <Search />
                  Go to file
                  <Kbd>f</Kbd>
                </Button>
              )}
              <Dropdown
                align="end"
                width={248}
                trigger={({ toggle, open }) => (
                  <Button size="sm" onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
                    <Plus />
                    Add file
                    <ChevronDown />
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        close();
                        startCreate(currentDirPrefix);
                      }}
                    >
                      <FilePlus />
                      Create new file
                    </button>
                    {file && (
                      <button
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          close();
                          startEdit(pathString);
                        }}
                      >
                        <Pencil />
                        Edit current file
                      </button>
                    )}
                    {!isEmpty && (
                      <>
                        <div className="menu-separator" />
                        <button
                          type="button"
                          className="menu-item"
                          onClick={() => {
                            close();
                            setBranchModalOpen(true);
                          }}
                        >
                          <Plus />
                          Create a branch
                        </button>
                      </>
                    )}
                  </>
                )}
              </Dropdown>
            </div>
          </div>

          {isEmpty ? (
            <RepoEmptyState
              repo={repo}
              onCreateFile={() => startCreate('')}
              onInitializeReadme={() => startReadme()}
            />
          ) : (
            <>
              {viewCommit && (
                <CommitBanner
                  commit={viewCommit}
                  snapshot={snapshot}
                  owner={repo.owner}
                  repoName={repo.name}
                  refName={refName}
                  refKind={isTag ? 'tag' : 'branch'}
                  onOpenHistory={() => setHistoryOpen(true)}
                />
              )}

              <div className="code-layout">
                <aside className="code-sidebar">
                  <FileTree
                    ref={searchRef}
                    tree={snapshot.tree}
                    owner={repo.owner}
                    repoName={repo.name}
                    refName={refName}
                    activePath={pathString}
                    mode={mode}
                    hint={snapshot.base?.contributionHint}
                  />
                </aside>
                <div className="code-main">{renderMain()}</div>
              </div>
            </>
          )}

          <Drawer
            open={filesOpen}
            onClose={() => setFilesOpen(false)}
            title="Repository files"
            footer={
              <Button block onClick={() => setFilesOpen(false)}>
                Close file browser
              </Button>
            }
          >
            <div className="code-drawer-tree">
              <FileTree
                tree={snapshot.tree}
                owner={repo.owner}
                repoName={repo.name}
                refName={refName}
                activePath={pathString}
                mode={mode}
                autoFocus
                onNavigate={() => setFilesOpen(false)}
              />
            </div>
          </Drawer>

          {snapshot.commits.length > 0 && (
            <CommitHistoryDrawer
              open={historyOpen}
              onClose={() => setHistoryOpen(false)}
              commits={snapshot.commits}
              refName={refName}
              snapshot={snapshot}
              owner={repo.owner}
              repoName={repo.name}
            />
          )}
        </>
      )}

      <CreateBranchModal
        open={branchModalOpen}
        onClose={() => setBranchModalOpen(false)}
        repo={repo}
        currentRef={refName}
        existingRefs={allRefs}
        onCreate={handleCreateBranch}
      />

      <FileEditorModal
        open={editor.open}
        mode={editor.mode}
        repo={repo}
        refName={refName}
        initialPath={editor.path}
        initialContent={editor.content}
        existingPaths={Object.keys(snapshot.files)}
        onClose={() => setEditor(CLOSED_EDITOR)}
        onCommit={handleCommit}
      />
    </div>
  );
}

export default CodeView;
