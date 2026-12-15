import { useMemo, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileDiff,
  MessageSquare,
  Plus,
} from 'lucide-react';
import type { DiffFile, DiffHunk, DiffLine, ReviewThread } from '../../types';
import { highlightLine } from '../../lib/highlight';
import { uid } from '../../lib/utils';
import { Badge, IconButton } from '../ui';
import { CommentComposer } from './comment-composer';
import { ReviewThreadCard } from './thread';
import { usePR } from './context';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

type InlineTarget =
  | {
      kind: 'line';
      side: ReviewThread['side'];
      line: number;
      hunkHeader: string;
      startLine?: number;
    }
  | { kind: 'file' };

interface FileStatusMeta {
  label: string;
  letter: string;
  tone: string;
}

export function fileStatusMeta(status: DiffFile['status']): FileStatusMeta {
  switch (status) {
    case 'added':
      return { label: 'Added', letter: 'A', tone: 'pr-file-status--added' };
    case 'deleted':
      return { label: 'Deleted', letter: 'D', tone: 'pr-file-status--deleted' };
    case 'renamed':
      return { label: 'Renamed', letter: 'R', tone: 'pr-file-status--renamed' };
    default:
      return { label: 'Modified', letter: 'M', tone: 'pr-file-status--modified' };
  }
}

function isWhitespaceOnlyHunk(hunk: DiffHunk): boolean {
  const deletions = hunk.lines
    .filter((line) => line.type === 'del')
    .map((line) => line.content.replace(/\s+/g, ''));
  const additions = hunk.lines
    .filter((line) => line.type === 'add')
    .map((line) => line.content.replace(/\s+/g, ''));
  if (!deletions.length || !additions.length) return false;
  return (
    deletions.length === additions.length &&
    deletions.every((value, index) => value === additions[index])
  );
}

function lineKey(side: ReviewThread['side'], line: number | undefined): string {
  return `${side}:${line ?? 'x'}`;
}

function hunkHasThreads(hunk: DiffHunk, threads: ReviewThread[]): boolean {
  return threads.some((thread) =>
    hunk.lines.some(
      (line) =>
        (thread.side === 'new' ? line.newLine : line.oldLine) === thread.line &&
        line.type !== (thread.side === 'new' ? 'del' : 'add'),
    ),
  );
}

interface SplitPair {
  left?: DiffLine;
  right?: DiffLine;
}

function pairHunk(hunk: DiffHunk): SplitPair[] {
  const pairs: SplitPair[] = [];
  let deletions: DiffLine[] = [];
  let additions: DiffLine[] = [];

  function flush() {
    const length = Math.max(deletions.length, additions.length);
    for (let index = 0; index < length; index += 1) {
      pairs.push({ left: deletions[index], right: additions[index] });
    }
    deletions = [];
    additions = [];
  }

  for (const line of hunk.lines) {
    if (line.type === 'del') {
      deletions.push(line);
    } else if (line.type === 'add') {
      additions.push(line);
    } else {
      flush();
      pairs.push({ left: line, right: line });
    }
  }
  flush();
  return pairs;
}

/* ------------------------------------------------------------------ */
/* Inline comment composer                                             */
/* ------------------------------------------------------------------ */

function InlineComposer({
  onSubmit,
  onCancel,
  fileLevel,
}: {
  onSubmit: (body: string, mode: 'comment' | 'review') => void;
  onCancel: () => void;
  fileLevel?: boolean;
}) {
  const { capabilities } = usePR();
  const draft = capabilities.pendingDraftThreads;
  return (
    <div className="pr-thread-row pr-thread-row--composer">
      <CommentComposer
        compact
        autoFocus
        submitLabel={
          draft ? 'Save draft comment' : fileLevel ? 'Comment on file' : 'Add single comment'
        }
        secondaryLabel={
          draft ? 'Save & start review' : fileLevel ? 'Add to review' : 'Start a review'
        }
        placeholder={fileLevel ? 'Comment on this file' : 'Leave an inline comment'}
        hint={
          draft
            ? 'Draft — published when you submit your review · Ctrl+Enter to save · Esc to cancel'
            : 'Markdown supported · Ctrl+Enter to submit · Esc to cancel'
        }
        onSubmit={(body) => onSubmit(body, 'comment')}
        onSecondary={(body) => onSubmit(body, 'review')}
        onCancel={onCancel}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* File card                                                           */
/* ------------------------------------------------------------------ */

export interface FileDiffCardProps {
  file: DiffFile;
  mode: 'unified' | 'split';
  ignoreWhitespace: boolean;
  expanded: boolean;
  viewed: boolean;
  onToggleExpanded: () => void;
  onToggleViewed: () => void;
  registerRef: (element: HTMLDivElement | null) => void;
}

export function FileDiffCard({
  file,
  mode,
  ignoreWhitespace,
  expanded,
  viewed,
  onToggleExpanded,
  onToggleViewed,
  registerRef,
}: FileDiffCardProps) {
  const { pr, currentUser, addThread, capabilities } = usePR();
  const canComment = capabilities.inlineComments;
  const [composer, setComposer] = useState<InlineTarget | null>(null);
  const [revealedHunks, setRevealedHunks] = useState<Set<string>>(() => new Set());

  const fileThreads = useMemo(
    () => pr.reviewThreads.filter((thread) => thread.filePath === file.path),
    [pr.reviewThreads, file.path],
  );

  const threadsByLine = useMemo(() => {
    const map = new Map<string, ReviewThread[]>();
    for (const thread of fileThreads) {
      if (thread.fileLevel) continue;
      const key = lineKey(thread.side, thread.line);
      const bucket = map.get(key);
      if (bucket) bucket.push(thread);
      else map.set(key, [thread]);
    }
    return map;
  }, [fileThreads]);

  const lineKeysInFile = useMemo(() => {
    const keys = new Set<string>();
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.oldLine !== undefined) keys.add(lineKey('old', line.oldLine));
        if (line.newLine !== undefined) keys.add(lineKey('new', line.newLine));
      }
    }
    return keys;
  }, [file.hunks]);

  const orphanThreads = fileThreads.filter(
    (thread) => !thread.fileLevel && !lineKeysInFile.has(lineKey(thread.side, thread.line)),
  );

  const status = fileStatusMeta(file.status);

  function openLine(side: ReviewThread['side'], lineNumber: number | undefined, hunkHeader: string) {
    if (!canComment || lineNumber === undefined) return;
    if (!expanded) onToggleExpanded();
    setComposer({ kind: 'line', side, line: lineNumber, hunkHeader });
  }

  function openFileComposer() {
    if (!canComment) return;
    if (!expanded) onToggleExpanded();
    setComposer({ kind: 'file' });
  }

  function submitComposer(body: string, submitMode: 'comment' | 'review') {
    if (!composer) return;
    const thread: ReviewThread =
      composer.kind === 'file'
        ? {
            id: uid('th'),
            filePath: file.path,
            side: 'new',
            line: file.hunks[0]?.lines.find((line) => line.newLine !== undefined)?.newLine ?? 1,
            hunkHeader: file.hunks[0]?.header ?? '',
            comments: [
              {
                id: uid('c'),
                author: currentUser.login,
                body,
                createdAt: new Date().toISOString(),
              },
            ],
            resolved: false,
            fileLevel: true,
          }
        : {
            id: uid('th'),
            filePath: file.path,
            side: composer.side,
            line: composer.line,
            hunkHeader: composer.hunkHeader,
            comments: [
              {
                id: uid('c'),
                author: currentUser.login,
                body,
                createdAt: new Date().toISOString(),
              },
            ],
            resolved: false,
            startLine: composer.startLine,
          };
    addThread(thread, submitMode);
    setComposer(null);
  }

  function renderThreadBlock(threads: ReviewThread[]): ReactNode {
    return (
      <div className="pr-thread-row" key={`t-${threads.map((thread) => thread.id).join('-')}`}>
        {threads.map((thread) => (
          <ReviewThreadCard thread={thread} key={thread.id} />
        ))}
      </div>
    );
  }

  /* --------------------------- unified --------------------------- */

  function renderUnified(): ReactNode[] {
    const nodes: ReactNode[] = [];
    file.hunks.forEach((hunk, hunkIndex) => {
      const hideWhitespace =
        ignoreWhitespace &&
        isWhitespaceOnlyHunk(hunk) &&
        !revealedHunks.has(hunk.header) &&
        !hunkHasThreads(hunk, fileThreads);

      const hunkKey = `hunk-${hunkIndex}`;
      const hunkNodes: ReactNode[] = [];

      if (hideWhitespace) {
        hunkNodes.push(
          <div className="pr-hunk__hidden" key={`hidden-${hunkIndex}`}>
            <span>
              Whitespace-only changes hidden · {hunk.header.replace(/^@@[^@]*@@\s?/, '') || hunk.header}
            </span>
            <button
              type="button"
              onClick={() =>
                setRevealedHunks((current) => {
                  const next = new Set(current);
                  next.add(hunk.header);
                  return next;
                })
              }
            >
              Show hunk
            </button>
          </div>,
        );
      } else {
        let rows: ReactNode[] = [];

        const flushRows = () => {
          if (!rows.length) return;
          hunkNodes.push(
            <div className="pr-hunk__scroll" key={`scroll-${hunkIndex}-${hunkNodes.length}`}>
              <div className="pr-lines">{rows}</div>
            </div>,
          );
          rows = [];
        };

        hunk.lines.forEach((line, lineIndex) => {
          const isDeletion = line.type === 'del';
          const side: ReviewThread['side'] = isDeletion ? 'old' : 'new';
          const lineNumber = isDeletion ? line.oldLine : line.newLine;
          const rowThreads = threadsByLine.get(lineKey(side, lineNumber)) ?? [];
          const showComposer =
            composer?.kind === 'line' &&
            composer.side === side &&
            composer.line === lineNumber;
          const rowClasses = [
            'pr-line',
            `pr-line--${line.type}`,
            rowThreads.length ? 'pr-line--commented' : '',
            showComposer ? 'pr-line--composing' : '',
          ]
            .filter(Boolean)
            .join(' ');

          rows.push(
            <div className={rowClasses} key={`line-${hunkIndex}-${lineIndex}`}>
              <span className="pr-line__gutter">
                {canComment && (
                  <button
                    type="button"
                    className="pr-line__add"
                    aria-label={`Comment on ${side === 'new' ? 'new' : 'old'} line ${lineNumber ?? ''}`}
                    data-tip="Add a line comment"
                    onClick={() => openLine(side, lineNumber, hunk.header)}
                  >
                    <Plus />
                  </button>
                )}
              </span>
              {canComment ? (
                <>
                  <button
                    type="button"
                    className="pr-line__num"
                    aria-label={`Select old line ${line.oldLine ?? ''}`}
                    onClick={() => openLine('old', line.oldLine, hunk.header)}
                  >
                    {line.oldLine ?? ''}
                  </button>
                  <button
                    type="button"
                    className="pr-line__num"
                    aria-label={`Select new line ${line.newLine ?? ''}`}
                    onClick={() => openLine('new', line.newLine, hunk.header)}
                  >
                    {line.newLine ?? ''}
                  </button>
                </>
              ) : (
                <>
                  <span className="pr-line__num">{line.oldLine ?? ''}</span>
                  <span className="pr-line__num">{line.newLine ?? ''}</span>
                </>
              )}
              <code className="pr-line__code">
                <span className="pr-line__marker">
                  {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                </span>
                <span className="pr-line__code-text">
                  {highlightLine(line.content, file.language)}
                </span>
              </code>
            </div>,
          );

          if (rowThreads.length || showComposer) {
            flushRows();
            if (rowThreads.length) hunkNodes.push(renderThreadBlock(rowThreads));
            if (showComposer) {
              hunkNodes.push(
                <InlineComposer
                  key={`composer-${hunkIndex}-${lineIndex}`}
                  onSubmit={submitComposer}
                  onCancel={() => setComposer(null)}
                />,
              );
            }
          }
        });
        flushRows();
      }

      nodes.push(
        <div className="pr-hunk" key={hunkKey}>
          <div className="pr-hunk__head">
            <span className="mono">{hunk.header}</span>
            {hideWhitespace && <Badge variant="muted">Whitespace</Badge>}
          </div>
          {hunkNodes}
        </div>,
      );
    });
    return nodes;
  }

  /* ---------------------------- split ---------------------------- */

  function renderSplit(): ReactNode[] {
    const nodes: ReactNode[] = [];
    file.hunks.forEach((hunk, hunkIndex) => {
      const hideWhitespace =
        ignoreWhitespace &&
        isWhitespaceOnlyHunk(hunk) &&
        !revealedHunks.has(hunk.header) &&
        !hunkHasThreads(hunk, fileThreads);

      const hunkNodes: ReactNode[] = [];
      if (hideWhitespace) {
        hunkNodes.push(
          <div className="pr-hunk__hidden" key={`hidden-${hunkIndex}`}>
            <span>Whitespace-only changes hidden</span>
            <button
              type="button"
              onClick={() =>
                setRevealedHunks((current) => {
                  const next = new Set(current);
                  next.add(hunk.header);
                  return next;
                })
              }
            >
              Show hunk
            </button>
          </div>,
        );
      } else {
        const pairs = pairHunk(hunk);
        let rows: ReactNode[] = [];

        const flushRows = () => {
          if (!rows.length) return;
          hunkNodes.push(
            <div className="pr-hunk__scroll" key={`scroll-${hunkIndex}-${hunkNodes.length}`}>
              <div className="pr-lines pr-lines--split">{rows}</div>
            </div>,
          );
          rows = [];
        };

        pairs.forEach((pair, pairIndex) => {
          const left = pair.left;
          const right = pair.right;
          const isContext = left === right;
          const leftSide: ReviewThread['side'] = 'old';
          const rightSide: ReviewThread['side'] = 'new';
          const leftKey = lineKey(leftSide, left?.oldLine);
          const rightKey = lineKey(rightSide, right?.newLine);
          const rowThreads = [
            ...(threadsByLine.get(leftKey) ?? []),
            ...(right?.newLine !== undefined && right !== left
              ? threadsByLine.get(rightKey) ?? []
              : []),
          ];
          const leftComposer =
            composer?.kind === 'line' &&
            composer.side === 'old' &&
            composer.line === left?.oldLine;
          const rightComposer =
            composer?.kind === 'line' &&
            composer.side === 'new' &&
            composer.line === right?.newLine;

          const sideClass = (line: DiffLine | undefined) => {
            if (!line) return 'pr-split__side pr-split__side--empty';
            if (line.type === 'del') return 'pr-split__side pr-split__side--del';
            if (line.type === 'add') return 'pr-split__side pr-split__side--add';
            return 'pr-split__side';
          };

          const renderSide = (line: DiffLine | undefined, side: ReviewThread['side']) => {
            if (!line) {
              return (
                <div className="pr-split__side pr-split__side--empty" aria-hidden="true">
                  <span className="pr-split__empty-line" />
                </div>
              );
            }
            const lineNumber = side === 'old' ? line.oldLine : line.newLine;
            return (
              <div className={sideClass(line)}>
                <span className="pr-line__gutter">
                  {canComment && (
                    <button
                      type="button"
                      className="pr-line__add"
                      aria-label={`Comment on ${side === 'new' ? 'new' : 'old'} line ${lineNumber ?? ''}`}
                      data-tip="Add a line comment"
                      onClick={() => openLine(side, lineNumber, hunk.header)}
                    >
                      <Plus />
                    </button>
                  )}
                </span>
                {canComment ? (
                  <button
                    type="button"
                    className="pr-line__num"
                    onClick={() => openLine(side, lineNumber, hunk.header)}
                  >
                    {lineNumber ?? ''}
                  </button>
                ) : (
                  <span className="pr-line__num">{lineNumber ?? ''}</span>
                )}
                <code className="pr-line__code">
                  <span className="pr-line__marker">
                    {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                  </span>
                  <span className="pr-line__code-text">
                    {highlightLine(line.content, file.language)}
                  </span>
                </code>
              </div>
            );
          };

          rows.push(
            <div
              className={`pr-split__row${isContext ? ' pr-split__row--context' : ''}`}
              key={`pair-${hunkIndex}-${pairIndex}`}
            >
              {renderSide(left, leftSide)}
              {renderSide(right, rightSide)}
            </div>,
          );

          if (rowThreads.length || leftComposer || rightComposer) {
            flushRows();
            if (rowThreads.length) hunkNodes.push(renderThreadBlock(rowThreads));
            if (leftComposer) {
              hunkNodes.push(
                <InlineComposer
                  key={`composer-left-${hunkIndex}-${pairIndex}`}
                  onSubmit={submitComposer}
                  onCancel={() => setComposer(null)}
                />,
              );
            }
            if (rightComposer) {
              hunkNodes.push(
                <InlineComposer
                  key={`composer-right-${hunkIndex}-${pairIndex}`}
                  onSubmit={submitComposer}
                  onCancel={() => setComposer(null)}
                />,
              );
            }
          }
        });
        flushRows();
      }

      nodes.push(
        <div className="pr-hunk" key={`hunk-${hunkIndex}`}>
          <div className="pr-hunk__head">
            <span className="mono">{hunk.header}</span>
            {hideWhitespace && <Badge variant="muted">Whitespace</Badge>}
          </div>
          {hunkNodes}
        </div>,
      );
    });
    return nodes;
  }

  return (
    <section
      className={`pr-file${viewed ? ' pr-file--viewed' : ''}${expanded ? '' : ' pr-file--collapsed'}`}
      id={`diff-${file.path.replace(/[^a-zA-Z0-9]+/g, '-')}`}
      ref={registerRef}
    >
      <div className="pr-file__head">
        <button
          type="button"
          className="pr-file__collapse"
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse ${file.path}` : `Expand ${file.path}`}
          onClick={onToggleExpanded}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </button>
        <span className={`pr-file-status ${status.tone}`} title={status.label}>
          {status.letter}
        </span>
        <span className="pr-file__path mono">
          {file.oldPath && file.oldPath !== file.path ? (
            <>
              <span className="pr-file__old-path">{file.oldPath}</span>
              <span className="pr-file__arrow">→</span>
              {file.path}
            </>
          ) : (
            file.path
          )}
        </span>
        {file.binary && <Badge variant="muted">binary</Badge>}
        <span className="pr-file__stats">
          <span className="pr-stat pr-stat--add">+{file.additions}</span>
          <span className="pr-stat pr-stat--del">−{file.deletions}</span>
        </span>
        <div className="pr-file__actions">
          {canComment && (
            <IconButton
              label="Comment on this file"
              tip="Comment on this file"
              icon={MessageSquare}
              size="sm"
              onClick={openFileComposer}
            />
          )}
          <label className="pr-viewed" title="Mark this file as reviewed">
            <input
              type="checkbox"
              checked={viewed}
              aria-label={`Mark ${file.path} as viewed`}
              onChange={onToggleViewed}
            />
            <span>Viewed</span>
          </label>
        </div>
      </div>

      {expanded && (
        <div className="pr-file__body">
          {fileThreads.filter((thread) => thread.fileLevel).map((thread) => (
            <div className="pr-thread-row" key={thread.id}>
              <ReviewThreadCard thread={thread} />
            </div>
          ))}
          {canComment && composer?.kind === 'file' && (
            <InlineComposer
              fileLevel
              onSubmit={submitComposer}
              onCancel={() => setComposer(null)}
            />
          )}
          {file.binary ? (
            <div className="pr-file__binary">
              <FileDiff />
              <span>Binary file — changes cannot be displayed.</span>
            </div>
          ) : file.hunks.length === 0 ? (
            <div className="pr-file__empty">
              <FileDiff />
              <span>No textual changes in this file.</span>
            </div>
          ) : mode === 'split' ? (
            renderSplit()
          ) : (
            renderUnified()
          )}
          {orphanThreads.length > 0 && (
            <div className="pr-file__orphans">
              <div className="pr-file__orphans-head">
                Conversations on lines that are no longer in this diff
              </div>
              {orphanThreads.map((thread) => (
                <ReviewThreadCard thread={thread} showLocation key={thread.id} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
