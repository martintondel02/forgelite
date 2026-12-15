import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext, type AppContextValue } from './app-context';
import type {
  FileOverride,
  Issue,
  Notification,
  Org,
  PullRequest,
  Repo,
  Route,
  Runner,
  Theme,
  Toast,
  Webhook,
  WorkflowRun,
} from './types';
import { currentUser, orgs, user as findUser } from './data/users';
import { repos as seedRepos } from './data/repos';
import { issues as seedIssues } from './data/issues';
import { notifications as seedNotifications } from './data/notifications';
import { pullRequests as seedPulls } from './data/pulls';
import { workflowRuns as seedRuns } from './data/actions';
import { accessTokens as seedTokens, runners as seedRunners, webhooks as seedWebhooks } from './data/admin';
import { parseRoute } from './lib/router';
import { uid } from './lib/utils';
import { GlobalHeader } from './components/GlobalHeader';
import { RepoHeader } from './components/RepoHeader';
import { CommandPalette } from './components/CommandPalette';
import { NotificationDrawer } from './components/NotificationDrawer';
import { ShortcutsModal } from './components/ShortcutsModal';
import { CreateRepoModal } from './components/CreateRepoModal';
import { NewIssueModal } from './components/NewIssueModal';
import { AppSkeleton } from './components/AppSkeleton';
import { ToastViewport } from './components/ui';
import { DashboardView } from './views/DashboardView';
import { IssuesView, IssueDetailView } from './views/IssuesView';
import { UserProfileView } from './views/UserProfileView';
import { CommitDetailView } from './views/CommitDetailView';
import { NotFoundView } from './views/NotFoundView';
import { CodeView } from './views/CodeView';
import { PullRequestsView } from './views/PullRequestsView';
import { PullRequestDetailView } from './views/PullRequestDetailView';
import { ActionsView } from './views/ActionsView';
import { RepoSettingsView } from './views/RepoSettingsView';
import { UserSettingsView } from './views/UserSettingsView';
import { AdminView } from './views/AdminView';
import './styles/polish.css';
import { LIVE_API_ENABLED } from './live/config';

const LiveRoot = lazy(() =>
  import('./live/LiveRoot').then((module) => ({ default: module.LiveRoot })),
);

/**
 * ForgeLite entry point.
 *
 * - Default build: the original, fully interactive prototype (`DemoApp`).
 * - `VITE_LIVE_API=true`: the opt-in live production app. It is code-split so
 *   the prototype bundle is untouched unless the flag is on.
 */
export function App() {
  if (!LIVE_API_ENABLED) return <DemoApp />;
  return (
    <Suspense fallback={<div style={{ minHeight: '100vh' }} aria-busy="true" />}>
      <LiveRoot />
    </Suspense>
  );
}

const THEME_STORAGE_KEY = 'forgelite-theme';
const MAX_TOASTS = 3;

function initialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY) as Theme | null;
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    /* storage is optional */
  }
  return 'dark';
}

function currentRoute(): Route {
  return parseRoute(window.location.pathname, window.location.search, window.location.hash);
}

function DemoApp() {
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [activeOrgLogin, setActiveOrgLogin] = useState<string>(orgs[0].login);
  const [createdRepos, setCreatedRepos] = useState<Repo[]>([]);
  const [route, setRoute] = useState<Route>(currentRoute);
  const [booting, setBooting] = useState(true);
  const [navBusy, setNavBusy] = useState(false);

  const [commandOpen, setCommandOpen] = useState(false);
  const [commandMode, setCommandMode] = useState<'global' | 'files'>('global');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [createRepoOpen, setCreateRepoOpen] = useState(false);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const [newIssueRepoId, setNewIssueRepoId] = useState<string | null>(null);

  const [notifications, setNotifications] = useState<Notification[]>(seedNotifications);
  const [pulls, setPulls] = useState<PullRequest[]>(seedPulls);
  const [issues, setIssues] = useState<Issue[]>(seedIssues);
  const [runs, setRuns] = useState<WorkflowRun[]>(seedRuns);
  const [webhooks, setWebhooks] = useState<Webhook[]>(seedWebhooks);
  const [tokens, setTokens] = useState(seedTokens);
  const [runners, setRunners] = useState<Runner[]>(seedRunners);
  const [fileOverrides, setFileOverrides] = useState<FileOverride[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toastTimers = useRef(new Map<string, number>());
  const navTimer = useRef<number | undefined>(undefined);

  const repos = useMemo(() => [...seedRepos, ...createdRepos], [createdRepos]);
  const activeOrg = useMemo(
    () => orgs.find((org) => org.login === activeOrgLogin) ?? orgs[0],
    [activeOrgLogin],
  );

  /* ------------------------------- theme ------------------------------- */
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', theme === 'dark' ? '#0a0b0d' : '#f7f5f1');
  }, [theme]);

  const setTheme = useCallback((next: Theme) => setThemeState(next), []);
  const toggleTheme = useCallback(
    () => setThemeState((value) => (value === 'dark' ? 'light' : 'dark')),
    [],
  );

  /* ------------------------------- routing ----------------------------- */
  const navigate = useCallback<AppContextValue['navigate']>((to, options = {}) => {
    if (!to.startsWith('/')) return;
    if (options.replace) window.history.replaceState({}, '', to);
    else window.history.pushState({}, '', to);
    const next = currentRoute();
    setRoute(next);
    if (!options.keepScroll && !next.lineRange) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
    setNavBusy(true);
    window.clearTimeout(navTimer.current);
    navTimer.current = window.setTimeout(() => setNavBusy(false), 360);
  }, []);

  useEffect(() => {
    const onLocationChange = () => setRoute(currentRoute());
    window.addEventListener('popstate', onLocationChange);
    window.addEventListener('hashchange', onLocationChange);
    return () => {
      window.removeEventListener('popstate', onLocationChange);
      window.removeEventListener('hashchange', onLocationChange);
    };
  }, []);

  /* Internal links work everywhere, including rendered Markdown. */
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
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

  useEffect(() => {
    const timer = window.setTimeout(() => setBooting(false), 480);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(navTimer.current);
      toastTimers.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  /* ------------------------------- toasts ------------------------------ */
  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback<AppContextValue['pushToast']>(
    (input) => {
      const toast: Toast = {
        ...input,
        id: 'id' in input && input.id ? input.id : uid('toast'),
      };
      setToasts((current) => [...current.slice(-(MAX_TOASTS - 1)), toast]);
      const timer = window.setTimeout(() => dismissToast(toast.id), 4600);
      toastTimers.current.set(toast.id, timer);
      return toast.id;
    },
    [dismissToast],
  );

  /* ------------------------------ overlays ----------------------------- */
  const openCommand = useCallback((mode: 'global' | 'files' = 'global') => {
    setCommandMode(mode);
    setCommandOpen(true);
    setNotificationsOpen(false);
    setShortcutsOpen(false);
  }, []);

  const closeCommand = useCallback(() => setCommandOpen(false), []);

  const openNewIssue = useCallback(
    (repoId?: string) => {
      const fallback = repos.find(
        (entry) => entry.owner === route.owner && entry.name === route.repo,
      );
      setNewIssueRepoId(repoId ?? fallback?.id ?? null);
      setNewIssueOpen(true);
    },
    [repos, route.owner, route.repo],
  );

  const setActiveOrg = useCallback((login: string) => {
    setActiveOrgLogin(login);
  }, []);

  const addRepo = useCallback((repo: Repo) => {
    setCreatedRepos((current) => {
      if (current.some((entry) => entry.id === repo.id) || seedRepos.some((entry) => entry.id === repo.id)) {
        return current;
      }
      return [...current, repo];
    });
  }, []);

  /* --------------------------- keyboard layer -------------------------- */
  useEffect(() => {
    let gPressed = false;
    let gTimer: number | undefined;

    const repoRoute = route.owner && route.repo;
    const base = repoRoute ? `/repos/${route.owner}/${route.repo}` : null;

    function isTyping(): boolean {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) return false;
      const tag = element.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || element.isContentEditable;
    }

    function onKeyDown(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((open) => {
          if (open) return false;
          setCommandMode('global');
          return true;
        });
        setNotificationsOpen(false);
        setShortcutsOpen(false);
        return;
      }
      if (event.key === 'Escape') {
        setNotificationsOpen(false);
        return;
      }
      if (isTyping() || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        toggleTheme();
        return;
      }

      if (event.key === '/') {
        event.preventDefault();
        openCommand('global');
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen(true);
        setCommandOpen(false);
        return;
      }
      if (event.key.toLowerCase() === 't') {
        event.preventDefault();
        openCommand('files');
        return;
      }

      if (event.key.toLowerCase() === 'g') {
        gPressed = true;
        window.clearTimeout(gTimer);
        gTimer = window.setTimeout(() => {
          gPressed = false;
        }, 900);
        return;
      }

      if (gPressed) {
        const key = event.key.toLowerCase();
        gPressed = false;
        window.clearTimeout(gTimer);
        if (key === 'h') {
          event.preventDefault();
          navigate('/');
        } else if (base && key === 'c') {
          event.preventDefault();
          navigate(base);
        } else if (base && key === 'p') {
          event.preventDefault();
          navigate(`${base}/pulls`);
        } else if (base && key === 'i') {
          event.preventDefault();
          navigate(`${base}/issues`);
        } else if (base && key === 'a') {
          event.preventDefault();
          navigate(`${base}/actions`);
        } else if (base && key === 's') {
          event.preventDefault();
          navigate(`${base}/settings/general`);
        }
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(gTimer);
    };
  }, [navigate, openCommand, route.owner, route.repo, toggleTheme]);

  /* ---------------------------- document title ------------------------ */
  useEffect(() => {
    const currentRepo = route.owner && route.repo ? `${route.owner}/${route.repo}` : null;
    const labels: Record<string, string> = {
      home: 'Home',
      'repo-code': currentRepo ?? 'Code',
      'repo-pulls': currentRepo ? `${currentRepo} · Pull requests` : 'Pull requests',
      'repo-pull': currentRepo && route.prNumber ? `${currentRepo} · #${route.prNumber}` : 'Pull request',
      'repo-issues': currentRepo ? `${currentRepo} · Issues` : 'Issues',
      'repo-issue': currentRepo && route.issueNumber ? `${currentRepo} · Issue #${route.issueNumber}` : 'Issue',
      'repo-actions': currentRepo ? `${currentRepo} · Actions` : 'Actions',
      'repo-run': currentRepo ? `${currentRepo} · Workflow run` : 'Workflow run',
      'repo-commit': currentRepo && route.commitSha ? `${currentRepo} · ${route.commitSha.slice(0, 7)}` : 'Commit',
      'repo-settings': currentRepo ? `${currentRepo} · Settings` : 'Settings',
      'user-settings': 'Settings',
      admin: 'Instance admin',
      'user-profile': route.userLogin ? `@${route.userLogin}` : 'Profile',
      'not-found': 'Not found',
    };
    document.title = `ForgeLite · ${labels[route.view] ?? 'Developer platform'}`;
  }, [route]);

  /* ---------------------------- derived data --------------------------- */
  const repo = useMemo(() => {
    if (!route.owner || !route.repo) return undefined;
    return repos.find((entry) => entry.owner === route.owner && entry.name === route.repo);
  }, [repos, route.owner, route.repo]);

  const isRepoView = route.view.startsWith('repo-');
  const unreadCount = notifications.filter((item) => item.unread).length;
  const resolvedRepoId = repo?.id;
  const issueCounts = useMemo(() => {
    const map = new Map<string, number>();
    issues.forEach((issue) => {
      if (issue.state === 'open') map.set(issue.repoId, (map.get(issue.repoId) ?? 0) + 1);
    });
    return map;
  }, [issues]);
  const prCounts = useMemo(() => {
    const map = new Map<string, number>();
    pulls.forEach((pr) => {
      if (pr.state === 'open') map.set(pr.repoId, (map.get(pr.repoId) ?? 0) + 1);
    });
    return map;
  }, [pulls]);

  const contextValue: AppContextValue = {
    route,
    navigate,
    currentUser,
    activeOrg,
    orgs,
    setActiveOrg,
    repos,
    addRepo,
    theme,
    setTheme,
    toggleTheme,
    commandOpen,
    commandMode,
    openCommand,
    closeCommand,
    notificationsOpen,
    setNotificationsOpen,
    shortcutsOpen,
    setShortcutsOpen,
    createRepoOpen,
    setCreateRepoOpen,
    newIssueOpen,
    newIssueRepoId,
    openNewIssue,
    setNewIssueOpen,
    toasts,
    pushToast,
    dismissToast,
    notifications,
    setNotifications,
    pulls,
    setPulls,
    issues,
    setIssues,
    runs,
    setRuns,
    webhooks,
    setWebhooks,
    tokens,
    setTokens,
    runners,
    setRunners,
    fileOverrides,
    setFileOverrides,
  };

  function renderRoute() {
    if (booting) {
      return <AppSkeleton hasRepo={isRepoView && Boolean(repo)} />;
    }

    if (isRepoView && !repo) {
      return (
        <NotFoundView
          code="404"
          title="Repository not found"
          body={`We couldn't find ${route.owner ?? 'that owner'}/${route.repo ?? 'that repository'} on this ForgeLite instance. It may be private, renamed, or removed.`}
        />
      );
    }

    switch (route.view) {
      case 'home':
        return <DashboardView />;
      case 'repo-code': {
        if (!repo) return null;
        const isBlob = route.segments[3] === 'blob';
        const pathString = route.filePath ?? '';
        return (
          <CodeView
            repoId={repo.id}
            refName={route.refName ?? repo.defaultBranch ?? 'main'}
            path={pathString ? pathString.split('/') : []}
            mode={isBlob ? 'blob' : 'tree'}
            lineRange={route.lineRange}
          />
        );
      }
      case 'repo-pulls':
        return repo ? <PullRequestsView repoId={repo.id} /> : null;
      case 'repo-pull':
        return repo && route.prNumber ? (
          <PullRequestDetailView
            repoId={repo.id}
            number={route.prNumber}
            tab={route.prTab ?? 'conversation'}
          />
        ) : (
          <NotFoundView
            code="404"
            title="Pull request not found"
            body="The pull request number in this URL doesn't exist in this repository."
          />
        );
      case 'repo-issues':
        return repo ? <IssuesView repoId={repo.id} /> : null;
      case 'repo-issue':
        return repo && route.issueNumber ? (
          <IssueDetailView repoId={repo.id} number={route.issueNumber} />
        ) : (
          <NotFoundView
            code="404"
            title="Issue not found"
            body="The issue number in this URL doesn't exist in this repository."
          />
        );
      case 'repo-actions':
        return repo ? <ActionsView repoId={repo.id} /> : null;
      case 'repo-run':
        return repo ? <ActionsView repoId={repo.id} runId={route.runId} /> : null;
      case 'repo-commit':
        return repo && route.commitSha ? (
          <CommitDetailView repoId={repo.id} sha={route.commitSha} />
        ) : (
          <NotFoundView
            code="404"
            title="Commit not found"
            body="The commit hash in this URL doesn't exist in this repository."
          />
        );
      case 'repo-settings':
        return repo ? (
          <RepoSettingsView repoId={repo.id} section={route.settingsSection ?? 'general'} />
        ) : null;
      case 'user-settings':
        return <UserSettingsView section={route.settingsSection ?? 'profile'} />;
      case 'admin':
        return <AdminView section={route.settingsSection ?? 'overview'} />;
      case 'user-profile':
        return route.userLogin ? (
          findUser(route.userLogin) ? (
            <UserProfileView login={route.userLogin} />
          ) : (
            <NotFoundView
              code="404"
              title="User not found"
              body={`There is no account named ${route.userLogin} on this instance.`}
            />
          )
        ) : null;
      default:
        return (
          <NotFoundView
            code="404"
            title="Page not found"
            body="The page you're looking for moved, was deleted, or never existed."
          />
        );
    }
  }

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-shell">
        <GlobalHeader unreadCount={unreadCount} />
        {!booting && isRepoView && repo && (
          <RepoHeader
            repo={repo}
            activeTab={
              route.view === 'repo-pull'
                ? 'pulls'
                : route.view === 'repo-issue'
                  ? 'issues'
                  : route.view === 'repo-pulls'
                    ? 'pulls'
                    : route.view === 'repo-issues'
                      ? 'issues'
                      : route.view === 'repo-actions' || route.view === 'repo-run'
                        ? 'actions'
                        : route.view === 'repo-settings'
                          ? 'settings'
                          : 'code'
            }
            issueCount={issueCounts.get(resolvedRepoId ?? '') ?? repo.openIssues}
            pullCount={prCounts.get(resolvedRepoId ?? '') ?? repo.openPRs}
          />
        )}
        <div className={navBusy ? 'global-progress global-progress--active' : 'global-progress'} aria-hidden="true">
          <span />
        </div>
        <main className="app-main">{renderRoute()}</main>
      </div>

      <CommandPalette />
      <NotificationDrawer />
      <ShortcutsModal />
      <CreateRepoModal />
      <NewIssueModal />
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </AppContext.Provider>
  );
}
