import type {
  RepoCommitFileStatus,
  RepoCompareExistingPull,
  RepoCompareResponse,
  RepoCompareFile,
} from '@opengit/shared';
import { codeHref } from '../code/code-adapter.ts';
import {
  commitFileStatusMeta,
  type CommitFileStatusMeta,
} from '../commits/commits-format.ts';

/**
 * Pure helpers for the compare / open-pull-request view. DOM-free so the Node
 * test runner can pin defaults, validation and URL building without React.
 */

export const MAX_PULL_TITLE_LENGTH = 256;
export const MAX_PULL_BODY_LENGTH = 20_000;

const encode = encodeURIComponent;

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

/** App route for comparing two refs; both values are query parameters. */
export function compareHref(
  owner: string,
  repo: string,
  base?: string | null,
  head?: string | null,
): string {
  const search = new URLSearchParams();
  const baseValue = (base ?? '').trim();
  const headValue = (head ?? '').trim();
  if (baseValue) search.set('base', baseValue);
  if (headValue) search.set('head', headValue);
  const query = search.toString();
  return `/repos/${encode(owner)}/${encode(repo)}/compare${query ? `?${query}` : ''}`;
}

export function pullWebHref(owner: string, repo: string, number: number): string {
  return `/repos/${encode(owner)}/${encode(repo)}/pull/${number}`;
}

/** Tree link for a changed file at the compare head. */
export function headTreeHref(
  owner: string,
  repo: string,
  head: string,
  path: string,
): string {
  return codeHref(owner, repo, head, path, 'tree');
}

/* ------------------------------------------------------------------ */
/* Branch selection                                                    */
/* ------------------------------------------------------------------ */

export interface CompareOverviewSource {
  defaultBranch?: string | null;
  branches?: ReadonlyArray<{ name: string }> | null;
}

export interface CompareBranchOption {
  value: string;
  label: string;
  isDefault: boolean;
  /** True when the value came from a deep link rather than the overview list. */
  isRequested: boolean;
}

export interface CompareSelection {
  base: string;
  head: string;
  branches: CompareBranchOption[];
}

function actualBranchNames(source: CompareOverviewSource | null | undefined): string[] {
  const names: string[] = [];
  const defaultBranch = (source?.defaultBranch ?? '').trim();
  if (defaultBranch) names.push(defaultBranch);
  for (const branch of source?.branches ?? []) {
    const name = (branch?.name ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** How many real branches the overview reports (default included). */
export function compareBranchCount(
  source: CompareOverviewSource | null | undefined,
): number {
  return actualBranchNames(source).length;
}

/**
 * Resolve the comparison shown for the current URL.
 *
 * - base defaults to the repository default branch (else the first branch)
 * - head defaults to the first branch that differs from base
 * - when only one branch exists, head equals base (the BFF then explains that
 *   two different branches are required)
 * - explicitly requested refs win, even when they are missing from the
 *   overview list, so a deep link with an unknown branch still displays and
 *   can surface the BFF's 404 instead of silently changing the user's URL.
 */
export function resolveCompareSelection(
  source: CompareOverviewSource | null | undefined,
  requestedBase?: string | null,
  requestedHead?: string | null,
): CompareSelection {
  const defaultBranch = (source?.defaultBranch ?? '').trim();
  const names = actualBranchNames(source);
  const sorted = names.sort((left, right) => {
    if (left === defaultBranch && right !== defaultBranch) return -1;
    if (right === defaultBranch && left !== defaultBranch) return 1;
    return left.localeCompare(right);
  });
  const baseRequested = (requestedBase ?? '').trim();
  const headRequested = (requestedHead ?? '').trim();
  const base = baseRequested || defaultBranch || sorted[0] || '';
  let head = headRequested;
  if (!head) {
    head = sorted.find((name) => name !== base) ?? base;
  }

  const values = [...sorted];
  if (base && !values.includes(base)) values.push(base);
  if (head && !values.includes(head)) values.push(head);
  const branches = values.map<CompareBranchOption>((name) => ({
    value: name,
    label: defaultBranch && name === defaultBranch ? `${name} (default)` : name,
    isDefault: Boolean(defaultBranch && name === defaultBranch),
    isRequested: !sorted.includes(name),
  }));

  return { base, head, branches };
}

export function swapCompareRefs(refs: { base: string; head: string }): {
  base: string;
  head: string;
} {
  return { base: refs.head, head: refs.base };
}

/* ------------------------------------------------------------------ */
/* Pull request form                                                   */
/* ------------------------------------------------------------------ */

export function validatePullTitle(title: string | null | undefined): string | null {
  const value = (title ?? '').trim();
  if (!value) return 'Add a title for the pull request.';
  if (value.length > MAX_PULL_TITLE_LENGTH) {
    return `Keep the title to ${MAX_PULL_TITLE_LENGTH} characters or fewer.`;
  }
  return null;
}

export function validatePullBody(body: string | null | undefined): string | null {
  const value = (body ?? '').trim();
  if (value.length > MAX_PULL_BODY_LENGTH) {
    return `Keep the description to ${MAX_PULL_BODY_LENGTH.toLocaleString('en-US')} characters or fewer.`;
  }
  return null;
}

export interface PullFormErrors {
  title?: string;
  body?: string;
}

export function validatePullRequestInput(input: {
  title: string;
  body?: string;
}): PullFormErrors {
  const errors: PullFormErrors = {};
  const titleError = validatePullTitle(input.title);
  if (titleError) errors.title = titleError;
  const bodyError = validatePullBody(input.body);
  if (bodyError) errors.body = bodyError;
  return errors;
}

export function hasPullFormErrors(errors: PullFormErrors): boolean {
  return Boolean(errors.title || errors.body);
}

/**
 * Prefill for the pull request title: the first comparison commit's subject,
 * falling back to the head branch name. (The body stays empty; commit messages
 * are already visible in the comparison list.)
 */
export function defaultPullTitle(
  compare: Pick<RepoCompareResponse, 'commits' | 'head'> | null | undefined,
): string {
  const first = compare?.commits?.[0];
  const subject = (first?.message ?? '').replace(/\s+/g, ' ').trim();
  if (subject) return subject;
  return (compare?.head ?? '').trim();
}

/* ------------------------------------------------------------------ */
/* Compare result presentation                                         */
/* ------------------------------------------------------------------ */

export interface CompareSummary {
  commitsLabel: string;
  filesLabel: string;
  truncatedCommits: boolean;
  truncationNotice: string;
  filesTruncated: boolean;
  fileTruncationNotice: string;
}

export function summarizeCompare(
  compare: Pick<RepoCompareResponse, 'totalCommits' | 'commits' | 'files'> & {
    filesTruncated?: boolean;
  },
): CompareSummary {
  const totalSource = Number(compare.totalCommits);
  const total =
    Number.isFinite(totalSource) && totalSource >= 0 ? Math.floor(totalSource) : 0;
  const shown = compare.commits.length;
  const fileCount = compare.files.length;
  const truncatedCommits = total > shown;
  const filesTruncated = compare.filesTruncated === true;
  return {
    commitsLabel: `${total} ${total === 1 ? 'commit' : 'commits'}`,
    filesLabel: `${fileCount} ${fileCount === 1 ? 'file' : 'files'} changed`,
    truncatedCommits,
    truncationNotice: truncatedCommits
      ? `Showing the first ${shown} of ${total} commits.`
      : '',
    filesTruncated,
    fileTruncationNotice: filesTruncated
      ? `Only the first ${fileCount} affected files are shown.`
      : '',
  };
}

/** Human sentence for the existing pull request banner. */
export function existingPullLabel(pull: RepoCompareExistingPull): string {
  const state =
    pull.state === 'merged'
      ? 'Merged pull request'
      : pull.state === 'closed'
        ? 'Closed pull request'
        : 'Open pull request';
  const title = (pull.title ?? '').replace(/\s+/g, ' ').trim() || 'Untitled pull request';
  return `${state} #${pull.number}: ${title}`;
}

/** Prefer the app-relative link from the BFF; otherwise build the canonical one. */
export function existingPullHref(
  pull: RepoCompareExistingPull,
  owner: string,
  repo: string,
): string {
  const href = (pull.href ?? '').trim();
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  return pullWebHref(owner, repo, pull.number);
}

/**
 * Reason the comparison cannot be opened as a pull request, or null. The BFF
 * supplies `blockedReason`; the fallback keeps the UI honest if it is absent.
 */
export function comparePullBlocker(
  compare: Pick<
    RepoCompareResponse,
    'existingPull' | 'canOpenPullRequest' | 'blockedReason' | 'base' | 'head'
  >,
): string | null {
  if (compare.canOpenPullRequest) return null;
  const reason = (compare.blockedReason ?? '').trim();
  if (reason) return reason;
  if (compare.existingPull) {
    return `An open pull request already exists for ${compare.base} → ${compare.head}.`;
  }
  return 'This comparison can’t be opened as a pull request.';
}

/** Labels/tones for `RepoCompareFile` (same vocabulary as commit files). */
export function compareFileStatusMeta(
  status: RepoCompareFile['status'] | RepoCommitFileStatus | string | null | undefined,
): CommitFileStatusMeta {
  return commitFileStatusMeta(status);
}
