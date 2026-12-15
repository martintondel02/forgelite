import { useState } from 'react';
import { BookOpen, Code, Pencil } from 'lucide-react';
import { Button, CopyButton, Markdown, SegmentedControl } from '../ui';
import { FileIcon } from './FileIcon';
import { resolveRelativeLinks } from './meta';

export function ReadmeCard({
  content,
  readmePath,
  owner,
  repoName,
  refName,
  onEdit,
}: {
  content: string;
  readmePath: string;
  owner: string;
  repoName: string;
  refName: string;
  onEdit: () => void;
}) {
  const [view, setView] = useState<'preview' | 'raw'>('preview');
  const resolved = resolveRelativeLinks(content, owner, repoName, refName);

  return (
    <section className="code-readme panel" aria-label="README">
      <header className="code-readme__head">
        <div className="row gap-8 grow">
          <FileIcon name={readmePath} type="file" />
          <span className="code-readme__path mono">{readmePath}</span>
          <span className="code-readme__lines">
            {content.split('\n').length} lines
          </span>
        </div>
        <div className="row gap-8">
          <SegmentedControl
            size="sm"
            ariaLabel="README view mode"
            value={view}
            onChange={(value) => setView(value)}
            options={[
              { value: 'preview', label: 'Preview', icon: BookOpen },
              { value: 'raw', label: 'Source', icon: Code },
            ]}
          />
          <CopyButton value={content} label="Copy README contents" />
          <Button size="sm" onClick={onEdit} aria-label="Edit README" title="Edit README">
            <Pencil />
            Edit
          </Button>
        </div>
      </header>
      <div className="code-readme__body">
        {view === 'preview' ? (
          <Markdown content={resolved} />
        ) : (
          <pre className="code-readme__source code-surface">{content}</pre>
        )}
      </div>
    </section>
  );
}
