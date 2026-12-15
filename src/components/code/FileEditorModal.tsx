import { useEffect, useRef, useState } from 'react';
import { FilePlus, GitCommitHorizontal, Pencil } from 'lucide-react';
import type { Repo } from '../../types';
import { Button, Modal } from '../ui';
import { cn } from '../../lib/utils';
import { languageFromPath, languageMeta, suggestedCommitMessage } from './meta';

export interface FileCommitInput {
  path: string;
  content: string;
  message: string;
  created: boolean;
}

interface FileEditorModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  repo: Repo;
  refName: string;
  initialPath?: string;
  initialContent?: string;
  existingPaths: string[];
  onClose: () => void;
  onCommit: (input: FileCommitInput) => void;
}

const PATH_PLACEHOLDER = 'docs/notes/transport.md';

export function FileEditorModal({
  open,
  mode,
  repo,
  refName,
  initialPath = '',
  initialContent = '',
  existingPaths,
  onClose,
  onCommit,
}: FileEditorModalProps) {
  const [path, setPath] = useState(initialPath);
  const [content, setContent] = useState(initialContent);
  const [message, setMessage] = useState('');
  const [messageTouched, setMessageTouched] = useState(false);
  const [errors, setErrors] = useState<{ path?: string; content?: string }>({});
  const pathRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setPath(initialPath);
    setContent(initialContent);
    setMessageTouched(false);
    setMessage(suggestedCommitMessage(initialPath, mode === 'create'));
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, initialPath, initialContent]);

  useEffect(() => {
    if (!open || messageTouched) return;
    setMessage(suggestedCommitMessage(path, mode === 'create'));
  }, [path, mode, messageTouched, open]);

  function validate(): boolean {
    const nextErrors: typeof errors = {};
    const trimmedPath = path.trim();
    if (!trimmedPath) {
      nextErrors.path = 'Enter a file path.';
    } else if (trimmedPath.startsWith('/') || trimmedPath.endsWith('/')) {
      nextErrors.path = 'Use a relative path that ends with a file name.';
    } else if (trimmedPath.includes('\\')) {
      nextErrors.path = 'Use forward slashes, not backslashes.';
    } else if (/\s/.test(trimmedPath)) {
      nextErrors.path = 'Paths cannot contain spaces. Use a dash instead.';
    } else if (trimmedPath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
      nextErrors.path = 'The path contains an invalid segment.';
    } else if (!/^[A-Za-z0-9._@+()/-]+$/.test(trimmedPath)) {
      nextErrors.path = 'The path contains characters that are not allowed.';
    } else if (mode === 'create' && existingPaths.includes(trimmedPath)) {
      nextErrors.path = 'A file already exists at this path. Open it and use Edit instead.';
    }
    if (!content.trim()) {
      nextErrors.content = 'Add some content before committing.';
    }
    setErrors(nextErrors);
    if (nextErrors.path) {
      pathRef.current?.focus();
      return false;
    }
    if (nextErrors.content) {
      contentRef.current?.focus();
      return false;
    }
    return true;
  }

  function submit() {
    if (!validate()) return;
    onCommit({
      path: path.trim(),
      content,
      message: message.trim() || suggestedCommitMessage(path.trim(), mode === 'create'),
      created: mode === 'create',
    });
  }

  const language = languageMeta(languageFromPath(path || 'file.txt'));
  const lineCount = content ? content.split('\n').length : 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={
        <span className="row gap-8">
          {mode === 'create' ? <FilePlus aria-hidden="true" /> : <Pencil aria-hidden="true" />}
          {mode === 'create' ? 'Create a new file' : 'Edit file'}
        </span>
      }
      description={
        mode === 'create'
          ? `Commit a new file directly to ${refName}. New directories are created automatically.`
          : `Editing ${initialPath} on ${refName}. Saving creates a commit in the repository history.`
      }
      initialFocusRef={mode === 'edit' ? contentRef : pathRef}
      footer={
        <>
          <span className="modal-footer__hint">
            Commits in this prototype are kept for the session.
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit}>
            <GitCommitHorizontal />
            {mode === 'create' ? 'Create file' : 'Commit changes'}
          </Button>
        </>
      }
    >
      <div className="code-editor">
        <div className="field">
          <label className="field-label" htmlFor="code-editor-path">
            File path
          </label>
          {mode === 'edit' ? (
            <div className="code-editor__path-static mono">{path}</div>
          ) : (
            <input
              id="code-editor-path"
              ref={pathRef}
              className={cn('input input--mono', errors.path && 'input--invalid')}
              placeholder={PATH_PLACEHOLDER}
              value={path}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(errors.path)}
              aria-describedby={errors.path ? 'code-editor-path-error' : 'code-editor-path-hint'}
              onChange={(event) => setPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  contentRef.current?.focus();
                }
              }}
            />
          )}
          {errors.path ? (
            <p className="field-error" id="code-editor-path-error">
              {errors.path}
            </p>
          ) : (
            <p className="field-hint" id="code-editor-path-hint">
              For example <span className="mono">crates/nimbus-core/src/transport/framing.rs</span> ·{' '}
              {language.label} will be detected from the extension.
            </p>
          )}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="code-editor-message">
            Commit message
          </label>
          <input
            id="code-editor-message"
            className="input"
            value={message}
            placeholder="Describe the change"
            onChange={(event) => {
              setMessageTouched(true);
              setMessage(event.target.value);
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
          <p className="field-hint">
            {repo.owner}/{repo.name} · {refName}
          </p>
        </div>

        <div className="field">
          <div className="row gap-8">
            <label className="field-label grow" htmlFor="code-editor-content">
              File content
            </label>
            <span className="code-editor__count">
              {lineCount} line{lineCount === 1 ? '' : 's'} · {content.length.toLocaleString('en')} chars
            </span>
          </div>
          <textarea
            id="code-editor-content"
            ref={contentRef}
            className={cn('textarea code-editor__content mono', errors.content && 'input--invalid')}
            value={content}
            spellCheck={false}
            aria-invalid={Boolean(errors.content)}
            aria-describedby={errors.content ? 'code-editor-content-error' : undefined}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
          {errors.content && (
            <p className="field-error" id="code-editor-content-error">
              {errors.content}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
