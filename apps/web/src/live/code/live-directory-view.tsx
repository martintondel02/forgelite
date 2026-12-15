import type { ReactNode } from 'react';
import { CornerUpLeft, FolderOpen } from 'lucide-react';
import type { TreeEntry } from '@forgelite/shared';
import { Button } from '../../components/ui';
import { FileIcon } from '../../components/code/FileIcon';
import {
  codeHref,
  entryKindLabel,
  formatFileSize,
  parentRepoPath,
  sortTreeEntries,
  type LiveCodeMode,
} from './code-adapter.ts';

/**
 * Directory listing for the live tree view. Columns only carry data the tree
 * endpoint returns (name/type/size); there are no per-file commit messages or
 * ages because no endpoint provides them.
 */
export interface LiveDirectoryViewProps {
  owner: string;
  repo: string;
  refName: string;
  path: string;
  entries: TreeEntry[];
  onNavigate: (path: string, mode: LiveCodeMode, ref: string) => void;
  /** Root README card slot. */
  readme?: ReactNode;
}

export function LiveDirectoryView({
  owner,
  repo,
  refName,
  path,
  entries,
  onNavigate,
  readme,
}: LiveDirectoryViewProps) {
  const sorted = sortTreeEntries(entries);

  function open(path: string, mode: LiveCodeMode) {
    onNavigate(path, mode, refName);
  }

  return (
    <div className="code-dir lc-directory">
      <div className="code-table" role="table" aria-label={`Files in ${path || 'repository root'}`}>
        <div className="code-table__head" role="row">
          <span role="columnheader">Name</span>
          <span role="columnheader">Type</span>
          <span role="columnheader">Size</span>
        </div>
        <div className="code-table__body" role="rowgroup">
          {path && (
            <a
              className="code-table__row code-table__row--parent"
              href={codeHref(owner, repo, refName, parentRepoPath(path), 'tree')}
              role="row"
              onClick={(event) => {
                if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                open(parentRepoPath(path), 'tree');
              }}
            >
              <span className="code-table__name" role="cell">
                <CornerUpLeft aria-hidden="true" />
                <span>..</span>
              </span>
              <span className="code-table__message" role="cell">
                Parent directory
              </span>
              <span className="code-table__age" role="cell" />
            </a>
          )}

          {sorted.map((entry) => {
            const directory = entry.type === 'dir';
            return (
              <a
                key={entry.path}
                className="code-table__row"
                href={codeHref(owner, repo, refName, entry.path, directory ? 'tree' : 'blob')}
                role="row"
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  open(entry.path, directory ? 'tree' : 'blob');
                }}
              >
                <span className="code-table__name" role="cell">
                  <FileIcon name={entry.name} type={directory ? 'dir' : 'file'} />
                  <span className="code-table__label truncate" title={entry.path}>
                    {entry.name}
                  </span>
                </span>
                <span className="code-table__message truncate" role="cell">
                  {entryKindLabel(entry.type)}
                </span>
                <span className="code-table__age" role="cell">
                  {formatFileSize(entry.size)}
                </span>
              </a>
            );
          })}
        </div>
      </div>

      {sorted.length === 0 && (
        <div className="code-dir-empty">
          <FolderOpen aria-hidden="true" />
          <div>
            <h3>This directory is empty</h3>
            <p>No files or folders are stored at this path on the selected ref.</p>
          </div>
          {path && (
            <Button size="sm" onClick={() => open('', 'tree')}>
              Back to repository root
            </Button>
          )}
        </div>
      )}

      {readme}
    </div>
  );
}
