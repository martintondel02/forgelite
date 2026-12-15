import { useEffect, useRef, useState } from 'react';
import { Eye, PencilLine, Send } from 'lucide-react';
import { Avatar, Button, Markdown } from '../ui';
import { useApp } from '../../app-context';
import { cn } from '../../lib/utils';

interface CommentComposerProps {
  submitLabel: string;
  placeholder?: string;
  initialValue?: string;
  /** Called with the trimmed body when the primary action is used. */
  onSubmit: (body: string) => void;
  /** Optional secondary action (e.g. "Close with comment"). */
  secondaryLabel?: string;
  onSecondary?: (body: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
  compact?: boolean;
  minRows?: number;
  hint?: string;
  className?: string;
  /** When true the submit button is enabled even for an empty body. */
  allowEmpty?: boolean;
}

/**
 * Shared Markdown comment composer used by the conversation, inline review
 * threads and the close/merge flows. Write/Preview tabs, Ctrl/Cmd+Enter to
 * submit, Escape to cancel.
 */
export function CommentComposer({
  submitLabel,
  placeholder = 'Leave a comment',
  initialValue = '',
  onSubmit,
  secondaryLabel,
  onSecondary,
  onCancel,
  autoFocus,
  compact,
  minRows = 3,
  hint = 'Markdown is supported · Ctrl+Enter to submit',
  className,
  allowEmpty,
}: CommentComposerProps) {
  const { currentUser } = useApp();
  const [value, setValue] = useState(initialValue);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => textareaRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  const canSubmit = allowEmpty || value.trim().length > 0;

  function submit() {
    if (!canSubmit) return;
    onSubmit(value.trim());
    setValue('');
    setMode('write');
  }

  return (
    <div className={cn('pr-composer', compact && 'pr-composer--compact', className)}>
      <div className="pr-composer__head">
        <Avatar login={currentUser.login} size={compact ? 'sm' : 'md'} />
        <div className="pr-composer__tabs grow" role="tablist" aria-label="Comment mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'write'}
            className="pr-composer__tab"
            onClick={() => setMode('write')}
          >
            <PencilLine /> Write
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            className="pr-composer__tab"
            onClick={() => setMode('preview')}
          >
            <Eye /> Preview
          </button>
        </div>
        {onCancel && (
          <button type="button" className="pr-composer__cancel" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>

      {mode === 'write' ? (
        <textarea
          ref={textareaRef}
          className="textarea pr-composer__input"
          rows={compact ? 3 : minRows}
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && onCancel) {
              event.stopPropagation();
              onCancel();
              return;
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              submit();
            }
          }}
        />
      ) : (
        <div className="pr-composer__preview">
          {value.trim() ? (
            <Markdown content={value} compact />
          ) : (
            <span className="pr-composer__empty">Nothing to preview yet.</span>
          )}
        </div>
      )}

      <div className="pr-composer__foot">
        <span className="pr-composer__hint">{hint}</span>
        <div className="pr-composer__actions">
          {secondaryLabel && onSecondary && (
            <Button
              size="sm"
              onClick={() => {
                if (!canSubmit) return;
                onSecondary(value.trim());
                setValue('');
              }}
              disabled={!canSubmit}
            >
              {secondaryLabel}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            onClick={submit}
            disabled={!canSubmit}
          >
            <Send />
            {submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
