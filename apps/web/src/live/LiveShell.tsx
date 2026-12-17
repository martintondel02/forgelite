import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Construction, FolderGit2 } from 'lucide-react';
import type { Route } from '../types';
import { Button, EmptyState, Kbd } from '../components/ui';
import { parseRoute } from '../lib/router';
import { LiveActionsView } from './actions/actions-view';
import { LiveAdminWorkspace } from './admin';
import { LiveAgentsWorkspace } from './agents';
import { LiveUserSettingsWorkspace } from './settings';
import { LiveWebhooksWorkspace } from './webhooks';
import { LiveDashboard } from './LiveDashboard';
import { LiveHeader } from './LiveHeader';
import { LivePullWorkspace } from './LivePullWorkspace';
import { LiveUserProfile } from './LiveUserProfile';
import { LiveCodeWorkspace, codeHref, repoSurfaceHref } from './code';
import { LiveIssuesWorkspace } from './issues';
import { LiveNewRepository } from './repos';
import { LiveCommitsWorkspace } from './commits';
import { LiveCompareWorkspace } from './compare';
import { LiveNotificationInbox, NotificationBell } from './command/LiveNotificationInbox';
import {
  LiveCommandPalette,
  useCommandPaletteShortcut,
} from './command/LiveCommandPalette';
import { isLiveDashboardPath } from './config';
import { forgejoVersionLabel } from './identity';
import { useLiveSession } from './session';
import type { LiveTheme } from './theme';

/**
 * Live shell: sticky live header, footer and route switch.
 *
 * Routes wired in this phase: the dashboard, pull requests, issues, Actions,
 * code, user profiles, account settings (`/settings/profile`,
 * `/settings/tokens`), repository webhooks
 * (`/repos/:owner/:repo/settings/webhooks`), the admin overview
 * (`/admin/overview`, gated on `user.isAdmin`) and the Agents workspace
 * (`/agents`). Everything else stays an honest "not wired yet" screen; the
 * original demo build is unaffected.
 */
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

  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [route, setRoute] = useState<Route>(() =>
    parseRoute(window.location.pathname, window.location.search, window.location.hash),
  );

  useCommandPaletteShortcut(() => setCommandOpen(true));

  useEffect(() => {
    const sync = () =>
      setRoute(parseRoute(window.location.pathname, window.location.search, window.location.hash));
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  const navigate = useCallback(
    (to: string, options: { replace?: boolean; keepScroll?: boolean } = {}) => {
      if (!to.startsWith('/') || to.startsWith('//')) return;
      // Auth/API endpoints are never SPA routes. Refuse navigation into them
      // from an untrusted notification/search/issue link.
      if (to === '/auth' || to.startsWith('/auth/')) return;
      if (to === '/api' || to.startsWith('/api/')) return;
      if (options.replace) window.history.replaceState({}, '', to);
      else window.history.pushState({}, '', to);
      setRoute(
        parseRoute(window.location.pathname, window.location.search, window.location.hash),
      );
      if (!options.keepScroll) window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    },
    [],
  );

  /* Internal links (PR rows, tabs, activity items) navigate in-app. */
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = (event.target as HTMLElement | null)?.closest?.('a');
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href');
      if (!href || !href.startsWith('/')) return;
      event.preventDefault();
      navigate(href);
    }
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [navigate]);

  const title =
    route.view === 'repo-pulls' && route.owner && route.repo
      ? `${route.owner}/${route.repo} · Pull requests`
      : route.view === 'repo-pull' && route.owner && route.repo
        ? `${route.owner}/${route.repo} · #${route.prNumber ?? ''}`
        : route.view === 'repo-code' && route.owner && route.repo
          ? `${route.owner}/${route.repo} · Code`
          : route.view === 'new-repo'
            ? 'New repository'
          : route.view === 'repo-commits' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Commits`
          : route.view === 'repo-commit' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Commit`
          : route.view === 'repo-compare' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Compare`
          : route.view === 'repo-issues' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Issues`
          : route.view === 'repo-issue' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Issue #${route.issueNumber ?? ''}`
            : route.view === 'repo-actions' && route.owner && route.repo
          ? `${route.owner}/${route.repo} · Actions`
          : route.view === 'repo-run' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Run #${route.runId ?? ''}`
          : route.view === 'repo-settings' && route.owner && route.repo
            ? `${route.owner}/${route.repo} · Settings`
          : route.view === 'user-settings'
            ? 'OpenGit · Account settings'
          : route.view === 'admin'
            ? 'OpenGit · Instance administration'
          : route.view === 'agents'
            ? 'Agents'
            : 'OpenGit · Live';
  useEffect(() => {
    document.title = title;
  }, [title]);

  if (!user) return null;

  const isDashboard = route.view === 'home' || isLiveDashboardPath(window.location.pathname);
  const isPullRoute = route.view === 'repo-pulls' || route.view === 'repo-pull';
  const isIssueRoute = route.view === 'repo-issues' || route.view === 'repo-issue';
  const isActionsRoute = route.view === 'repo-actions' || route.view === 'repo-run';
  const isCodeRoute = route.view === 'repo-code' && Boolean(route.owner && route.repo);
  const isUserRoute = route.view === 'user-profile' && Boolean(route.userLogin);
  const isAgentsRoute = route.view === 'agents';
  const isNewRepoRoute = route.view === 'new-repo';
  const isCommitsRoute = route.view === 'repo-commits' || route.view === 'repo-commit';
  const isCompareRoute = route.view === 'repo-compare';
  const isSettingsRoute = route.view === 'user-settings';
  const isRepoSettingsRoute =
    route.view === 'repo-settings' && Boolean(route.owner && route.repo);
  const isAdminRoute = route.view === 'admin';
  const repoLabel =
    (isPullRoute ||
      isIssueRoute ||
      isActionsRoute ||
      isCodeRoute ||
      isCommitsRoute ||
      isCompareRoute ||
      isRepoSettingsRoute) &&
    route.owner &&
    route.repo
      ? `${route.owner}/${route.repo}`
      : undefined;
  const contextLabel =
    repoLabel ??
    (isUserRoute
      ? `@${route.userLogin}`
      : isAgentsRoute
        ? 'Agents'
        : isNewRepoRoute
          ? 'New repository'
          : isSettingsRoute
            ? 'Account settings'
            : isAdminRoute
              ? 'Instance admin'
              : undefined);
  const paletteRepo =
    route.owner && route.repo ? { owner: route.owner, name: route.repo } : undefined;
  const paletteRef = route.view === 'repo-code' ? route.refName : undefined;

  return (
    <div className="app-shell live-shell">
      <LiveHeader
        user={user}
        instance={instance}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onSignOut={session.signOut}
        signingOut={session.signingOut}
        context={contextLabel}
        notificationBell={<NotificationBell onOpen={() => setNotificationsOpen(true)} />}
        onOpenCommand={() => setCommandOpen(true)}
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
        {isAgentsRoute ? (
          <LiveAgentsWorkspace user={user} instance={instance} />
        ) : isDashboard ? (
          <LiveDashboard user={user} instance={instance} />
        ) : isNewRepoRoute ? (
          <LiveNewRepository
            user={user}
            onCreated={(repo) =>
              navigate(`/repos/${encodeURIComponent(repo.owner.login)}/${encodeURIComponent(repo.name)}`)
            }
            onCancel={() => navigate('/')}
          />
        ) : isCodeRoute && route.owner && route.repo ? (
          <LiveCodeWorkspace
            owner={route.owner}
            repo={route.repo}
            refName={route.refName}
            path={route.filePath ?? ''}
            mode={window.location.pathname.includes('/blob/') ? 'blob' : 'tree'}
            onNavigate={(path, mode, ref) =>
              navigate(codeHref(route.owner as string, route.repo as string, ref, path, mode))
            }
            onNavigateRepo={(surface) =>
              navigate(repoSurfaceHref(route.owner as string, route.repo as string, surface))
            }
            onOpenCompare={() =>
              navigate(`/repos/${route.owner as string}/${route.repo as string}/compare`)
            }
            onOpenCommit={(sha) =>
              navigate(
                `/repos/${route.owner as string}/${route.repo as string}/commit/${encodeURIComponent(sha)}`,
              )
            }
          />
        ) : isCommitsRoute && route.owner && route.repo ? (
          <LiveCommitsWorkspace
            key={`${route.owner}/${route.repo}`}
            owner={route.owner}
            repo={route.repo}
            sha={route.view === 'repo-commit' ? route.commitSha : undefined}
            onNavigate={navigate}
            onBackToRepo={() => navigate(`/repos/${route.owner as string}/${route.repo as string}`)}
          />
        ) : isCompareRoute && route.owner && route.repo ? (
          <LiveCompareWorkspace
            key={`${route.owner}/${route.repo}`}
            owner={route.owner}
            repo={route.repo}
            base={route.query.get('base') ?? undefined}
            head={route.query.get('head') ?? undefined}
            onNavigate={navigate}
          />
        ) : isPullRoute ? (
          <LivePullWorkspace
            route={route}
            navigate={navigate}
            theme={theme}
            onToggleTheme={onToggleTheme}
            user={user}
          />
        ) : isIssueRoute && route.owner && route.repo ? (
          <LiveIssuesWorkspace
            owner={route.owner}
            repo={route.repo}
            number={route.view === 'repo-issue' ? route.issueNumber : undefined}
            onOpenIssue={(number) =>
              navigate(`/repos/${route.owner}/${route.repo}/issues/${number}`)
            }
            onBackToList={() => navigate(`/repos/${route.owner}/${route.repo}/issues`)}
            onIssueCreated={(number) =>
              navigate(`/repos/${route.owner}/${route.repo}/issues/${number}`)
            }
          />
        ) : isUserRoute && route.userLogin ? (
          <LiveUserProfile login={route.userLogin} onBack={() => navigate('/')} />
        ) : isActionsRoute && repoLabel ? (
          <LiveActionsView
            owner={route.owner as string}
            repo={route.repo as string}
            runId={route.view === 'repo-run' ? route.runId : undefined}
            runUrl={(run) => {
              /* Navigate in-app; the component only full-page-assigns when a
               * string URL is returned. Path matches the canonical run URL. */
              navigate(`/repos/${repoLabel}/actions/runs/${run.id}`);
            }}
            onBackToRuns={() => navigate(`/repos/${repoLabel}/actions`)}
          />
        ) : isSettingsRoute ? (
          <LiveUserSettingsWorkspace section={route.settingsSection ?? 'profile'} />
        ) : isRepoSettingsRoute && route.owner && route.repo ? (
          <LiveWebhooksWorkspace
            owner={route.owner}
            repo={route.repo}
            section={route.settingsSection ?? 'general'}
          />
        ) : isAdminRoute ? (
          <LiveAdminWorkspace
            section={route.settingsSection ?? 'overview'}
            isAdmin={user.isAdmin}
          />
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

      <LiveNotificationInbox
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        onNavigate={(href) => {
          setNotificationsOpen(false);
          if (href.startsWith('/')) navigate(href);
          else window.location.assign(href);
        }}
      />

      <LiveCommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={(href) => {
          setCommandOpen(false);
          if (href.startsWith('/')) navigate(href);
          else window.location.assign(href);
        }}
        onToggleTheme={onToggleTheme}
        onSignOut={session.signOut}
        onOpenNotifications={() => {
          setCommandOpen(false);
          setNotificationsOpen(true);
        }}
        repo={paletteRepo}
        ref={paletteRef}
      />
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
              The live build currently connects sign-in, the dashboard, pull requests,
              issues, Actions, code, user profiles, account settings, repository webhooks,
              the admin overview and the Agents workspace. This route will work once that
              surface is wired to the OpenGit API — until then it is only available in the
              default demo build.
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
