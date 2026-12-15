import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  CircleAlert,
  Clock3,
  Copy,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Laptop,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  User,
  UserCog,
  X,
} from 'lucide-react';
import { useApp } from '../app-context';
import { tokenScopeGroups, type TokenScopeGroup } from '../data/admin';
import { instanceInfo } from '../data/admin';
import type { AccessToken } from '../types';
import type { UserSettingsViewProps } from './contracts';
import {
  Avatar,
  Badge,
  Button,
  CopyButton,
  EmptyState,
  IconButton,
  Kbd,
  Modal,
  RelativeTime,
  SegmentedControl,
} from '../components/ui';
import {
  ExpiryLabel,
  SettingsCard,
  Switch,
  ToggleRow,
  useStoredState,
} from '../components/ops/primitives';
import { cn, isTypingTarget, plural, uid } from '../lib/utils';
import '../styles/ops.css';

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

const SECTIONS = [
  { id: 'profile', label: 'Public profile', icon: User },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'tokens', label: 'Personal access tokens', icon: KeyRound },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

interface ProfileState {
  name: string;
  bio: string;
  company: string;
  location: string;
  website: string;
  email: string;
  status: string;
  hue: number;
  initials: string;
}

interface DeliveryPrefs {
  email: boolean;
  participating: boolean;
  mentions: boolean;
  watching: boolean;
  ciFailures: boolean;
  releases: boolean;
  weeklyDigest: boolean;
  security: boolean;
  frequency: 'immediate' | 'daily' | 'weekly';
}

function generatePatValue(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = 'flt_pat_';
  const cryptoApi = typeof crypto !== 'undefined' ? crypto : undefined;
  if (cryptoApi?.getRandomValues) {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(28));
    bytes.forEach((byte) => {
      result += alphabet[byte % alphabet.length];
    });
  } else {
    for (let index = 0; index < 28; index += 1) {
      result += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Root
 * ------------------------------------------------------------------ */

export function UserSettingsView({ section }: UserSettingsViewProps) {
  const { currentUser, theme, setTheme } = useApp();
  const sectionId: SectionId = (SECTIONS.find((item) => item.id === section)?.id ?? 'profile') as SectionId;
  const [profile] = useStoredState<ProfileState>('forgelite.userProfile', {
    name: currentUser.name,
    bio: currentUser.bio ?? '',
    company: currentUser.company ?? '',
    location: currentUser.location ?? '',
    website: currentUser.website ?? '',
    email: currentUser.email ?? '',
    status: currentUser.status ?? '',
    hue: currentUser.hue,
    initials: currentUser.initials,
  });

  return (
    <div className="page-wrap ops-page">
      <div className="ops-settings-layout">
        <aside className="ops-settings-side">
          <div className="ops-repo-id">
            <Avatar
              login={currentUser.login}
              name={profile.name}
              initials={profile.initials}
              hue={profile.hue}
              size="lg"
            />
            <div className="grow">
              <div className="ops-repo-id__name">{profile.name}</div>
              <div className="ops-repo-id__owner">@{currentUser.login}</div>
            </div>
          </div>
          <div className="ops-settings-side__label">Account settings</div>
          <nav className="ops-settings-nav" aria-label="User settings sections">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <a
                  key={item.id}
                  className={cn('ops-settings-nav__item', sectionId === item.id && 'is-active')}
                  href={`/settings/${item.id}`}
                  data-internal
                  aria-current={sectionId === item.id ? 'page' : undefined}
                >
                  <Icon />
                  <span>{item.label}</span>
                  <ChevronRightIcon />
                </a>
              );
            })}
          </nav>
          <div className="ops-settings-side__label">Instance</div>
          <a className="ops-settings-nav__item" href="/admin/overview" data-internal>
            <Shield />
            <span>Instance administration</span>
            <ChevronRightIcon />
          </a>
          <div className="ops-settings-side__note">
            <Laptop />
            <span>
              Signed in on <strong>forge.nimbus.dev</strong> · {theme === 'dark' ? 'dark' : 'light'} theme ·
              ForgeLite {instanceInfo.version} (self-hosted)
            </span>
          </div>
        </aside>

        <main className="ops-settings-main">
          {sectionId === 'profile' && <ProfileSection />}
          {sectionId === 'appearance' && <AppearanceSection />}
          {sectionId === 'notifications' && <NotificationsSection />}
          {sectionId === 'tokens' && <TokensSection />}
        </main>
      </div>
    </div>
  );
}

function ChevronRightIcon() {
  return (
    <svg viewBox="0 0 16 16" className="ops-settings-nav__chev" width="13" height="13" aria-hidden="true">
      <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ *
 * Profile
 * ------------------------------------------------------------------ */

function ProfileSection() {
  const { currentUser, pushToast } = useApp();
  const [stored, setStored] = useStoredState<ProfileState>('forgelite.userProfile', {
    name: currentUser.name,
    bio: currentUser.bio ?? '',
    company: currentUser.company ?? '',
    location: currentUser.location ?? '',
    website: currentUser.website ?? '',
    email: currentUser.email ?? '',
    status: currentUser.status ?? '',
    hue: currentUser.hue,
    initials: currentUser.initials,
  });
  const [draft, setDraft] = useState<ProfileState>(stored);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [avatarHue, setAvatarHue] = useState(stored.hue);

  useEffect(() => {
    setDraft(stored);
  }, [stored]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(stored), [draft, stored]);
  const nameValid = draft.name.trim().length >= 2;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim());
  const bioValid = draft.bio.length <= 200;

  function update<K extends keyof ProfileState>(key: K, value: ProfileState[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  function save() {
    if (!nameValid || !emailValid || !bioValid) return;
    setStored(draft);
    pushToast({
      title: 'Profile saved',
      description: 'Your public profile is visible to everyone on this ForgeLite instance.',
      variant: 'success',
    });
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Public profile</h1>
          <p className="ops-settings-head__desc">
            This information appears on your commits, pull requests and the instance member directory.
          </p>
        </div>
        <Badge variant="muted">{instanceInfo.name}</Badge>
      </header>

      <SettingsCard
        title="Profile picture"
        description="Avatars are generated locally from your initials and a hue — no external image requests."
      >
        <div className="ops-avatar-editor">
          <Avatar
            login={currentUser.login}
            name={draft.name}
            initials={draft.initials}
            hue={draft.hue}
            size="xl"
          />
          <div className="grow">
            <div className="ops-avatar-editor__name">{draft.name || 'Your name'}</div>
            <div className="ops-avatar-editor__meta">
              Generated avatar · hue {draft.hue}° · {draft.initials}
            </div>
          </div>
          <Button
            onClick={() => {
              setAvatarHue(draft.hue);
              setAvatarOpen(true);
            }}
          >
            <Palette /> Change avatar
          </Button>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Personal information"
        description="Real names help reviewers know who they are talking to."
      >
        <div className="ops-form-grid">
          <label className="field">
            <span className="field-label">Display name</span>
            <input
              className={cn('input', !nameValid && 'is-invalid')}
              value={draft.name}
              onChange={(event) => update('name', event.target.value)}
            />
            {!nameValid && <span className="field-hint text-danger">Enter at least 2 characters.</span>}
          </label>
          <label className="field">
            <span className="field-label">Email</span>
            <input
              className={cn('input', !emailValid && 'is-invalid')}
              value={draft.email}
              onChange={(event) => update('email', event.target.value)}
              type="email"
              spellCheck={false}
            />
            <span className="field-hint">Used for notifications and commit attribution. Never shown publicly.</span>
          </label>
          <label className="field">
            <span className="field-label">Company</span>
            <input className="input" value={draft.company} onChange={(event) => update('company', event.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Location</span>
            <input className="input" value={draft.location} onChange={(event) => update('location', event.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Website</span>
            <input
              className="input"
              value={draft.website}
              onChange={(event) => update('website', event.target.value)}
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field-label">Status</span>
            <input
              className="input"
              value={draft.status}
              placeholder="Working across time zones"
              onChange={(event) => update('status', event.target.value)}
            />
          </label>
          <label className="field ops-form-grid__wide">
            <span className="field-label">Bio</span>
            <textarea
              className={cn('textarea', !bioValid && 'is-invalid')}
              rows={3}
              value={draft.bio}
              onChange={(event) => update('bio', event.target.value)}
              maxLength={200}
            />
            <span className="field-hint">
              {draft.bio.length}/200 characters · Markdown is not rendered on profiles.
            </span>
          </label>
        </div>

        <div className="ops-profile-url">
          <span className="ops-muted">Profile URL</span>
          <code className="mono">forge.nimbus.dev/{currentUser.login}</code>
          <CopyButton value={`https://forge.nimbus.dev/${currentUser.login}`} label="Copy profile URL" />
        </div>
      </SettingsCard>

      <div className="ops-savebar">
        <div className={cn('ops-savebar__state', dirty ? 'is-dirty' : 'is-clean')}>
          {dirty ? (
            <>
              <CircleAlert /> You have unsaved changes
            </>
          ) : (
            <>
              <Check /> Profile is up to date
            </>
          )}
        </div>
        <Button onClick={() => setDraft(stored)} disabled={!dirty}>
          Discard
        </Button>
        <Button variant="primary" onClick={save} disabled={!dirty || !nameValid || !emailValid || !bioValid}>
          <Save /> Save profile
        </Button>
      </div>

      <Modal
        open={avatarOpen}
        onClose={() => setAvatarOpen(false)}
        title="Change profile picture"
        description="ForgeLite generates avatars from your initials and a hue. Pick a hue that reads well in both themes."
        footer={
          <>
            <span className="modal-footer__hint">Hue {avatarHue}°</span>
            <Button onClick={() => setAvatarOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setDraft((previous) => ({ ...previous, hue: avatarHue }));
                setAvatarOpen(false);
                pushToast({ title: 'Avatar updated', description: `Hue set to ${avatarHue}°`, variant: 'success' });
              }}
            >
              Use this avatar
            </Button>
          </>
        }
      >
        <div className="ops-avatar-modal">
          <div className="ops-avatar-modal__preview">
            <Avatar
              login={currentUser.login}
              name={draft.name}
              initials={draft.initials}
              hue={avatarHue}
              size="xl"
            />
            <span className="ops-muted">Preview</span>
          </div>
          <label className="field grow">
            <span className="field-label">Avatar hue</span>
            <input
              type="range"
              min={0}
              max={359}
              value={avatarHue}
              onChange={(event) => setAvatarHue(Number(event.target.value))}
              className="ops-range"
              aria-label="Avatar hue"
            />
            <div className="ops-hue-swatches" role="group" aria-label="Suggested hues">
              {[24, 46, 100, 152, 184, 202, 218, 268, 300, 340].map((hue) => (
                <button
                  key={hue}
                  type="button"
                  className={cn('ops-hue-swatch', avatarHue === hue && 'is-active')}
                  style={{ '--swatch-hue': hue } as CSSProperties}
                  onClick={() => setAvatarHue(hue)}
                  aria-label={`Use hue ${hue}`}
                />
              ))}
            </div>
            <span className="field-hint">Same hue across surfaces keeps your commits recognisable.</span>
          </label>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Appearance
 * ------------------------------------------------------------------ */

function AppearanceSection() {
  const { theme, setTheme, pushToast } = useApp();
  const [reduceMotion, setReduceMotion] = useStoredState('forgelite.reduceMotion', false);
  const [density, setDensity] = useStoredState<'comfortable' | 'compact'>('forgelite.density', 'comfortable');
  const [followSystem, setFollowSystem] = useStoredState('forgelite.followSystemTheme', false);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = reduceMotion ? 'true' : 'false';
  }, [reduceMotion]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);

  useEffect(() => {
    if (!followSystem) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => setTheme(media.matches ? 'dark' : 'light');
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [followSystem, setTheme]);

  function pickTheme(next: 'dark' | 'light') {
    setFollowSystem(false);
    setTheme(next);
    pushToast({
      title: `${next === 'dark' ? 'Graphite' : 'Warm paper'} theme active`,
      description: 'The choice is remembered on this device.',
      variant: 'success',
    });
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Appearance</h1>
          <p className="ops-settings-head__desc">
            Tune how the ForgeLite shell reads. Preferences apply immediately and are stored on this device.
          </p>
        </div>
        <Badge variant="muted">{theme === 'dark' ? 'Dark active' : 'Light active'}</Badge>
      </header>

      <SettingsCard
        title="Theme"
        description="Two deliberate themes, both built on the same ember-orange token set."
      >
        <div className="ops-theme-grid">
          <button
            type="button"
            className={cn('ops-theme-card', theme === 'dark' && 'is-active')}
            onClick={() => pickTheme('dark')}
            aria-pressed={theme === 'dark'}
          >
            <span className="ops-theme-preview ops-theme-preview--dark">
              <span className="ops-theme-preview__bar" />
              <span className="ops-theme-preview__line" />
              <span className="ops-theme-preview__line ops-theme-preview__line--short" />
              <span className="ops-theme-preview__accent" />
            </span>
            <span className="ops-theme-card__label">
              <Moon /> Graphite
              {theme === 'dark' && <Check className="ops-theme-card__check" />}
            </span>
            <span className="ops-theme-card__desc">Near-black surfaces, ember accents. Built for long nights.</span>
          </button>
          <button
            type="button"
            className={cn('ops-theme-card', theme === 'light' && 'is-active')}
            onClick={() => pickTheme('light')}
            aria-pressed={theme === 'light'}
          >
            <span className="ops-theme-preview ops-theme-preview--light">
              <span className="ops-theme-preview__bar" />
              <span className="ops-theme-preview__line" />
              <span className="ops-theme-preview__line ops-theme-preview__line--short" />
              <span className="ops-theme-preview__accent" />
            </span>
            <span className="ops-theme-card__label">
              <Sun /> Warm paper
              {theme === 'light' && <Check className="ops-theme-card__check" />}
            </span>
            <span className="ops-theme-card__desc">Warm paper surfaces with crisp ink. Comfortable in daylight.</span>
          </button>
        </div>
        <ToggleRow
          title="Match system appearance"
          description="Follow the operating system's dark or light preference and switch automatically."
          checked={followSystem}
          onChange={(next) => {
            setFollowSystem(next);
            if (next) {
              const media = window.matchMedia('(prefers-color-scheme: dark)');
              setTheme(media.matches ? 'dark' : 'light');
            }
          }}
        />
      </SettingsCard>

      <SettingsCard
        title="Motion and density"
        description="ForgeLite respects reduced motion at the operating-system level too."
      >
        <div className="ops-toggle-list">
          <ToggleRow
            title="Reduce motion"
            description="Disable overlay, toast and route transitions across every ForgeLite surface."
            checked={reduceMotion}
            onChange={(next) => {
              setReduceMotion(next);
              pushToast({
                title: next ? 'Reduced motion enabled' : 'Reduced motion disabled',
                description: next ? 'Animations are now suppressed globally.' : 'Transitions are back to 120–200 ms ease-out.',
                variant: 'info',
              });
            }}
          />
          <div className="ops-toggle-row">
            <div className="ops-toggle-row__copy">
              <div className="ops-toggle-row__title">Interface density</div>
              <div className="ops-toggle-row__desc">
                Compact trims table rows and log spacing on dense operations and settings screens.
              </div>
            </div>
            <SegmentedControl
              value={density}
              onChange={(next) => setDensity(next)}
              ariaLabel="Interface density"
              options={[
                { value: 'comfortable', label: 'Comfortable' },
                { value: 'compact', label: 'Compact' },
              ]}
            />
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Code typography"
        description="Shared across the code viewer, diffs and workflow logs."
      >
        <div className="ops-typography-demo">
          <div className="ops-typography-demo__row">
            <span className="ops-muted">UI</span>
            <span>Inter Variable · 14 px · calibrated for dense metadata</span>
          </div>
          <div className="ops-typography-demo__row">
            <span className="ops-muted">Data</span>
            <span className="mono">JetBrains Mono · 12 px · slashed zero, no ligatures</span>
          </div>
          <div className="ops-typography-demo__row">
            <span className="ops-muted">Sample</span>
            <code className="mono">curl -H "Authorization: Bearer $FORGE_TOKEN" https://forge.nimbus.dev/api/v1/repos</code>
          </div>
        </div>
      </SettingsCard>

      <div className="ops-callout ops-callout--info">
        <Sparkles />
        <div>
          <strong>Preferences are local to this browser.</strong>
          <span>
            Theme, density and motion are stored on this device for the {instanceInfo.name} instance. They are
            not copied to your user record.
          </span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Notifications
 * ------------------------------------------------------------------ */

function NotificationsSection() {
  const { pushToast } = useApp();
  const [prefs, setPrefs] = useStoredState<DeliveryPrefs>('forgelite.notificationPrefs', {
    email: true,
    participating: true,
    mentions: true,
    watching: false,
    ciFailures: true,
    releases: true,
    weeklyDigest: false,
    security: true,
    frequency: 'immediate',
  });
  const [savedAt, setSavedAt] = useState(() => new Date().toISOString());

  function update<K extends keyof DeliveryPrefs>(key: K, value: DeliveryPrefs[K]) {
    setPrefs((previous) => ({ ...previous, [key]: value }));
    setSavedAt(new Date().toISOString());
  }

  const disabled = !prefs.email;

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Notifications</h1>
          <p className="ops-settings-head__desc">
            Choose what reaches your inbox. In-app notifications always include mentions and review
            requests.
          </p>
        </div>
        <span className="ops-settings-head__meta">
          Saved <RelativeTime value={savedAt} />
        </span>
      </header>

      <SettingsCard
        title="Email notifications"
        description={`Delivered via the instance SMTP relay to your account address.`}
      >
        <div className="ops-toggle-list">
          <ToggleRow
            title="Enable email notifications"
            description="Master switch for every email ForgeLite sends you."
            checked={prefs.email}
            onChange={(next) => update('email', next)}
          />
          <ToggleRow
            title="Participating and @mentions"
            description="You are mentioned, assigned, or a thread you replied to gets a new comment."
            checked={prefs.participating}
            onChange={(next) => update('participating', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Mentions only"
            description="Only direct @mentions, nothing else. Overrides the setting above."
            checked={prefs.mentions}
            onChange={(next) => update('mentions', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Repositories you watch"
            description="New pull requests, issues and releases in repositories you watch."
            checked={prefs.watching}
            onChange={(next) => update('watching', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Workflow failures"
            description="A run fails on a branch you pushed or a workflow you maintain."
            checked={prefs.ciFailures}
            onChange={(next) => update('ciFailures', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Releases"
            description="A release is published in a repository you watch or maintain."
            checked={prefs.releases}
            onChange={(next) => update('releases', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Weekly digest"
            description="Monday summary of merged pull requests, failing workflows and review load."
            checked={prefs.weeklyDigest}
            onChange={(next) => update('weeklyDigest', next)}
            disabled={disabled}
            disabledReason="Enable email notifications to configure individual events."
          />
          <ToggleRow
            title="Security alerts"
            description="New SSH keys, tokens created or revoked, and failed sign-in attempts."
            checked={prefs.security}
            onChange={(next) => update('security', next)}
            disabled
            disabledReason="Security alerts are always delivered and cannot be disabled."
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title="Delivery schedule"
        description="How often ForgeLite batches non-urgent email."
      >
        <div className="ops-toggle-row">
          <div className="ops-toggle-row__copy">
            <div className="ops-toggle-row__title">Email digest frequency</div>
            <div className="ops-toggle-row__desc">
              Mentions and security alerts are always delivered immediately, regardless of this setting.
            </div>
          </div>
          <SegmentedControl
            value={prefs.frequency}
            onChange={(next) => {
              update('frequency', next);
              pushToast({
                title: 'Digest frequency updated',
                description:
                  next === 'immediate'
                    ? 'Non-urgent email is delivered as it happens.'
                    : next === 'daily'
                      ? 'Batched into a single 07:00 UTC email.'
                      : 'Batched every Monday at 07:00 UTC.',
                variant: 'info',
              });
            }}
            ariaLabel="Email digest frequency"
            options={[
              { value: 'immediate', label: 'Immediate' },
              { value: 'daily', label: 'Daily' },
              { value: 'weekly', label: 'Weekly' },
            ]}
          />
        </div>
        <div className="ops-notify-test">
          <div>
            <div className="ops-toggle-row__title">Test your notification path</div>
            <div className="ops-toggle-row__desc">
              Sends a sample notification through the in-app toast system immediately.
            </div>
          </div>
          <Button
            size="sm"
            onClick={() =>
              pushToast({
                title: 'Test notification delivered',
                description: 'This is how a workflow failure alert reaches you in-app.',
                variant: 'info',
              })
            }
          >
            <Bell /> Send test notification
          </Button>
        </div>
      </SettingsCard>

      <div className="ops-callout ops-callout--warning">
        <ShieldCheck />
        <div>
          <strong>Your on-call settings live in PagerDuty.</strong>
          <span>
            Production workflow failures page the on-call engineer through the instance-level PagerDuty
            integration. Email is a fallback channel only.
          </span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Personal access tokens
 * ------------------------------------------------------------------ */

function TokensSection() {
  const { tokens, setTokens, pushToast } = useApp();
  const [createOpen, setCreateOpen] = useState(false);
  const [step, setStep] = useState<'form' | 'reveal'>('form');
  const [form, setForm] = useState({ name: '', scopes: ['repo:read'] as string[], expiryDays: 90, customExpiry: '' });
  const [rawToken, setRawToken] = useState('');
  const [createdName, setCreatedName] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<AccessToken | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AccessToken | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const active = tokens.filter((token) => !token.revoked);
  const revoked = tokens.filter((token) => token.revoked);
  const nameValid = form.name.trim().length >= 3 && form.name.trim().length <= 48;
  const scopesValid = form.scopes.length > 0;

  useEffect(() => {
    if (!createOpen) return;
    setStep('form');
    setRawToken('');
    setRevealed(false);
    setAcknowledged(false);
    setForm({ name: '', scopes: ['repo:read'], expiryDays: 90, customExpiry: '' });
    const timer = window.setTimeout(() => nameRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [createOpen]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        nameRef.current?.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  function toggleScope(scope: string) {
    setForm((previous) => ({
      ...previous,
      scopes: previous.scopes.includes(scope)
        ? previous.scopes.filter((item) => item !== scope)
        : [...previous.scopes, scope],
    }));
  }

  function toggleGroup(group: TokenScopeGroup) {
    const ids = group.scopes.map((scope) => scope.id);
    const allSelected = ids.every((id) => form.scopes.includes(id));
    setForm((previous) => ({
      ...previous,
      scopes: allSelected
        ? previous.scopes.filter((scope) => !ids.includes(scope))
        : Array.from(new Set([...previous.scopes, ...ids])),
    }));
  }

  function createToken() {
    if (!nameValid || !scopesValid) return;
    const raw = generatePatValue();
    const expiresAt =
      form.expiryDays > 0 ? new Date(Date.now() + form.expiryDays * 86_400_000).toISOString() : undefined;
    const token: AccessToken = {
      id: uid('tok'),
      name: form.name.trim(),
      prefix: raw.slice(0, 12),
      scopes: form.scopes,
      createdAt: new Date().toISOString(),
      expiresAt,
    };
    setTokens((previous) => [token, ...previous]);
    setRawToken(raw);
    setCreatedName(token.name);
    setStep('reveal');
    pushToast({
      title: 'Token created',
      description: `${token.name} · ${token.scopes.length} ${plural(token.scopes.length, 'scope')} · shown once`,
      variant: 'success',
    });
  }

  function revokeToken() {
    if (!revokeTarget) return;
    setTokens((previous) =>
      previous.map((token) => (token.id === revokeTarget.id ? { ...token, revoked: true } : token)),
    );
    pushToast({
      title: `Token revoked: ${revokeTarget.name}`,
      description: `${revokeTarget.prefix}… can no longer authenticate. Revocation is immediate.`,
      variant: 'danger',
    });
    setRevokeTarget(null);
  }

  function deleteToken() {
    if (!deleteTarget) return;
    setTokens((previous) => previous.filter((token) => token.id !== deleteTarget.id));
    pushToast({ title: 'Token deleted', description: 'The revoked token was removed from your account.', variant: 'info' });
    setDeleteTarget(null);
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Personal access tokens</h1>
          <p className="ops-settings-head__desc">
            Tokens authenticate scripts, editors and CI against the {instanceInfo.name} API and Git remote.
            Treat them like passwords — scope them narrowly and rotate them regularly.
          </p>
        </div>
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <Plus /> Create token
        </Button>
      </header>

      <div className="ops-token-summary">
        <div>
          <span className="ops-token-summary__value">{active.length}</span>
          <span className="ops-muted">active {plural(active.length, 'token')}</span>
        </div>
        <div>
          <span className="ops-token-summary__value">{revoked.length}</span>
          <span className="ops-muted">revoked</span>
        </div>
        <div>
          <span className="ops-token-summary__value">
            {active.reduce((sum, token) => sum + token.scopes.length, 0)}
          </span>
          <span className="ops-muted">granted scopes</span>
        </div>
        <div className="spacer" />
        <span className="ops-muted">
          <Shield /> Token values are hashed with Argon2id at rest. ForgeLite can only show them once.
        </span>
      </div>

      <SettingsCard
        title="Tokens"
        description={`${tokens.length} ${plural(tokens.length, 'token')} on this account. Last used timestamps update within a minute.`}
      >
        {tokens.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No personal access tokens"
            body="Create a token to authenticate the nimbus CLI, your editor or a script against this self-hosted instance."
            actions={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                <Plus /> Create token
              </Button>
            }
          />
        ) : (
          <div className="ops-tokens">
            {[...active, ...revoked].map((token) => (
              <div className={cn('ops-token', token.revoked && 'is-revoked')} key={token.id}>
                <div className="ops-token__main">
                  <div className="ops-token__title">
                    <KeyRound />
                    <span>{token.name}</span>
                    {token.revoked && <Badge variant="muted">Revoked</Badge>}
                    {token.expiresAt && !token.revoked && <ExpiryBadge expiresAt={token.expiresAt} />}
                  </div>
                  <div className="ops-token__prefix">
                    <code className="mono">{token.prefix}••••••••••••</code>
                    <CopyButton value={`${token.prefix}********`} label="Copy token prefix" />
                  </div>
                  <div className="ops-token__scopes">
                    {token.scopes.slice(0, 3).map((scope) => (
                      <span className="ops-event-chip mono" key={scope}>
                        {scope}
                      </span>
                    ))}
                    {token.scopes.length > 3 && (
                      <span className="ops-event-chip mono" title={token.scopes.slice(3).join(', ')}>
                        +{token.scopes.length - 3}
                      </span>
                    )}
                  </div>
                  <div className="ops-token__meta">
                    <span>
                      Created <RelativeTime value={token.createdAt} />
                    </span>
                    <span>
                      {token.revoked ? (
                        <>Revoked tokens cannot authenticate</>
                      ) : token.lastUsedAt ? (
                        <>Last used <RelativeTime value={token.lastUsedAt} /></>
                      ) : (
                        'Never used'
                      )}
                    </span>
                    {token.expiresAt && (
                      <span>
                        <Clock3 /> <ExpiryLabel expiresAt={token.expiresAt} />
                      </span>
                    )}
                  </div>
                </div>
                <div className="ops-token__actions">
                  {token.revoked ? (
                    <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(token)}>
                      <Trash2 /> Delete
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" className="ops-danger-ghost" onClick={() => setRevokeTarget(token)}>
                      <X /> Revoke
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsCard>

      <div className="ops-callout ops-callout--warning">
        <Fingerprint />
        <div>
          <strong>Prefer short-lived tokens and fine-grained scopes.</strong>
          <span>
            The <code className="mono">repo:admin</code> and <code className="mono">org:admin</code> scopes
            can change access and webhook configuration. Audit events record every token creation and
            revocation.
          </span>
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="lg"
        title={step === 'form' ? 'Create personal access token' : 'Copy your new token'}
        description={
          step === 'form'
            ? 'Choose a name that tells future-you where the token is used, then grant only the scopes the integration needs.'
            : 'This is the only time ForgeLite will display the token. Store it in your password manager or CI secret store.'
        }
        footer={
          step === 'form' ? (
            <>
              <span className="modal-footer__hint">
                {form.scopes.length} {plural(form.scopes.length, 'scope')} ·{' '}
                {form.expiryDays > 0 ? `${form.expiryDays} day expiry` : 'no expiry'}
              </span>
              <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button variant="primary" disabled={!nameValid || !scopesValid} onClick={createToken}>
                <KeyRound /> Generate token
              </Button>
            </>
          ) : (
            <>
              <span className="modal-footer__hint">{createdName}</span>
              <Button
                variant="primary"
                disabled={!acknowledged}
                title={!acknowledged ? 'Acknowledge that you stored the token first.' : undefined}
                onClick={() => setCreateOpen(false)}
              >
                Done
              </Button>
            </>
          )
        }
      >
        {step === 'form' ? (
          <div className="ops-form">
            <label className="field">
              <span className="field-label">Token name</span>
              <input
                ref={nameRef}
                className={cn('input', form.name.length > 0 && !nameValid && 'is-invalid')}
                value={form.name}
                placeholder="nimbus-cli · work laptop"
                onChange={(event) => setForm((previous) => ({ ...previous, name: event.target.value }))}
                maxLength={60}
              />
              <span className="field-hint">
                {nameValid ? `${form.name.trim().length}/48 characters` : 'Between 3 and 48 characters.'}
              </span>
            </label>

            <label className="field">
              <span className="field-label">Expiration</span>
              <select
                className="select"
                value={form.expiryDays}
                onChange={(event) =>
                  setForm((previous) => ({ ...previous, expiryDays: Number(event.target.value) }))
                }
              >
                <option value={30}>30 days</option>
                <option value={60}>60 days</option>
                <option value={90}>90 days</option>
                <option value={0}>No expiration (not recommended)</option>
              </select>
              <span className="field-hint">
                Expired tokens are disabled automatically. You receive an email 7 days before expiry.
              </span>
            </label>

            <div className="field">
              <div className="ops-scope-head">
                <span className="field-label">Scopes</span>
                <span className="ops-muted">{form.scopes.length} selected</span>
              </div>
              <div className="ops-scope-groups">
                {tokenScopeGroups.map((group) => {
                  const groupIds = group.scopes.map((scope) => scope.id);
                  const selected = groupIds.filter((id) => form.scopes.includes(id)).length;
                  return (
                    <div className="ops-scope-group" key={group.id}>
                      <div className="ops-scope-group__head">
                        <div>
                          <div className="ops-scope-group__title">{group.label}</div>
                          <div className="ops-scope-group__desc">{group.description}</div>
                        </div>
                        <button type="button" className="ops-link-button" onClick={() => toggleGroup(group)}>
                          {selected === groupIds.length ? 'Clear group' : 'Select all'}
                        </button>
                      </div>
                      {group.scopes.map((scope) => (
                        <label
                          className={cn('ops-scope', form.scopes.includes(scope.id) && 'is-selected')}
                          key={scope.id}
                        >
                          <input
                            type="checkbox"
                            checked={form.scopes.includes(scope.id)}
                            onChange={() => toggleScope(scope.id)}
                          />
                          <span className="ops-scope__copy">
                            <code className="mono">{scope.label}</code>
                            <span>{scope.description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="ops-token-reveal">
            <div className="ops-callout ops-callout--warning">
              <EyeOff />
              <div>
                <strong>Copy this token now — it will not be shown again.</strong>
                <span>
                  ForgeLite stores only an Argon2id hash. If you lose the value, revoke the token and create a
                  new one.
                </span>
              </div>
            </div>
            <div className={cn('ops-token-value', !revealed && 'is-masked')}>
              <code className="mono">{revealed ? rawToken : `${rawToken.slice(0, 12)}${'•'.repeat(24)}`}</code>
              <div className="ops-token-value__actions">
                <button type="button" className="ops-link-button" onClick={() => setRevealed((previous) => !previous)}>
                  {revealed ? <EyeOff /> : <Eye />}
                  {revealed ? 'Hide' : 'Reveal'}
                </button>
                <CopyButton value={rawToken} label="Copy token" copiedLabel="Token copied" showLabel />
              </div>
            </div>
            <div className="ops-token-example">
              <span className="ops-muted">Use it with the ForgeLite API</span>
              <pre className="mono">{`curl -H "Authorization: Bearer ${revealed ? rawToken : '<token>'}" \\
  https://forge.nimbus.dev/api/v1/user`}</pre>
            </div>
            <label className="checkbox ops-token-ack">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              I have stored this token somewhere safe
            </label>
            <span className="field-hint">
              The token is already active. Closing this dialog without copying means you must revoke and
              recreate it.
            </span>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title={revokeTarget ? `Revoke ${revokeTarget.name}?` : 'Revoke token'}
        description="Any script or integration using this token will immediately fail to authenticate. This cannot be undone."
        footer={
          <>
            <Button onClick={() => setRevokeTarget(null)}>Keep token</Button>
            <Button variant="danger" onClick={revokeToken}>
              <X /> Revoke token
            </Button>
          </>
        }
      >
        <div className="ops-callout ops-callout--danger">
          <CircleAlert />
          <div>
            <strong>{revokeTarget?.prefix}••••••••••••</strong>
            <span>
              {revokeTarget?.scopes.length} granted {plural(revokeTarget?.scopes.length ?? 0, 'scope')}. You can
              create a replacement token immediately after revoking.
            </span>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete revoked token?"
        description="This permanently removes the token record and its audit metadata summary from your settings."
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" onClick={deleteToken}>
              <Trash2 /> Delete token
            </Button>
          </>
        }
      >
        <p className="ops-muted">
          {deleteTarget?.name} · created <RelativeTime value={deleteTarget?.createdAt ?? new Date().toISOString()} />
        </p>
      </Modal>
    </div>
  );
}

function ExpiryBadge({ expiresAt }: { expiresAt: string }) {
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return <Badge variant="danger">Expired</Badge>;
  if (days <= 14) return <Badge variant="warning">Expires in {days}d</Badge>;
  return <Badge variant="muted">Expires in {Math.round(days / 30)} mo</Badge>;
}
