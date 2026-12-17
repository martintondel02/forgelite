import { Bot, LogOut, Moon, Plus, Search, Settings, Shield, ShieldCheck, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import type { OpenGitUser, InstanceInfo } from '@opengit/shared';
import { Badge, Button, IconButton } from '../components/ui';
import { forgejoVersionLabel, LiveAvatar, LiveBrand } from './identity';
import type { LiveTheme } from './theme';

/**
 * The live shell's header. Deliberately smaller than the demo header: it only
 * contains actions that actually work against the BFF (theme, sign-out) and
 * real values from the session (name, avatar, admin flag, Forgejo version).
 */
export function LiveHeader({
  user,
  instance,
  theme,
  onToggleTheme,
  onSignOut,
  signingOut,
  context,
  notificationBell,
  onOpenCommand,
}: {
  user: OpenGitUser;
  instance: InstanceInfo | null;
  theme: LiveTheme;
  onToggleTheme: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  /** Optional breadcrumb, e.g. `owner/repo` on pull-request routes. */
  context?: string;
  notificationBell?: ReactNode;
  onOpenCommand?: () => void;
}) {
  return (
    <header className="global-header live-header">
      <div className="live-header__inner">
        <div className="live-header__left">
          <LiveBrand />
          <span className="live-mode-chip" title="Connected to the live OpenGit API">
            <span className="status-dot status-dot--success status-dot--pulse" />
            Live
          </span>
          <span className="global-header__sep" aria-hidden="true" />
          <span className="live-header__instance mono" title="Identity and data come from this Forgejo instance">
            {instance ? forgejoVersionLabel(instance.forgejoVersion) : 'Self-hosted'}
          </span>
          {context && (
            <>
              <span className="global-header__crumb-sep" aria-hidden="true">/</span>
              <span className="live-header__context mono">{context}</span>
            </>
          )}
        </div>

        <div className="live-header__right">
          {notificationBell}
          {onOpenCommand && (
            <IconButton
              icon={Search}
              label="Search"
              tip="Search (⌘K)"
              size="sm"
              onClick={onOpenCommand}
            />
          )}
          <a
            className="icon-btn tip"
            href="/new"
            aria-label="New repository"
            data-tip="New repository"
          >
            <Plus />
          </a>
          <a
            className="icon-btn tip"
            href="/agents"
            aria-label="Agents"
            data-tip="Agents"
          >
            <Bot />
          </a>
          <a
            className="icon-btn tip"
            href="/settings/profile"
            aria-label="Account settings"
            data-tip="Account settings"
          >
            <Settings />
          </a>
          {user.isAdmin && (
            <a
              className="icon-btn tip"
              href="/admin/overview"
              aria-label="Instance administration"
              data-tip="Instance admin"
            >
              <Shield />
            </a>
          )}
          <IconButton
            icon={theme === 'dark' ? Sun : Moon}
            label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            tip="Toggle theme (Shift+D)"
            size="sm"
            onClick={onToggleTheme}
          />
          <div className="live-header__user">
            <LiveAvatar user={user} />
            <span className="live-header__user-copy">
              <span className="live-header__user-name">{user.name || user.login}</span>
              <span className="live-header__user-login">@{user.login}</span>
            </span>
            {user.isAdmin && (
              <Badge variant="accent" square className="live-header__admin" title="Site administrator on this instance">
                <ShieldCheck />
                Admin
              </Badge>
            )}
          </div>
          <Button
            size="sm"
            variant="default"
            loading={signingOut}
            onClick={onSignOut}
            aria-label="Sign out"
            title="End the server-side session and return to sign-in"
          >
            <LogOut />
            {signingOut ? '' : 'Sign out'}
          </Button>
        </div>
      </div>
    </header>
  );
}
