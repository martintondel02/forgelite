import { useCallback, useEffect, useState } from 'react';
import { ApiError } from './api';

export type LiveQueryState<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: unknown };

export interface LiveQueryResult<T> {
  state: LiveQueryState<T>;
  /** A reload is in flight while the previous snapshot is still on screen. */
  isRefreshing: boolean;
  /** A reload failed after data had loaded; the last good snapshot is shown. */
  refreshError: unknown;
  reload: () => void;
}

/**
 * Minimal server-state primitive for the live slice: one request at a time,
 * abort on unmount, keep the last good snapshot on background refresh errors.
 * A TanStack Query migration can replace this without touching the views.
 */
export function useLiveQuery<T>(load: (signal: AbortSignal) => Promise<T>): LiveQueryResult<T> {
  const [state, setState] = useState<LiveQueryState<T>>({ status: 'loading' });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [requestId, setRequestId] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    /* requestId > 0 means this effect was triggered by a manual retry/reload. */
    if (requestId > 0) setIsRefreshing(true);

    load(controller.signal)
      .then((data) => {
        if (!active) return;
        setState({ status: 'success', data });
        setRefreshError(null);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setRefreshError(error);
        const isExpiredSession = error instanceof ApiError && error.isUnauthorized;
        setState((current) =>
          /*
           * A 401 is not a stale-data situation: drop the snapshot so the view
           * shows its error state while the session provider re-boots to the
           * sign-in screen. Other refresh failures keep the last snapshot.
           */
          current.status === 'success' && !isExpiredSession
            ? current
            : { status: 'error', error },
        );
      })
      .finally(() => {
        if (active) setIsRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [load, requestId]);

  const reload = useCallback(() => setRequestId((value) => value + 1), []);

  return { state, isRefreshing, refreshError, reload };
}
