import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  Download,
  FileText,
  FileWarning,
  RefreshCw,
} from 'lucide-react';
import type { FileResponse } from '@forgelite/shared';
import { Button, CopyButton, LanguageDot, SegmentedControl } from '../../components/ui';
import { highlightLine } from '../../lib/highlight';
import { cn } from '../../lib/utils';
import { languageMeta } from '../../components/code/meta';
import {
  fileDisplayState,
  formatFileSize,
  lineCount,
  rawFileUrl,
} from './code-adapter.ts';

/**
 * Read-only live file view. No edit/blame/history affordances exist because the
 * BFF exposes no write or commit-blame endpoints for this slice; binary and
 * truncated files link to the raw download endpoint instead of guessing content.
 */
export interface LiveFileViewerProps {
  file: FileResponse;
  onRetry: () => void;
}

export function LiveFileViewer({ file, onRetry }: LiveFileViewerProps) {
  const [view, setView] = useState<'code' | 'raw'>('code');
  const displayState = fileDisplayState(file);
  const lines = useMemo(
    () => (file.content === null ? [] : file.content.replace(/\n$/, '').split('\n')),
    [file.content],
  );
  const renderedLines = useMemo(
    () => lines.map((line) => highlightLine(line, file.language ?? undefined)),
    [lines, file.language],
  );
  const language = languageMeta(file.language ?? '');
  const rawUrl = rawFileUrl(file);

  useEffect(() => {
    setView('code');
  }, [file.path, file.ref]);

  return (
    <section className="code-file panel lc-file" aria-label={`${file.path} source`}>
      <header className="code-file__head lc-file__head">
        <div className="code-file__identity">
          <LanguageDot color={language.color} />
          <span className="code-file__name mono truncate" title={file.path}>
            {file.path}
          </span>
          <span className="code-file__meta">
            {displayState === 'code' ? (
              <>
                {lineCount(file.content)} lines
                <span className="code-file__dot" aria-hidden="true">
                  ·
                </span>
              </>
            ) : null}
            {formatFileSize(file.size)}
            <span className="code-file__dot" aria-hidden="true">
              ·
            </span>
            {language.label}
          </span>
        </div>
        <div className="code-file__actions lc-file__actions">
          <CopyButton value={file.path} label="Copy file path" showLabel className="lc-file__copy" />
          <CopyButton value={rawUrl} label="Copy raw URL" showLabel className="lc-file__copy" />
          <a
            className="btn btn-sm"
            href={file.rawUrl}
            download={file.name}
            aria-label={`Download ${file.name}`}
            title="Download this file"
          >
            <Download aria-hidden="true" />
            Download
          </a>
        </div>
      </header>

      {displayState === 'binary' && (
        <div className="lc-file-state" role="status">
          <span className="lc-file-state__icon">
            <FileWarning aria-hidden="true" />
          </span>
          <div>
            <h2>Binary file</h2>
            <p>
              This file can’t be shown inline. Download it to inspect the raw bytes
              {file.size > 0 ? ` (${formatFileSize(file.size)})` : ''}.
            </p>
          </div>
          <a className="btn btn-sm" href={file.rawUrl} download={file.name}>
            <Download aria-hidden="true" />
            Download raw file
          </a>
        </div>
      )}

      {displayState === 'truncated' && (
        <div className="lc-file-state" role="status">
          <span className="lc-file-state__icon">
            <AlertTriangle aria-hidden="true" />
          </span>
          <div>
            <h2>File too large to display</h2>
            <p>
              The API returns metadata only for files above its inline size limit
              {file.size > 0 ? ` (${formatFileSize(file.size)})` : ''}. Download the raw file to
              read it.
            </p>
          </div>
          <a className="btn btn-sm" href={file.rawUrl} download={file.name}>
            <Download aria-hidden="true" />
            Download raw file
          </a>
        </div>
      )}

      {displayState === 'empty' && (
        <div className="lc-file-state" role="status">
          <span className="lc-file-state__icon">
            <FileText aria-hidden="true" />
          </span>
          <div>
            <h2>Empty file</h2>
            <p>This file has no content on the selected ref.</p>
          </div>
        </div>
      )}

      {displayState === 'code' && (
        <>
          <div className="code-file__toolbar lc-file__toolbar">
            <SegmentedControl
              size="sm"
              ariaLabel="View mode"
              value={view}
              onChange={(value) => setView(value)}
              options={[
                { value: 'code', label: 'Code', icon: Code2 },
                { value: 'raw', label: 'Raw', icon: FileText },
              ]}
            />
            {file.content !== null && (
              <span className="lc-file__toolbar-hint">
                Read-only view · syntax highlighting for <span className="mono">{language.label}</span>
              </span>
            )}
          </div>

          {view === 'raw' ? (
            <div className="code-scroll code-scroll--raw">
              <pre className="code-raw code-surface">{file.content}</pre>
            </div>
          ) : (
            <div className="code-scroll" role="region" aria-label={`Source of ${file.path}`}>
              <div className="code-rows">
                {lines.map((line, index) => (
                  <div key={index} className="code-line" data-line={index + 1}>
                    <span className="code-lineno" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span className="code-line__code">{renderedLines[index]}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <footer className="code-file__footer">
        <span>
          {displayState === 'code' ? `${lines.length} line${lines.length === 1 ? '' : 's'} · ` : ''}
          {formatFileSize(file.size)} · <span className="mono">{language.label.toLowerCase()}</span>
          {file.ref ? (
            <>
              {' '}
              · on <span className="mono">{file.ref}</span>
            </>
          ) : null}
        </span>
        <span className="code-file__footer-actions">
          {displayState !== 'code' && (
            <Button size="sm" variant="ghost" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              Retry
            </Button>
          )}
          <a className="link link--muted code-file__raw-link" href={file.rawUrl} download={file.name}>
            <Download aria-hidden="true" />
            Download raw
          </a>
        </span>
      </footer>
    </section>
  );
}
