import type {
  SearchResponse,
  SearchResult,
  SearchResultKind,
} from '@forgelite/shared';
import { apiRequest } from '../api.ts';
import { appRelativeHref } from './app-href.ts';

/**
 * Typed client for the shared global-search endpoint.
 *
 * Contract: `GET /api/search?q=&limit=8` → `SearchResponse` from
 * `@forgelite/shared`. Search is read-only, so it uses the same `apiRequest`
 * client (same-origin cookie, AbortSignal forwarding, `ApiError`
 * normalisation) as the rest of the live slice.
 *
 * Upstream payloads are treated as untrusted: rows with a malformed shape or
 * a non-app-relative `href` are dropped instead of rendered, and the response
 * envelope is normalised so the palette never has to reason about `unknown`.
 */

export const SEARCH_PATH = '/api/search';
export const SEARCH_RESULT_LIMIT = 8;
export const MAX_SEARCH_RESULT_LIMIT = 20;

const SEARCH_RESULT_KINDS: ReadonlySet<SearchResultKind> = new Set([
  'repository',
  'pull',
  'issue',
  'user',
  'file',
]);

export function normalizeSearchLimit(limit: number | undefined): number {
  if (limit === undefined) return SEARCH_RESULT_LIMIT;
  if (!Number.isFinite(limit)) return SEARCH_RESULT_LIMIT;
  return Math.min(MAX_SEARCH_RESULT_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** Exported separately from the request so the URL rules are unit-testable. */
export function buildSearchUrl(rawQuery: string, limit?: number): string {
  const query = rawQuery.trim();
  return `${SEARCH_PATH}?q=${encodeURIComponent(query)}&limit=${normalizeSearchLimit(limit)}`;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeResult(raw: unknown): SearchResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const rawId = record.id;
  const id =
    typeof rawId === 'string'
      ? rawId.trim()
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : '';
  const kind = asTrimmedString(record.kind) as SearchResultKind | null;
  const title = asTrimmedString(record.title);
  const href = appRelativeHref(record.href);
  if (!id || !kind || !SEARCH_RESULT_KINDS.has(kind) || !title || !href) return null;

  const result: SearchResult = { id, kind, title, href };
  const subtitle = asTrimmedString(record.subtitle);
  if (subtitle) result.subtitle = subtitle;
  const meta = asTrimmedString(record.meta);
  if (meta) result.meta = meta;
  const avatarUrl = asTrimmedString(record.avatarUrl);
  if (avatarUrl) result.avatarUrl = avatarUrl;
  return result;
}

/** Validates and de-duplicates search rows; malformed rows are dropped. */
export function sanitizeSearchResults(items: unknown): SearchResult[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const raw of items) {
    const result = normalizeResult(raw);
    if (!result || seen.has(result.id)) continue;
    seen.add(result.id);
    results.push(result);
  }
  return results;
}

export function emptySearchResponse(query = ''): SearchResponse {
  return { query, items: [], truncated: false, generatedAt: new Date().toISOString() };
}

export function normalizeSearchResponse(
  query: string,
  payload: unknown,
): SearchResponse {
  const record =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  return {
    query: asTrimmedString(record.query) ?? query,
    items: sanitizeSearchResults(record.items),
    truncated: record.truncated === true,
    generatedAt: asTrimmedString(record.generatedAt) ?? new Date().toISOString(),
  };
}

export interface FetchSearchOptions {
  signal?: AbortSignal;
  limit?: number;
}

/**
 * Global search. Empty queries short-circuit without a request; the palette
 * also enforces a two-character minimum before calling this at all.
 */
export async function fetchSearch(
  rawQuery: string,
  options: FetchSearchOptions = {},
): Promise<SearchResponse> {
  const query = rawQuery.trim();
  if (!query) return emptySearchResponse('');
  const payload = await apiRequest<unknown>(buildSearchUrl(query, options.limit), {
    signal: options.signal,
  });
  return normalizeSearchResponse(query, payload);
}

export type { SearchResponse, SearchResult, SearchResultKind };
