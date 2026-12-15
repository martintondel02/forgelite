import { useEffect, useState } from 'react';
import {
  CircleCheck,
  CircleX,
  GitMerge,
  MessageSquare,
  TriangleAlert,
} from 'lucide-react';
import { Button, Modal } from '../ui';
import { cn } from '../../lib/utils';
import { usePR, type ReviewVerdict } from './context';
import { MERGE_STRATEGIES, mergeStrategyDescription, prBlockers } from './meta';

/* ------------------------------------------------------------------ */
/* Submit review                                                       */
/* ------------------------------------------------------------------ */

const REVIEW_OPTIONS: Array<{
  value: ReviewVerdict;
  label: string;
  description: string;
  icon: typeof CircleCheck;
  tone: string;
}> = [
  {
    value: 'approve',
    label: 'Approve',
    description: 'Submit feedback and approve merging these changes.',
    icon: CircleCheck,
    tone: 'pr-review-option--approve',
  },
  {
    value: 'request_changes',
    label: 'Request changes',
    description: 'Submit feedback that must be addressed before merging.',
    icon: CircleX,
    tone: 'pr-review-option--changes',
  },
  {
    value: 'comment',
    label: 'Comment',
    description: 'Submit general feedback without explicitly approving.',
    icon: MessageSquare,
    tone: 'pr-review-option--comment',
  },
];

export function SubmitReviewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { pr, draftThreadIds, submitReview, currentUser } = usePR();
  const [verdict, setVerdict] = useState<ReviewVerdict>('approve');
  const [body, setBody] = useState('');

  useEffect(() => {
    if (!open) return;
    setVerdict('approve');
    setBody('');
  }, [open]);

  const requiresBody = verdict === 'request_changes';
  const canSubmit = !requiresBody || body.trim().length > 0;

  function handleSubmit() {
    if (!canSubmit) return;
    submitReview(verdict, body.trim());
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Submit review · #${pr.number}`}
      description={`Your review will be added to the conversation and to ${currentUser.login}'s review state.`}
      footer={
        <>
          <span className="modal-footer__hint">
            {draftThreadIds.length > 0
              ? `${draftThreadIds.length} inline ${draftThreadIds.length === 1 ? 'comment' : 'comments'} will be submitted with this review.`
              : 'Markdown is supported in the review summary.'}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={
              verdict === 'approve'
                ? 'success'
                : verdict === 'request_changes'
                  ? 'danger'
                  : 'primary'
            }
            onClick={handleSubmit}
            disabled={!canSubmit}
            title={canSubmit ? undefined : 'A summary is required when requesting changes'}
          >
            {verdict === 'approve'
              ? 'Approve pull request'
              : verdict === 'request_changes'
                ? 'Request changes'
                : 'Submit comment'}
          </Button>
        </>
      }
    >
      <div className="pr-review-options" role="radiogroup" aria-label="Review decision">
        {REVIEW_OPTIONS.map((option) => {
          const Icon = option.icon;
          const selected = verdict === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              className={cn('pr-review-option', option.tone, selected && 'pr-review-option--selected')}
              onClick={() => setVerdict(option.value)}
            >
              <span className="pr-review-option__icon">
                <Icon />
              </span>
              <span className="pr-review-option__text">
                <span className="pr-review-option__label">{option.label}</span>
                <span className="pr-review-option__description">{option.description}</span>
              </span>
              <span className="pr-review-option__radio" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {draftThreadIds.length > 0 && (
        <div className="pr-review-draft-note">
          <MessageSquare />
          <span>
            {draftThreadIds.length} inline{' '}
            {draftThreadIds.length === 1 ? 'comment is' : 'comments are'} attached to this review
            from the Files changed tab.
          </span>
        </div>
      )}

      <div className="field pr-review-summary">
        <label className="field-label" htmlFor="review-summary">
          Review summary
          {requiresBody && <span className="pr-required"> · required</span>}
        </label>
        <textarea
          id="review-summary"
          className="textarea"
          rows={5}
          placeholder={
            verdict === 'approve'
              ? 'Optional: leave a note for the author'
              : verdict === 'request_changes'
                ? 'Explain what needs to change before this can merge'
                : 'Leave a comment for the author'
          }
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              handleSubmit();
            }
          }}
        />
        <span className="field-hint">
          Appears in the conversation timeline. Use <span className="mono">@login</span> to
          mention a teammate.
        </span>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Merge                                                               */
/* ------------------------------------------------------------------ */

export function MergeModal({
  open,
  onClose,
  initialStrategy,
}: {
  open: boolean;
  onClose: () => void;
  initialStrategy: 'merge' | 'squash' | 'rebase';
}) {
  const { pr, merge } = usePR();
  const [strategy, setStrategy] = useState<'merge' | 'squash' | 'rebase'>(initialStrategy);
  const [deleteBranch, setDeleteBranch] = useState(true);

  useEffect(() => {
    if (!open) return;
    setStrategy(initialStrategy);
    setDeleteBranch(true);
  }, [open, initialStrategy]);

  const blockers = prBlockers(pr);
  const blocked = blockers.length > 0;
  const selected = MERGE_STRATEGIES.find((entry) => entry.value === strategy);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Merge pull request · #${pr.number}`}
      description={
        <>
          Merge <span className="mono">{pr.headRef}</span> into{' '}
          <span className="mono">{pr.baseRef}</span>.
        </>
      }
      footer={
        <>
          <span className="modal-footer__hint">
            {deleteBranch
              ? `Branch ${pr.headRef} will be deleted after merging.`
              : `Branch ${pr.headRef} will be kept.`}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="success"
            disabled={blocked}
            onClick={() => {
              if (blocked) return;
              merge(strategy, deleteBranch);
              onClose();
            }}
          >
            <GitMerge />
            {selected?.value === 'squash'
              ? 'Squash and merge'
              : selected?.value === 'rebase'
                ? 'Rebase and merge'
                : 'Create a merge commit'}
          </Button>
        </>
      }
    >
      {blocked && (
        <div className="pr-merge-warning">
          <TriangleAlert />
          <div>
            <strong>Merging is blocked</strong>
            <p>{blockers.map((blocker) => blocker.text).join(' ')}</p>
          </div>
        </div>
      )}

      <div className="pr-merge-strategies" role="radiogroup" aria-label="Merge strategy">
        {MERGE_STRATEGIES.map((option) => {
          const active = option.value === strategy;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              className={cn('pr-merge-strategy', active && 'pr-merge-strategy--selected')}
              onClick={() => setStrategy(option.value)}
            >
              <span className="pr-merge-strategy__radio" aria-hidden="true" />
              <span className="pr-merge-strategy__text">
                <span className="pr-merge-strategy__label">{option.label}</span>
                <span className="pr-merge-strategy__description">
                  {mergeStrategyDescription(option.value)}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <label className="checkbox pr-merge-delete">
        <input
          type="checkbox"
          checked={deleteBranch}
          onChange={(event) => setDeleteBranch(event.target.checked)}
        />
        <span>
          Delete <span className="mono">{pr.headRef}</span> after merging
        </span>
      </label>

      <div className="pr-merge-summary">
        <div>
          <span className="text-tertiary">Commits</span>
          <span>{pr.commits.length}</span>
        </div>
        <div>
          <span className="text-tertiary">Files</span>
          <span>{pr.changedFiles}</span>
        </div>
        <div>
          <span className="text-tertiary">Head</span>
          <span className="hash">{pr.headSha.slice(0, 7)}</span>
        </div>
        <div>
          <span className="text-tertiary">Target</span>
          <span className="mono">{pr.baseRef}</span>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Close                                                               */
/* ------------------------------------------------------------------ */

export function ClosePrModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { pr, closePr } = usePR();
  const [comment, setComment] = useState('');

  useEffect(() => {
    if (open) setComment('');
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={`Close pull request · #${pr.number}`}
      description="The branch will be kept and the pull request can be reopened later."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              closePr(comment.trim() || undefined);
              onClose();
            }}
          >
            Close pull request
          </Button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="close-comment">
          Add a comment (optional)
        </label>
        <textarea
          id="close-comment"
          className="textarea"
          rows={4}
          placeholder="Why is this pull request being closed?"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              closePr(comment.trim() || undefined);
              onClose();
            }
          }}
        />
        <span className="field-hint">
          The comment is posted to the conversation before the pull request is closed.
        </span>
      </div>
    </Modal>
  );
}
