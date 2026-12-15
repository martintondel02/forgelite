import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, CornerUpLeft, Search, X } from 'lucide-react';
import type { FileNode } from '../../types';
import { useApp } from '../../app-context';
import { cn, highlightText } from '../../lib/utils';
import { fuzzyFiles } from '../../lib/fuzzy';
import { FileIcon } from './FileIcon';
import { ancestorsOf, collectFileNodes, repoHref } from './meta';

interface FileTreeProps {
  tree: FileNode[];
  owner: string;
  repoName: string;
  refName: string;
  activePath: string;
  mode: 'tree' | 'blob';
  hint?: string;
  onNavigate?: () => void;
  autoFocus?: boolean;
}

export const FileTree = forwardRef<HTMLInputElement, FileTreeProps>(function FileTree(
  { tree, owner, repoName, refName, activePath, mode, hint, onNavigate, autoFocus },
  searchRef,
) {
  const { navigate } = useApp();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ancestorsOf(activePath)));
  const [activeResult, setActiveResult] = useState(0);
  const internalRef = useRef<HTMLInputElement>(null);
  const files = useMemo(() => collectFileNodes(tree), [tree]);

  // Always reveal the directories that contain the current file.
  useEffect(() => {
    if (autoFocus) window.requestAnimationFrame(() => internalRef.current?.focus());
  }, [autoFocus]);

  useEffect(() => {
    const ancestors = ancestorsOf(activePath);
    if (ancestors.length === 0) return;
    setExpanded((current) => {
      if (ancestors.every((path) => current.has(path))) return current;
      const next = new Set(current);
      ancestors.forEach((path) => next.add(path));
      return next;
    });
  }, [activePath]);

  const results = useMemo(() => {
    if (!query.trim()) return [];
    return fuzzyFiles(query, files.map((file) => ({ path: file.path, repoId: repoName })), 24);
  }, [query, files, repoName]);

  const trimmedQuery = query.trim();
  const searchActive = trimmedQuery.length > 0;
  const currentResult = results[Math.min(activeResult, Math.max(0, results.length - 1))];

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function open(path: string, asFile: boolean) {
    onNavigate?.();
    navigate(repoHref(owner, repoName, refName, asFile ? 'blob' : 'tree', path));
  }

  /** Anchors are navigated by the shell; only the side effect belongs here. */
  function notifyNavigate() {
    onNavigate?.();
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveResult((index) => (results.length === 0 ? 0 : (index + 1) % results.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveResult((index) => (results.length === 0 ? 0 : (index - 1 + results.length) % results.length));
    } else if (event.key === 'Enter' && currentResult) {
      event.preventDefault();
      open(currentResult.path, true);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      setQuery('');
      internalRef.current?.focus();
    }
  }

  const setInputRef = (element: HTMLInputElement | null) => {
    internalRef.current = element;
    if (typeof searchRef === 'function') searchRef(element);
    else if (searchRef) searchRef.current = element;
  };

  return (
    <div className="code-tree">
      <div className="code-tree__search">
        <div className="search-shell">
          <Search aria-hidden="true" />
          <input
            ref={setInputRef}
            className="input input--sm"
            type="search"
            placeholder="Go to file…"
            aria-label="Go to file"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveResult(0);
            }}
            onKeyDown={onSearchKeyDown}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="code-tree__clear"
              onClick={() => {
                setQuery('');
                internalRef.current?.focus();
              }}
              aria-label="Clear file filter"
            >
              <X />
            </button>
          )}
        </div>
      </div>

      {searchActive ? (
        <div className="code-tree__results" role="listbox" aria-label="Matching files">
          {results.length === 0 ? (
            <p className="code-tree__empty">
              No files match <span className="mono">{trimmedQuery}</span>.
            </p>
          ) : (
            results.map((result, index) => {
              const segments = result.path.split('/');
              return (
                <button
                  key={result.path}
                  type="button"
                  role="option"
                  aria-selected={index === activeResult}
                  className={cn('code-tree__result', index === activeResult && 'code-tree__result--active')}
                  onMouseEnter={() => setActiveResult(index)}
                  onClick={() => open(result.path, true)}
                >
                  <FileIcon name={segments[segments.length - 1]} type="file" />
                  <span className="code-tree__result-path truncate">
                    {segments.slice(0, -1).map((segment, segmentIndex) => (
                      <span key={segmentIndex} className="code-tree__result-dir">
                        {highlightText(segment + '/', result.indices).map((part, partIndex) => (
                          <span key={partIndex} className={part.hit ? 'code-hit' : undefined}>
                            {part.text}
                          </span>
                        ))}
                      </span>
                    ))}
                    <span className="code-tree__result-name">
                      {highlightText(segments[segments.length - 1], result.indices).map((part, partIndex) => (
                        <span key={partIndex} className={part.hit ? 'code-hit' : undefined}>
                          {part.text}
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
              );
            })
          )}
          {results.length > 0 && (
            <p className="code-tree__hint">
              {results.length} match{results.length === 1 ? '' : 'es'} · <kbd className="kbd">↑</kbd>{' '}
              <kbd className="kbd">↓</kbd> to move · <kbd className="kbd">Enter</kbd> to open
            </p>
          )}
        </div>
      ) : (
        <nav className="code-tree__list" aria-label="Repository files">
          {activePath && (
            <button
              type="button"
              className="code-tree__back"
              onClick={() =>
                open(activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/')) : '', mode === 'blob')
              }
            >
              <CornerUpLeft aria-hidden="true" />
              <span>Parent directory</span>
            </button>
          )}
          {tree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              depth={0}
              owner={owner}
              repoName={repoName}
              refName={refName}
              activePath={activePath}
              expanded={expanded}
              onToggle={toggle}
              onOpen={open}
              onNavigate={notifyNavigate}
            />
          ))}
        </nav>
      )}

      <div className="code-tree__footer">
        <span className="code-tree__count">
          {files.length} file{files.length === 1 ? '' : 's'}
        </span>
        {hint && (
          <span className="code-tree__hint-block" title={hint}>
            {hint}
          </span>
        )}
      </div>
    </div>
  );
});

function TreeNode({
  node,
  depth,
  owner,
  repoName,
  refName,
  activePath,
  expanded,
  onToggle,
  onOpen,
  onNavigate,
}: {
  node: FileNode;
  depth: number;
  owner: string;
  repoName: string;
  refName: string;
  activePath: string;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string, asFile: boolean) => void;
  onNavigate: () => void;
}) {
  const isDir = node.type === 'dir';
  const isOpen = isDir && expanded.has(node.path);
  const isActive = node.path === activePath;
  const isAncestor = isDir && activePath.startsWith(`${node.path}/`);
  const href = repoHref(owner, repoName, refName, isDir ? 'tree' : 'blob', node.path);

  return (
    <>
      <div
        className={cn(
          'code-tree__row',
          isActive && 'code-tree__row--active',
          isAncestor && 'code-tree__row--ancestor',
        )}
        style={{ paddingLeft: 6 + depth * 13 }}
      >
        {isDir ? (
          <button
            type="button"
            className="code-tree__caret"
            aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.name}`}
            aria-expanded={isOpen}
            onClick={() => onToggle(node.path)}
          >
            {isOpen ? <ChevronDown /> : <ChevronRight />}
          </button>
        ) : (
          <span className="code-tree__caret code-tree__caret--empty" />
        )}
        <a
          href={href}
          data-internal
          className="code-tree__link"
          onClick={onNavigate}
        >
          <FileIcon name={node.name} type={node.type} open={isOpen} />
          <span className="code-tree__name truncate">{node.name}</span>
        </a>
      </div>
      {isDir && isOpen &&
        (node.children ?? []).map((child) => (
          <TreeNode
            key={child.path}
            node={child}
            depth={depth + 1}
            owner={owner}
            repoName={repoName}
            refName={refName}
            activePath={activePath}
            expanded={expanded}
            onToggle={onToggle}
            onOpen={onOpen}
            onNavigate={onNavigate}
          />
        ))}
    </>
  );
}
