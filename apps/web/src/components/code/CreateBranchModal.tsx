import { useEffect, useRef, useState } from 'react';
import { GitBranch, GitFork } from 'lucide-react';
import type { Repo } from '../../types';
import { Button, Modal } from '../ui';
import { cn } from '../../lib/utils';

const BRANCH_NAME_PATTERN = /^[A-Za-z0-9._/-]+$/;

export function CreateBranchModal({
  open,
  onClose,
  repo,
  currentRef,
  existingRefs,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  repo: Repo;
  currentRef: string;
  existingRefs: string[];
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setError(null);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a branch name.');
      inputRef.current?.focus();
      return;
    }
    if (trimmed.length > 80) {
      setError('Branch names must be 80 characters or fewer.');
      return;
    }
    if (!BRANCH_NAME_PATTERN.test(trimmed)) {
      setError('Use letters, numbers, dashes, dots, underscores or slashes.');
      return;
    }
    if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('//')) {
      setError('A branch name cannot start or end with a slash, or contain “//”.');
      return;
    }
    if (trimmed.split('/').some((segment) => segment === '.' || segment === '..')) {
      setError('“.” and “..” are not valid branch segments.');
      return;
    }
    if (existingRefs.includes(trimmed)) {
      setError('A branch or tag with this name already exists.');
      return;
    }
    onCreate(trimmed);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="Create a branch"
      description={
        <>
          Branch from <span className="mono code-branch-from">{currentRef}</span> in{' '}
          <span className="mono">
            {repo.owner}/{repo.name}
          </span>
          .
        </>
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit}>
            <GitBranch />
            Create branch
          </Button>
        </>
      }
    >
      <div className="code-create-branch">
        <div className="field">
          <label className="field-label" htmlFor="create-branch-name">
            Branch name
          </label>
          <input
            id="create-branch-name"
            ref={inputRef}
            className={cn('input input--mono', error && 'input--invalid')}
            placeholder="feat/quiet-transport"
            value={name}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={Boolean(error)}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                onClose();
              }
            }}
          />
          {error ? (
            <p className="field-error">{error}</p>
          ) : (
            <p className="field-hint">
              Use a short prefix: <span className="mono">feat/</span>, <span className="mono">fix/</span>{' '}
              or <span className="mono">chore/</span>.
            </p>
          )}
        </div>
        <div className="code-create-branch__from">
          <GitFork aria-hidden="true" />
          <div>
            <div className="font-medium">Based on {currentRef}</div>
            <div className="text-xs text-tertiary">
              Session branches appear in the branch switcher immediately.
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
