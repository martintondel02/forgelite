import type {
  RepoCommitDetailResponse,
  RepoCommitFileStatus,
  RepoCommitListResponse,
  RepoCommitStats,
  RepoCommitSummary,
} from '@opengit/shared';
import type { User } from '../../types';
import { initialsFor, hueFor } from '../names.ts';

/**
 * Pure, DOM-free presentation helpers for the live commit history. They are
 * imported by the React view, the diff viewer and the Node test runner.
 */

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

const encode = encodeURIComponent;

export function repoHref(owner: string, repo: string): string {
  return `/repos/${encode(owner)}/${encode(repo)}`;
}

export function commitsHref(owner: string, repo: string): string {
  return `${repoHref(owner, repo)}/commits`;
}

export function commitHref(owner: string, repo: string, sha: string): string {
  return `${repoHref(owner, repo)}/commit/${encode(sha)}`;
}

export function compareHrefForRepo(owner: string, repo: string): string {
  return `${repoHref(owner, repo)}/compare`;
}

/* ------------------------------------------------------------------ */
/* Basic formatters                                                    */
/* ------------------------------------------------------------------ */

/**
 * Display form of a full object id. The BFF already supplies `shortSha` on
 * list/detail rows; this helper is used for parents (which only carry the full
 * id) and as a defensive fallback.
 */
export function shortSha(sha: string | null | undefined, length = 7): string {
  const value = (sha ?? '').trim();
  if (!value) return '';
  const size = Number.isFinite(length) && length > 0 ? Math.floor(length) : 7;
  return value.slice(0, size);
}

/** Single-line subject with collapsed whitespace and a safe fallback. */
export function messageCleanup(message: string | null | undefined): string {
  const value = (message ?? '').replace(/\s+/g, ' ').trim();
  return value || 'No commit message';
}

/** Compact body preview used in history rows. Empty string when no body. */
export function bodyPreview(body: string | null | undefined, maxLength = 150): string {
  const value = (body ?? '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 150;
  if (value.length <= limit) return value;
  return `${value.slice(0, limit).trimEnd()}…`;
}

/** Full body for the detail view: normalised newlines, no outer whitespace. */
export function commitBodyText(body: string | null | undefined): string {
  return (body ?? '').replace(/\r\n?/g, '\n').trim();
}

/** Absolute, timezone-stable date label (used as secondary metadata). */
export function formatCommitDate(value: string | null | undefined): string {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/* ------------------------------------------------------------------ */
/* Stats + file statuses                                               */
/* ------------------------------------------------------------------ */

export interface FormattedCommitStats {
  additions: string;
  deletions: string;
  total: string;
  summary: string;
}

function safeCount(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.floor(number);
}

/** `+12 −3` style stats, or null when the upstream did not provide them. */
export function formatCommitStats(
  stats: RepoCommitStats | null | undefined,
): FormattedCommitStats | null {
  if (!stats) return null;
  const additions = safeCount(stats.additions);
  const deletions = safeCount(stats.deletions);
  const total = safeCount(stats.total ?? additions + deletions);
  return {
    additions: `+${additions}`,
    deletions: `−${deletions}`,
    total: String(total),
    summary: `+${additions} −${deletions}`,
  };
}

export type CommitStatusTone = 'success' | 'danger' | 'info' | 'warning' | 'accent' | 'muted';

export interface CommitFileStatusMeta {
  label: string;
  letter: string;
  tone: CommitStatusTone;
}

/** Labels/tones for `RepoCommitFileStatus` and the parsed diff's statuses. */
export function commitFileStatusMeta(
  status: RepoCommitFileStatus | string | null | undefined,
): CommitFileStatusMeta {
  switch (status) {
    case 'added':
      return { label: 'Added', letter: 'A', tone: 'success' };
    case 'modified':
      return { label: 'Modified', letter: 'M', tone: 'warning' };
    case 'deleted':
      return { label: 'Deleted', letter: 'D', tone: 'danger' };
    case 'renamed':
      return { label: 'Renamed', letter: 'R', tone: 'info' };
    case 'copied':
      return { label: 'Copied', letter: 'C', tone: 'info' };
    case 'changed':
      return { label: 'Changed', letter: 'C', tone: 'accent' };
    default:
      return { label: 'Unknown', letter: '?', tone: 'muted' };
  }
}

/* ------------------------------------------------------------------ */
/* Ref selector and pagination                                         */
/* ------------------------------------------------------------------ */

export interface CommitRefSource {
  defaultBranch?: string | null;
  branches?: ReadonlyArray<{ name: string; isProtected?: boolean }> | null;
  tags?: ReadonlyArray<{ name: string }> | null;
}

export interface CommitRefOption {
  value: string;
  label: string;
  group: 'branch' | 'tag';
  isDefault: boolean;
  isProtected: boolean;
}

/** Default branch first, then other branches alphabetically, then tags. */
export function defaultCommitRef(source: CommitRefSource | null | undefined): string {
  const fallback = (source?.defaultBranch ?? '').trim();
  if (fallback) return fallback;
  const branches = source?.branches ?? [];
  for (const branch of branches) {
    const name = (branch?.name ?? '').trim();
    if (name) return name;
  }
  return '';
}

export function commitRefOptions(
  source: CommitRefSource | null | undefined,
  selectedRef?: string | null,
): CommitRefOption[] {
  const defaultBranch = (source?.defaultBranch ?? '').trim();
  const selected = (selectedRef ?? '').trim();
  const branches = new Map<string, { name: string; isProtected: boolean }>();

  for (const branch of source?.branches ?? []) {
    const name = (branch?.name ?? '').trim();
    if (!name || branches.has(name)) continue;
    branches.set(name, { name, isProtected: branch.isProtected === true });
  }
  if (defaultBranch && !branches.has(defaultBranch)) {
    branches.set(defaultBranch, { name: defaultBranch, isProtected: false });
  }
  if (selected && !branches.has(selected)) {
    branches.set(selected, { name: selected, isProtected: false });
  }

  const branchNames = Array.from(branches.keys()).sort((left, right) => {
    if (left === defaultBranch && right !== defaultBranch) return -1;
    if (right === defaultBranch && left !== defaultBranch) return 1;
    return left.localeCompare(right);
  });

  const options: CommitRefOption[] = branchNames.map((name) => {
    const info = branches.get(name);
    return {
      value: name,
      label: name === defaultBranch ? `${name} (default)` : name,
      group: 'branch',
      isDefault: name === defaultBranch,
      isProtected: info?.isProtected === true,
    };
  });

  const tags = new Map<string, string>();
  for (const tag of source?.tags ?? []) {
    const name = (tag?.name ?? '').trim();
    if (!name || branches.has(name) || tags.has(name)) continue;
    tags.set(name, name);
  }
  const tagNames = Array.from(tags.keys()).sort((left, right) => left.localeCompare(right));
  for (const name of tagNames) {
    options.push({
      value: name,
      label: name,
      group: 'tag',
      isDefault: false,
      isProtected: false,
    });
  }

  return options;
}

/** Next page to request when more commits are available, or null at the end. */
export function nextCommitPage(
  response: Pick<RepoCommitListResponse, 'page' | 'hasMore'> | null | undefined,
): number | null {
  if (!response?.hasMore) return null;
  const page =
    Number.isFinite(response.page) && response.page >= 1 ? Math.floor(response.page) : 1;
  return page + 1;
}

/** Append a page while dropping any commit already visible (dedupe by sha). */
export function mergeCommitPages(
  current: readonly RepoCommitSummary[],
  incoming: readonly RepoCommitSummary[],
): RepoCommitSummary[] {
  const seen = new Set<string>();
  const merged: RepoCommitSummary[] = [];
  for (const item of [...current, ...incoming]) {
    if (!item || seen.has(item.sha)) continue;
    seen.add(item.sha);
    merged.push(item);
  }
  return merged;
}

export function commitListSummary(loaded: number, total: number | null | undefined): string {
  const shown = Math.max(0, Math.floor(Number.isFinite(loaded) ? loaded : 0));
  const noun = shown === 1 ? 'commit' : 'commits';
  if (
    typeof total === 'number' &&
    Number.isFinite(total) &&
    total > shown
  ) {
    return `${shown} of ${Math.floor(total)} commits`;
  }
  return `${shown} ${noun}`;
}

/** Number of files changed, reported both by the diff and the fallback list. */
export function changedFileCount(detail: Pick<
  RepoCommitDetailResponse,
  'files' | 'changedFiles'
>): number {
  return detail.files.length > 0 ? detail.files.length : detail.changedFiles.length;
}

/* ------------------------------------------------------------------ */
/* Commit authors → live user directory                                */
/* ------------------------------------------------------------------ */

export type CommitAuthorFields = Pick<
  RepoCommitSummary,
  'authorName' | 'authorEmail' | 'authorLogin' | 'avatarUrl'
>;

/**
 * Directory entry so `Avatar` (which resolves users by login) can render the
 * Forgejo avatar, or fall back to deterministic initials when there is no
 * login/avatar (for example an unlinked email-only author).
 */
export function commitAuthorUser(commit: CommitAuthorFields): User {
  const login = commit.authorLogin?.trim() || commit.authorName?.trim() || 'unknown';
  const name = commit.authorName?.trim() || login;
  return {
    login,
    name,
    email: commit.authorEmail?.trim() || undefined,
    initials: initialsFor(commit.authorName, login),
    hue: hueFor(login),
    avatarUrl: commit.avatarUrl || undefined,
  };
}

export function collectCommitUsers(
  commits: ReadonlyArray<Pick<
    RepoCommitSummary,
    'authorName' | 'authorEmail' | 'authorLogin' | 'avatarUrl'
  >>,
): User[] {
  const users = new Map<string, User>();
  for (const commit of commits) {
    const user = commitAuthorUser(commit);
    if (!users.has(user.login)) users.set(user.login, user);
  }
  return Array.from(users.values());
}
