import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CircleDot, Plus } from 'lucide-react';
import type { IssueDetail } from '@forgelite/shared';
import { Button, Markdown, Modal, SegmentedControl } from '../../components/ui';
import { cn } from '../../lib/utils';
import { ApiError, errorMessage } from '../api';
import { createIssue } from './issues-api';

/**
 * Real create-issue flow for the live list.
 *
 * The modal never inserts anything locally: it POSTs the shared
 * `CreateIssueRequest` through the typed client and hands the created
 * `IssueDetail` to the list, which closes the modal, reloads from the BFF and
 * optionally routes to the detail page. Validation is client-side only for the
 * required title; every other rule (length limits, permissions, rate limits,
 * markup policy) is the BFF's/Forgejo's call and is surfaced verbatim.
 */
export interface LiveNewIssueModalProps {
  open: boolean;
  owner: string;
  repo: string;
  onClose: () => void;
  /** Called with the created issue contract; the list owns refresh/routing. */
  onCreated: (issue: IssueDetail) => void;
}

type ComposerTab = 'write' | 'preview';

export function LiveNewIssueModal({
  open,
  owner,
  repo,
  onClose,
  onCreated,
}: LiveNewIssueModalProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tab, setTab] = useState<ComposerTab>('write');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<unknown>(null);
  const [titleServerError, setTitleServerError] = useState<string | null>(null);
  const [bodyServerError, setBodyServerError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBody('');
    setTab('write');
    setSubmitted(false);
    setSubmitting(false);
    setServerError(null);
    setTitleServerError(null);
    setBodyServerError(null);
  }, [open]);

  const trimmedTitle = title.trim();
  const titleError =
    (submitted && !trimmedTitle ? 'An issue title is required.' : null) ?? titleServerError;
  const bodyError = bodyServerError;

  async function submit() {
    setSubmitted(true);
    setServerError(null);
    setTitleServerError(null);
    setBodyServerError(null);
    if (!trimmedTitle || submitting) {
      titleRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const created = await createIssue(owner, repo, {
        title: trimmedTitle,
        body,
      });
      setSubmitting(false);
      onCreated(created);
    } catch (cause) {
      setSubmitting(false);
      setServerError(cause);
      if (cause instanceof ApiError) {
        const fields = cause.fieldErrors ?? {};
        if (fields.title) setTitleServerError(fields.title);
        if (fields.body) setBodyServerError(fields.body);
      }
    }
  }

  function handleClose() {
    if (submitting) return;
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      dismissable={!submitting}
      title={
        <span className="new-issue-title">
          <CircleDot />
          New issue
        </span>
      }
      description={
        <>
          Open an issue in <span className="mono">{owner}/{repo}</span>. It is created through the
          ForgeLite API and appears on this list after it has been stored.
        </>
      }
      size="lg"
      initialFocusRef={titleRef}
      footer={
        <>
          <span className="modal-footer__hint">
            Title required · Markdown supported in the description
          </span>
          <Button onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={submitting}>
            <Plus />
            Create issue
          </Button>
        </>
      }
    >
      <div className="new-issue li-new-issue">
        {serverError !== null && (
          <div className="li-form-error" role="alert">
            <AlertTriangle />
            <span className="grow">{errorMessage(serverError)}</span>
            {serverError instanceof ApiError && serverError.code && (
              <span className="li-form-error__code mono">{serverError.code}</span>
            )}
          </div>
        )}

        <label className="field">
          <span className="field-label">
            Title <span className="create-repo__required">*</span>
          </span>
          <input
            ref={titleRef}
            className={cn('input', titleError && 'input--error')}
            placeholder="e.g. Ack latency spikes when a peer rejoins after a partition"
            value={title}
            maxLength={200}
            aria-invalid={Boolean(titleError)}
            onChange={(event) => {
              setTitle(event.target.value);
              setTitleServerError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {titleError ? (
            <span className="create-repo__error">{titleError}</span>
          ) : (
            <span className="field-hint">Keep it specific enough to be searchable later.</span>
          )}
        </label>

        <div className="field">
          <div className="row gap-8">
            <span className="field-label grow">Description</span>
            <SegmentedControl
              size="sm"
              ariaLabel="Description view"
              value={tab}
              onChange={(value) => setTab(value)}
              options={[
                { value: 'write', label: 'Write' },
                { value: 'preview', label: 'Preview' },
              ]}
            />
          </div>
          {tab === 'write' ? (
            <textarea
              className={cn('textarea new-issue__body', bodyError && 'input--error')}
              placeholder={
                'Add context, reproduction steps and expected behaviour.\n\nMarkdown is supported — code fences, lists and links all render.'
              }
              value={body}
              rows={7}
              aria-invalid={Boolean(bodyError)}
              onChange={(event) => {
                setBody(event.target.value);
                setBodyServerError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          ) : (
            <div className="li-new-issue__preview">
              {body.trim() ? (
                <Markdown content={body} compact />
              ) : (
                <span className="text-quaternary">Nothing to preview yet.</span>
              )}
            </div>
          )}
          {bodyError ? (
            <span className="create-repo__error">{bodyError}</span>
          ) : (
            <span className="field-hint">
              Links, code fences and task lists are kept exactly as typed.
            </span>
          )}
        </div>

        <div className="new-issue__tip">
          <CircleDot />
          <span>
            The issue is written to Forgejo immediately. Labels and assignees can be managed on
            the issue page once it exists.
          </span>
        </div>
      </div>
    </Modal>
  );
}
