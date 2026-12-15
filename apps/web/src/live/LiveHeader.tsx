import { LogOut, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { ForgeLiteUser, InstanceInfo } from '@forgelite/shared';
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
}: {
  user: ForgeLiteUser;
  instance: InstanceInfo | null;
  theme: LiveTheme;
  onToggleTheme: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  /** Optional breadcrumb, e.g. `owner/repo` on pull-request routes. */
  context?: string;
}) {
  return (
    <header className="global-header live-header">
      <div className="live-header__inner">
        <div className="live-header__left">
          <LiveBrand />
          <span className="live-mode-chip" title="Connected to the live ForgeLite API">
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
