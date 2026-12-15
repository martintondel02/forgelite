import type { SearchResult, SearchResultKind } from '@forgelite/shared';

/**
 * Presentation helpers for global search results. Pure and React-free so the
 * grouping/ordering rules and match highlighting are covered by Node tests.
 */

/**
 * Global `/api/search` does not return file hits; repo-scoped file results come
 * from the dedicated file-search client and are grouped separately by the
 * palette.
 */
export const FILE_SEARCH_ENABLED = false;

/** Live `/users/:login` profile route exists, so people hits are actionable. */
export const USER_SEARCH_ENABLED = true;

export interface SearchGroup {
  kind: SearchResultKind;
  label: string;
  items: SearchResult[];
}

const GROUP_DEFINITIONS: ReadonlyArray<{ kind: SearchResultKind; label: string }> = [
  { kind: 'repository', label: 'Repositories' },
  { kind: 'pull', label: 'Pull requests' },
  { kind: 'issue', label: 'Issues' },
  { kind: 'user' as const, label: 'People' },
];

/**
 * Deterministic product grouping: repositories first, then the review
 * surfaces, then people. Within a group the BFF's relevance order is kept.
 *
 * `file` results are intentionally omitted here: the global endpoint has no
 * file hits, while repo-scoped file search is rendered by the palette as its
 * own Files group.
 */
export function groupSearchResults(results: SearchResult[]): SearchGroup[] {
  const seen = new Set<string>();
  const buckets = new Map<SearchResultKind, SearchResult[]>();

  for (const result of results) {
    if (result.kind === 'file' && !FILE_SEARCH_ENABLED) continue;
    if (result.kind === 'user' && !USER_SEARCH_ENABLED) continue;
    if (seen.has(result.id)) continue;
    seen.add(result.id);
    const bucket = buckets.get(result.kind);
    if (bucket) bucket.push(result);
    else buckets.set(result.kind, [result]);
  }

  return GROUP_DEFINITIONS.map(({ kind, label }) => ({
    kind,
    label,
    items: buckets.get(kind) ?? [],
  })).filter((group) => group.items.length > 0);
}

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * Splits `text` into highlighted runs for every whole-token occurrence of the
 * query, case-insensitively. Returns a single non-highlighted segment when the
 * query is empty or does not match, so callers can render unconditionally.
 */
export function highlightQuery(text: string, rawQuery: string): HighlightSegment[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0 || text.length === 0) return [{ text, hit: false }];

  const lower = text.toLowerCase();
  const hits = new Set<number>();
  for (const token of tokens) {
    let index = lower.indexOf(token);
    while (index !== -1) {
      for (let offset = 0; offset < token.length; offset += 1) hits.add(index + offset);
      index = lower.indexOf(token, index + token.length);
    }
  }
  if (hits.size === 0) return [{ text, hit: false }];

  const segments: HighlightSegment[] = [];
  let buffer = '';
  let bufferHit = hits.has(0);
  for (let index = 0; index < text.length; index += 1) {
    const hit = hits.has(index);
    if (hit !== bufferHit && buffer.length > 0) {
      segments.push({ text: buffer, hit: bufferHit });
      buffer = '';
    }
    bufferHit = hit;
    buffer += text[index];
  }
  if (buffer.length > 0) segments.push({ text: buffer, hit: bufferHit });
  return segments;
}
