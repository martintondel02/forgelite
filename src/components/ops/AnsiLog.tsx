import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { cn, copyToClipboard } from '../../lib/utils';
import { Skeleton } from '../ui';

/**
 * ANSI SGR parser for the workflow log terminal. The fixture data only uses a
 * compact subset (reset, bold, dim, italic, and the 8/16-colour foregrounds),
 * but the parser is tolerant of unknown codes and strips them safely.
 */
const SGR_CLASSES: Record<number, string> = {
  1: 'ops-ansi--bold',
  2: 'ops-ansi--dim',
  3: 'ops-ansi--italic',
  4: 'ops-ansi--underline',
  31: 'ops-ansi--red',
  32: 'ops-ansi--green',
  33: 'ops-ansi--yellow',
  34: 'ops-ansi--blue',
  35: 'ops-ansi--magenta',
  36: 'ops-ansi--cyan',
  37: 'ops-ansi--white',
  90: 'ops-ansi--gray',
  91: 'ops-ansi--red',
  92: 'ops-ansi--green',
  93: 'ops-ansi--yellow',
  94: 'ops-ansi--blue',
  95: 'ops-ansi--magenta',
  96: 'ops-ansi--cyan',
  97: 'ops-ansi--white',
};

const ANSI_PATTERN = /\u001b\[([0-9;]*)m/g;

export interface AnsiSpan {
  text: string;
  classes: string[];
}

export function parseAnsiLine(line: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let classes: string[] = [];
  let cursor = 0;
  ANSI_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = ANSI_PATTERN.exec(line);
  while (match) {
    if (match.index > cursor) {
      spans.push({ text: line.slice(cursor, match.index), classes: [...classes] });
    }
    const codes = match[1]
      .split(';')
      .map((code) => Number.parseInt(code, 10))
      .filter((code) => Number.isFinite(code));
    for (const code of codes) {
      if (code === 0) classes = [];
      else if (code === 22) classes = classes.filter((cls) => cls !== 'ops-ansi--bold' && cls !== 'ops-ansi--dim');
      else if (code === 39) classes = classes.filter((cls) => !cls.startsWith('ops-ansi--') || cls === 'ops-ansi--bold' || cls === 'ops-ansi--dim' || cls === 'ops-ansi--italic' || cls === 'ops-ansi--underline');
      else {
        const cls = SGR_CLASSES[code];
        if (cls && !classes.includes(cls)) classes.push(cls);
      }
    }
    cursor = match.index + match[0].length;
    match = ANSI_PATTERN.exec(line);
  }
  if (cursor < line.length) spans.push({ text: line.slice(cursor), classes: [...classes] });
  if (spans.length === 0) spans.push({ text: '', classes: [] });
  return spans;
}

export function stripAnsi(line: string): string {
  return line.replace(ANSI_PATTERN, '');
}

function isErrorLine(line: string): boolean {
  if (line.includes('\u001b[31m')) return true;
  const plain = stripAnsi(line);
  return /(^|[\s[])(FAILED|Error: Process completed|panicked at|deny:|\[ERROR\])/.test(plain);
}

interface ParsedLine {
  index: number;
  spans: AnsiSpan[];
  error: boolean;
}

export function LogTerminal({
  name,
  lines,
  autoFollow,
  onLoadState,
  emptyLabel = 'No output captured for this step.',
  maxHeight,
}: {
  name: string;
  lines: string[];
  autoFollow: boolean;
  onLoadState?: (loading: boolean) => void;
  emptyLabel?: string;
  maxHeight?: number;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [flashLine, setFlashLine] = useState<number | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setLoading(true);
    onLoadState?.(true);
    const timer = window.setTimeout(() => {
      setLoading(false);
      onLoadState?.(false);
    }, 360);
    return () => window.clearTimeout(timer);
    // The load is per-mounted step; the parent remounts the pane for each step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(flashTimer.current);
      window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const parsed = useMemo<ParsedLine[]>(
    () => lines.map((line, index) => ({ index, spans: parseAnsiLine(line), error: isErrorLine(line) })),
    [lines],
  );

  const errorLines = useMemo(
    () => parsed.filter((line) => line.error).map((line) => line.index),
    [parsed],
  );

  const plainText = useMemo(
    () => `# ${name}\n${lines.map(stripAnsi).join('\n')}`,
    [lines, name],
  );

  useEffect(() => {
    if (loading) return;
    const node = scrollRef.current;
    if (!node || !autoFollow) return;
    node.scrollTop = node.scrollHeight;
  }, [autoFollow, loading, lines.length]);

  function jumpToError() {
    const node = scrollRef.current;
    const first = errorLines[0];
    if (!node || first === undefined) return;
    const target = node.querySelector<HTMLElement>(`[data-line="${first}"]`);
    if (target) {
      node.scrollTop = Math.max(0, target.offsetTop - node.clientHeight / 2);
      setFlashLine(first);
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlashLine(null), 1800);
    }
  }

  async function copyLog() {
    const ok = await copyToClipboard(plainText);
    if (!ok) return;
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="ops-log">
      <div className="ops-log__bar">
        <span className="ops-log__name">
          <span className="ops-log__prompt">›_</span>
          {name}
        </span>
        <span className="ops-log__spacer" />
        {!loading && lines.length > 0 && (
          <span className="ops-log__count">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </span>
        )}
        {!loading && errorLines.length > 0 && (
          <button type="button" className="ops-log__action ops-log__action--error" onClick={jumpToError}>
            <AlertTriangle />
            Jump to error
          </button>
        )}
        <button type="button" className="ops-log__action" onClick={copyLog} disabled={loading}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy log'}
        </button>
      </div>

      <div
        className="ops-log__scroll"
        ref={scrollRef}
        style={maxHeight ? { maxHeight } : undefined}
        tabIndex={0}
        role="log"
        aria-label={`${name} log output`}
      >
        {loading ? (
          <div className="ops-log__skeleton" aria-busy="true">
            {Array.from({ length: 8 }, (_, index) => (
              <div className="ops-log__skeleton-row" key={index}>
                <Skeleton width={48} height={9} />
                <Skeleton width={`${68 - index * 4}%`} height={9} />
              </div>
            ))}
            <span className="ops-log__loading-label">Streaming runner output…</span>
          </div>
        ) : lines.length === 0 ? (
          <div className="ops-log__empty">{emptyLabel}</div>
        ) : (
          parsed.map((line) => (
            <div
              className={cn(
                'ops-log__line',
                line.error && 'ops-log__line--error',
                flashLine === line.index && 'ops-log__line--flash',
              )}
              key={line.index}
              data-line={line.index}
              data-line-index={line.index}
              data-error={line.error ? 'true' : undefined}
            >
              <span className="ops-log__lineno" aria-hidden="true">
                {line.index + 1}
              </span>
              <span className="ops-log__text">
                {line.spans.map((span, spanIndex) => (
                  <span key={spanIndex} className={span.classes.join(' ') || undefined}>
                    {span.text}
                  </span>
                ))}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
