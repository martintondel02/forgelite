import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  RefreshCw,
} from 'lucide-react';
import type { TreeEntry } from '@forgelite/shared';
import { Skeleton } from '../../components/ui';
import { FileIcon } from '../../components/code/FileIcon';
import { cn } from '../../lib/utils';
import { errorMessage } from '../api';
import { fetchRepoTree } from './live-code-api.ts';
import { codeHref, sortTreeEntries, type LiveCodeMode } from './code-adapter.ts';

/**
 * Live file tree. Each directory level is loaded on demand through the BFF tree
 * endpoint and cached for the current ref; expanding/collapsing is local UI
 * state only. The current path's ancestors are opened automatically so deep
 * links reveal the file in the sidebar.
 */
export interface LiveFileTreeProps {
  owner: string;
  repo: string;
  refName: string;
  currentPath: string;
  mode: LiveCodeMode;
  rootEntries: TreeEntry[] | null;
  rootStatus: 'loading' | 'success' | 'error';
  rootError: unknown;
  onRetryRoot: () => void;
  onNavigate: (path: string, mode: LiveCodeMode, ref: string) => void;
}

export function LiveFileTree({
  owner,
  repo,
  refName,
  currentPath,
  mode,
  rootEntries,
  rootStatus,
  rootError,
  onRetryRoot,
  onNavigate,
}: LiveFileTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [directories, setDirectories] = useState<Record<string, TreeEntry[]>>({});
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const directoriesRef = useRef<Record<string, TreeEntry[]>>({});
  const requestsRef = useRef(new Map<string, AbortController>());

  useEffect(() => {
    directoriesRef.current = directories;
  }, [directories]);

  useEffect(() => {
    return () => {
      requestsRef.current.forEach((controller) => controller.abort());
      requestsRef.current.clear();
    };
  }, []);

  /* A new repository or ref invalidates lazily loaded directory pages. */
  useEffect(() => {
    requestsRef.current.forEach((controller) => controller.abort());
    requestsRef.current.clear();
    directoriesRef.current = {};
    setDirectories({});
    setExpanded(new Set());
    setLoading(new Set());
    setErrors({});
  }, [owner, repo, refName]);

  const ensureDirectory = useCallback(
    (path: string) => {
      if (!path || directoriesRef.current[path] || requestsRef.current.has(path)) return;
      const controller = new AbortController();
      requestsRef.current.set(path, controller);
      setLoading((current) => {
        const next = new Set(current);
        next.add(path);
        return next;
      });
      setErrors((current) => {
        if (!(path in current)) return current;
        const next = { ...current };
        delete next[path];
        return next;
      });

      fetchRepoTree(owner, repo, { ref: refName, path, signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return;
          const entries = sortTreeEntries(response.entries);
          directoriesRef.current = { ...directoriesRef.current, [path]: entries };
          setDirectories((current) => ({ ...current, [path]: entries }));
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setErrors((current) => ({ ...current, [path]: error }));
        })
        .finally(() => {
          requestsRef.current.delete(path);
          if (controller.signal.aborted) return;
          setLoading((current) => {
            if (!current.has(path)) return current;
            const next = new Set(current);
            next.delete(path);
            return next;
          });
        });
    },
    [owner, repo, refName],
  );

  /* Reveal the current path: expand every ancestor plus the current directory in
   * tree mode, and load any missing directory page. */
  useEffect(() => {
    const segments = currentPath.split('/').filter(Boolean);
    const dirs: string[] = [];
    for (let index = 1; index < segments.length; index += 1) {
      dirs.push(segments.slice(0, index).join('/'));
    }
    if (mode === 'tree' && currentPath) dirs.push(currentPath);
    if (dirs.length === 0) return;
    setExpanded((current) => {
      let changed = false;
      const next = new Set(current);
      dirs.forEach((path) => {
        if (!next.has(path)) {
          next.add(path);
          changed = true;
        }
      });
      return changed ? next : current;
    });
    dirs.forEach((path) => ensureDirectory(path));
  }, [currentPath, mode, ensureDirectory]);

  function toggleDirectory(path: string) {
    const willExpand = !expanded.has(path);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (willExpand) ensureDirectory(path);
  }

  function retryDirectory(path: string) {
    requestsRef.current.delete(path);
    setErrors((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
    ensureDirectory(path);
  }

  function navigate(path: string, nextMode: LiveCodeMode) {
    onNavigate(path, nextMode, refName);
  }

  function renderEntries(entries: TreeEntry[], depth: number): ReactNode {
    return sortTreeEntries(entries).map((entry) => {
      const isDirectory = entry.type === 'dir';
      const isExpanded = isDirectory && expanded.has(entry.path);
      const isActive = entry.path === currentPath;
      const isAncestor = isDirectory && currentPath.startsWith(`${entry.path}/`);
      const href = codeHref(owner, repo, refName, entry.path, isDirectory ? 'tree' : 'blob');
      const paddingLeft = 4 + depth * 13;

      return (
        <div key={entry.path} className="lc-tree__group">
          <div
            className={cn(
              'code-tree__row',
              isActive && 'code-tree__row--active',
              isAncestor && 'code-tree__row--ancestor',
            )}
            style={{ paddingLeft }}
            role="treeitem"
            aria-expanded={isDirectory ? isExpanded : undefined}
            aria-selected={isActive}
          >
            {isDirectory ? (
              <button
                type="button"
                className="code-tree__caret"
                aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${entry.name}`}
                onClick={() => toggleDirectory(entry.path)}
              >
                {isExpanded ? <ChevronDown /> : <ChevronRight />}
              </button>
            ) : (
              <span className="code-tree__caret code-tree__caret--empty" aria-hidden="true" />
            )}
            <a
              href={href}
              className="code-tree__link"
              title={entry.path}
              onClick={(event) => {
                if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate(entry.path, isDirectory ? 'tree' : 'blob');
              }}
            >
              <FileIcon name={entry.name} type={isDirectory ? 'dir' : 'file'} open={isExpanded} />
              <span className="code-tree__name truncate">{entry.name}</span>
            </a>
          </div>

          {isExpanded && (
            <div className="lc-tree__children" role="group">
              {loading.has(entry.path) && !directories[entry.path] ? (
                <TreeRowSkeleton depth={depth + 1} />
              ) : errors[entry.path] !== undefined ? (
                <div className="lc-tree__error" style={{ paddingLeft: paddingLeft + 18 }}>
                  <AlertTriangle aria-hidden="true" />
                  <span className="truncate">Couldn’t load this folder.</span>
                  <button type="button" onClick={() => retryDirectory(entry.path)}>
                    Retry
                  </button>
                </div>
              ) : (
                renderEntries(directories[entry.path] ?? [], depth + 1)
              )}
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <div className="code-tree lc-tree" aria-label="Repository files">
      <div className="code-tree__list" role="tree" aria-busy={rootStatus === 'loading'}>
        {currentPath && (
          <button type="button" className="code-tree__back" onClick={() => navigate('', 'tree')}>
            <CornerUpLeft aria-hidden="true" />
            <span className="mono">{repo}</span>
          </button>
        )}

        {rootStatus === 'loading' && (
          <>
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <TreeRowSkeleton key={index} depth={0} />
            ))}
          </>
        )}

        {rootStatus === 'error' && (
          <div className="lc-tree__state" role="alert">
            <span>Couldn’t load the file tree.</span>
            <span className="lc-tree__state-detail">{errorMessage(rootError)}</span>
            <button type="button" className="btn btn-sm" onClick={onRetryRoot}>
              <RefreshCw aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {rootStatus === 'success' && (rootEntries?.length ?? 0) === 0 && (
          <div className="lc-tree__state">
            <span>This ref has no files.</span>
          </div>
        )}

        {rootStatus === 'success' && rootEntries && renderEntries(rootEntries, 0)}
      </div>

      <div className="code-tree__footer">
        <span className="truncate">
          Live tree · <span className="mono">{refName}</span>
        </span>
        <span>on demand</span>
      </div>
    </div>
  );
}

function TreeRowSkeleton({ depth }: { depth: number }) {
  return (
    <div className="lc-tree__skeleton" style={{ paddingLeft: 8 + depth * 13 }}>
      <Skeleton width={12} height={12} />
      <Skeleton width={`${52 + ((depth * 19) % 34)}%`} height={11} />
    </div>
  );
}
