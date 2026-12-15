import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api.ts';

export type LiveResourceState<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: unknown };

export interface LiveResource<T> {
  state: LiveResourceState<T>;
  /** A manual reload is in flight while the previous snapshot is on screen. */
  isRefreshing: boolean;
  /** A reload failed after data had loaded; the last good snapshot is shown. */
  refreshError: unknown;
  reload: () => void;
}

/**
 * Server-state primitive for the live code explorer. Unlike `useLiveQuery` it is
 * keyed by the current request (repo/ref/path/mode), so switching refs or
 * directories immediately shows a loading state instead of the previous
 * repository's content. A same-key reload keeps the last snapshot.
 */
export function useLiveResource<T>(
  key: string | null,
  load: ((signal: AbortSignal) => Promise<T>) | null,
): LiveResource<T> {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [state, setState] = useState<LiveResourceState<T>>({ status: 'loading' });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [requestId, setRequestId] = useState(0);
  const loadedKeyRef = useRef<string | null>(null);
  const dataRef = useRef<T | null>(null);

  useEffect(() => {
    if (!key) {
      loadedKeyRef.current = null;
      dataRef.current = null;
      setState({ status: 'loading' });
      setRefreshError(null);
      setIsRefreshing(false);
      return;
    }
    const execute = loadRef.current;
    if (!execute) return;

    const controller = new AbortController();
    let active = true;
    const sameKey = loadedKeyRef.current === key && dataRef.current !== null;
    if (sameKey) setIsRefreshing(true);
    else {
      setState({ status: 'loading' });
      setRefreshError(null);
    }

    execute(controller.signal)
      .then((data) => {
        if (!active) return;
        loadedKeyRef.current = key;
        dataRef.current = data;
        setState({ status: 'success', data });
        setRefreshError(null);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setRefreshError(error);
        const isExpiredSession = error instanceof ApiError && error.isUnauthorized;
        setState((current) =>
          sameKey && current.status === 'success' && !isExpiredSession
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
  }, [key, requestId]);

  const reload = useCallback(() => setRequestId((value) => value + 1), []);

  return { state, isRefreshing, refreshError, reload };
}
