import type { SearchResponse, SearchResult } from '@forgelite/shared';
import { apiRequest } from '../api.ts';
import { appRelativeHref } from './app-href.ts';

/**
 * Typed client for the repo-scoped file search used by the command palette.
 *
 * Contract: `GET /api/repos/:owner/:repo/search/files?q=&limit=` — the BFF owns
 * the index; the SPA only renders hits for repositories it can access.
 *
 * As with global search, upstream payloads are treated as untrusted: rows
 * without a usable path are dropped, duplicate paths collapse to one hit, and
 * every produced href is an app-relative `/repos/.../blob/...` URL built with
 * encoded path segments.
 */

export const FILE_SEARCH_RESULT_LIMIT = 8;
export const MAX_FILE_SEARCH_RESULT_LIMIT = 20;

const encodeSegment = (value: string): string => encodeURIComponent(value);

export interface FileSearchHit {
  path: string;
  ref?: string;
  language?: string;
}

export interface FileSearchContext {
  owner: string;
  repo: string;
  /** Current ref context (e.g. a code route); used when a hit has no ref. */
  ref?: string;
}

export interface NormalizedFileSearch {
  items: SearchResult[];
  truncated: boolean;
  generatedAt: string | null;
  /** Ref the results were resolved against, when the response told us. */
  ref: string | null;
}

export function normalizeFileSearchLimit(limit: number | undefined): number {
  if (limit === undefined) return FILE_SEARCH_RESULT_LIMIT;
  if (!Number.isFinite(limit)) return FILE_SEARCH_RESULT_LIMIT;
  return Math.min(MAX_FILE_SEARCH_RESULT_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** `/api/repos/:owner/:repo/search/files` (no query string). */
export function repoFileSearchPath(owner: string, repo: string): string {
  return `/api/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/search/files`;
}

/** Full file-search URL; the query is trimmed before encoding. */
export function buildFileSearchUrl(
  owner: string,
  repo: string,
  rawQuery: string,
  limit?: number,
): string {
  const query = rawQuery.trim();
  return `${repoFileSearchPath(owner, repo)}?q=${encodeURIComponent(query)}&limit=${normalizeFileSearchLimit(limit)}`;
}

/** Canonical in-app blob URL for a file hit, with every segment encoded. */
export function fileBlobHref(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): string {
  const cleanPath = path
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeSegment)
    .join('/');
  return `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/blob/${encodeSegment(ref)}/${cleanPath}`;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readPath(record: Record<string, unknown>): string | null {
  const candidate =
    asString(record.path) ??
    asString(record.filePath) ??
    asString(record.file) ??
    asString(record.name);
  if (!candidate) return null;
  /* Paths are repo-relative; drop absolute/traversal input from upstream. */
  if (candidate.startsWith('/') || candidate.includes('\u0000')) return null;
  return candidate;
}

function baseName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function directoryName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  parts.pop();
  return parts.length > 0 ? `${parts.join('/')}/` : '';
}

function readArray(payload: Record<string, unknown>): unknown[] {
  for (const key of ['items', 'files', 'results']) {
    const value = payload[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function normalizeHit(
  raw: unknown,
  context: FileSearchContext,
  fallbackRef: string | null,
): SearchResult | null {
  let path: string | null = null;
  let ref: string | null = null;
  let language: string | null = null;
  let href: string | null = null;
  let title: string | null = null;
  let subtitle: string | null = null;
  let meta: string | null = null;

  if (typeof raw === 'string') {
    path = asString(raw);
  } else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    path = readPath(record);
    ref = asString(record.ref) ?? asString(record.refName);
    language = asString(record.language);
    href = appRelativeHref(record.href);
    title = asString(record.title);
    subtitle = asString(record.subtitle);
    meta = asString(record.meta);
  }

  /* Some BFF builds return SearchResult rows with an href but the title as path. */
  if (!path && href) {
    const match = /\/blob\/[^/]+\/(.+)$/.exec(href);
    path = match?.[1] ? decodeURIComponent(match[1]) : null;
  }
  if (!path) return null;

  const resolvedRef = ref ?? fallbackRef ?? context.ref ?? 'main';
  const resultHref =
    href && href.includes('/blob/')
      ? href
      : fileBlobHref(context.owner, context.repo, resolvedRef, path);

  return {
    id: `file-${path}`,
    kind: 'file',
    title: title ?? baseName(path),
    subtitle: subtitle ?? (directoryName(path) || undefined),
    meta: meta ?? language ?? undefined,
    href: resultHref,
  };
}

export function normalizeFileSearchResponse(
  payload: unknown,
  context: FileSearchContext,
): NormalizedFileSearch {
  const record =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const payloadRef = asString(record.ref) ?? asString(record.refName) ?? null;
  const fallbackRef = payloadRef ?? null;

  const items: SearchResult[] = [];
  const seen = new Set<string>();
  for (const raw of readArray(record)) {
    const hit = normalizeHit(raw, context, fallbackRef);
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    items.push(hit);
  }

  return {
    items,
    truncated: record.truncated === true,
    generatedAt: asString(record.generatedAt),
    ref: payloadRef,
  };
}

export interface FetchFileSearchOptions {
  signal?: AbortSignal;
  limit?: number;
  /** Ref context used to build blob links when a hit has no explicit ref. */
  ref?: string;
}

/** Searches one repository's file index. Empty queries never hit the network. */
export async function fetchFileSearch(
  owner: string,
  repo: string,
  rawQuery: string,
  options: FetchFileSearchOptions = {},
): Promise<SearchResponse> {
  const query = rawQuery.trim();
  if (!query) {
    return { query: '', items: [], truncated: false, generatedAt: new Date().toISOString() };
  }
  const payload = await apiRequest<unknown>(
    buildFileSearchUrl(owner, repo, query, options.limit),
    { signal: options.signal },
  );
  const normalized = normalizeFileSearchResponse(payload, {
    owner,
    repo,
    ref: options.ref,
  });
  return {
    query,
    items: normalized.items,
    truncated: normalized.truncated,
    generatedAt: normalized.generatedAt ?? new Date().toISOString(),
  };
}
