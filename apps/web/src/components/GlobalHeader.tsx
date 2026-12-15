import {
  Bell,
  Building2,
  Check,
  ChevronDown,
  CircleDot,
  Command,
  FolderGit2,
  Keyboard,
  Moon,
  Plus,
  Search,
  Settings,
  Shield,
  Sun,
  UserRound,
} from 'lucide-react';
import { useApp } from '../app-context';
import { Avatar, Dropdown, Kbd } from './ui';
import { modKey } from '../lib/platform';
import { cn } from '../lib/utils';

export function GlobalHeader({ unreadCount }: { unreadCount: number }) {
  const {
    currentUser,
    activeOrg,
    orgs,
    setActiveOrg,
    navigate,
    route,
    repos,
    theme,
    toggleTheme,
    openCommand,
    setNotificationsOpen,
    setShortcutsOpen,
    setCreateRepoOpen,
    openNewIssue,
  } = useApp();

  const repoMatch =
    route.owner && route.repo
      ? repos.find((repo) => repo.owner === route.owner && repo.name === route.repo)
      : undefined;

  const contextLabel =
    route.view === 'admin'
      ? 'Instance admin'
      : route.view === 'user-settings'
        ? 'Settings'
        : route.view === 'user-profile'
          ? route.userLogin
          : null;

  return (
    <header className="global-header">
      <div className="global-header__inner">
        <div className="global-header__left">
          <a href="/" className="brand" aria-label="ForgeLite home">
            <span className="brand__mark">
              <ForgeLogo />
            </span>
            <span className="brand__word">
              Forge<span>Lite</span>
            </span>
          </a>

          <span className="global-header__sep" aria-hidden="true" />

          <Dropdown
            align="start"
            width={294}
            menuClassName="org-menu"
            trigger={({ toggle, open }) => (
              <button
                type="button"
                className={cn('org-switcher', open && 'org-switcher--open')}
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`Switch organization. Current: ${activeOrg.login}`}
              >
                <Avatar
                  login={activeOrg.login}
                  name={activeOrg.name}
                  initials={activeOrg.initials}
                  hue={activeOrg.hue}
                  size="xs"
                  square
                />
                <span className="org-switcher__name">{activeOrg.login}</span>
                <ChevronDown className="org-switcher__chevron" />
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="org-menu__header">
                  <Avatar
                    login={activeOrg.login}
                    name={activeOrg.name}
                    initials={activeOrg.initials}
                    hue={activeOrg.hue}
                    size="lg"
                    square
                  />
                  <div className="grow">
                    <div className="org-menu__title">{activeOrg.name}</div>
                    <div className="org-menu__sub">
                      {activeOrg.plan} · {activeOrg.memberCount} members
                    </div>
                  </div>
                </div>
                <div className="menu-label">Switch context</div>
                {orgs.map((org) => (
                  <button
                    key={org.login}
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setActiveOrg(org.login);
                      close();
                      navigate('/');
                    }}
                  >
                    <Avatar
                      login={org.login}
                      name={org.name}
                      initials={org.initials}
                      hue={org.hue}
                      size="xs"
                      square
                    />
                    <span className="grow truncate">{org.login}</span>
                    <span className="org-menu__plan">{org.plan}</span>
                    {org.login === activeOrg.login && <Check className="menu-check" />}
                  </button>
                ))}
                <div className="menu-separator" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    navigate('/admin/overview');
                  }}
                >
                  <Shield />
                  Instance administration
                  <span className="menu-item__meta">self-hosted</span>
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    navigate('/settings/profile');
                  }}
                >
                  <Settings />
                  Account settings
                </button>
                <div className="org-menu__footer">
                  <span className="status-dot status-dot--success" />
                  forge.nimbus.dev · v1.8.3
                </div>
              </>
            )}
          </Dropdown>

          {repoMatch && (
            <>
              <span className="global-header__crumb-sep">/</span>
              <a
                href={`/repos/${repoMatch.owner}/${repoMatch.name}`}
                className="global-header__crumb"
              >
                {repoMatch.name}
              </a>
            </>
          )}
          {!repoMatch && contextLabel && (
            <>
              <span className="global-header__crumb-sep">/</span>
              <span className="global-header__crumb">{contextLabel}</span>
            </>
          )}
        </div>

        <button
          type="button"
          className="global-search"
          onClick={() => openCommand('global')}
          aria-label="Search ForgeLite, open command menu"
        >
          <Search />
          <span className="global-search__placeholder">Search or jump to anything…</span>
          <span className="global-search__keys">
            <Kbd>{modKey}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>

        <div className="global-header__right">
          <a className="instance-health" href="/admin/overview" title="Self-hosted instance health — 2 services need attention">
            <span className="status-dot status-dot--warning status-dot--pulse" />
            <span className="instance-health__label">Degraded performance</span>
          </a>

          <Dropdown
            align="end"
            width={252}
            trigger={({ toggle, open }) => (
              <button
                type="button"
                className={cn('header-create', open && 'header-create--open')}
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label="Create new"
              >
                <Plus />
                <span>Create</span>
                <ChevronDown className="header-create__chevron" />
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="menu-label">Create new</div>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    setCreateRepoOpen(true);
                  }}
                >
                  <FolderGit2 />
                  Repository
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    openNewIssue();
                  }}
                >
                  <CircleDot />
                  Issue
                </button>
                <div className="menu-separator" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    openCommand('global');
                  }}
                >
                  <Command />
                  Command menu
                  <span className="menu-item__meta">
                    <Kbd>{modKey}</Kbd>
                    <Kbd>K</Kbd>
                  </span>
                </button>
              </>
            )}
          </Dropdown>

          <button
            type="button"
            className="header-bell icon-btn tip"
            data-tip={unreadCount > 0 ? `${unreadCount} unread notifications` : 'Notifications'}
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
            onClick={() => setNotificationsOpen(true)}
          >
            <Bell />
            {unreadCount > 0 && (
              <span className="header-bell__badge">{unreadCount > 9 ? '9+' : unreadCount}</span>
            )}
          </button>

          <Dropdown
            align="end"
            width={268}
            trigger={({ toggle, open }) => (
              <button
                type="button"
                className={cn('profile-trigger', open && 'profile-trigger--open')}
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`Account menu for ${currentUser.name}`}
              >
                <Avatar login={currentUser.login} presence />
                <span className="profile-trigger__name">{currentUser.name.split(' ')[0]}</span>
                <ChevronDown className="profile-trigger__chevron" />
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="profile-menu__header">
                  <Avatar login={currentUser.login} size="lg" presence />
                  <div className="grow">
                    <div className="profile-menu__name">{currentUser.name}</div>
                    <div className="profile-menu__email">{currentUser.email}</div>
                  </div>
                </div>
                <div className="profile-menu__status">
                  <span className="status-dot status-dot--success" />
                  {currentUser.status}
                </div>
                <div className="menu-separator" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    navigate(`/users/${currentUser.login}`);
                  }}
                >
                  <UserRound />
                  Your profile
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    navigate('/settings/profile');
                  }}
                >
                  <Settings />
                  Settings
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    navigate('/admin/overview');
                  }}
                >
                  <Building2 />
                  Instance admin
                  <span className="menu-item__meta">forge.nimbus.dev</span>
                </button>
                <div className="menu-separator" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    toggleTheme();
                  }}
                >
                  {theme === 'dark' ? <Sun /> : <Moon />}
                  Switch to {theme === 'dark' ? 'light' : 'dark'} mode
                  <span className="menu-item__meta">
                    <Kbd>⇧</Kbd>
                    <Kbd>D</Kbd>
                  </span>
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    setShortcutsOpen(true);
                  }}
                >
                  <Keyboard />
                  Keyboard shortcuts
                  <span className="menu-item__meta">
                    <Kbd>?</Kbd>
                  </span>
                </button>
                <div className="profile-menu__footer">
                  <span>Self-hosted</span>
                  <span className="mono">v1.8.3</span>
                </div>
              </>
            )}
          </Dropdown>
        </div>
      </div>
    </header>
  );
}

/** The ForgeLite mark, drawn inline to keep the header dependency-free. */
function ForgeLogo() {
  return (
    <svg width="27" height="27" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="forge-logo-grad" x1="4" y1="2" x2="28" y2="31" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ff9a64" />
          <stop offset="0.52" stopColor="#f97844" />
          <stop offset="1" stopColor="#d9541e" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.5" fill="url(#forge-logo-grad)" />
      <path
        d="M9.4 9.25h13.55a.75.75 0 0 1 .72.96l-.3 1.12a1.75 1.75 0 0 1-1.69 1.3h-6.2a.6.6 0 0 0-.58.45l-.48 1.85a.6.6 0 0 0 .58.75h5.44a.75.75 0 0 1 .72.96l-.3 1.1a1.75 1.75 0 0 1-1.69 1.3h-4.7l-1.06 4.04a1.1 1.1 0 0 1-1.06.8H9.3a.75.75 0 0 1-.72-.96L9.4 9.25Z"
        fill="#25110a"
        fillOpacity="0.92"
      />
      <path
        d="M22.9 7.1c.25 1.72 1.1 2.57 2.8 2.8-1.7.24-2.55 1.1-2.8 2.82-.24-1.73-1.1-2.58-2.8-2.82 1.7-.23 2.56-1.08 2.8-2.8Z"
        fill="#fff3e8"
        fillOpacity="0.92"
      />
      <rect x="0.6" y="0.6" width="30.8" height="30.8" rx="8" stroke="#fff" strokeOpacity="0.14" strokeWidth="1.2" />
    </svg>
  );
}
