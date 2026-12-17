import type { FileResponse, RepoSummary, TreeEntry } from '@opengit/shared';
import type { CodeBranchInfo, CodeTagInfo } from './live-code-api.ts';

/**
 * Pure helpers for the live repository code explorer: URL/ref/path encoding,
 * breadcrumb construction, tree ordering and readme selection, resource error
 * classification, file display states and small formatters.
 *
 * Everything here is DOM-free so Node's native test runner can import it.
 */

export type LiveCodeMode = 'tree' | 'blob';
export type LiveRepoSurface = 'pulls' | 'issues' | 'actions' | 'commits';

export interface CodeBreadcrumb {
  label: string;
  /** Decoded repository path for this crumb. */
  path: string;
  href: string;
  /** The last crumb is the current location and should not be a link. */
  current: boolean;
}

const encodePath = encodeURIComponent;

/* ------------------------------------------------------------------ */
/* Paths and URLs                                                      */
/* ------------------------------------------------------------------ */

/**
 * Normalise a decoded repository path: trim slashes, collapse duplicate
 * separators and drop `.`/`..` segments. The BFF validates the path again; this
 * only keeps view state, hrefs and cache keys canonical.
 */
export function normalizeRepoPath(input?: string | null): string {
  const raw = (input ?? '').replace(/\\/g, '/');
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') continue;
    segments.push(segment);
  }
  return segments.join('/');
}

export function splitRepoPath(path: string): string[] {
  const normalized = normalizeRepoPath(path);
  return normalized ? normalized.split('/') : [];
}

export function parentRepoPath(path: string): string {
  const segments = splitRepoPath(path);
  segments.pop();
  return segments.join('/');
}

/** Encode a git ref for a URL path segment (branch names may contain `/`). */
export function encodeRepoRef(ref: string): string {
  return encodePath(ref.trim());
}

export function encodeRepoPath(path: string): string {
  return splitRepoPath(path).map(encodePath).join('/');
}

/**
 * Derive the explorer mode from a canonical code URL. The current router
 * (`route.view === 'repo-code'`) exposes `refName`/`filePath` but no mode, so
 * the shell can use this until (or unless) the route gains a `codeMode` field.
 */
export function codeModeFromPathname(pathname: string): LiveCodeMode {
  return /\/blob(?:\/|$)/.test(pathname) ? 'blob' : 'tree';
}

export function repoRootHref(owner: string, repo: string): string {
  return `/repos/${encodePath(owner)}/${encodePath(repo)}`;
}

/**
 * Canonical code route. Ref and each path segment are encoded separately so
 * `feature/quic` stays readable as a ref while slashes in paths remain path
 * separators.
 */
export function codeHref(
  owner: string,
  repo: string,
  ref: string,
  path: string,
  mode: LiveCodeMode,
): string {
  const base = `${repoRootHref(owner, repo)}/${mode === 'blob' ? 'blob' : 'tree'}/${encodeRepoRef(ref)}`;
  const encodedPath = encodeRepoPath(path);
  return encodedPath ? `${base}/${encodedPath}` : base;
}

/** Canonical repository-surface route (pulls/issues/actions). */
export function repoSurfaceHref(
  owner: string,
  repo: string,
  surface: LiveRepoSurface,
): string {
  return `${repoRootHref(owner, repo)}/${surface}`;
}

/** Prefix an app-relative URL (e.g. `rawUrl`) with the current origin. */
export function absoluteAppUrl(url: string, origin?: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const base = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/** Absolute raw download URL for a file response. */
export function rawFileUrl(file: FileResponse, origin?: string): string {
  return absoluteAppUrl(file.rawUrl, origin);
}

export function breadcrumbsForPath(
  owner: string,
  repo: string,
  ref: string,
  path: string,
  mode: LiveCodeMode,
  repoLabel?: string,
): CodeBreadcrumb[] {
  const normalized = normalizeRepoPath(path);
  const segments = splitRepoPath(normalized);
  const crumbs: CodeBreadcrumb[] = [
    {
      label: repoLabel ?? repo,
      path: '',
      href: codeHref(owner, repo, ref, '', 'tree'),
      current: segments.length === 0,
    },
  ];
  let accumulated = '';
  segments.forEach((segment, index) => {
    accumulated = accumulated ? `${accumulated}/${segment}` : segment;
    const isLast = index === segments.length - 1;
    crumbs.push({
      label: segment,
      path: accumulated,
      href: codeHref(owner, repo, ref, accumulated, isLast ? mode : 'tree'),
      current: isLast,
    });
  });
  return crumbs;
}

/* ------------------------------------------------------------------ */
/* Refs and tree ordering                                              */
/* ------------------------------------------------------------------ */

/** Requested ref wins; otherwise the repository default branch; else `main`. */
export function effectiveRef(
  requested: string | undefined | null,
  overview: { defaultBranch?: string | null } | null | undefined,
  fallback = 'main',
): string {
  const requestedRef = (requested ?? '').trim();
  if (requestedRef) return requestedRef;
  const defaultRef = (overview?.defaultBranch ?? '').trim();
  return defaultRef || fallback;
}

/** Default branch first, then the rest alphabetically. */
export function sortBranches(
  branches: readonly CodeBranchInfo[],
  defaultBranch: string,
): CodeBranchInfo[] {
  return [...branches].sort((left, right) => {
    if (left.name === defaultBranch && right.name !== defaultBranch) return -1;
    if (right.name === defaultBranch && left.name !== defaultBranch) return 1;
    return left.name.localeCompare(right.name);
  });
}

/** Newest tag first (unknown dates last), then name. */
export function sortTags(tags: readonly CodeTagInfo[]): CodeTagInfo[] {
  return [...tags].sort((left, right) => {
    const leftTime = left.createdAt ? Date.parse(left.createdAt) : Number.NaN;
    const rightTime = right.createdAt ? Date.parse(right.createdAt) : Number.NaN;
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    if (Number.isFinite(leftTime) && !Number.isFinite(rightTime)) return -1;
    if (!Number.isFinite(leftTime) && Number.isFinite(rightTime)) return 1;
    return left.name.localeCompare(right.name);
  });
}

/** Directories first, then files/submodules by name (matches Forgejo + demo). */
export function sortTreeEntries(entries: readonly TreeEntry[]): TreeEntry[] {
  return [...entries].sort((left, right) => {
    const leftRank = left.type === 'dir' ? 0 : 1;
    const rightRank = right.type === 'dir' ? 0 : 1;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left.name.localeCompare(right.name, 'en', { numeric: true });
  });
}

const README_RANK: Record<string, number> = {
  'readme.md': 0,
  'readme.markdown': 1,
  'readme.rst': 2,
  'readme.txt': 3,
  readme: 4,
};

export function readmeRank(name: string): number | null {
  const lower = name.trim().toLowerCase();
  if (lower in README_RANK) return README_RANK[lower];
  if (lower.startsWith('readme.')) {
    const extension = lower.slice('readme.'.length);
    if (['adoc', 'asciidoc', 'org'].includes(extension)) return 5;
  }
  return null;
}

/** Highest-priority README file in a root listing, or null. */
export function findReadmeEntry(entries: readonly TreeEntry[]): TreeEntry | null {
  let best: TreeEntry | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    if (entry.type !== 'file') continue;
    const rank = readmeRank(entry.name);
    if (rank === null || rank >= bestRank) continue;
    best = entry;
    bestRank = rank;
  }
  return best;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

/* ------------------------------------------------------------------ */
/* File display states                                                 */
/* ------------------------------------------------------------------ */

export type FileDisplayState = 'code' | 'binary' | 'truncated' | 'empty';

/**
 * The BFF returns `content: null` for binary and truncated files, and the raw
 * download URL for both. Treat any null content as non-inline.
 */
export function fileDisplayState(file: FileResponse): FileDisplayState {
  if (file.binary) return 'binary';
  if (file.truncated || file.content === null) return 'truncated';
  if (file.content.length === 0) return 'empty';
  return 'code';
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function lineCount(content: string | null): number {
  if (content === null || content.length === 0) return 0;
  return content.replace(/\n$/, '').split('\n').length;
}

export function languageLabel(language: string | null | undefined): string {
  const value = (language ?? '').trim();
  return value || 'Plain text';
}

export function entryKindLabel(type: TreeEntry['type']): string {
  if (type === 'dir') return 'Folder';
  if (type === 'submodule') return 'Submodule';
  return 'File';
}

export function repoVisibility(repo: RepoSummary): { label: 'Public' | 'Private'; tone: 'success' | 'muted' } {
  return repo.private
    ? { label: 'Private', tone: 'muted' }
    : { label: 'Public', tone: 'success' };
}

/* ------------------------------------------------------------------ */
/* Error classification                                                */
/* ------------------------------------------------------------------ */

interface ErrorLike {
  status?: unknown;
  code?: unknown;
}

function asErrorLike(error: unknown): ErrorLike | null {
  return error !== null && typeof error === 'object' ? (error as ErrorLike) : null;
}

export function errorStatusCode(error: unknown): number | null {
  const status = asErrorLike(error)?.status;
  return typeof status === 'number' ? status : null;
}

export function errorCode(error: unknown): string | null {
  const code = asErrorLike(error)?.code;
  return typeof code === 'string' ? code : null;
}

export function isNotFoundError(error: unknown): boolean {
  return errorStatusCode(error) === 404;
}

/**
 * The BFF rejects a mode/path mismatch with stable codes:
 * - `not_a_directory`: tree requested for a file -> open it as a blob
 * - `not_a_file`: file requested for a directory -> browse it as a tree
 */
export function pathModeMismatch(error: unknown): 'file' | 'directory' | null {
  const code = errorCode(error);
  if (code === 'not_a_directory') return 'file';
  if (code === 'not_a_file') return 'directory';
  return null;
}
