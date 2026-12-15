import { useEffect, useMemo, useState } from 'react';
import { Check, CircleAlert, Save, UserRound } from 'lucide-react';
import type { ForgeLiteUser, UserSettings } from '@forgelite/shared';
import { Badge, Button, Skeleton } from '../../components/ui';
import { SettingsCard } from '../../components/ops/primitives';
import { cn } from '../../lib/utils';
import { ApiError } from '../api';
import { LiveErrorCard, LiveFormError, type LivePushToast } from '../live-ui';
import { fetchUserSettings, updateUserSettings } from './settings-api';
import {
  PROFILE_LIMITS,
  buildProfilePatch,
  draftFromSettings,
  hasProfileErrors,
  hasProfilePatch,
  isProfileDirty,
  pickProfileFieldErrors,
  validateProfileDraft,
  type ProfileDraft,
  type ProfileField,
  type ProfileFieldErrors,
} from './settings-format';

/**
 * Profile editor backed by `GET/PATCH /api/settings/profile`.
 *
 * The form only sends the fields the user actually changed (the shared update
 * contract is partial), surfaces BFF `fieldErrors` inline, and keeps a local
 * “last saved” snapshot so Discard is a true rollback.
 */

type ProfileLoadState =
  | { status: 'loading' }
  | { status: 'ready'; settings: UserSettings }
  | { status: 'error'; error: unknown };

function ProfileSkeleton() {
  return (
    <div className="ops-settings-content" aria-busy="true" aria-label="Loading profile settings">
      <header className="ops-settings-head">
        <div>
          <Skeleton width={180} height={18} />
          <Skeleton width="62%" height={10} style={{ marginTop: 10 }} />
        </div>
      </header>
      <div className="card ops-card">
        <div className="ops-card__body">
          <div className="ops-form-grid">
            <Skeleton height={34} />
            <Skeleton height={34} />
            <Skeleton height={34} />
            <Skeleton height={34} />
          </div>
        </div>
      </div>
      <div className="card ops-card" style={{ marginTop: 14 }}>
        <div className="ops-card__body">
          <Skeleton height={80} />
        </div>
      </div>
    </div>
  );
}

export function LiveProfileSection({
  user,
  pushToast,
}: {
  user: ForgeLiteUser;
  pushToast: LivePushToast;
}) {
  const [state, setState] = useState<ProfileLoadState>({ status: 'loading' });
  const [reloadId, setReloadId] = useState(0);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [touched, setTouched] = useState<Partial<Record<ProfileField, boolean>>>({});
  const [serverFieldErrors, setServerFieldErrors] = useState<ProfileFieldErrors>({});
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    setSaveError(null);
    setServerFieldErrors({});
    fetchUserSettings(controller.signal)
      .then((settings) => {
        if (!active) return;
        setState({ status: 'ready', settings });
        setDraft(draftFromSettings(settings));
        setTouched({});
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadId]);

  const settings = state.status === 'ready' ? state.settings : null;
  const clientErrors = useMemo(
    () => (draft ? validateProfileDraft(draft) : {}),
    [draft],
  );
  const dirty = settings !== null && draft !== null && isProfileDirty(settings, draft);

  function fieldError(field: ProfileField): string | undefined {
    return serverFieldErrors[field] ?? (touched[field] ? clientErrors[field] : undefined);
  }

  function updateField(field: ProfileField, value: string) {
    setDraft((previous) => (previous ? { ...previous, [field]: value } : previous));
    setTouched((previous) => ({ ...previous, [field]: true }));
    setServerFieldErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function discard() {
    if (!settings) return;
    setDraft(draftFromSettings(settings));
    setTouched({});
    setServerFieldErrors({});
    setSaveError(null);
  }

  async function save() {
    if (!draft || !settings || saving) return;
    setTouched({
      fullName: true,
      bio: true,
    
      location: true,
      website: true,
    });
    const errors = validateProfileDraft(draft);
    if (hasProfileErrors(errors)) return;
    const patch = buildProfilePatch(settings, draft);
    if (!hasProfilePatch(patch)) return;

    setSaving(true);
    setSaveError(null);
    setServerFieldErrors({});
    try {
      const updated = await updateUserSettings(patch);
      const next: UserSettings = updated ?? { ...settings, ...patch };
      setState({ status: 'ready', settings: next });
      setDraft(draftFromSettings(next));
      setTouched({});
      pushToast({
        title: 'Profile saved',
        description: 'Your public profile was updated on this instance.',
        variant: 'success',
      });
    } catch (error) {
      if (error instanceof ApiError) {
        setServerFieldErrors(pickProfileFieldErrors(error.fieldErrors));
      }
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  }

  if (state.status === 'loading') return <ProfileSkeleton />;
  if (state.status === 'error') {
    return (
      <LiveErrorCard
        title="Couldn’t load your profile"
        error={state.error}
        onRetry={() => setReloadId((value) => value + 1)}
        hint={
          <span>
            Loaded from <span className="mono">GET /api/settings/profile</span>. Session or
            upstream Forgejo errors are shown above.
          </span>
        }
      />
    );
  }

  if (!draft) return <ProfileSkeleton />;

  const fullNameError = fieldError('fullName');
  const bioError = fieldError('bio');
  const locationError = fieldError('location');
  const websiteError = fieldError('website');

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Public profile</h1>
          <p className="ops-settings-head__desc">
            This information appears next to your commits, pull requests and comments on this
            instance. Changes are saved to Forgejo.
          </p>
        </div>
        <Badge variant="accent">Live · Forgejo</Badge>
      </header>

      <SettingsCard
        title="Identity"
        description="Your login and email come from the identity provider and cannot be edited here."
      >
        <div className="ops-form-grid">
          <label className="field">
            <span className="field-label">Full name</span>
            <input
              className={cn('input', fullNameError && 'is-invalid')}
              value={draft.fullName}
              onChange={(event) => updateField('fullName', event.target.value)}
              maxLength={PROFILE_LIMITS.fullName}
              autoComplete="name"
              aria-invalid={Boolean(fullNameError)}
            />
            <span className={cn('field-hint', fullNameError && 'text-danger')}>
              {fullNameError ?? `${draft.fullName.trim().length}/${PROFILE_LIMITS.fullName} characters.`}
            </span>
          </label>
          <label className="field">
            <span className="field-label">Username</span>
            <input className="input" value={`@${user.login}`} readOnly disabled />
            <span className="field-hint">Managed by Forgejo — this cannot be changed.</span>
          </label>
          <label className="field">
            <span className="field-label">Email</span>
            <input
              className="input"
              value={
                state.settings.email ??
                user.email ??
                'Not provided by the identity provider'
              }
              readOnly
              disabled
            />
            <span className="field-hint">Used for notifications and commit attribution.</span>
          </label>
          <label className="field">
            <span className="field-label">Profile URL</span>
            <input className="input mono" value={`/users/${user.login}`} readOnly disabled />
            <span className="field-hint">Your public profile on this instance.</span>
          </label>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Personal information"
        description="Optional details that help other people recognise you in reviews and issue threads."
      >
        <div className="ops-form-grid">
          <label className="field">
            <span className="field-label">Location</span>
            <input
              className={cn('input', locationError && 'is-invalid')}
              value={draft.location}
              onChange={(event) => updateField('location', event.target.value)}
              maxLength={PROFILE_LIMITS.location}
              autoComplete="address-level2"
              aria-invalid={Boolean(locationError)}
            />
            {locationError && <span className="field-hint text-danger">{locationError}</span>}
          </label>
          <label className="field">
            <span className="field-label">Website</span>
            <input
              className={cn('input', websiteError && 'is-invalid')}
              value={draft.website}
              onChange={(event) => updateField('website', event.target.value)}
              maxLength={PROFILE_LIMITS.website}
              placeholder="https://example.com"
              spellCheck={false}
              aria-invalid={Boolean(websiteError)}
            />
            <span className={cn('field-hint', websiteError && 'text-danger')}>
              {websiteError ?? 'Optional — a full http(s) URL or a bare domain.'}
            </span>
          </label>
          <label className="field ops-form-grid__wide">
            <span className="field-label">Bio</span>
            <textarea
              className={cn('textarea', bioError && 'is-invalid')}
              rows={3}
              value={draft.bio}
              onChange={(event) => updateField('bio', event.target.value)}
              maxLength={PROFILE_LIMITS.bio}
              aria-invalid={Boolean(bioError)}
            />
            <span className={cn('field-hint', bioError && 'text-danger')}>
              {bioError ?? `${draft.bio.length}/${PROFILE_LIMITS.bio} characters · plain text.`}
            </span>
          </label>
        </div>
      </SettingsCard>

      <LiveFormError error={saveError} />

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
        <Button onClick={discard} disabled={!dirty || saving}>
          Discard
        </Button>
        <Button
          variant="primary"
          onClick={() => void save()}
          loading={saving}
          disabled={!dirty}
        >
          <Save /> Save profile
        </Button>
      </div>

      <p className="live-settings-foot">
        <UserRound aria-hidden="true" /> Changes are attributed to <strong>{user.login}</strong> on
        this self-hosted instance.
      </p>
    </div>
  );
}
