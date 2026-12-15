import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  RefreshCw,
  SquareTerminal,
} from 'lucide-react';
import type { WorkflowLogResponse } from '@forgelite/shared';
import { Button, Skeleton, Spinner } from '../../components/ui';
import { cn, copyToClipboard } from '../../lib/utils';
import { ApiError, errorMessage } from '../api';
import {
  ansiColorToCss,
  countLogLines,
  parseAnsi,
  toPlainLogText,
  type AnsiTextStyle,
} from './ansi';
import { logTruncationNotice } from './format';

/**
 * ANSI log terminal for the live Actions run detail.
 *
 * - Parses SGR sequences into styled spans and renders them inside a single
 *   `<pre>` (no HTML injection; untrusted runner output stays text).
 * - Auto-scrolls only while the reader is already near the bottom, so a log
 *   that streams in cannot yank the viewport away from earlier output.
 * - Copy/download always produce plain text with the escape codes stripped.
 */

export type LogViewState =
  | { status: 'loading' }
  | { status: 'ready'; data: WorkflowLogResponse }
  | { status: 'error'; error: unknown };

export interface LogTerminalProps {
  /** Shown in the terminal bar, e.g. `build (ubuntu-latest)` or `step 2 · Test`. */
  title: string;
  log: LogViewState;
  /** The run is still queued/running — show the live stream indicator. */
  live: boolean;
  /** A background poll is in flight while the previous text is still shown. */
  refreshing?: boolean;
  /** Filename for the download control. */
  downloadName: string;
  /** Copy shown when the job has not produced any output yet. */
  emptyHint?: string;
  /** Re-runs the failed fetch (initial load or error state). */
  onRetry?: () => void;
}

const NEAR_BOTTOM_PX = 36;

function spanStyle(style: AnsiTextStyle): CSSProperties {
  const css: CSSProperties = {};
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.62;
  if (style.italic) css.fontStyle = 'italic';
  if (style.underline) css.textDecoration = 'underline';
  if (style.inverse) {
    css.color = style.bg ? ansiColorToCss(style.bg) : 'var(--code-bg)';
    css.backgroundColor = style.fg ? ansiColorToCss(style.fg) : 'var(--code-text)';
    return css;
  }
  if (style.fg) css.color = ansiColorToCss(style.fg);
  if (style.bg) css.backgroundColor = ansiColorToCss(style.bg);
  return css;
}

function isLogNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

function LogSkeleton() {
  return (
    <div className="ops-log__skeleton" aria-busy="true" aria-label="Loading job log">
      {Array.from({ length: 9 }, (_, index) => (
        <div className="ops-log__skeleton-row" key={index}>
          <Skeleton width={40} height={9} />
          <Skeleton width={`${72 - index * 4}%`} height={9} />
        </div>
      ))}
      <span className="ops-log__loading-label">Fetching runner output…</span>
    </div>
  );
}

function LogError({
  error,
  onRetry,
  retrying,
}: {
  error: unknown;
  onRetry?: () => void;
  retrying: boolean;
}) {
  if (isLogNotFound(error)) {
    return (
      <div className="ops-log__empty la-log__missing" role="status">
        <span className="la-log__missing-icon">
          <SquareTerminal />
        </span>
        <strong>No logs available for this step yet</strong>
        <span>{errorMessage(error)}</span>
        {onRetry && (
          <Button size="sm" onClick={onRetry} loading={retrying}>
            <RefreshCw />
            Check again
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="ops-log__empty la-log__error" role="alert">
      <span className="la-log__missing-icon la-log__missing-icon--danger">
        <AlertTriangle />
      </span>
      <strong>Couldn’t load this log</strong>
      <span>{errorMessage(error)}</span>
      {onRetry && (
        <Button size="sm" variant="primary" onClick={onRetry} loading={retrying}>
          <RefreshCw />
          Try again
        </Button>
      )}
    </div>
  );
}

export function LogTerminal({
  title,
  log,
  live,
  refreshing = false,
  downloadName,
  emptyHint = 'This job has not produced any output yet. Logs appear as the runner writes them.',
  onRetry,
}: LogTerminalProps) {
  const preRef = useRef<HTMLPreElement>(null);
  const stickRef = useRef(true);
  const [stuck, setStuck] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const [downloaded, setDownloaded] = useState(false);
  const downloadTimer = useRef<number | undefined>(undefined);

  const text = log.status === 'ready' ? log.data.text : '';
  const spans = useMemo(() => parseAnsi(text), [text]);
  const lineCount = useMemo(() => countLogLines(text), [text]);
  const truncated = log.status === 'ready' ? log.data.truncated : false;
  const truncationNotice = logTruncationNotice(truncated);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      window.clearTimeout(downloadTimer.current);
    },
    [],
  );

  const scrollToLatest = useCallback(() => {
    const node = preRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    stickRef.current = true;
    setStuck(true);
  }, []);

  /* New text: follow only if the reader was already at the bottom. */
  useEffect(() => {
    const node = preRef.current;
    if (!node || !stickRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [text]);

  /* A different job/step starts fresh at the live tail. */
  useEffect(() => {
    stickRef.current = true;
    setStuck(true);
  }, [title, downloadName]);

  function handleScroll() {
    const node = preRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const nextStuck = distance <= NEAR_BOTTOM_PX;
    stickRef.current = nextStuck;
    setStuck((previous) => (previous === nextStuck ? previous : nextStuck));
  }

  async function copyLog() {
    const ok = await copyToClipboard(toPlainLogText(text, title));
    if (!ok) return;
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
  }

  function downloadLog() {
    if (text.length === 0) return;
    const blob = new Blob([toPlainLogText(text, title)], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = downloadName;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setDownloaded(true);
    window.clearTimeout(downloadTimer.current);
    downloadTimer.current = window.setTimeout(() => setDownloaded(false), 1600);
  }

  const hasText = text.length > 0;

  return (
    <div className="ops-log la-log">
      <div className="ops-log__bar">
        <span className="ops-log__name" title={title}>
          <span className="ops-log__prompt" aria-hidden="true">
            ›_
          </span>
          {title}
        </span>
        <span className="ops-log__spacer" />
        {live && (
          <span className="la-log__flag la-log__flag--live">
            <span className="status-dot status-dot--success status-dot--pulse" />
            Live
          </span>
        )}
        {refreshing && <Spinner className="la-log__spinner" />}
        {truncated && (
          <span className="la-log__flag la-log__flag--warning" title={truncationNotice ?? undefined}>
            <AlertTriangle />
            Truncated
          </span>
        )}
        {log.status === 'ready' && hasText && (
          <span className="ops-log__count">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
          </span>
        )}
        <button
          type="button"
          className="ops-log__action"
          onClick={copyLog}
          disabled={!hasText}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          className="ops-log__action"
          onClick={downloadLog}
          disabled={!hasText}
        >
          {downloaded ? <Check /> : <Download />}
          {downloaded ? 'Saved' : 'Download'}
        </button>
      </div>

      {truncationNotice && log.status === 'ready' && (
        <div className="la-log__notice" role="status">
          <AlertTriangle />
          <span>{truncationNotice}</span>
        </div>
      )}

      {log.status === 'loading' ? (
        <LogSkeleton />
      ) : log.status === 'error' ? (
        <LogError error={log.error} onRetry={onRetry} retrying={refreshing} />
      ) : !hasText ? (
        <div className="ops-log__empty">{emptyHint}</div>
      ) : (
        <>
          <pre
            className="ops-log__scroll la-log__pre"
            ref={preRef}
            onScroll={handleScroll}
            tabIndex={0}
            role="log"
            aria-label={`${title} log output`}
          >
            {spans.map((span, index) => (
              <span key={index} style={spanStyle(span.style)}>
                {span.text}
              </span>
            ))}
            {live && <span className="la-log__caret" aria-hidden="true" />}
          </pre>
          {!stuck && (
            <button type="button" className="la-log__jump" onClick={scrollToLatest}>
              Jump to latest
            </button>
          )}
        </>
      )}
    </div>
  );
}
