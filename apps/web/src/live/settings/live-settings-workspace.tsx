import {
  ArrowLeft,
  ChevronRight,
  KeyRound,
  ShieldCheck,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { useLiveSession } from '../session';
import { LiveAvatar } from '../identity';
import {
  LiveToastStack,
  LiveUnavailableCard,
  useLiveToasts,
} from '../live-ui';
import { LiveProfileSection } from './live-profile-section';
import { LiveTokensSection } from './live-tokens-section';
import '../../styles/ops.css';
import './live-settings.css';

/**
 * Live account settings at `/settings/profile` and `/settings/tokens`.
 *
 * Only the two sections that are backed by the BFF are rendered; any other
 * `/settings/*` deep link gets an honest “not wired” card instead of a form
 * that would silently do nothing. The sidebar keeps the prototype's settings
 * layout and visual language.
 */

export interface LiveUserSettingsProps {
  /** Section from the route (`profile` or `tokens`). */
  section: string;
}

type KnownSection = 'profile' | 'tokens';

function SettingsNavLink({
  href,
  active,
  icon: Icon,
  label,
}: {
  href: string;
  active: boolean;
  icon: LucideIcon;
  label: string;
}) {
  return (
    <a
      className={cn('ops-settings-nav__item', active && 'is-active')}
      href={href}
      aria-current={active ? 'page' : undefined}
    >
      <Icon />
      <span>{label}</span>
      <ChevronRight className="ops-settings-nav__chev" />
    </a>
  );
}

export function LiveUserSettingsWorkspace({ section }: LiveUserSettingsProps) {
  const session = useLiveSession();
  const user = session.user;
  const { toasts, pushToast, dismissToast } = useLiveToasts();

  if (!user) return null;

  const knownSection: KnownSection | null =
    section === 'profile' || section === 'tokens' ? section : null;

  return (
    <div className="page-wrap ops-page live-settings-page route-enter">
      <div className="ops-settings-layout">
        <aside className="ops-settings-side">
          <div className="ops-repo-id live-settings-user">
            <LiveAvatar user={user} size="lg" />
            <div className="grow">
              <div className="ops-repo-id__name">{user.name || user.login}</div>
              <div className="ops-repo-id__owner">@{user.login}</div>
            </div>
            {user.isAdmin && (
              <span className="live-settings-user__admin" title="Site administrator">
                <ShieldCheck />
              </span>
            )}
          </div>

          <div className="ops-settings-side__label">Account settings</div>
          <nav className="ops-settings-nav" aria-label="Account settings sections">
            <SettingsNavLink
              href="/settings/profile"
              active={knownSection === 'profile'}
              icon={UserRound}
              label="Public profile"
            />
            <SettingsNavLink
              href="/settings/tokens"
              active={knownSection === 'tokens'}
              icon={KeyRound}
              label="Personal access tokens"
            />
          </nav>

          <div className="ops-settings-side__note">
            <ShieldCheck />
            <span>
              Profile changes are written to Forgejo and attributed to your account. Email and
              username are managed by the identity provider.
            </span>
          </div>
          <div className="ops-settings-side__note">
            <KeyRound />
            <span>
              Access tokens authenticate Git and the API. ForgeLite can only show a token value
              once, right after it is created.
            </span>
          </div>

          <a className="ops-settings-nav__item" href="/">
            <ArrowLeft />
            <span>Back to dashboard</span>
          </a>
        </aside>

        <main className="ops-settings-main">
          {knownSection === 'profile' && (
            <LiveProfileSection user={user} pushToast={pushToast} />
          )}
          {knownSection === 'tokens' && <LiveTokensSection pushToast={pushToast} />}
          {knownSection === null && (
            <LiveUnavailableCard
              title="This settings section isn’t wired yet"
              body={
                <span>
                  The live slice currently serves <span className="mono">/settings/profile</span>{' '}
                  and <span className="mono">/settings/tokens</span>. Appearance, notification and
                  SSH-key settings remain demo-only for now.
                </span>
              }
              actions={
                <a className="btn btn-primary" href="/settings/profile">
                  Open public profile
                </a>
              }
            />
          )}
        </main>
      </div>

      <LiveToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
