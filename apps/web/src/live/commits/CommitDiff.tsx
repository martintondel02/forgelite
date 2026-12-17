import { useId, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileDiff,
} from 'lucide-react';
import type {
  PullDiffFile,
  RepoCommitChangedFile,
} from '@opengit/shared';
import { Badge } from '../../components/ui';
import {
  commitFileStatusMeta,
  formatCommitStats,
} from './commits-format.ts';

/**
 * Read-only unified diff used by the live commit detail page. It is
 * deliberately independent from the prototype pull-request diff viewer
 * (threads, split view, inline comments) because commit detail is a plain
 * historical view with no review affordances.
 */
export interface CommitDiffProps {
  /** Parsed hunks from the BFF. */
  files: PullDiffFile[];
  /** Forgejo's file list, used as a fallback when parsed hunks are empty. */
  changedFiles?: RepoCommitChangedFile[];
  /** True when the BFF capped the diff. */
  truncated?: boolean;
}

export function CommitDiff({
  files,
  changedFiles = [],
  truncated = false,
}: CommitDiffProps) {
  const hasFiles = files.length > 0;
  return (
    <div className="lcm-diff">
      {truncated && (
        <div className="lcm-diff__notice lcm-diff__notice--warning" role="status">
          <AlertTriangle aria-hidden="true" />
          <span>Diff was truncated — some changed lines may not be shown.</span>
        </div>
      )}

      {hasFiles ? (
        <div className="lcm-diff__files">
          {files.map((file, index) => (
            <CommitDiffFile
              key={`${file.oldPath ?? ''}\u0000${file.path}\u0000${index}`}
              file={file}
            />
          ))}
        </div>
      ) : changedFiles.length > 0 ? (
        <>
          <div className="lcm-diff__notice" role="status">
            <FileDiff aria-hidden="true" />
            <span>
              Line-by-line diff isn’t available for this commit. Showing the files
              Forgejo reported.
            </span>
          </div>
          <ul className="lcm-file-list">
            {changedFiles.map((file) => {
              const meta = commitFileStatusMeta(file.status);
              return (
                <li className="lcm-file-list__row" key={file.path}>
                  <Badge
                    variant={meta.tone}
                    square
                    title={`Status: ${meta.label}`}
                    className="lcm-status"
                  >
                    {meta.letter}
                  </Badge>
                  <span className="lcm-file-list__path mono">{file.path}</span>
                  <Badge variant="muted" outline>
                    {meta.label}
                  </Badge>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <div className="lcm-diff__empty">
          <FileDiff aria-hidden="true" />
          <span>No file changes in this commit.</span>
        </div>
      )}
    </div>
  );
}

function CommitDiffFile({ file }: { file: PullDiffFile }) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const meta = commitFileStatusMeta(file.status);
  const stats = formatCommitStats({
    additions: file.additions,
    deletions: file.deletions,
    total: file.additions + file.deletions,
  });
  const additions = stats?.additions ?? `+${file.additions}`;
  const deletions = stats?.deletions ?? `−${file.deletions}`;
  const renamed = Boolean(file.oldPath && file.oldPath !== file.path);

  return (
    <section className="lcm-file" aria-label={`Diff for ${file.path}`}>
      <header className="lcm-file__head">
        <button
          type="button"
          className="lcm-file__toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={expanded ? `Collapse ${file.path}` : `Expand ${file.path}`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button>
        <Badge
          variant={meta.tone}
          square
          title={`Status: ${meta.label}`}
          className="lcm-status"
        >
          {meta.letter}
        </Badge>
        <span className="lcm-file__path mono" title={file.path}>
          {renamed ? (
            <>
              <span className="lcm-file__old-path">{file.oldPath}</span>
              <ArrowRight className="lcm-file__arrow" aria-hidden="true" />
              <span>{file.path}</span>
            </>
          ) : (
            file.path
          )}
        </span>
        {file.binary && <Badge variant="muted">Binary</Badge>}
        {file.language && <span className="lcm-file__lang">{file.language}</span>}
        <span
          className="lcm-file__stats"
          aria-label={`${file.additions} additions, ${file.deletions} deletions`}
        >
          <span className="lcm-stat lcm-stat--add">{additions}</span>
          <span className="lcm-stat lcm-stat--del">{deletions}</span>
        </span>
      </header>

      {expanded && (
        <div className="lcm-file__body" id={bodyId}>
          {file.binary ? (
            <div className="lcm-file__notice">
              <FileDiff aria-hidden="true" />
              <span>Binary file — changes cannot be displayed.</span>
            </div>
          ) : file.hunks.length === 0 ? (
            <div className="lcm-file__notice">
              <FileDiff aria-hidden="true" />
              <span>No textual changes in this file.</span>
            </div>
          ) : (
            file.hunks.map((hunk, index) => (
              <div className="lcm-hunk" key={`${hunk.header}\u0000${index}`}>
                <div className="lcm-hunk__head mono" title={hunk.header}>
                  {hunk.header || `@@ -${hunk.oldStart} +${hunk.newStart} @@`}
                </div>
                <div className="lcm-hunk__scroll">
                  <table className="lcm-diff-table">
                    <tbody>
                      {hunk.lines.map((line, lineIndex) => (
                        <tr
                          className={`lcm-line lcm-line--${line.type}`}
                          key={`${line.oldLine ?? ''}:${line.newLine ?? ''}:${lineIndex}`}
                        >
                          <td className="lcm-line__num" aria-hidden="true">
                            {line.oldLine ?? ''}
                          </td>
                          <td className="lcm-line__num" aria-hidden="true">
                            {line.newLine ?? ''}
                          </td>
                          <td className="lcm-line__code">
                            <span className="lcm-line__marker" aria-hidden="true">
                              {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}
                            </span>
                            <span className="lcm-line__text">
                              {line.content.length > 0 ? line.content : ' '}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
