import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CircleDot,
  Command,
  CornerDownLeft,
  FileCode2,
  FolderGit2,
  GitPullRequest,
  Inbox,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  SearchX,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { SearchResultKind } from '@forgelite/shared';
import { Button, Kbd, Skeleton, Spinner } from '../../components/ui';
import { cn } from '../../lib/utils';
import { errorMessage } from '../api';
import { fetchSearch, SEARCH_RESULT_LIMIT } from './search-api.ts';
import { fetchFileSearch } from './files-api.ts';
import { groupSearchResults, highlightQuery } from './search-format.ts';
import {
  createSearchController,
  initialSearchSnapshot,
  MIN_SEARCH_LENGTH,
  type SearchController,
  type SearchSnapshot,
} from './search-controller.ts';
import { resolvePaletteKey, resolveSelection } from './keyboard.ts';
import { appRelativeHref } from './app-href.ts';

export { useCommandPaletteShortcut } from './use-command-palette-shortcut';

/**
 * Live global command palette.
 *
 * The shell owns `open`; this module owns the overlay, the debounced search
 * (220 ms, min 2 chars, AbortSignal per request), selection/keyboard semantics
 * and the quick actions that the shell passes in. Results come from the shared
 * `/api/search` endpoint — there are no local mock results.
 */

export interface LiveCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (href: string) => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
  onOpenNotifications: () => void;
  /** When set, the palette searches files in this repository as well. */
  repo?: { owner: string; name: string };
  /** Current ref context used for file result blob links (defaults to `main`). */
  ref?: string;
}

type PaletteTone = 'accent' | 'success' | 'info' | 'purple' | 'warning' | 'danger';

interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
  icon: LucideIcon;
  tone: PaletteTone;
  shortcut?: string[];
  activate: () => void;
}

interface PaletteGroup {
  key: string;
  label: string;
  items: PaletteItem[];
}

const SEARCH_VISUALS: Record<
  SearchResultKind,
  { icon: LucideIcon; tone: PaletteTone; label: string }
> = {
  repository: { icon: FolderGit2, tone: 'accent', label: 'Repository' },
  pull: { icon: GitPullRequest, tone: 'success', label: 'Pull request' },
  issue: { icon: CircleDot, tone: 'info', label: 'Issue' },
  user: { icon: Users, tone: 'purple', label: 'Person' },
  /* File results stay hidden in the UI until the code index exists. */
  file: { icon: Search, tone: 'warning', label: 'File' },
};

function activeTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function PaletteSkeleton() {
  return (
    <>
      {Array.from({ length: 4 }, (_, index) => (
        <div className="palette-item" key={index} aria-hidden="true">
          <span className="palette-item__icon">
            <Skeleton width={14} height={14} />
          </span>
          <span className="palette-item__main">
            <Skeleton width={`${52 + index * 8}%`} height={11} />
            <Skeleton
              width={`${30 + index * 7}%`}
              height={9}
              style={{ marginTop: 5 }}
            />
          </span>
        </div>
      ))}
    </>
  );
}

export function LiveCommandPalette({
  open,
  onClose,
  onNavigate,
  onToggleTheme,
  onSignOut,
  onOpenNotifications,
  repo,
  ref,
}: LiveCommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [snapshot, setSnapshot] = useState<SearchSnapshot>(initialSearchSnapshot);
  const [fileSnapshot, setFileSnapshot] = useState<SearchSnapshot>(initialSearchSnapshot);
  const [selected, setSelected] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const controllerRef = useRef<SearchController | null>(null);
  const fileControllerRef = useRef<SearchController | null>(null);
  const repoKey = repo ? `${repo.owner}/${repo.name}` : '';

  function getController(): SearchController {
    if (!controllerRef.current) {
      controllerRef.current = createSearchController({
        fetchResults: (searchQuery, signal) => fetchSearch(searchQuery, { signal }),
        onChange: (next) => setSnapshot(next),
      });
    }
    return controllerRef.current;
  }

  function getFileController(): SearchController | null {
    if (!repo) return null;
    if (!fileControllerRef.current) {
      const context = { owner: repo.owner, name: repo.name };
      fileControllerRef.current = createSearchController({
        fetchResults: (searchQuery, signal) =>
          fetchFileSearch(context.owner, context.name, searchQuery, { signal, ref }),
        onChange: (next) => setFileSnapshot(next),
      });
    }
    return fileControllerRef.current;
  }

  useEffect(
    () => () => {
      controllerRef.current?.dispose();
      fileControllerRef.current?.dispose();
    },
    [],
  );

  /* Repo/ref context changed: drop the old index results before querying again. */
  useEffect(() => {
    fileControllerRef.current?.dispose();
    fileControllerRef.current = null;
    setFileSnapshot(initialSearchSnapshot());
  }, [repoKey, ref]);

  /*
   * Reset and focus on open; abort work and restore focus on close.
   * Layout effect so the input is empty and focused before paint — a fast
   * first keystroke can never race the reset and end up in the previous query.
   */
  useLayoutEffect(() => {
    if (!open) return;
    const previousActive = document.activeElement as HTMLElement | null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    setQuery('');
    setSnapshot(initialSearchSnapshot());
    setFileSnapshot(initialSearchSnapshot());
    setSelected(0);
    controllerRef.current?.cancel();
    fileControllerRef.current?.cancel();

    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = originalOverflow;
      controllerRef.current?.cancel();
      fileControllerRef.current?.cancel();
      previousActive?.focus?.();
    };
  }, [open]);

  /*
   * Escape closes even when focus has drifted off the input. The listener is on
   * `window` (not `document`) in the capture phase so the palette is unambiguously
   * the top overlay: when the inbox drawer is open underneath, the first Escape
   * dismisses the palette only and the drawer keeps its own Escape layer.
   */
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const theme = activeTheme();
  const quickActions = useMemo<PaletteGroup>(() => {
    return {
      key: 'quick-actions',
      label: 'Quick actions',
      items: [
        {
          id: 'toggle-theme',
          title: `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`,
          subtitle: 'Update the interface theme across the instance',
          icon: theme === 'dark' ? Sun : Moon,
          tone: 'warning',
          shortcut: ['⇧', 'D'],
          activate: onToggleTheme,
        },
        {
          id: 'open-inbox',
          title: 'Open notification inbox',
          subtitle: 'Review mentions, review requests and check failures',
          icon: Inbox,
          tone: 'info',
          activate: onOpenNotifications,
        },
        {
          id: 'sign-out',
          title: 'Sign out of ForgeLite',
          subtitle: 'End the server-side session and return to sign-in',
          icon: LogOut,
          tone: 'danger',
          activate: onSignOut,
        },
      ],
    };
  }, [theme, onToggleTheme, onOpenNotifications, onSignOut]);

  const resultGroups = useMemo<PaletteGroup[]>(() => {
    if (snapshot.phase !== 'ready') return [];
    return groupSearchResults(snapshot.results).map((group) => ({
      key: group.kind,
      label: group.label,
      items: group.items.map((result) => {
        const visual = SEARCH_VISUALS[result.kind];
        return {
          id: `search-${result.id}`,
          title: result.title,
          subtitle: result.subtitle,
          meta: result.meta,
          icon: visual.icon,
          tone: visual.tone,
          activate: () => {
            const safe = appRelativeHref(result.href);
            if (!safe) return;
            onNavigate(
              result.kind === 'repository' ? `${safe.replace(/\/$/, '')}/pulls` : safe,
            );
          },
        } satisfies PaletteItem;
      }),
    }));
  }, [snapshot, onNavigate]);

  const fileGroup = useMemo<PaletteGroup | null>(() => {
    if (!repo || fileSnapshot.phase !== 'ready' || fileSnapshot.results.length === 0) {
      return null;
    }
    return {
      key: 'files',
      label: `Files in ${repo.owner}/${repo.name}`,
      items: fileSnapshot.results.map((result) => ({
        id: `file-result-${result.id}`,
        title: result.title,
        subtitle: result.subtitle,
        meta: result.meta,
        icon: FileCode2,
        tone: 'warning',
        activate: () => onNavigate(result.href),
      })),
    };
  }, [repo, fileSnapshot, onNavigate]);

  const trimmedQuery = query.trim();
  const showQuickActions = trimmedQuery.length === 0;
  const groups = showQuickActions
    ? [quickActions]
    : fileGroup
      ? [...resultGroups, fileGroup]
      : resultGroups;
  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  const resultSignature =
    snapshot.phase === 'ready'
      ? snapshot.results.map((result) => result.id).join('|')
      : snapshot.phase;
  const fileSignature =
    fileSnapshot.phase === 'ready'
      ? fileSnapshot.results.map((result) => result.id).join('|')
      : fileSnapshot.phase;

  useEffect(() => {
    setSelected(0);
  }, [query, resultSignature, fileSignature]);

  useEffect(() => {
    if (!open) return;
    const node = document.getElementById(`live-command-item-${selected}`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [selected, open, flatItems.length]);

  const isSearching =
    snapshot.phase === 'loading' ||
    (repo !== undefined && fileSnapshot.phase === 'loading');
  const fileSearchFailed = repo !== undefined && fileSnapshot.phase === 'error';
  const selectedItem = flatItems[selected];

  function handleQueryChange(value: string): void {
    setQuery(value);
    getController().update(value);
    const fileController = getFileController();
    if (!fileController) return;
    if (value.trim().length >= MIN_SEARCH_LENGTH) fileController.update(value);
    else fileController.cancel();
  }

  function activateItem(item: PaletteItem | undefined): void {
    if (!item) return;
    onClose();
    item.activate();
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    const state = { itemCount: flatItems.length, selectedIndex: selected };
    const action = resolvePaletteKey(event, state);
    if (action === 'none') return;

    if (action === 'close') {
      event.preventDefault();
      onClose();
      return;
    }
    if (action === 'activate') {
      event.preventDefault();
      activateItem(flatItems[selected]);
      return;
    }
    event.preventDefault();
    setSelected(resolveSelection(action, state));
  }

  function renderGroups(renderGroupsList: PaletteGroup[]): ReactNode {
    let cursor = 0;
    return renderGroupsList.map((group) => {
      const nodes = group.items.map((item) => {
        const index = cursor;
        cursor += 1;
        const Icon = item.icon;
        const segments =
          !showQuickActions && item.id.startsWith('search-')
            ? highlightQuery(item.title, query)
            : null;
        return (
          <button
            key={item.id}
            id={`live-command-item-${index}`}
            type="button"
            role="option"
            aria-selected={index === selected}
            className={cn('palette-item', index === selected && 'palette-item--selected')}
            onMouseEnter={() => setSelected(index)}
            onClick={() => activateItem(item)}
          >
            <span className={cn('palette-item__icon', `palette-item__icon--${item.tone}`)}>
              <Icon />
            </span>
            <span className="palette-item__main">
              <span className="palette-item__title">
                {segments
                  ? segments.map((segment, segmentIndex) =>
                      segment.hit ? (
                        <mark key={segmentIndex}>{segment.text}</mark>
                      ) : (
                        <span key={segmentIndex}>{segment.text}</span>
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
      });
      return (
        <div className="palette-group" key={group.key} role="group" aria-label={group.label}>
          <div className="palette-group__label">
            <span>{group.label}</span>
            <span className="palette-group__count">{group.items.length}</span>
          </div>
          {nodes}
        </div>
      );
    });
  }

  function renderBody(): ReactNode {
    if (trimmedQuery.length === 1) {
      return (
        <div className="palette-empty">
          <span className="palette-empty__icon">
            <Search />
          </span>
          <div className="palette-empty__title">Keep typing to search</div>
          <div className="palette-empty__body">
            Search needs at least two characters. Try a repository, a pull request or issue
            number, or a person’s name.
          </div>
        </div>
      );
    }

    if (snapshot.phase === 'error') {
      return (
        <div className="palette-empty" role="alert">
          <span className="palette-empty__icon">
            <AlertTriangle />
          </span>
          <div className="palette-empty__title">Search is unavailable</div>
          <div className="palette-empty__body">{errorMessage(snapshot.error)}</div>
          <Button size="sm" onClick={() => getController().retry()}>
            <RefreshCw />
            Retry search
          </Button>
        </div>
      );
    }

    if (fileSearchFailed && snapshot.phase === 'ready' && flatItems.length === 0) {
      return (
        <div className="palette-empty" role="alert">
          <span className="palette-empty__icon">
            <AlertTriangle />
          </span>
          <div className="palette-empty__title">File search is unavailable</div>
          <div className="palette-empty__body">{errorMessage(fileSnapshot.error)}</div>
          <Button size="sm" onClick={() => getFileController()?.retry()}>
            <RefreshCw />
            Retry file search
          </Button>
        </div>
      );
    }

    if (isSearching) {
      return <PaletteSkeleton />;
    }

    if (snapshot.phase === 'ready' && flatItems.length === 0) {
      return (
        <div className="palette-empty">
          <span className="palette-empty__icon">
            <SearchX />
          </span>
          <div className="palette-empty__title">No matches for “{trimmedQuery}”</div>
          <div className="palette-empty__body">
            {repo
              ? `Try a file path in ${repo.owner}/${repo.name}, a repository name, a pull request or issue number, or a person’s name.`
              : 'Try a repository name, a pull request or issue number, or a person’s name.'}
          </div>
        </div>
      );
    }

    return renderGroups(groups);
  }

  if (!open) return null;

  return createPortal(
    <div
      className="palette-shell"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <Search className="palette-search__icon" />
          <input
            ref={inputRef}
            className="palette-search__input"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={
              repo
                ? `Search ${repo.owner}/${repo.name} files, repositories, people…`
                : 'Search repositories, pull requests, issues and people…'
            }
            aria-label="Search ForgeLite"
            role="combobox"
            aria-expanded="true"
            aria-controls="live-command-results"
            aria-autocomplete="list"
            aria-activedescendant={
              flatItems.length > 0 ? `live-command-item-${selected}` : undefined
            }
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          {isSearching && <Spinner />}
          {query ? (
            <button
              type="button"
              className="icon-btn icon-btn--sm palette-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                getController().update('');
                inputRef.current?.focus();
              }}
            >
              <X />
            </button>
          ) : (
            !isSearching && (
              <span className="palette-search__esc">
                <Kbd>esc</Kbd>
              </span>
            )
          )}
        </div>

        {repo && (
          <div className="palette-scope">
            <span className="palette-scope__context">
              <FolderGit2 />
              {repo.owner}/{repo.name}
              {ref && <span className="palette-scope__branch">{ref}</span>}
            </span>
            {fileSnapshot.phase === 'ready' && (
              <span className="palette-scope__tabs">
                {fileSnapshot.results.length} file
                {fileSnapshot.results.length === 1 ? '' : 's'} indexed for “{trimmedQuery}”
              </span>
            )}
          </div>
        )}

        <div
          className="palette-results"
          id="live-command-results"
          role="listbox"
          aria-label="Search results"
          aria-busy={isSearching}
        >
          {renderBody()}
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
            <Kbd>esc</Kbd>
            close
          </span>
          <span className="spacer" />
          {snapshot.phase === 'ready' &&
            (snapshot.truncated || snapshot.results.length >= SEARCH_RESULT_LIMIT) && (
              <span className="palette-footer__hint">Top {SEARCH_RESULT_LIMIT} results</span>
            )}
          {fileSearchFailed && flatItems.length > 0 && (
            <span className="palette-footer__hint">File search unavailable</span>
          )}
          <span className="palette-footer__brand">
            <Command />
            ForgeLite search
          </span>
          {selectedItem && (
            <span className="palette-footer__selected">
              <Check />
              {selectedItem.meta ?? selectedItem.title}
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Re-exported so the shell only needs to import from this module. */
export type { SearchSnapshot } from './search-controller.ts';
