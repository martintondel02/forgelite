import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Columns2,
  FoldVertical,
  GitPullRequest,
  Info,
  ListFilter,
  Rows3,
  UnfoldVertical,
} from 'lucide-react';
import type { DiffFile, PullRequest } from '../../types';
import {
  Button,
  Dropdown,
  EmptyState,
  SegmentedControl,
} from '../ui';
import { cn } from '../../lib/utils';
import { FileDiffCard, fileStatusMeta } from './diff-viewer';
import { usePR } from './context';

/* ------------------------------------------------------------------ */
/* Session-level preferences (survive tab navigation remounts)         */
/* ------------------------------------------------------------------ */

interface FileViewPrefs {
  mode: 'unified' | 'split';
  ignoreWhitespace: boolean;
  viewed: Set<string>;
  collapsed: Set<string>;
}

const prefsByPr = new Map<string, FileViewPrefs>();

function loadPrefs(pr: PullRequest): FileViewPrefs {
  const cached = prefsByPr.get(pr.id);
  if (cached) return cached;
  const fresh: FileViewPrefs = {
    mode: 'unified',
    ignoreWhitespace: false,
    viewed: new Set(),
    collapsed: new Set(pr.generatedFiles ?? []),
  };
  prefsByPr.set(pr.id, fresh);
  return fresh;
}

function savePrefs(prId: string, patch: Partial<FileViewPrefs>) {
  const current = prefsByPr.get(prId);
  if (!current) return;
  prefsByPr.set(prId, { ...current, ...patch });
}

/* ------------------------------------------------------------------ */

function fileSummary(file: DiffFile): { added: number; deleted: number } {
  return { added: file.additions, deleted: file.deletions };
}

export function FilesChanged() {
  const { pr, navigateTab, capabilities } = usePR();
  const initial = loadPrefs(pr);
  const [mode, setMode] = useState<'unified' | 'split'>(initial.mode);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(initial.ignoreWhitespace);
  const [viewed, setViewed] = useState<Set<string>>(() => new Set(initial.viewed));
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(initial.collapsed));
  const [activeFile, setActiveFile] = useState<string | null>(pr.diff[0]?.path ?? null);
  const fileRefs = useRef(new Map<string, HTMLElement>());

  const total = pr.diff.length;
  const viewedCount = pr.diff.filter((file) => viewed.has(file.path)).length;
  const anyExpanded = pr.diff.some((file) => !collapsed.has(file.path));
  const generated = useMemo(() => new Set(pr.generatedFiles ?? []), [pr.generatedFiles]);

  const registerRef = useCallback(
    (path: string) => (element: HTMLDivElement | null) => {
      if (element) fileRefs.current.set(path, element);
      else fileRefs.current.delete(path);
    },
    [],
  );

  function changeMode(next: 'unified' | 'split') {
    setMode(next);
    savePrefs(pr.id, { mode: next });
  }

  function changeIgnoreWhitespace(next: boolean) {
    setIgnoreWhitespace(next);
    savePrefs(pr.id, { ignoreWhitespace: next });
  }

  function toggleViewed(path: string) {
    const next = new Set(viewed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setViewed(next);
    savePrefs(pr.id, { viewed: next });
  }

  function toggleCollapsed(path: string) {
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setCollapsed(next);
    savePrefs(pr.id, { collapsed: next });
  }

  function toggleAll() {
    const next = anyExpanded ? new Set(pr.diff.map((file) => file.path)) : new Set<string>();
    setCollapsed(next);
    savePrefs(pr.id, { collapsed: next });
  }

  function scrollToFile(path: string) {
    const element = fileRefs.current.get(path);
    setActiveFile(path);
    if (!element) return;
    const top = element.getBoundingClientRect().top + window.scrollY - 116;
    window.scrollTo({ top, behavior: 'smooth' });
  }

  if (!total) {
    return (
      <div className="pr-files pr-files--empty">
        <EmptyState
          icon={GitPullRequest}
          title="No files changed"
          body={
            <>
              This pull request has no commits on{' '}
              <span className="mono">{pr.headRef}</span> yet. Push a commit and the diff will
              appear here.
            </>
          }
          actions={
            <Button onClick={() => navigateTab('conversation')}>Back to conversation</Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="pr-files">
      {!capabilities.inlineComments && (
        <div className="live-readonly-note" role="status">
          <Info />
          <span>
            Inline review comments aren&apos;t wired to the live API yet — this diff is
            read-only. Conversation comments and review summaries are still saved.
          </span>
        </div>
      )}
      <div className="pr-files__toolbar">
        <div className="pr-files__summary">
          <span className="pr-files__count">
            {total} changed {total === 1 ? 'file' : 'files'}
          </span>
          <span className="pr-files__totals">
            <span className="pr-stat pr-stat--add">+{pr.additions}</span>
            <span className="pr-stat pr-stat--del">−{pr.deletions}</span>
          </span>
          <span className="pr-files__progress">
            <span className="pr-files__progress-track">
              <span
                className="pr-files__progress-fill"
                style={{ width: `${total ? (viewedCount / total) * 100 : 0}%` }}
              />
            </span>
            <span className="pr-files__progress-label">
              {viewedCount} of {total} viewed
            </span>
          </span>
        </div>
        <div className="pr-files__controls">
          <Dropdown
            align="end"
            width={320}
            trigger={({ toggle }) => (
              <button
                type="button"
                className="pr-files__control-btn"
                aria-label="Jump to file"
                onClick={toggle}
              >
                <ListFilter />
                <span>Files</span>
                <ChevronDown />
              </button>
            )}
          >
            <div className="menu-label">Jump to file</div>
            {pr.diff.map((file) => {
              const meta = fileStatusMeta(file.status);
              const summary = fileSummary(file);
              return (
                <button
                  type="button"
                  className={cn('menu-item pr-jump', activeFile === file.path && 'menu-item--active')}
                  key={file.path}
                  onClick={() => scrollToFile(file.path)}
                >
                  <span className={`pr-file-status pr-file-status--sm ${meta.tone}`}>
                    {meta.letter}
                  </span>
                  <span className="pr-jump__path truncate">{file.path}</span>
                  <span className="menu-item__meta">
                    +{summary.added} −{summary.deleted}
                  </span>
                  {viewed.has(file.path) && <Check className="pr-jump__check" />}
                </button>
              );
            })}
          </Dropdown>

          <label className="pr-files__checkbox" title="Hide hunks that only change whitespace">
            <input
              type="checkbox"
              aria-label="Ignore whitespace"
              checked={ignoreWhitespace}
              onChange={(event) => changeIgnoreWhitespace(event.target.checked)}
            />
            <span>Ignore whitespace</span>
          </label>

          <SegmentedControl
            value={mode}
            onChange={(value) => changeMode(value)}
            ariaLabel="Diff layout"
            options={[
              { value: 'unified', label: 'Unified', icon: Rows3, title: 'Unified diff' },
              { value: 'split', label: 'Split', icon: Columns2, title: 'Side-by-side diff' },
            ]}
          />

          <button
            type="button"
            className="pr-files__control-btn"
            aria-label={anyExpanded ? 'Collapse all files' : 'Expand all files'}
            onClick={toggleAll}
            title={anyExpanded ? 'Collapse all files' : 'Expand all files'}
          >
            {anyExpanded ? <FoldVertical /> : <UnfoldVertical />}
            <span>{anyExpanded ? 'Collapse all' : 'Expand all'}</span>
          </button>
        </div>
      </div>

      <div className="pr-files__body">
        <nav className="pr-files__rail" aria-label="Changed files">
          <div className="pr-files__rail-head">
            <span>Files changed</span>
            <span className="pr-files__rail-count">{total}</span>
          </div>
          {pr.diff.map((file) => {
            const meta = fileStatusMeta(file.status);
            const summary = fileSummary(file);
            return (
              <button
                type="button"
                key={file.path}
                className={cn(
                  'pr-rail__item',
                  activeFile === file.path && 'pr-rail__item--active',
                  viewed.has(file.path) && 'pr-rail__item--viewed',
                )}
                title={file.path}
                onClick={() => scrollToFile(file.path)}
              >
                <span className={`pr-file-status pr-file-status--sm ${meta.tone}`}>
                  {meta.letter}
                </span>
                <span className="pr-rail__name truncate">{file.path.split('/').pop()}</span>
                <span className="pr-rail__stats mono">
                  +{summary.added} −{summary.deleted}
                </span>
                {generated.has(file.path) && <span className="pr-rail__generated">gen</span>}
                {viewed.has(file.path) && <Check className="pr-rail__check" />}
              </button>
            );
          })}
        </nav>

        <div className="pr-files__diffs">
          {pr.diff.map((file) => (
            <FileDiffCard
              key={file.path}
              file={file}
              mode={mode}
              ignoreWhitespace={ignoreWhitespace}
              expanded={!collapsed.has(file.path)}
              viewed={viewed.has(file.path)}
              onToggleExpanded={() => toggleCollapsed(file.path)}
              onToggleViewed={() => toggleViewed(file.path)}
              registerRef={registerRef(file.path)}
            />
          ))}
          <div className="pr-files__footer">
            <span className="text-xs text-tertiary">
              Showing all {total} changed {total === 1 ? 'file' : 'files'} ·{' '}
              <span className="pr-stat pr-stat--add">+{pr.additions}</span>{' '}
              <span className="pr-stat pr-stat--del">−{pr.deletions}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
