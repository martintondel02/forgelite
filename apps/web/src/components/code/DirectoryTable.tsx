import { useMemo } from 'react';
import { CornerUpLeft, FilePlus } from 'lucide-react';
import type { Commit, FileNode } from '../../types';
import { Button, RelativeTime } from '../ui';
import { FileIcon } from './FileIcon';
import {
  collectFilesUnder,
  findNode,
  latestCommitForPath,
  repoHref,
  type Snapshot,
} from './meta';

interface DirectoryTableProps {
  snapshot: Snapshot;
  commitBySha: Map<string, Commit>;
  owner: string;
  repoName: string;
  refName: string;
  dirPath: string;
  onCreateFile: () => void;
}

export function DirectoryTable({
  snapshot,
  commitBySha,
  owner,
  repoName,
  refName,
  dirPath,
  onCreateFile,
}: DirectoryTableProps) {
  const rows = useMemo(() => {
    const node = dirPath ? findNode(snapshot.tree, dirPath) : undefined;
    const children: FileNode[] = dirPath ? (node?.type === 'dir' ? node.children ?? [] : []) : snapshot.tree;
    return children.map((child) => ({
      node: child,
      commit: latestCommitForPath(child.path, snapshot, commitBySha),
      fileCount: child.type === 'dir' ? collectFilesUnder(snapshot.tree, child.path).length : undefined,
    }));
  }, [snapshot, dirPath, commitBySha]);

  if (rows.length === 0) {
    return (
      <div className="code-dir-empty">
        <FilePlus aria-hidden="true" />
        <div>
          <h3>This directory is empty</h3>
          <p>New files created in the editor will appear here immediately.</p>
        </div>
        <Button size="sm" variant="primary" onClick={onCreateFile}>
          Add a file
        </Button>
      </div>
    );
  }

  return (
    <div className="code-table" role="table" aria-label={`Files in ${dirPath || 'repository root'}`}>
      <div className="code-table__head" role="row">
        <span role="columnheader">Name</span>
        <span role="columnheader">Last commit</span>
        <span role="columnheader">Updated</span>
      </div>
      <div className="code-table__body" role="rowgroup">
        {dirPath && (
          <a
            className="code-table__row code-table__row--parent"
            href={repoHref(owner, repoName, refName, 'tree', dirPath.includes('/') ? dirPath.slice(0, dirPath.lastIndexOf('/')) : '')}
            data-internal
            role="row"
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
        {rows.map(({ node, commit, fileCount }) => (
          <a
            key={node.path}
            className="code-table__row"
            href={repoHref(owner, repoName, refName, node.type === 'dir' ? 'tree' : 'blob', node.path)}
            data-internal
            role="row"
          >
            <span className="code-table__name" role="cell">
              <FileIcon name={node.name} type={node.type} />
              <span className="code-table__label truncate">{node.name}</span>
              {node.type === 'dir' && fileCount !== undefined && (
                <span className="code-table__count">
                  {fileCount} file{fileCount === 1 ? '' : 's'}
                </span>
              )}
            </span>
            <span className="code-table__message truncate" role="cell">
              {commit ? commit.message : <span className="text-tertiary">No commits yet</span>}
            </span>
            <span className="code-table__age" role="cell">
              {commit ? <RelativeTime value={commit.date} /> : '—'}
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}
