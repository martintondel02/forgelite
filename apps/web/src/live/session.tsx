import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ForgeLiteUser, InstanceInfo } from '@forgelite/shared';
import {
  ApiError,
  SESSION_EXPIRED_EVENT,
  errorMessage,
  fetchSession,
  logout,
} from './api';
import { useLiveQuery } from './useLiveQuery';

export type LiveSessionStatus = 'loading' | 'error' | 'unauthenticated' | 'authenticated';

export interface LiveSessionValue {
  status: LiveSessionStatus;
  user: ForgeLiteUser | null;
  instance: InstanceInfo | null;
  /** Normalised failure when `status === 'error'`. */
  error: unknown;
  retry: () => void;
  /** True while a retry/refetch after an error is in flight. */
  isRetrying: boolean;
  signOut: () => void;
  signingOut: boolean;
  signOutError: string | null;
}

const LiveSessionContext = createContext<LiveSessionValue | null>(null);

/**
 * Owns the `GET /api/session` boot check, the CSRF token bootstrap and the
 * sign-out handshake. The rest of the live slice reads this context instead of
 * calling auth endpoints directly.
 */
export function LiveSessionProvider({ children }: { children: ReactNode }) {
  const load = useCallback((signal: AbortSignal) => fetchSession({ signal }), []);
  const query = useLiveQuery(load);

  /*
   * The API client emits `forgelite:session-expired` on a 401 from any API
   * call except the session probe. Re-boot the session so the app falls back
   * to the sign-in screen instead of parking on a retry card. The ref guard
   * bounds this to one automatic re-boot per expired session, so an
   * inconsistent server can never cause a reload loop.
   */
  const sessionExpiryHandled = useRef(false);
  const handleSessionExpired = useCallback(() => {
    if (sessionExpiryHandled.current) return;
    sessionExpiryHandled.current = true;
    query.reload();
  }, [query.reload]);

  useEffect(() => {
    const onSessionExpired = () => handleSessionExpired();
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [handleSessionExpired]);

  /* Re-arm the guard once the re-check has confirmed a signed-out session. */
  const sessionIsUnauthenticated =
    query.state.status === 'success' && !query.state.data.authenticated;
  useEffect(() => {
    if (sessionIsUnauthenticated) sessionExpiryHandled.current = false;
  }, [sessionIsUnauthenticated]);

  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const signOut = useCallback(() => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    void (async () => {
      try {
        await logout();
        /* Full reload re-runs the session boot check and clears live state. */
        window.location.assign('/');
      } catch (cause) {
        setSigningOut(false);
        setSignOutError(errorMessage(cause));
      }
    })();
  }, [signingOut]);

  const value = useMemo<LiveSessionValue>(() => {
    let status: LiveSessionStatus = 'loading';
    let user: ForgeLiteUser | null = null;
    let instance: InstanceInfo | null = null;
    let error: unknown = null;

    if (query.state.status === 'error') {
      status = 'error';
      error = query.state.error;
    } else if (query.state.status === 'success') {
      const session = query.state.data;
      instance = session.instance ?? null;
      if (session.authenticated && session.user) {
        status = 'authenticated';
        user = session.user;
      } else if (session.authenticated) {
        /* Contract violation: authenticated without the required user profile. */
        status = 'error';
        error = new ApiError({
          status: 500,
          code: 'invalid_session',
          message: 'The API reported an authenticated session without a user profile.',
          url: '/api/session',
        });
      } else {
        status = 'unauthenticated';
      }
    }

    return {
      status,
      user,
      instance,
      error,
      retry: query.reload,
      isRetrying: query.isRefreshing,
      signOut,
      signingOut,
      signOutError,
    };
  }, [query.state, query.reload, query.isRefreshing, signOut, signingOut, signOutError]);

  return <LiveSessionContext.Provider value={value}>{children}</LiveSessionContext.Provider>;
}

export function useLiveSession(): LiveSessionValue {
  const value = useContext(LiveSessionContext);
  if (!value) throw new Error('useLiveSession must be used inside <LiveSessionProvider>');
  return value;
}
