import { AlertTriangle, Construction, FolderGit2 } from 'lucide-react';
import type { InstanceInfo } from '@forgelite/shared';
import { Button, EmptyState, Kbd } from '../components/ui';
import { LiveDashboard } from './LiveDashboard';
import { LiveHeader } from './LiveHeader';
import { useLiveSession } from './session';
import { isLiveDashboardPath } from './config';
import { forgejoVersionLabel } from './identity';
import type { LiveTheme } from './theme';

export function LiveShell({
  theme,
  onToggleTheme,
}: {
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  const session = useLiveSession();
  const user = session.user;
  const instance = session.instance;

  /* Boot guarantees an authenticated user before the shell renders. */
  if (!user) return null;

  return (
    <div className="app-shell live-shell">
      <LiveHeader
        user={user}
        instance={instance}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onSignOut={session.signOut}
        signingOut={session.signingOut}
      />

      {session.signOutError && (
        <div className="live-banner-wrap">
          <div className="live-banner live-banner--danger" role="alert">
            <AlertTriangle />
            <span>
              Couldn’t sign out — your session is still active. {session.signOutError}
            </span>
            <button type="button" className="live-banner__action" onClick={session.signOut}>
              Retry
            </button>
          </div>
        </div>
      )}

      <main className="app-main">
        {isLiveDashboardPath(window.location.pathname) ? (
          <LiveDashboard user={user} instance={instance} />
        ) : (
          <LiveUnavailable />
        )}
      </main>

      <footer className="live-footer">
        <div className="live-footer__inner">
          <span className="live-footer__status">
            <span className="status-dot status-dot--success" />
            Live data from this instance
          </span>
          <span className="dash-footer__sep">·</span>
          <span className="mono">
            {instance ? forgejoVersionLabel(instance.forgejoVersion) : 'Self-hosted'}
          </span>
          {instance?.publicGitUrl && (
            <>
              <span className="dash-footer__sep">·</span>
              <span className="mono live-footer__giturl">{instance.publicGitUrl}</span>
            </>
          )}
          <span className="live-footer__spacer" />
          <span className="live-footer__hint">
            <Kbd>⇧</Kbd>
            <Kbd>D</Kbd>
            theme
          </span>
        </div>
      </footer>
    </div>
  );
}

/**
 * Honest fallback for routes that only exist in the demo. Shown when a live
 * deep link (or an activity link to an unwired route) is opened.
 */
function LiveUnavailable() {
  return (
    <div className="page-wrap live-unavailable route-enter">
      <div className="panel live-state live-state--compact">
        <EmptyState
          icon={Construction}
          title="This screen isn’t wired to the live API yet"
          body={
            <span>
              The live build currently connects sign-in, the header and the dashboard. This
              route will work once that surface is wired to the ForgeLite API — until then it
              is only available in the default demo build.
            </span>
          }
          actions={
            <Button variant="primary" onClick={() => window.location.assign('/')}>
              <FolderGit2 />
              Back to the live dashboard
            </Button>
          }
        />
      </div>
    </div>
  );
}
