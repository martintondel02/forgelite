import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, GitBranch, Lock, Plus, Search, Tag } from 'lucide-react';
import type { Branch, Repo } from '../../types';
import { cn, timeAgo } from '../../lib/utils';
import { useClickOutside } from '../ui';

interface RefEntry {
  kind: 'branch' | 'tag';
  name: string;
  protected?: boolean;
  prerelease?: boolean;
  updatedAt: string;
  author?: string;
}

export function RefSwitcher({
  repo,
  branches,
  currentRef,
  onSelect,
  onCreate,
}: {
  repo: Repo;
  branches: Branch[];
  currentRef: string;
  onSelect: (name: string) => void;
  onCreate: () => void;
}) {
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
      [...branches]
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
        .map((branch) => ({
          kind: 'branch' as const,
          name: branch.name,
          protected: branch.protected,
          updatedAt: branch.updatedAt,
          author: branch.author,
        })),
    [branches],
  );

  const tagEntries = useMemo<RefEntry[]>(
    () =>
      repo.tags.map((tag) => ({
        kind: 'tag' as const,
        name: tag.name,
        prerelease: tag.prerelease,
        updatedAt: tag.date,
      })),
    [repo.tags],
  );

  const needle = query.trim().toLowerCase();
  const filteredBranches = branchEntries.filter((entry) => entry.name.toLowerCase().includes(needle));
  const filteredTags = tagEntries.filter((entry) => entry.name.toLowerCase().includes(needle));
  const flat = [...filteredBranches, ...filteredTags];
  const activeEntry = flat[Math.min(active, Math.max(0, flat.length - 1))];

  const currentIsTag = tagEntries.some((entry) => entry.name === currentRef);
  const currentIsProtected = branchEntries.some((entry) => entry.name === currentRef && entry.protected);

  function choose(name: string) {
    setOpen(false);
    setQuery('');
    onSelect(name);
  }

  function onListKeyDown(event: React.KeyboardEvent) {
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
        onClick={() => setOpen((value) => !value)}
        data-tip="Switch branches and tags"
      >
        {currentIsTag ? <Tag /> : <GitBranch />}
        <span className="code-ref__name mono">{currentRef}</span>
        {currentIsProtected && <Lock className="code-ref__lock" aria-label="Protected branch" />}
        <ChevronDown className="code-ref__chevron" />
      </button>

      {open && (
        <div className="code-ref-menu" role="dialog" aria-label="Switch branch or tag" onKeyDown={onListKeyDown}>
          <div className="code-ref-menu__search">
            <Search aria-hidden="true" />
            <input
              ref={inputRef}
              className="input input--sm"
              placeholder="Find a branch or tag…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              aria-label="Find a branch or tag"
            />
          </div>

          <div className="code-ref-menu__list" role="listbox" aria-label="Branches and tags">
            {flat.length === 0 ? (
              <p className="code-ref-menu__empty">
                {query.trim()
                  ? `No refs match “${query.trim()}”.`
                  : 'This repository has no branches recorded yet.'}
                <button
                  type="button"
                  className="code-ref-menu__empty-action"
                  onClick={() => {
                    setOpen(false);
                    onCreate();
                  }}
                >
                  Create a branch
                </button>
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

          <div className="code-ref-menu__footer">
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setOpen(false);
                onCreate();
              }}
            >
              <Plus />
              Create a branch from <span className="mono code-ref-menu__from">{currentRef}</span>
            </button>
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
      {entry.kind === 'tag' ? <Tag className="code-ref-menu__icon" /> : <GitBranch className="code-ref-menu__icon" />}
      <span className="code-ref-menu__row-name mono">{entry.name}</span>
      {entry.protected && (
        <span className="code-ref-menu__badge" title="Protected branch">
          <Lock />
        </span>
      )}
      {entry.prerelease && <span className="code-ref-menu__badge code-ref-menu__badge--pre">pre</span>}
      <span className="code-ref-menu__row-meta">{timeAgo(entry.updatedAt)}</span>
      {current && <Check className="code-ref-menu__check" aria-label="Current ref" />}
    </button>
  );
}
