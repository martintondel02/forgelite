/**
 * Small fuzzy matcher tuned for command palettes and the file finder.
 * Favours contiguous runs, word boundaries and path-segment prefixes.
 */

export interface FuzzyResult {
  score: number;
  indices: number[];
}

const WORD_BOUNDARIES = new Set(['/', '-', '_', '.', ' ', ':']);

export function fuzzyMatch(query: string, target: string): FuzzyResult | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 1, indices: [] };
  const t = target.toLowerCase();

  const exact = t.indexOf(q);
  if (exact !== -1) {
    const boundaryBonus =
      exact === 0 || WORD_BOUNDARIES.has(t[exact - 1] ?? '') ? 240 : 0;
    const pathBonus = t.includes('/') && q.includes('/') ? 40 : 0;
    return {
      score: 1000 - exact * 2 - t.length * 0.1 + boundaryBonus + pathBonus,
      indices: Array.from({ length: q.length }, (_, i) => exact + i),
    };
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const scores = tokens.map((token) => fuzzyMatch(token, target));
    if (scores.some((s) => !s)) return null;
    const indices = new Set<number>();
    scores.forEach((s) => s?.indices.forEach((i) => indices.add(i)));
    return {
      score: scores.reduce((sum, s) => sum + (s?.score ?? 0), 0) / scores.length,
      indices: [...indices].sort((a, b) => a - b),
    };
  }

  // Subsequence fallback with generous bonuses for boundaries.
  const indices: number[] = [];
  let searchFrom = 0;
  let score = 0;
  let streak = 0;
  for (const char of q) {
    const found = t.indexOf(char, searchFrom);
    if (found === -1) return null;
    const prev = found > 0 ? t[found - 1] : '';
    const atBoundary = found === 0 || WORD_BOUNDARIES.has(prev) || /\s/.test(prev);
    streak = found === searchFrom ? streak + 1 : 0;
    score += 10 + (atBoundary ? 24 : 0) + Math.min(streak, 5) * 4;
    indices.push(found);
    searchFrom = found + 1;
  }
  score -= t.length * 0.3 + indices[0] * 0.5;
  return { score, indices };
}

export interface SearchableItem<T> {
  item: T;
  text: string;
  hint?: string;
  group?: string;
}

export interface FuzzySearchResult<T> extends SearchableItem<T> {
  indices: number[];
  score: number;
}

export function fuzzySearch<T>(
  query: string,
  items: Array<SearchableItem<T>>,
  limit = 12,
): FuzzySearchResult<T>[] {
  if (!query.trim()) {
    return items.slice(0, limit).map((item) => ({ ...item, indices: [], score: 1 }));
  }
  const results: FuzzySearchResult<T>[] = [];
  for (const entry of items) {
    const match = fuzzyMatch(query, entry.text);
    if (match) results.push({ ...entry, indices: match.indices, score: match.score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

/** File finder results include both basename and full path. */
export function fuzzyFiles(
  query: string,
  files: Array<{ path: string; repoId: string }>,
  limit = 18,
): Array<{ path: string; repoId: string; indices: number[]; score: number }> {
  if (!query.trim()) {
    return files.slice(0, limit).map((file) => ({ ...file, indices: [], score: 1 }));
  }
  const scored: Array<{ path: string; repoId: string; indices: number[]; score: number }> = [];
  for (const file of files) {
    const basename = file.path.split('/').pop() ?? file.path;
    const match = fuzzyMatch(query, file.path);
    if (!match) continue;
    const basenameMatch = fuzzyMatch(query, basename);
    const score = match.score + (basenameMatch ? 90 : 0);
    scored.push({ ...file, indices: match.indices, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
