import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Code,
  ExternalLink,
  FileText,
  Fingerprint,
  Pencil,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Commit, LineRange, RepoFile } from '../../types';
import { user as findUser } from '../../data/users';
import { highlightLine } from '../../lib/highlight';
import { cn, isTypingTarget } from '../../lib/utils';
import {
  Avatar,
  Button,
  CopyButton,
  LanguageDot,
  RelativeTime,
  SegmentedControl,
} from '../ui';
import { blameBlocks, formatBytes, languageMeta } from './meta';

interface CodeViewerProps {
  file: RepoFile;
  path: string;
  owner: string;
  repoName: string;
  refName: string;
  commits: Commit[];
  initialRange?: LineRange;
  onEdit: () => void;
}

export function CodeViewer({
  file,
  path,
  owner,
  repoName,
  refName,
  commits,
  initialRange,
  onEdit,
}: CodeViewerProps) {
  const [selection, setSelection] = useState<LineRange | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [raw, setRaw] = useState(false);
  const [blame, setBlame] = useState(false);
  const [flash, setFlash] = useState<LineRange | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const pathKey = `${owner}/${repoName}/${refName}/${path}`;
  const language = languageMeta(file.language);

  const lines = useMemo(() => file.content.replace(/\n$/, '').split('\n'), [file.content]);
  const renderedLines = useMemo(
    () => lines.map((line) => highlightLine(line, file.language)),
    [lines, file.language],
  );
  const blocks = useMemo(() => blameBlocks(path, lines.length, commits), [path, lines.length, commits]);
  const blockByStart = useMemo(() => {
    const map = new Map<number, (typeof blocks)[number]>();
    blocks.forEach((block) => map.set(block.start, block));
    return map;
  }, [blocks]);

  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  /* Sync the deep link (props) into local selection. */
  useEffect(() => {
    if (initialRange) {
      const range = {
        start: Math.max(1, Math.min(initialRange.start, lines.length)),
        end: Math.max(1, Math.min(initialRange.end, lines.length)),
      };
      setSelection(range);
      setAnchor(range.start);
      flashRange(range);
      scrollToLine(range.start);
    } else {
      setSelection(null);
      setAnchor(null);
    }
    setRaw(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathKey, initialRange?.start, initialRange?.end]);

  /* Keyboard: b = blame, r = raw, e = edit, Escape = clear selection. */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('.modal-shell, .drawer-shell, .code-ref-menu')) return;
      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        setBlame((value) => !value);
      } else if (key === 'r') {
        event.preventDefault();
        setRaw((value) => !value);
      } else if (key === 'e') {
        event.preventDefault();
        onEdit();
      } else if (event.key === 'Escape' && selection) {
        event.preventDefault();
        clearSelection();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onEdit, selection]);

  function flashRange(range: LineRange) {
    window.clearTimeout(flashTimer.current);
    setFlash(range);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1600);
  }

  function scrollToLine(line: number) {
    window.requestAnimationFrame(() => {
      const row = scrollRef.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
      row?.scrollIntoView({ block: 'center', behavior: 'auto' });
    });
  }

  function writeHash(range: LineRange | null) {
    const base = `${window.location.pathname}${window.location.search}`;
    const next = range ? `${base}#L${range.start}-L${range.end}` : base;
    window.history.replaceState(window.history.state, '', next);
  }

  function selectLine(line: number, event: React.MouseEvent) {
    let range: LineRange;
    if (event.shiftKey && anchor !== null) {
      range = { start: Math.min(anchor, line), end: Math.max(anchor, line) };
    } else {
      range = { start: line, end: line };
      setAnchor(line);
    }
    setFlash(null);
    setSelection(range);
    writeHash(range);
  }

  function clearSelection() {
    setSelection(null);
    setAnchor(null);
    setFlash(null);
    writeHash(null);
  }

  const selectedCount = selection ? selection.end - selection.start + 1 : 0;
  const permalink = selection
    ? `${window.location.origin}${window.location.pathname}#L${selection.start}-L${selection.end}`
    : '';

  return (
    <section className="code-file panel" aria-label={`${path} source`}>
      <header className="code-file__head">
        <div className="code-file__identity">
          <LanguageDot color={language.color} />
          <span className="code-file__name mono truncate" title={path}>
            {path}
          </span>
          <span className="code-file__meta">
            {lines.length} lines
            <span className="code-file__dot" aria-hidden="true">
              ·
            </span>
            {formatBytes(file.size)}
            <span className="code-file__dot" aria-hidden="true">
              ·
            </span>
            {language.label}
          </span>
        </div>
        <div className="code-file__actions">
          <CopyButton value={file.content} label="Copy file contents" showLabel />
          <SegmentedControl
            size="sm"
            ariaLabel="View mode"
            value={raw ? 'raw' : 'code'}
            onChange={(value) => setRaw(value === 'raw')}
            options={[
              { value: 'code', label: 'Code', icon: Code },
              { value: 'raw', label: 'Raw', icon: FileText },
            ]}
          />
          <Button
            size="sm"
            variant={blame ? 'subtle' : 'default'}
            onClick={() => setBlame((value) => !value)}
            aria-pressed={blame}
            aria-label="Toggle blame annotations"
            title="Toggle blame (b)"
          >
            <Fingerprint />
            Blame
          </Button>
          <Button size="sm" onClick={onEdit} title="Edit this file (e)" aria-label="Edit this file">
            <Pencil />
            Edit
          </Button>
        </div>
      </header>

      {selection && !raw && (
        <div className="code-selection" role="status" aria-live="polite">
          <span className="code-selection__chip mono">
            L{selection.start}
            {selection.end !== selection.start ? `–L${selection.end}` : ''}
          </span>
          <span className="code-selection__label">
            {selectedCount} line{selectedCount === 1 ? '' : 's'} selected
          </span>
          <span className="code-selection__hint">
            Shift-click another line number to extend the range
          </span>
          <span className="spacer" />
          <CopyButton value={permalink} label="Copy permalink" copiedLabel="Permalink copied" showLabel />
          <Button size="sm" variant="ghost" onClick={clearSelection} aria-label="Clear line selection">
            <X />
            Clear
          </Button>
        </div>
      )}

      {blame && !raw && (
        <div className="code-file__blame-note">
          <Fingerprint aria-hidden="true" />
          Blame shows the most recent commit that touched each block of lines. Hover a block for
          author, hash and age.
        </div>
      )}

      {raw ? (
        <div className="code-scroll code-scroll--raw">
          <pre className="code-raw code-surface">{file.content}</pre>
        </div>
      ) : (
        <div
          className={cn('code-scroll', blame && 'code-scroll--blame')}
          ref={scrollRef}
          role="region"
          aria-label={`Source of ${path}`}
        >
          {lines.length === 0 ? (
            <p className="code-file__empty">This file has no content.</p>
          ) : (
            <div className="code-rows">
              {lines.map((line, index) => {
                const number = index + 1;
                const block = blockByStart.get(number);
                const inSelection =
                  selection !== null && number >= selection.start && number <= selection.end;
                const inFlash = flash !== null && number >= flash.start && number <= flash.end;
                return (
                  <div
                    key={number}
                    data-line={number}
                    className={cn(
                      'code-line',
                      inSelection && 'code-line--selected',
                      selection && number === selection.start && 'code-line--range-start',
                      selection && number === selection.end && 'code-line--range-end',
                      inFlash && 'code-line--flash',
                    )}
                  >
                    {blame &&
                      (block ? (
                        <BlameCell
                          commit={block.commit}
                          blockStart={block.start}
                          blockEnd={block.end}
                        />
                      ) : (
                        <span className="code-blame code-blame--empty" aria-hidden="true" />
                      ))}
                    <button
                      type="button"
                      className="code-lineno"
                      onClick={(event) => selectLine(number, event)}
                      aria-label={`Select line ${number}`}
                      aria-pressed={inSelection}
                      title={
                        selection
                          ? 'Shift-click to extend the selection'
                          : 'Click to select this line · Shift-click to extend'
                      }
                    >
                      {number}
                    </button>
                    <span className="code-line__code">{renderedLines[index]}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <footer className="code-file__footer">
        <span>
          {lines.length} line{lines.length === 1 ? '' : 's'} · {formatBytes(file.size)} ·{' '}
          <span className="mono">{language.label.toLowerCase()}</span>
        </span>
        <span className="code-file__footer-actions">
          <a
            className="link link--muted code-file__raw-link"
            href={`/repos/${owner}/${repoName}/blob/${encodeURIComponent(refName)}/${path.split('/').map(encodeURIComponent).join('/')}#L${lines.length}`}
            data-internal
          >
            Link to last line
            <ExternalLink aria-hidden="true" />
          </a>
          <span className="text-tertiary">Read-only preview · edit to commit a change</span>
        </span>
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Blame gutter + hover card                                           */
/* ------------------------------------------------------------------ */

function BlameCell({
  commit,
  blockStart,
  blockEnd,
}: {
  commit: Commit;
  blockStart: number;
  blockEnd: number;
}) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const cellRef = useRef<HTMLDivElement>(null);
  const author = findUser(commit.author);

  function show() {
    const rect = cellRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 340;
    const height = 200;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 12) {
      top = Math.max(12, rect.top - height - 6);
    }
    setPosition({ left, top });
  }

  function hide() {
    setPosition(null);
  }

  return (
    <div
      ref={cellRef}
      className={cn('code-blame', blockEnd === blockStart && 'code-blame--single')}
      tabIndex={0}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      aria-label={`Lines ${blockStart} to ${blockEnd} last changed by ${author.name ?? commit.author} in ${commit.shortSha}`}
    >
      <Avatar login={commit.author} size="xs" />
      <span className="code-blame__author truncate">{commit.author}</span>
      <RelativeTime value={commit.date} className="code-blame__time" />
      {position &&
        createPortal(
          <div
            className="code-blame-pop"
            style={{ left: position.left, top: position.top }}
            role="tooltip"
          >
            <div className="code-blame-pop__head">
              <Avatar login={commit.author} size="sm" />
              <div className="grow">
                <div className="code-blame-pop__author">
                  {author.name ?? commit.author}{' '}
                  <span className="text-tertiary">@{commit.author}</span>
                </div>
                <div className="code-blame-pop__when">
                  <RelativeTime value={commit.date} /> · {new Date(commit.date).toLocaleDateString('en-GB')}
                </div>
              </div>
              {commit.verified && (
                <ShieldCheck className="text-success" aria-label="Verified commit" />
              )}
            </div>
            <p className="code-blame-pop__message">{commit.message}</p>
            {commit.body && <p className="code-blame-pop__body">{firstParagraph(commit.body)}</p>}
            <div className="code-blame-pop__foot">
              <span className="hash">{commit.shortSha}</span>
              <span className="mono code-blame-pop__stats">
                <span className="text-success">+{commit.additions ?? 0}</span>{' '}
                <span className="text-danger">−{commit.deletions ?? 0}</span>
              </span>
            </div>
            <div className="code-blame-pop__range">
              Lines {blockStart}–{blockEnd}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function firstParagraph(body: string): string {
  const paragraph = body.split(/\n\s*\n/)[0] ?? body;
  return paragraph.length > 220 ? `${paragraph.slice(0, 217)}…` : paragraph;
}
