import {
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleSlash,
  CircleX,
  Clock3,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  MessageSquare,
  ShieldAlert,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  CheckRun,
  PRState,
  PullRequest,
  ReviewDecision,
  Reviewer,
} from '../../types';
import { plural } from '../../lib/utils';

/* ------------------------------------------------------------------ */
/* State + decision metadata                                           */
/* ------------------------------------------------------------------ */

export interface PRStateMeta {
  icon: LucideIcon;
  label: string;
  /** Text colour class from global.css. */
  tone: string;
  /** Badge class suffix. */
  badge: 'success' | 'danger' | 'purple' | 'muted';
  /** Sentence fragment, e.g. "opened this pull request". */
  verb: string;
}

export function prStateMeta(state: PRState, draft?: boolean): PRStateMeta {
  if (draft && state === 'open') {
    return {
      icon: GitPullRequestDraft,
      label: 'Draft',
      tone: 'text-tertiary',
      badge: 'muted',
      verb: 'opened this draft pull request',
    };
  }
  if (state === 'merged') {
    return {
      icon: GitMerge,
      label: 'Merged',
      tone: 'pr-tone-merged',
      badge: 'purple',
      verb: 'merged this pull request',
    };
  }
  if (state === 'closed') {
    return {
      icon: GitPullRequestClosed,
      label: 'Closed',
      tone: 'text-danger',
      badge: 'danger',
      verb: 'closed this pull request',
    };
  }
  return {
    icon: GitPullRequest,
    label: 'Open',
    tone: 'text-success',
    badge: 'success',
    verb: 'opened this pull request',
  };
}

export function reviewDecisionMeta(decision: ReviewDecision | undefined): {
  icon: LucideIcon;
  label: string;
  tone: string;
} {
  switch (decision) {
    case 'approved':
      return { icon: CircleCheck, label: 'Approved', tone: 'text-success' };
    case 'changes_requested':
      return { icon: CircleX, label: 'Changes requested', tone: 'text-danger' };
    case 'review_required':
      return { icon: Clock3, label: 'Review required', tone: 'text-warning' };
    default:
      return { icon: CircleDot, label: 'No review yet', tone: 'text-tertiary' };
  }
}

export function reviewerStateMeta(state: Reviewer['state']): {
  icon: LucideIcon;
  label: string;
  tone: string;
} {
  switch (state) {
    case 'approved':
      return { icon: CircleCheck, label: 'Approved', tone: 'text-success' };
    case 'changes_requested':
      return { icon: CircleX, label: 'Requested changes', tone: 'text-danger' };
    case 'commented':
      return { icon: MessageSquare, label: 'Commented', tone: 'text-secondary' };
    default:
      return { icon: Clock3, label: 'Awaiting review', tone: 'text-warning' };
  }
}

/* ------------------------------------------------------------------ */
/* Checks summary                                                      */
/* ------------------------------------------------------------------ */

export interface ChecksSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
  tone: 'success' | 'failure' | 'pending' | 'none';
  label: string;
}

const FAILING_CONCLUSIONS = new Set(['failure', 'cancelled', 'action_required']);

export function checksSummary(checks: CheckRun[]): ChecksSummary {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  let skipped = 0;
  for (const check of checks) {
    if (check.status !== 'completed') {
      pending += 1;
      continue;
    }
    if (check.conclusion && FAILING_CONCLUSIONS.has(check.conclusion)) failed += 1;
    else if (check.conclusion === 'success') passed += 1;
    else skipped += 1;
  }
  const total = checks.length;
  /** Required checks exclude skipped ones, which never report a result. */
  const required = passed + failed + pending;
  let tone: ChecksSummary['tone'] = 'none';
  if (failed > 0) tone = 'failure';
  else if (pending > 0) tone = 'pending';
  else if (total > 0) tone = 'success';

  let label = 'No checks';
  if (failed > 0) {
    label =
      pending > 0
        ? `${failed} failing · ${pending} in progress`
        : `${failed} of ${required} ${plural(required, 'required check')} failing`;
  } else if (pending > 0) {
    label = `${pending} of ${required} ${plural(required, 'check')} in progress`;
  } else if (total > 0) {
    label =
      skipped > 0
        ? `${passed} passed · ${skipped} skipped`
        : `All ${passed} ${plural(passed, 'check')} passed`;
  }
  return { total, passed, failed, pending, skipped, tone, label };
}

export function checksSummaryIcon(tone: ChecksSummary['tone']): LucideIcon {
  switch (tone) {
    case 'failure':
      return CircleX;
    case 'pending':
      return LoaderCircle;
    case 'success':
      return CircleCheck;
    default:
      return CircleMinus;
  }
}

/* ------------------------------------------------------------------ */
/* Merge blockers                                                      */
/* ------------------------------------------------------------------ */

export interface MergeBlocker {
  id: string;
  text: string;
  tab?: 'conversation' | 'commits' | 'checks' | 'files';
  action?: string;
}

export function prBlockers(pr: PullRequest): MergeBlocker[] {
  if (pr.state !== 'open') return [];
  /*
   * Live detail payloads carry the server's mergeability verdict. When present
   * it replaces the prototype's local derivation so the merge box cannot claim
   * a PR is ready when Forgejo says otherwise (and vice versa).
   */
  if (pr.mergeBlockers !== undefined) {
    if (pr.mergeBlockers.length > 0) {
      return pr.mergeBlockers.map((text, index) => ({
        id: `server-blocker-${index}`,
        text,
      }));
    }
    return pr.mergeable
      ? []
      : [{ id: 'server-blocked', text: 'This pull request cannot be merged right now.' }];
  }
  const blockers: MergeBlocker[] = [];

  if (pr.draft) {
    blockers.push({
      id: 'draft',
      text: 'This pull request is still a draft.',
      tab: 'conversation',
      action: 'Mark it ready for review',
    });
  }

  const summary = checksSummary(pr.checks);
  if (summary.failed > 0) {
    blockers.push({
      id: 'checks-failing',
      text: `${summary.failed} required ${plural(summary.failed, 'check')} failing. Re-run ${plural(summary.failed, 'it', 'them')} from the Checks tab.`,
      tab: 'checks',
      action: 'View checks',
    });
  } else if (summary.pending > 0) {
    blockers.push({
      id: 'checks-pending',
      text: `${summary.pending} ${plural(summary.pending, 'check')} still running.`,
      tab: 'checks',
      action: 'View checks',
    });
  }

  if (pr.reviewDecision === 'changes_requested') {
    const names = pr.reviewers
      .filter((reviewer) => reviewer.state === 'changes_requested')
      .map((reviewer) => `@${reviewer.login}`);
    blockers.push({
      id: 'changes-requested',
      text: names.length
        ? `Changes requested by ${names.join(', ')}. Resolve the threads or ask for a re-review.`
        : 'Changes were requested on this pull request.',
      tab: 'files',
      action: 'Review threads',
    });
  } else if (pr.reviewDecision === 'review_required') {
    const waiting = pr.reviewers
      .filter((reviewer) => reviewer.state === 'pending')
      .map((reviewer) => `@${reviewer.login}`);
    blockers.push({
      id: 'review-required',
      text: waiting.length
        ? `Review required from ${waiting.join(', ')}.`
        : 'This pull request needs an approving review.',
      tab: 'conversation',
      action: 'Request a review',
    });
  } else if (pr.reviewDecision !== 'approved') {
    blockers.push({
      id: 'review-missing',
      text: pr.reviewers.length
        ? 'This pull request needs an approving review before it can merge.'
        : 'This pull request has no approving review yet. Request a review or submit one yourself.',
      tab: 'conversation',
      action: 'Request a review',
    });
  }

  if (pr.mergeableState === 'dirty') {
    blockers.push({
      id: 'conflicts',
      text: `This branch has conflicts with ${pr.baseRef}. Resolve them before merging.`,
      tab: 'files',
    });
  }
  if (pr.mergeableState === 'behind') {
    blockers.push({
      id: 'behind',
      text: `This branch is behind ${pr.baseRef}; update it before merging.`,
    });
  }
  if (blockers.length === 0 && !pr.mergeable) {
    blockers.push({
      id: 'not-mergeable',
      text: 'This pull request cannot be merged automatically.',
    });
  }
  return blockers;
}

/* ------------------------------------------------------------------ */
/* Misc formatting                                                     */
/* ------------------------------------------------------------------ */

export function reviewDecisionFromReviewers(reviewers: Reviewer[]): ReviewDecision {
  if (reviewers.some((reviewer) => reviewer.state === 'changes_requested')) return 'changes_requested';
  if (reviewers.some((reviewer) => reviewer.state === 'approved')) {
    return reviewers.some((reviewer) => reviewer.state === 'pending')
      ? 'review_required'
      : 'approved';
  }
  if (reviewers.some((reviewer) => reviewer.state === 'pending')) return 'review_required';
  return null;
}

export function mergeStrategyLabel(
  strategy: PullRequest['mergeStrategy'] | undefined,
): string {
  switch (strategy) {
    case 'squash':
      return 'Squashed and merged';
    case 'rebase':
      return 'Rebased and merged';
    case 'merge':
      return 'Merged with a merge commit';
    default:
      return 'Merged';
  }
}

export function mergeStrategyDescription(strategy: 'merge' | 'squash' | 'rebase'): string {
  switch (strategy) {
    case 'squash':
      return 'Combine all commits into one commit on the base branch.';
    case 'rebase':
      return 'Add each commit to the base branch without a merge commit.';
    default:
      return 'Add all commits to the base branch with a merge commit.';
  }
}

export const MERGE_STRATEGIES: Array<{ value: 'merge' | 'squash' | 'rebase'; label: string }> = [
  { value: 'merge', label: 'Create a merge commit' },
  { value: 'squash', label: 'Squash and merge' },
  { value: 'rebase', label: 'Rebase and merge' },
];

export const REVIEW_STATE_LABEL: Record<Reviewer['state'], string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  commented: 'Commented',
  pending: 'Pending',
};

export { ShieldAlert, CircleSlash };
