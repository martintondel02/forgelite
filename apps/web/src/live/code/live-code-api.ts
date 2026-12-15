import type { FileResponse, RepoSummary, TreeResponse } from '@forgelite/shared';
import { apiRequest } from '../api.ts';

/**
 * Typed client for the repository read endpoints used by the live code
 * explorer.
 *
 * The BFF exposes:
 * - `GET /api/repos/:owner/:repo/overview` -> RepoOverviewResponse
 * - `GET /api/repos/:owner/:repo/tree?ref=&path=` -> TreeResponse
 * - `GET /api/repos/:owner/:repo/file?ref=&path=` -> FileResponse
 * - `GET /api/repos/:owner/:repo/raw?ref=&path=` -> bytes (download only)
 *
 * `RepoOverviewResponse` is currently a BFF-local DTO (`apps/api/src/types.ts`)
 * and is mirrored here until it moves into `@forgelite/shared`. Tree, file and
 * repo summaries come from the shared contract.
 */

export interface CodeBranchInfo {
  name: string;
  sha: string;
  isProtected: boolean;
  /** Commit timestamp of the branch head, ISO-8601 when known. */
  updatedAt: string | null;
}

export interface CodeTagInfo {
  name: string;
  sha: string;
  createdAt: string | null;
}

export interface CodeCommitInfo {
  sha: string;
  shortSha: string;
  /** First line of the commit message. */
  message: string;
  authorName: string;
  authorEmail: string;
  authorLogin: string | null;
  avatarUrl: string | null;
  committedAt: string | null;
  /** App-relative deep link, e.g. `/repos/o/r/commit/<sha>`. */
  href: string | null;
}

export interface RepoOverviewResponse {
  repo: RepoSummary;
  defaultBranch: string;
  branches: CodeBranchInfo[];
  tags: CodeTagInfo[];
  latestCommit: CodeCommitInfo | null;
  generatedAt: string;
}

export interface FetchTreeOptions {
  ref?: string;
  /** Decoded repository path; empty/undefined for the root directory. */
  path?: string;
  signal?: AbortSignal;
}

export interface FetchFileOptions {
  ref?: string;
  /** Decoded repository path; required by the endpoint. */
  path: string;
  signal?: AbortSignal;
}

/** Encode one untrusted URL path segment. */
export function encodePathSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function repoApiPath(owner: string, repo: string): string {
  return `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}`;
}

export function repoOverviewPath(owner: string, repo: string): string {
  return `${repoApiPath(owner, repo)}/overview`;
}

export function repoTreesPath(owner: string, repo: string): string {
  return `${repoApiPath(owner, repo)}/tree`;
}

export function repoFilePath(owner: string, repo: string): string {
  return `${repoApiPath(owner, repo)}/file`;
}

/**
 * Query string for the tree endpoint. `ref` and `path` are omitted when not
 * supplied/empty; the BFF falls back to the default branch and repository root.
 */
export function buildTreeUrl(owner: string, repo: string, options: FetchTreeOptions = {}): string {
  const search = new URLSearchParams();
  const ref = options.ref?.trim();
  if (ref) search.set('ref', ref);
  const path = options.path?.trim();
  if (path) search.set('path', path);
  const query = search.toString();
  return `${repoTreesPath(owner, repo)}${query ? `?${query}` : ''}`;
}

/**
 * Query string for the file endpoint. `path` is always present because the BFF
 * requires it; `ref` is omitted when not supplied.
 */
export function buildFileUrl(owner: string, repo: string, options: FetchFileOptions): string {
  const search = new URLSearchParams();
  const ref = options.ref?.trim();
  if (ref) search.set('ref', ref);
  search.set('path', options.path.trim());
  return `${repoFilePath(owner, repo)}?${search.toString()}`;
}

export function fetchRepoOverview(
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<RepoOverviewResponse> {
  return apiRequest<RepoOverviewResponse>(repoOverviewPath(owner, repo), { signal });
}

export function fetchRepoTree(
  owner: string,
  repo: string,
  options: FetchTreeOptions = {},
): Promise<TreeResponse> {
  return apiRequest<TreeResponse>(buildTreeUrl(owner, repo, options), {
    signal: options.signal,
  });
}

export function fetchRepoFile(
  owner: string,
  repo: string,
  options: FetchFileOptions,
): Promise<FileResponse> {
  return apiRequest<FileResponse>(buildFileUrl(owner, repo, options), {
    signal: options.signal,
  });
}
