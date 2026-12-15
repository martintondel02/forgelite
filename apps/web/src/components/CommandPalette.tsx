import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Check,
  CircleDot,
  Command,
  Copy,
  CornerDownLeft,
  FileCode2,
  FolderGit2,
  GitCommitHorizontal,
  GitPullRequest,
  Inbox,
  Keyboard,
  Moon,
  Search,
  SearchX,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { useApp } from '../app-context';
import { repoCode } from '../data/code';
import { fuzzyMatch } from '../lib/fuzzy';
import { cn, copyToClipboard, formatCompact, highlightText } from '../lib/utils';
import { modKey } from '../lib/platform';
import { Kbd } from './ui';

interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
  keywords?: string;
  icon: typeof Search;
  tone: 'accent' | 'success' | 'info' | 'purple' | 'warning' | 'muted' | 'danger';
  shortcut?: string[];
  run: () => void;
}

interface PaletteGroup {
  title: string;
  items: PaletteItem[];
}

interface ScoredItem {
  item: PaletteItem;
  indices: number[];
}

const GROUP_ORDER = [
  'Quick actions',
  'Repositories',
  'Pull requests',
  'Issues',
  'Files',
  'Commits',
];

export function CommandPalette() {
  const {
    commandOpen,
    commandMode,
    closeCommand,
    navigate,
    route,
    repos,
    pulls,
    issues,
    currentUser,
    activeOrg,
    theme,
    toggleTheme,
    setCreateRepoOpen,
    openNewIssue,
    setNotificationsOpen,
    setShortcutsOpen,
    pushToast,
  } = useApp();

  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'global' | 'files'>(commandMode);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const currentRepo = repos.find(
    (repo) => repo.owner === route.owner && repo.name === route.repo,
  );

  useEffect(() => {
    if (!commandOpen) return;
    setQuery('');
    setScope(commandMode);
    setSelected(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = original;
    };
  }, [commandOpen, commandMode]);

  useEffect(() => {
    if (!commandOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCommand();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [commandOpen, closeCommand]);

  const quickActions = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: 'action-theme',
        title: `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`,
        subtitle: 'Update the interface theme across the instance',
        icon: theme === 'dark' ? Sun : Moon,
        tone: 'warning',
        shortcut: ['⇧', 'D'],
        keywords: 'theme appearance dark light color',
        run: () => toggleTheme(),
      },
      {
        id: 'action-create-repo',
        title: 'Create a new repository',
        subtitle: `Start a repository in ${activeOrg.name}`,
        icon: FolderGit2,
        tone: 'accent',
        keywords: 'new repo project init',
        run: () => setCreateRepoOpen(true),
      },
      {
        id: 'action-new-issue',
        title: 'Create a new issue',
        subtitle: 'File an issue in one of your repositories',
        icon: CircleDot,
        tone: 'success',
        keywords: 'new issue task bug report',
        run: () => openNewIssue(),
      },
      {
        id: 'action-notifications',
        title: 'Open notification inbox',
        subtitle: 'Review mentions, reviews and check failures',
        icon: Inbox,
        tone: 'info',
        keywords: 'inbox alerts notifications bell',
        run: () => setNotificationsOpen(true),
      },
      {
        id: 'action-admin',
        title: 'Go to instance administration',
        subtitle: 'Health, runners, storage and audit events',
        icon: ShieldCheck,
        tone: 'purple',
        keywords: 'admin self hosted instance health server runner',
        run: () => navigate('/admin/overview'),
      },
      {
        id: 'action-runners',
        title: 'Open runner fleet',
        subtitle: 'Inspect online, busy and offline runners',
        icon: Server,
        tone: 'info',
        keywords: 'runners machine jobs ci scale',
        run: () => navigate('/admin/runners'),
      },
      {
        id: 'action-settings',
        title: 'Open account settings',
        subtitle: 'Profile, appearance and personal access tokens',
        icon: Settings,
        tone: 'muted',
        keywords: 'settings profile tokens account preferences',
        run: () => navigate('/settings/profile'),
      },
      {
        id: 'action-shortcuts',
        title: 'Show keyboard shortcuts',
        subtitle: 'Move through ForgeLite without the mouse',
        icon: Keyboard,
        tone: 'muted',
        shortcut: ['?'],
        keywords: 'keyboard help hotkeys shortcuts',
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'action-copy-url',
        title: 'Copy current page link',
        subtitle: 'Put the canonical URL on your clipboard',
        icon: Copy,
        tone: 'muted',
        keywords: 'copy url link share clipboard',
        run: () => {
          void copyToClipboard(window.location.href).then((ok) => {
            pushToast({
              title: ok ? 'Link copied' : 'Could not copy link',
              description: ok ? window.location.pathname : 'Clipboard access was blocked.',
              variant: ok ? 'success' : 'danger',
            });
          });
        },
      },
    ];
    return actions;
  }, [
    activeOrg.name,
    currentUser.login,
    navigate,
    openNewIssue,
    pushToast,
    setCreateRepoOpen,
    setNotificationsOpen,
    setShortcutsOpen,
    theme,
    toggleTheme,
  ]);

  const repoItems = useMemo<PaletteItem[]>(
    () =>
      repos.map((repo) => ({
        id: `repo-${repo.id}`,
        title: `${repo.owner}/${repo.name}`,
        subtitle: repo.description,
        meta: repo.visibility === 'private' ? 'Private' : repo.visibility,
        keywords: `${repo.branches.map((branch) => branch.name).join(' ')} ${repo.topics.join(' ')} ${repo.language}`,
        icon: BookMarked,
        tone: repo.owner === 'nimbus-labs' ? 'accent' : 'muted',
        run: () => navigate(`/repos/${repo.owner}/${repo.name}`),
      })),
    [navigate, repos],
  );

  const pullItems = useMemo<PaletteItem[]>(
    () =>
      pulls.map((pr) => {
        const repo = repos.find((entry) => entry.id === pr.repoId);
        const stateWord = pr.state === 'open' ? 'Open' : pr.state === 'merged' ? 'Merged' : 'Closed';
        return {
          id: `pr-${pr.id}`,
          title: pr.title,
          subtitle: `${repo?.owner ?? 'nimbus-labs'}/${repo?.name ?? pr.repoId} · ${stateWord} · ${pr.author}`,
          meta: `#${pr.number}`,
          keywords: `${pr.number} ${pr.author} ${pr.headRef} ${pr.labels.map((label) => label.name).join(' ')} ${stateWord} pull request`,
          icon: GitPullRequest,
          tone: pr.state === 'merged' ? 'purple' : pr.state === 'open' ? 'success' : 'muted',
          run: () => {
            if (repo) navigate(`/repos/${repo.owner}/${repo.name}/pull/${pr.number}`);
          },
        };
      }),
    [navigate, pulls, repos],
  );

  const issueItems = useMemo<PaletteItem[]>(
    () =>
      issues.map((issue) => {
        const repo = repos.find((entry) => entry.id === issue.repoId);
        return {
          id: `issue-${issue.id}`,
          title: issue.title,
          subtitle: `${repo?.owner ?? 'nimbus-labs'}/${repo?.name ?? issue.repoId} · ${issue.state === 'open' ? 'Open' : 'Closed'} · ${issue.author}`,
          meta: `#${issue.number}`,
          keywords: `${issue.number} ${issue.author} ${issue.labels.map((label) => label.name).join(' ')} issue ${issue.state}`,
          icon: CircleDot,
          tone: issue.state === 'open' ? 'success' : 'muted',
          run: () => {
            if (repo) navigate(`/repos/${repo.owner}/${repo.name}/issues/${issue.number}`);
          },
        };
      }),
    [issues, navigate, repos],
  );

  const fileItems = useMemo<PaletteItem[]>(() => {
    const repoMap = new Map(repos.map((repo) => [repo.id, repo]));
    const files: PaletteItem[] = [];
    Object.entries(repoCode).forEach(([repoId, code]) => {
      const repo = repoMap.get(repoId);
      if (!repo) return;
      Object.values(code.files).forEach((file) => {
        const pathParts = file.path.split('/');
        const name = pathParts.pop() ?? file.path;
        files.push({
          id: `file-${repoId}-${file.path}`,
          title: name,
          subtitle: pathParts.length ? `${pathParts.join('/')}/` : `${repo.owner}/${repo.name}`,
          meta: `${repo.name} · ${file.language}`,
          keywords: `${file.path} ${repo.name} ${repo.owner} file code ${file.language}`,
          icon: FileCode2,
          tone: 'info',
          run: () =>
            navigate(`/repos/${repo.owner}/${repo.name}/blob/${repo.defaultBranch}/${file.path}`),
        });
      });
    });
    return files;
  }, [navigate, repos]);

  const commitItems = useMemo<PaletteItem[]>(() => {
    const repoMap = new Map(repos.map((repo) => [repo.id, repo]));
    const commits: PaletteItem[] = [];
    Object.entries(repoCode).forEach(([repoId, code]) => {
      const repo = repoMap.get(repoId);
      if (!repo) return;
      code.commits.slice(0, 30).forEach((commit) => {
        commits.push({
          id: `commit-${repoId}-${commit.sha}`,
          title: commit.message.split('\n')[0],
          subtitle: `${repo.owner}/${repo.name} · ${commit.author} · ${commit.shortSha}`,
          meta: commit.shortSha,
          keywords: `${commit.sha} ${commit.author} ${repo.name} commit ${commit.message}`,
          icon: GitCommitHorizontal,
          tone: 'purple',
          run: () =>
            navigate(`/repos/${repo.owner}/${repo.name}/commit/${commit.sha}`),
        });
      });
    });
    return commits;
  }, [navigate, repos]);

  const allGroups: PaletteGroup[] = useMemo(
    () => [
      { title: 'Quick actions', items: quickActions },
      { title: 'Repositories', items: repoItems },
      { title: 'Pull requests', items: pullItems },
      { title: 'Issues', items: issueItems },
      { title: 'Files', items: fileItems },
      { title: 'Commits', items: commitItems },
    ],
    [commitItems, fileItems, issueItems, pullItems, quickActions, repoItems],
  );

  const visibleGroups = useMemo<PaletteGroup[]>(() => {
    const normalized = query.trim().toLowerCase();
    if (scope === 'files') {
      const files = normalized
        ? fileItems
            .map((item) => {
              const match = fuzzyMatch(normalized, `${item.title} ${item.subtitle ?? ''} ${item.keywords ?? ''}`);
              return match ? { item, score: match.score } : null;
            })
            .filter(Boolean)
            .sort((a, b) => (b as { score: number }).score - (a as { score: number }).score)
            .map((entry) => (entry as { item: PaletteItem }).item)
            .slice(0, 26)
        : currentRepo
          ? fileItems.filter((item) => item.meta?.startsWith(`${currentRepo.name} ·`)).slice(0, 24)
          : fileItems.slice(0, 24);
      return files.length
        ? [
            {
              title: currentRepo
                ? `Files in ${currentRepo.owner}/${currentRepo.name}`
                : 'Files across your repositories',
              items: files,
            },
          ]
        : [];
    }

    if (!normalized) {
      return [
        { title: 'Quick actions', items: quickActions.slice(0, 6) },
        { title: 'Repositories', items: repoItems },
        { title: 'Pull requests', items: pullItems.filter((item) => item.subtitle?.includes('Open')).slice(0, 4) },
        { title: 'Issues', items: issueItems.filter((item) => item.subtitle?.includes('Open')).slice(0, 3) },
      ].filter((group) => group.items.length > 0);
    }

    const scored = allGroups
      .map((group) => {
        const matches: Array<{ item: PaletteItem; score: number }> = [];
        group.items.forEach((item) => {
          const match = fuzzyMatch(
            normalized,
            `${item.title} ${item.subtitle ?? ''} ${item.keywords ?? ''}`,
          );
          if (match) matches.push({ item, score: match.score });
        });
        matches.sort((a, b) => b.score - a.score);
        const limit = group.title === 'Files' ? 5 : group.title === 'Commits' ? 4 : 6;
        return {
          title: group.title,
          items: matches.slice(0, limit).map((entry) => entry.item),
          topScore: matches[0]?.score ?? 0,
        };
      })
      .filter((group) => group.items.length > 0);
    // The strongest group leads, so an exact issue/PR/file match outranks a
    // loose subsequence match in a repository description. Ties keep the
    // intentional product order.
    scored.sort(
      (a, b) =>
        b.topScore - a.topScore ||
        GROUP_ORDER.indexOf(a.title) - GROUP_ORDER.indexOf(b.title),
    );
    return scored.map(({ title, items }) => ({ title, items }));
  }, [allGroups, currentRepo, fileItems, issueItems, pullItems, query, quickActions, repoItems, scope]);

  const flatItems = useMemo(
    () => visibleGroups.flatMap((group) => group.items),
    [visibleGroups],
  );

  useEffect(() => {
    setSelected(0);
  }, [query, scope]);

  function indexForItem(groupTitle: string, item: PaletteItem): number {
    let index = 0;
    for (const group of visibleGroups) {
      if (group.title === groupTitle) {
        return index + group.items.findIndex((entry) => entry.id === item.id);
      }
      index += group.items.length;
    }
    return 0;
  }

  useEffect(() => {
    if (!commandOpen) return;
    const node = document.getElementById(`command-item-${selected}`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [selected, commandOpen]);

  if (!commandOpen) return null;

  function selectItem(item: PaletteItem) {
    closeCommand();
    window.setTimeout(() => item.run(), 30);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((value) => (flatItems.length ? (value + 1) % flatItems.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((value) =>
        flatItems.length ? (value - 1 + flatItems.length) % flatItems.length : 0,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = flatItems[selected];
      if (item) selectItem(item);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      setScope((value) => (value === 'global' ? 'files' : 'global'));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeCommand();
    }
  }

  const selectedItem = flatItems[selected];
  const currentBranch = currentRepo?.defaultBranch ?? 'main';

  return createPortal(
    <div
      className="palette-shell"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeCommand();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command menu">
        <div className="palette-search">
          <Search className="palette-search__icon" />
          <input
            ref={inputRef}
            className="palette-search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              scope === 'files'
                ? 'Jump to a file in any repository…'
                : 'Search repositories, pull requests, issues, files, commits…'
            }
            aria-label="Search commands and resources"
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="icon-btn icon-btn--sm palette-clear"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
            >
              <X />
            </button>
          ) : (
            <span className="palette-search__esc">
              <Kbd>esc</Kbd>
            </span>
          )}
        </div>

        <div className="palette-scope">
          <div className="palette-scope__tabs">
            <button
              type="button"
              className={cn('palette-scope__tab', scope === 'global' && 'palette-scope__tab--active')}
              onClick={() => {
                setScope('global');
                inputRef.current?.focus();
              }}
            >
              <Command />
              Everything
            </button>
            <button
              type="button"
              className={cn('palette-scope__tab', scope === 'files' && 'palette-scope__tab--active')}
              onClick={() => {
                setScope('files');
                inputRef.current?.focus();
              }}
            >
              <FileCode2 />
              Files
              <Kbd>T</Kbd>
            </button>
          </div>
          {currentRepo ? (
            <span className="palette-scope__context">
              <BookMarked />
              {currentRepo.owner}/{currentRepo.name}
              <span className="palette-scope__branch">{currentBranch}</span>
            </span>
          ) : (
            <span className="palette-scope__context">
              <GitPullRequest />
              {formatCompact(pulls.filter((pr) => pr.state === 'open').length)} open pull requests
            </span>
          )}
        </div>

        <div className="palette-results" role="listbox" aria-label="Search results">
          {visibleGroups.length === 0 && (
            <div className="palette-empty">
              <span className="palette-empty__icon">
                <SearchX />
              </span>
              <div className="palette-empty__title">No results for “{query}”</div>
              <div className="palette-empty__body">
                Try a repository name, a file path, a PR or issue number, or a commit hash.
                {scope === 'files' && ' The files index is scoped to repositories you can access.'}
              </div>
              {scope === 'global' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScope('files')}
                >
                  Search files instead
                </button>
              )}
            </div>
          )}

          {visibleGroups.map((group) => (
            <div className="palette-group" key={group.title} role="group" aria-label={group.title}>
              <div className="palette-group__label">
                <span>{group.title}</span>
                <span className="palette-group__count">{group.items.length}</span>
              </div>
              {group.items.map((item) => {
                const index = indexForItem(group.title, item);
                const Icon = item.icon;
                const match = query.trim()
                  ? fuzzyMatch(query, item.title)
                  : null;
                return (
                  <button
                    key={item.id}
                    id={`command-item-${index}`}
                    type="button"
                    className={cn(
                      'palette-item',
                      index === selected && 'palette-item--selected',
                    )}
                    role="option"
                    aria-selected={index === selected}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => selectItem(item)}
                  >
                    <span className={cn('palette-item__icon', `palette-item__icon--${item.tone}`)}>
                      <Icon />
                    </span>
                    <span className="palette-item__main">
                      <span className="palette-item__title">
                        {match
                          ? highlightText(item.title, match.indices).map((part, partIndex) =>
                              part.hit ? (
                                <mark key={partIndex}>{part.text}</mark>
                              ) : (
                                <span key={partIndex}>{part.text}</span>
                              ),
                            )
                          : item.title}
                      </span>
                      {item.subtitle && (
                        <span className="palette-item__subtitle">{item.subtitle}</span>
                      )}
                    </span>
                    {item.meta && <span className="palette-item__meta">{item.meta}</span>}
                    {item.shortcut && (
                      <span className="palette-item__shortcut">
                        {item.shortcut.map((key) => (
                          <Kbd key={key}>{key}</Kbd>
                        ))}
                      </span>
                    )}
                    {index === selected && <CornerDownLeft className="palette-item__enter" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="palette-footer">
          <span className="palette-footer__hint">
            <span className="palette-footer__keys">
              <Kbd>
                <ArrowUp />
              </Kbd>
              <Kbd>
                <ArrowDown />
              </Kbd>
            </span>
            navigate
          </span>
          <span className="palette-footer__hint">
            <Kbd>
              <CornerDownLeft />
            </Kbd>
            open
          </span>
          <span className="palette-footer__hint">
            <Kbd>tab</Kbd>
            switch scope
          </span>
          <span className="spacer" />
          <span className="palette-footer__brand">
            <Command />
            ForgeLite command menu
          </span>
          {selectedItem ? (
            <span className="palette-footer__selected">
              <Check />
              {selectedItem.meta ?? selectedItem.title}
            </span>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
