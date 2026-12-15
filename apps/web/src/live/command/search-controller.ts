import type { SearchResponse } from '@forgelite/shared';

/**
 * Framework-free debounced search controller.
 *
 * The command palette needs three behaviours that are easy to get subtly
 * wrong: don't fire a request on every keystroke (220 ms debounce), abort the
 * superseded request when the query changes, and never let a slow response
 * overwrite a newer one. Keeping that in a plain controller (instead of inside
 * the component) makes it testable with Node's native test runner and keeps
 * the React component focused on rendering.
 */

export const SEARCH_DEBOUNCE_MS = 220;
export const MIN_SEARCH_LENGTH = 2;

export type SearchPhase = 'idle' | 'loading' | 'ready' | 'error';

export interface SearchSnapshot {
  phase: SearchPhase;
  /** Trimmed query the snapshot belongs to. */
  query: string;
  results: NonNullable<SearchResponse['items']>;
  truncated: boolean;
  generatedAt: string | null;
  error: unknown;
}

export interface SearchControllerOptions {
  fetchResults: (query: string, signal: AbortSignal) => Promise<SearchResponse>;
  onChange: (snapshot: SearchSnapshot) => void;
  debounceMs?: number;
  minLength?: number;
}

export interface SearchController {
  update(rawQuery: string): void;
  /** Re-runs the last query immediately (bypasses the debounce). */
  retry(): void;
  /** Aborts work and resets to idle; used when the palette closes. */
  cancel(): void;
  /** Permanent teardown; no callbacks fire after this. */
  dispose(): void;
  getSnapshot(): SearchSnapshot;
}

export function initialSearchSnapshot(): SearchSnapshot {
  return {
    phase: 'idle',
    query: '',
    results: [],
    truncated: false,
    generatedAt: null,
    error: null,
  };
}

export function createSearchController(options: SearchControllerOptions): SearchController {
  const debounceMs = Math.max(0, options.debounceMs ?? SEARCH_DEBOUNCE_MS);
  const minLength = Math.max(0, options.minLength ?? MIN_SEARCH_LENGTH);

  let snapshot: SearchSnapshot = initialSearchSnapshot();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: AbortController | null = null;
  let lastQuery = '';
  let requestToken = 0;
  let disposed = false;

  function emit(next: SearchSnapshot): void {
    snapshot = next;
    if (disposed) return;
    options.onChange(next);
  }

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function abortInflight(): void {
    if (!inflight) return;
    inflight.abort();
    inflight = null;
  }

  function resetToIdle(query = ''): void {
    clearTimer();
    abortInflight();
    requestToken += 1;
    lastQuery = '';
    emit({ ...initialSearchSnapshot(), query });
  }

  function beginFetch(query: string): void {
    abortInflight();
    const controller = new AbortController();
    inflight = controller;
    const token = requestToken + 1;
    requestToken = token;
    lastQuery = query;
    emit({
      phase: 'loading',
      query,
      results: [],
      truncated: false,
      generatedAt: null,
      error: null,
    });

    options
      .fetchResults(query, controller.signal)
      .then((response) => {
        if (disposed || token !== requestToken || controller.signal.aborted) return;
        inflight = null;
        emit({
          phase: 'ready',
          query,
          results: response.items,
          truncated: response.truncated,
          generatedAt: response.generatedAt,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (disposed || token !== requestToken || controller.signal.aborted) return;
        inflight = null;
        emit({
          phase: 'error',
          query,
          results: [],
          truncated: false,
          generatedAt: null,
          error,
        });
      });
  }

  function update(rawQuery: string): void {
    if (disposed) return;
    const query = rawQuery.trim();

    if (query.length < minLength) {
      if (snapshot.phase === 'idle' && snapshot.query === query) return;
      resetToIdle(query);
      return;
    }

    /*
     * Typing a character and deleting it back to the current query must not
     * refire the request; keep the rendered answer.
     */
    if (query === lastQuery && (snapshot.phase === 'ready' || snapshot.phase === 'loading')) {
      return;
    }

    clearTimer();
    abortInflight();
    lastQuery = query;
    emit({
      phase: 'loading',
      query,
      results: [],
      truncated: false,
      generatedAt: null,
      error: null,
    });

    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      beginFetch(query);
    }, debounceMs);
  }

  function retry(): void {
    if (disposed || lastQuery.length < minLength) return;
    clearTimer();
    beginFetch(lastQuery);
  }

  function cancel(): void {
    if (disposed) return;
    resetToIdle('');
  }

  function dispose(): void {
    disposed = true;
    clearTimer();
    abortInflight();
    requestToken += 1;
  }

  return {
    update,
    retry,
    cancel,
    dispose,
    getSnapshot: () => snapshot,
  };
}
