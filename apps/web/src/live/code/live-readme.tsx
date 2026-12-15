import { useState } from 'react';
import { AlertTriangle, FileWarning, RefreshCw } from 'lucide-react';
import { Button, CopyButton, Markdown, SegmentedControl, Skeleton } from '../../components/ui';
import { FileIcon } from '../../components/code/FileIcon';
import { resolveRelativeLinks } from '../../components/code/meta';
import { errorMessage } from '../api';
import { isMarkdownPath, lineCount } from './code-adapter.ts';

/**
 * README card for the live repository root. Preview links are resolved to the
 * canonical in-app code routes; the card is read-only and has no edit action.
 */
export interface LiveReadmeProps {
  path: string;
  owner: string;
  repo: string;
  refName: string;
  content: string | null;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
}

export function LiveReadme({ path, owner, repo, refName, content, loading, error, onRetry }: LiveReadmeProps) {
  const [view, setView] = useState<'preview' | 'source'>('preview');

  if (loading) {
    return (
      <section className="code-readme panel lc-readme" aria-label="README loading" aria-busy="true">
        <header className="code-readme__head">
          <div className="row gap-8 grow">
            <FileIcon name={path} type="file" />
            <span className="code-readme__path mono">{path}</span>
          </div>
          <Skeleton width={86} height={12} />
        </header>
        <div className="code-readme__body lc-readme__skeleton">
          {[82, 64, 74, 48].map((width, index) => (
            <Skeleton key={index} width={`${width}%`} height={12} />
          ))}
          <Skeleton width="38%" height={10} />
        </div>
      </section>
    );
  }

  if (error !== undefined && error !== null) {
    return (
      <section className="code-readme code-readme--missing panel lc-readme" aria-label="README error">
        <AlertTriangle aria-hidden="true" />
        <div className="grow">
          <span className="code-readme__path mono">{path}</span>
          <p className="code-readme__missing-copy">
            Couldn’t load the README. {errorMessage(error)}
          </p>
        </div>
        {onRetry && (
          <Button size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden="true" />
            Retry
          </Button>
        )}
      </section>
    );
  }

  if (content === null) {
    return (
      <section className="code-readme code-readme--missing panel lc-readme" aria-label="README unavailable">
        <FileWarning aria-hidden="true" />
        <div className="grow">
          <span className="code-readme__path mono">{path}</span>
          <p className="code-readme__missing-copy">
            This README can’t be rendered inline (binary or above the inline size limit). Open the
            file to download it.
          </p>
        </div>
      </section>
    );
  }

  const markdown = isMarkdownPath(path);
  const previewBody = markdown ? resolveRelativeLinks(content, owner, repo, refName) : content;

  return (
    <section className="code-readme panel lc-readme" aria-label="README">
      <header className="code-readme__head">
        <div className="row gap-8 grow">
          <FileIcon name={path} type="file" />
          <span className="code-readme__path mono">{path}</span>
          <span className="code-readme__lines">
            {lineCount(content)} line{lineCount(content) === 1 ? '' : 's'}
          </span>
        </div>
        <div className="row gap-8">
          <SegmentedControl
            size="sm"
            ariaLabel="README view mode"
            value={view}
            onChange={(value) => setView(value)}
            options={[
              { value: 'preview', label: 'Preview' },
              { value: 'source', label: 'Source' },
            ]}
          />
          <CopyButton value={content} label="Copy README contents" />
        </div>
      </header>
      <div className="code-readme__body">
        {view === 'preview' ? (
          markdown ? (
            <Markdown content={previewBody} />
          ) : (
            <pre className="code-readme__source code-surface">{content}</pre>
          )
        ) : (
          <pre className="code-readme__source code-surface">{content}</pre>
        )}
      </div>
    </section>
  );
}
