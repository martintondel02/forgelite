import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronDown, GitBranch, Lock, Search, Tag } from 'lucide-react';
import { cn, timeAgo } from '../../lib/utils';
import { useClickOutside } from '../../components/ui';
import type { CodeBranchInfo, CodeTagInfo } from './live-code-api.ts';
import { sortBranches, sortTags } from './code-adapter.ts';

/**
 * Live branch/tag switcher fed by `RepoOverviewResponse`. Read-only: unlike the
 * demo switcher it has no create-branch action. Ref names are passed to the
 * parent, which is responsible for encoding them into the canonical URL and
 * reloading the tree/file.
 */
export interface LiveRefSwitcherProps {
  branches: CodeBranchInfo[];
  tags: CodeTagInfo[];
  currentRef: string;
  defaultBranch: string;
  onSelect: (ref: string) => void;
}

interface RefEntry {
  kind: 'branch' | 'tag';
  name: string;
  protected: boolean;
  updatedAt: string | null;
}

export function LiveRefSwitcher({
  branches,
  tags,
  currentRef,
  defaultBranch,
  onSelect,
}: LiveRefSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useClickOutside(
    anchorRef,
    () => {
      setOpen(false);
    },
    open,
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const branchEntries = useMemo<RefEntry[]>(
    () =>
      sortBranches(branches, defaultBranch).map((branch) => ({
        kind: 'branch' as const,
        name: branch.name,
        protected: branch.isProtected,
        updatedAt: branch.updatedAt,
      })),
    [branches, defaultBranch],
  );

  const tagEntries = useMemo<RefEntry[]>(
    () =>
      sortTags(tags).map((tag) => ({
        kind: 'tag' as const,
        name: tag.name,
        protected: false,
        updatedAt: tag.createdAt,
      })),
    [tags],
  );

  const needle = query.trim().toLowerCase();
  const filteredBranches = branchEntries.filter((entry) => entry.name.toLowerCase().includes(needle));
  const filteredTags = tagEntries.filter((entry) => entry.name.toLowerCase().includes(needle));
  const flat = [...filteredBranches, ...filteredTags];
  const activeEntry = flat[Math.min(active, Math.max(0, flat.length - 1))];

  const currentIsTag = tagEntries.some((entry) => entry.name === currentRef);
  const currentBranch = branchEntries.find((entry) => entry.name === currentRef);

  function choose(name: string) {
    setOpen(false);
    setQuery('');
    onSelect(name);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (flat.length === 0 ? 0 : (index + 1) % flat.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (flat.length === 0 ? 0 : (index - 1 + flat.length) % flat.length));
    } else if (event.key === 'Enter') {
      if (activeEntry) {
        event.preventDefault();
        choose(activeEntry.name);
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
  }

  return (
    <div className="code-ref" ref={anchorRef}>
      <button
        type="button"
        ref={triggerRef}
        className={cn('code-ref__trigger', open && 'code-ref__trigger--open')}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch branch or tag"
        title="Switch branch or tag"
        onClick={() => setOpen((value) => !value)}
      >
        {currentIsTag ? <Tag /> : <GitBranch />}
        <span className="code-ref__name mono">{currentRef}</span>
        {currentBranch?.protected && <Lock className="code-ref__lock" aria-label="Protected branch" />}
        <ChevronDown className="code-ref__chevron" />
      </button>

      {open && (
        <div
          className="code-ref-menu"
          role="dialog"
          aria-label="Switch branch or tag"
          onKeyDown={handleKeyDown}
        >
          <div className="code-ref-menu__search">
            <Search aria-hidden="true" />
            <input
              ref={inputRef}
              className="input input--sm"
              placeholder="Find a branch or tag…"
              value={query}
              aria-label="Find a branch or tag"
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
            />
          </div>

          <div className="code-ref-menu__list" role="listbox" aria-label="Branches and tags">
            {flat.length === 0 ? (
              <p className="code-ref-menu__empty">
                {query.trim()
                  ? `No refs match “${query.trim()}”.`
                  : 'The API returned no branches or tags for this repository.'}
              </p>
            ) : (
              <>
                {filteredBranches.length > 0 && (
                  <div className="code-ref-menu__group">
                    <div className="code-ref-menu__label">Branches</div>
                    {filteredBranches.map((entry) => (
                      <RefRow
                        key={`branch-${entry.name}`}
                        entry={entry}
                        current={entry.name === currentRef}
                        active={activeEntry === entry}
                        onPick={() => choose(entry.name)}
                        onHover={() => setActive(flat.indexOf(entry))}
                      />
                    ))}
                  </div>
                )}
                {filteredTags.length > 0 && (
                  <div className="code-ref-menu__group">
                    <div className="code-ref-menu__label">Tags</div>
                    {filteredTags.map((entry) => (
                      <RefRow
                        key={`tag-${entry.name}`}
                        entry={entry}
                        current={entry.name === currentRef}
                        active={activeEntry === entry}
                        onPick={() => choose(entry.name)}
                        onHover={() => setActive(flat.indexOf(entry))}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function RefRow({
  entry,
  current,
  active,
  onPick,
  onHover,
}: {
  entry: RefEntry;
  current: boolean;
  active: boolean;
  onPick: () => void;
  onHover: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={current}
      className={cn('code-ref-menu__row', active && 'code-ref-menu__row--active')}
      onMouseEnter={onHover}
      onClick={onPick}
    >
      {entry.kind === 'tag' ? (
        <Tag className="code-ref-menu__icon" aria-hidden="true" />
      ) : (
        <GitBranch className="code-ref-menu__icon" aria-hidden="true" />
      )}
      <span className="code-ref-menu__row-name mono">{entry.name}</span>
      {entry.protected && (
        <span className="code-ref-menu__badge" title="Protected branch">
          <Lock aria-hidden="true" />
        </span>
      )}
      <span className="code-ref-menu__row-meta">
        {entry.updatedAt ? timeAgo(entry.updatedAt) : '—'}
      </span>
      {current && <Check className="code-ref-menu__check" aria-label="Current ref" />}
    </button>
  );
}
