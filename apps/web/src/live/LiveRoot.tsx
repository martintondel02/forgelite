import { useEffect } from 'react';
import { Moon, RotateCw, Sun, WifiOff } from 'lucide-react';
import { Button, IconButton, Spinner } from '../components/ui';
import { errorMessage } from './api';
import { OpenGitMark } from './identity';
import { LiveSessionProvider, useLiveSession } from './session';
import { LoginView } from './LoginView';
import { LiveShell } from './LiveShell';
import { useLiveTheme, type LiveTheme } from './theme';
import '../styles/live.css';

/**
 * Root of the opt-in live application. `App.tsx` renders this only when
 * `VITE_LIVE_API === 'true'`; the prototype remains the default build.
 */
export function LiveRoot() {
  const { theme, toggleTheme } = useLiveTheme();
  return (
    <LiveSessionProvider>
      <LiveRootFrame theme={theme} onToggleTheme={toggleTheme} />
    </LiveSessionProvider>
  );
}

function LiveRootFrame({
  theme,
  onToggleTheme,
}: {
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  const session = useLiveSession();

  /*
   * Route titles belong to LiveShell once the session is authenticated. The
   * root only owns boot/sign-in titles; otherwise its passive effect would run
   * after the child shell’s effect and overwrite the route title with
   * “OpenGit · Live” on every authenticated first paint.
   */
  const title =
    session.status === 'authenticated'
      ? null
      : session.status === 'unauthenticated'
        ? 'OpenGit · Sign in'
        : session.status === 'error'
          ? 'OpenGit · Connection error'
          : 'OpenGit · Connecting';
  useEffect(() => {
    if (title !== null) document.title = title;
  }, [title]);

  switch (session.status) {
    case 'loading':
      return <LiveBootSplash theme={theme} onToggleTheme={onToggleTheme} />;
    case 'error':
      return (
        <LiveBootError
          error={session.error}
          retrying={session.isRetrying}
          onRetry={session.retry}
          theme={theme}
          onToggleTheme={onToggleTheme}
        />
      );
    case 'unauthenticated':
      return (
        <LoginView instance={session.instance} theme={theme} onToggleTheme={onToggleTheme} />
      );
    case 'authenticated':
      return <LiveShell theme={theme} onToggleTheme={onToggleTheme} />;
  }
}

function BootChrome({
  theme,
  onToggleTheme,
}: {
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  return (
    <header className="live-boot__top">
      <span className="brand">
        <span className="brand__mark">
          <OpenGitMark />
        </span>
        <span className="brand__word">
          Open<span>Git</span>
        </span>
      </span>
      <IconButton
        icon={theme === 'dark' ? Sun : Moon}
        label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        size="sm"
        onClick={onToggleTheme}
      />
    </header>
  );
}

/** Session check in flight — uses the prototype's spinner and tokens. */
function LiveBootSplash({
  theme,
  onToggleTheme,
}: {
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  return (
    <div className="live-boot" aria-busy="true" aria-label="Checking your live session">
      <BootChrome theme={theme} onToggleTheme={onToggleTheme} />
      <div className="live-boot__center">
        <Spinner className="live-boot__spinner" />
        <h1 className="live-boot__title">Connecting to your forge</h1>
        <p className="live-boot__label">Checking the live OpenGit session…</p>
        <span className="live-boot__endpoint mono">GET /api/session</span>
      </div>
      <p className="live-boot__foot">
        <span className="status-dot status-dot--success status-dot--pulse" />
        Live mode · no demo data
      </p>
    </div>
  );
}

/** The API could not be reached before a session could be established. */
function LiveBootError({
  error,
  retrying,
  onRetry,
  theme,
  onToggleTheme,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  return (
    <div className="live-boot">
      <BootChrome theme={theme} onToggleTheme={onToggleTheme} />
      <div className="live-state live-boot__state">
        <span className="live-state__icon live-state__icon--danger">
          <WifiOff />
        </span>
        <h1 className="live-state__title">Can’t reach the OpenGit API</h1>
        <p className="live-state__body">{errorMessage(error)}</p>
        <div className="live-state__actions">
          <Button variant="primary" loading={retrying} onClick={onRetry}>
            <RotateCw />
            Try again
          </Button>
        </div>
        <p className="live-state__hint">
          The live build expects the BFF on the same origin. For local development, run{' '}
          <span className="mono">npm run dev:api</span> and serve the web app with{' '}
          <span className="mono">VITE_LIVE_API=true</span>.
        </p>
      </div>
      <p className="live-boot__foot">
        <span className="status-dot status-dot--danger" />
        Live mode · API unreachable
      </p>
    </div>
  );
}
