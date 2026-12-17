import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  CircleAlert,
  GitBranch,
  Globe2,
  Info,
  Lock,
  RefreshCw,
  Save,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import type {
  RepoBranchSummary,
  RepoGeneralSettings,
  RepoGeneralSettingsResponse,
} from '@opengit/shared';
import { Badge, Button, Modal, RelativeTime, Skeleton } from '../../components/ui';
import { SettingsCard, ToggleRow } from '../../components/ops/primitives';
import { cn } from '../../lib/utils';
import { ApiError, errorMessage } from '../api';
import {
  LiveErrorCard,
  LiveFormError,
  type LivePushToast,
} from '../live-ui';
import {
  deleteRepository,
  fetchRepoGeneralSettings,
  updateRepoGeneralSettings,
} from './repos-api';
import {
  REPO_DESCRIPTION_MAX_LENGTH,
  REPO_WEBSITE_MAX_LENGTH,
  buildArchiveRepositoryRequest,
  buildRepoGeneralSettingsPatch,
  generalSettingsDraft,
  hasRepoGeneralSettingsFieldErrors,
  hasRepoGeneralSettingsPatch,
  isRepoGeneralSettingsDirty,
  pickRepoGeneralSettingsFieldErrors,
  repoBranchOptions,
  validateRepoGeneralSettingsDraft,
  type RepoGeneralSettingsDraft,
  type RepoGeneralSettingsFieldErrors,
} from './repo-management-format';
import '../../styles/ops.css';
import './live-repos.css';

/**
 * General repository settings backed by
 * `GET/PATCH /api/repos/:owner/:repo/settings`.
 *
 * The form sends only changed fields, maps BFF `fieldErrors` inline and
 * applies the authoritative response (settings plus branches) after saving.
 * Admin-only actions are disabled for read-only viewers, but the current
 * configuration is still rendered so they can see what is set.
 */

export interface GeneralSettingsSectionProps {
  owner: string;
  repo: string;
  pushToast: LivePushToast;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; data: RepoGeneralSettingsResponse }
  | { status: 'error'; error: unknown };

type TextField = 'description' | 'website' | 'defaultBranch';

function GeneralSettingsSkeleton() {
  return (
    <div
      className="ops-settings-content"
      aria-busy="true"
      aria-label="Loading repository settings"
    >
      <header className="ops-settings-head">
        <div>
          <Skeleton width={170} height={10} />
          <Skeleton width={130} height={18} style={{ marginTop: 9 }} />
          <Skeleton width="62%" height={10} style={{ marginTop: 10 }} />
          <Skeleton width={240} height={18} style={{ marginTop: 12 }} />
        </div>
      </header>
      {[0, 1].map((index) => (
        <div className="card ops-card live-repo-settings__skeleton-card" key={index}>
          <div className="ops-card__body">
            <Skeleton width={150} height={11} />
            <Skeleton width="44%" height={9} style={{ marginTop: 8 }} />
            <Skeleton height={34} style={{ marginTop: 16 }} />
            <Skeleton height={34} style={{ marginTop: 12 }} />
          </div>
        </div>
      ))}
      <Skeleton height={50} />
    </div>
  );
}

export function GeneralSettingsSection({
  owner,
  repo,
  pushToast,
}: GeneralSettingsSectionProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadId, setReloadId] = useState(0);
  const [draft, setDraft] = useState<RepoGeneralSettingsDraft | null>(null);
  const [touched, setTouched] = useState<Partial<Record<TextField, boolean>>>({});
  const [serverFieldErrors, setServerFieldErrors] =
    useState<RepoGeneralSettingsFieldErrors>({});
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const [archiveTarget, setArchiveTarget] = useState<boolean | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<unknown>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    setDraft(null);
    setTouched({});
    setServerFieldErrors({});
    setSaveError(null);
    setArchiveTarget(null);
    setArchiveError(null);
    setDeleteOpen(false);
    setDeleteConfirm('');
    setDeleteError(null);
    fetchRepoGeneralSettings(owner, repo, controller.signal)
      .then((response) => {
        if (!active) return;
        setState({ status: 'ready', data: response });
        setDraft(generalSettingsDraft(response.settings));
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, reloadId]);

  const settings: RepoGeneralSettings | null =
    state.status === 'ready' ? state.data.settings : null;
  const branches: RepoBranchSummary[] = state.status === 'ready' ? state.data.branches : [];
  const canAdmin = settings?.canAdmin ?? false;
  const archived = settings?.archived ?? false;

  const clientErrors = useMemo(
    () => (draft ? validateRepoGeneralSettingsDraft(draft) : {}),
    [draft],
  );
  const clientInvalid = hasRepoGeneralSettingsFieldErrors(clientErrors);
  const dirty = settings !== null && draft !== null && isRepoGeneralSettingsDirty(settings, draft);
  const branchOptions = useMemo(
    () =>
      settings
        ? repoBranchOptions(settings, branches, draft?.defaultBranch)
        : draft?.defaultBranch
          ? [draft.defaultBranch]
          : [],
    [settings, branches, draft?.defaultBranch],
  );

  function reload() {
    setReloadId((value) => value + 1);
  }

  function fieldError(field: TextField): string | undefined {
    return (
      serverFieldErrors[field] ??
      (touched[field] ? clientErrors[field] : undefined)
    );
  }

  function updateField<K extends keyof RepoGeneralSettingsDraft>(
    key: K,
    value: RepoGeneralSettingsDraft[K],
  ) {
    if (!canAdmin) return;
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
    setSaveError(null);
    if (key === 'description' || key === 'website' || key === 'defaultBranch') {
      setTouched((previous) => ({ ...previous, [key]: true }));
    }
    setServerFieldErrors((previous) => {
      const next = { ...previous };
      let changed = false;
      if (key === 'description' || key === 'website' || key === 'defaultBranch') {
        const textKey: TextField = key;
        if (next[textKey]) {
          delete next[textKey];
          changed = true;
        }
      } else if (key === 'private') {
        if (next.visibility) {
          delete next.visibility;
          changed = true;
        }
      } else if (key === 'hasIssues') {
        if (next.issues) {
          delete next.issues;
          changed = true;
        }
      } else if (key === 'hasPullRequests') {
        if (next.pullRequests) {
          delete next.pullRequests;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }

  function discard() {
    if (!settings || !canAdmin || saving) return;
    setDraft(generalSettingsDraft(settings));
    setTouched({});
    setServerFieldErrors({});
    setSaveError(null);
  }

  async function save() {
    if (!settings || !draft || saving || archiving || deleting || !canAdmin) return;
    setTouched({ description: true, website: true, defaultBranch: true });
    const errors = validateRepoGeneralSettingsDraft(draft);
    if (hasRepoGeneralSettingsFieldErrors(errors)) {
      const firstId = errors.description
        ? 'repo-settings-description'
        : errors.website
          ? 'repo-settings-website'
          : errors.defaultBranch
            ? 'repo-settings-branch'
            : null;
      if (firstId) document.getElementById(firstId)?.focus();
      return;
    }
    const patch = buildRepoGeneralSettingsPatch(settings, draft);
    if (!hasRepoGeneralSettingsPatch(patch)) return;

    setSaving(true);
    setSaveError(null);
    setServerFieldErrors({});
    try {
      const updated = await updateRepoGeneralSettings(owner, repo, patch);
      setState({ status: 'ready', data: updated });
      setDraft(generalSettingsDraft(updated.settings));
      setTouched({});
      pushToast({
        title: 'Settings saved',
        description: `${updated.settings.fullName} was updated in Forgejo.`,
        variant: 'success',
      });
    } catch (error) {
      if (error instanceof ApiError) {
        const mapped = pickRepoGeneralSettingsFieldErrors(error.fieldErrors);
        setServerFieldErrors(mapped.fields);
        setSaveError(
          mapped.form ? new Error(`${errorMessage(error)} ${mapped.form}`.trim()) : error,
        );
      } else {
        setSaveError(error);
      }
    } finally {
      setSaving(false);
    }
  }

  function openArchive(nextArchived: boolean) {
    setArchiveError(null);
    setArchiveTarget(nextArchived);
  }

  function closeArchive() {
    if (archiving) return;
    setArchiveTarget(null);
    setArchiveError(null);
  }

  async function confirmArchive() {
    if (archiveTarget === null || archiving || saving || deleting || !settings) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      const updated = await updateRepoGeneralSettings(
        owner,
        repo,
        buildArchiveRepositoryRequest(archiveTarget),
      );
      /* Preserve unsaved form edits; only refresh the draft when it is clean. */
      const hasUnsaved = draft !== null && isRepoGeneralSettingsDirty(settings, draft);
      setState({ status: 'ready', data: updated });
      if (!hasUnsaved) setDraft(generalSettingsDraft(updated.settings));
      setArchiveTarget(null);
      pushToast({
        title: archiveTarget ? 'Repository archived' : 'Repository unarchived',
        description: archiveTarget
          ? 'It is now read-only for most users. Unarchive it from the danger zone to restore write access.'
          : 'Normal read and write access is restored.',
        variant: 'success',
      });
    } catch (error) {
      setArchiveError(error);
    } finally {
      setArchiving(false);
    }
  }

  function openDelete() {
    if (!canAdmin) return;
    setDeleteConfirm('');
    setDeleteError(null);
    setDeleteOpen(true);
  }

  function closeDelete() {
    if (deleting) return;
    setDeleteOpen(false);
    setDeleteConfirm('');
    setDeleteError(null);
  }

  async function confirmDelete() {
    if (!settings || deleting || saving || archiving || !canAdmin) return;
    if (deleteConfirm !== settings.fullName) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteRepository(owner, repo, { confirm: deleteConfirm });
      window.location.assign('/');
    } catch (error) {
      setDeleteError(error);
    } finally {
      setDeleting(false);
    }
  }

  if (state.status === 'loading') return <GeneralSettingsSkeleton />;
  if (state.status === 'error') {
    return (
      <LiveErrorCard
        title="Couldn’t load the repository settings"
        error={state.error}
        onRetry={reload}
        hint={
          <span>
            Loaded from{' '}
            <span className="mono">
              GET /api/repos/{owner}/{repo}/settings
            </span>
            . Session or upstream Forgejo errors are shown above.
          </span>
        }
      />
    );
  }
  if (!settings || !draft) return <GeneralSettingsSkeleton />;

  const descriptionError = fieldError('description');
  const websiteError = fieldError('website');
  const branchError = fieldError('defaultBranch');
  const visibilityError = serverFieldErrors.visibility;
  const issuesError = serverFieldErrors.issues;
  const pullRequestsError = serverFieldErrors.pullRequests;
  const makingPublic = settings.private && !draft.private;
  const formDisabled = !canAdmin || saving;

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <div className="live-repo-settings__eyebrow">
            <GitBranch aria-hidden="true" />
            <span className="mono">{settings.fullName}</span>
          </div>
          <h1 className="ops-settings-head__title">General</h1>
          <p className="ops-settings-head__desc">
            Update the repository description, visibility, default branch and features. Changes
            are written to Forgejo and take effect for everyone with access.
          </p>
          <div className="live-repo-settings__badges">
            <Badge variant={settings.private ? 'muted' : 'info'}>
              {settings.private ? 'Private' : 'Public'}
            </Badge>
            {archived && <Badge variant="warning">Archived</Badge>}
            {!canAdmin && <Badge variant="muted">Read-only</Badge>}
            <span className="live-repo-settings__default">
              <GitBranch aria-hidden="true" /> Default branch{' '}
              <code className="mono">{settings.defaultBranch}</code>
            </span>
          </div>
        </div>
        <div className="ops-settings-head__meta">
          {settings.updatedAt ? (
            <>
              Updated <RelativeTime value={settings.updatedAt} />
            </>
          ) : null}
        </div>
      </header>

      {!canAdmin && (
        <div className="ops-callout ops-callout--warning" role="status">
          <Lock />
          <div>
            <strong>Read-only</strong>
            <span>
              You need repository admin access to change these settings. You can review the
              current configuration, but editing, saving, archiving and deleting are disabled.
            </span>
          </div>
        </div>
      )}

      {archived && (
        <div className="ops-callout ops-callout--warning" role="status">
          <Archive />
          <div>
            <strong>This repository is archived</strong>
            <span>
              It is read-only for most users.{' '}
              {canAdmin
                ? 'You can still update these settings and unarchive it from the danger zone below.'
                : 'An administrator can unarchive it.'}
            </span>
          </div>
        </div>
      )}

      <SettingsCard
        title="Repository details"
        description="Shown in repository lists, search results and the repository sidebar."
      >
        <div className="ops-form-grid">
          <div className="field ops-form-grid__wide">
            <label className="field-label" htmlFor="repo-settings-description">
              Description
            </label>
            <textarea
              id="repo-settings-description"
              className={cn('textarea', descriptionError && 'is-invalid')}
              value={draft.description}
              onChange={(event) => updateField('description', event.target.value)}
              rows={3}
              maxLength={REPO_DESCRIPTION_MAX_LENGTH}
              disabled={formDisabled}
              aria-invalid={Boolean(descriptionError)}
              aria-describedby={
                descriptionError
                  ? 'repo-settings-description-error'
                  : 'repo-settings-description-hint'
              }
            />
            <span
              id={
                descriptionError
                  ? 'repo-settings-description-error'
                  : 'repo-settings-description-hint'
              }
              className={cn('field-hint', descriptionError && 'text-danger')}
            >
              {descriptionError ??
                `${draft.description.length}/${REPO_DESCRIPTION_MAX_LENGTH} characters · leave empty to remove the description.`}
            </span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="repo-settings-website">
              Website
            </label>
            <input
              id="repo-settings-website"
              className={cn('input', websiteError && 'is-invalid')}
              value={draft.website}
              onChange={(event) => updateField('website', event.target.value)}
              placeholder="https://example.com"
              maxLength={REPO_WEBSITE_MAX_LENGTH}
              spellCheck={false}
              autoComplete="off"
              disabled={formDisabled}
              aria-invalid={Boolean(websiteError)}
              aria-describedby={
                websiteError ? 'repo-settings-website-error' : 'repo-settings-website-hint'
              }
            />
            <span
              id={websiteError ? 'repo-settings-website-error' : 'repo-settings-website-hint'}
              className={cn('field-hint', websiteError && 'text-danger')}
            >
              {websiteError ??
                'Optional — a full http:// or https:// URL. Leave empty to remove the website.'}
            </span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="repo-settings-branch">
              Default branch
            </label>
            <select
              id="repo-settings-branch"
              className={cn('select', branchError && 'is-invalid')}
              value={draft.defaultBranch}
              onChange={(event) => updateField('defaultBranch', event.target.value)}
              disabled={formDisabled || branches.length === 0}
              aria-invalid={Boolean(branchError)}
              aria-describedby={
                branchError ? 'repo-settings-branch-error' : 'repo-settings-branch-hint'
              }
            >
              {branchOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                  {name === settings.defaultBranch ? ' (current)' : ''}
                </option>
              ))}
            </select>
            <span
              id={branchError ? 'repo-settings-branch-error' : 'repo-settings-branch-hint'}
              className={cn('field-hint', branchError && 'text-danger')}
            >
              {branchError ??
                (branches.length === 0
                  ? 'This repository has no branches yet — the default branch is established by the first push.'
                  : 'Clones and new pull requests target this branch by default. Changing it affects future clones and pull requests.')}
            </span>
          </div>

          <div className="field ops-form-grid__wide">
            <span className="field-label" id="repo-settings-visibility-label">
              Visibility
            </span>
            <div
              className="live-visibility-grid"
              role="radiogroup"
              aria-labelledby="repo-settings-visibility-label"
            >
              <label
                className={cn(
                  'live-visibility-option',
                  draft.private && 'is-selected',
                  formDisabled && 'is-disabled',
                )}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name="repo-settings-visibility"
                  value="private"
                  checked={draft.private}
                  onChange={() => updateField('private', true)}
                  disabled={formDisabled}
                />
                <span className="live-visibility-option__icon" aria-hidden="true">
                  <Lock />
                </span>
                <span className="live-visibility-option__copy">
                  <span className="live-visibility-option__title">Private</span>
                  <span className="live-visibility-option__desc">
                    Only you and people with explicit access can see this repository.
                  </span>
                </span>
                <span className="live-visibility-option__check" aria-hidden="true">
                  {draft.private && <Check />}
                </span>
              </label>
              <label
                className={cn(
                  'live-visibility-option',
                  !draft.private && 'is-selected',
                  formDisabled && 'is-disabled',
                )}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name="repo-settings-visibility"
                  value="public"
                  checked={!draft.private}
                  onChange={() => updateField('private', false)}
                  disabled={formDisabled}
                />
                <span className="live-visibility-option__icon" aria-hidden="true">
                  <Globe2 />
                </span>
                <span className="live-visibility-option__copy">
                  <span className="live-visibility-option__title">Public</span>
                  <span className="live-visibility-option__desc">
                    Anyone who can access this OpenGit instance can view and clone it.
                  </span>
                </span>
                <span className="live-visibility-option__check" aria-hidden="true">
                  {!draft.private && <Check />}
                </span>
              </label>
            </div>
            {visibilityError && (
              <span className="field-hint text-danger" role="alert">
                {visibilityError}
              </span>
            )}
            {makingPublic && (
              <div className="ops-callout ops-callout--warning" role="status">
                <TriangleAlert />
                <div>
                  <strong>Making this repository public exposes it</strong>
                  <span>
                    Everyone who can access this instance will be able to view and clone the
                    repository, its issues and its pull requests. Save changes to apply the new
                    visibility.
                  </span>
                </div>
              </div>
            )}
            {!makingPublic && (
              <span className="field-hint">
                {draft.private
                  ? 'Private repositories stay visible only to you, invited collaborators and site administrators.'
                  : 'Public repositories are visible to everyone who can access this instance.'}{' '}
                You can change this later.
              </span>
            )}
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Features"
        description="Repository surfaces available to everyone with access."
      >
        <div className="ops-toggle-list">
          <ToggleRow
            title="Issues"
            description="Lightweight task tracking with labels, assignees and comments."
            checked={draft.hasIssues}
            onChange={(checked) => updateField('hasIssues', checked)}
            disabled={formDisabled}
            disabledReason={!canAdmin ? 'Repository admin access required' : undefined}
          />
          <ToggleRow
            title="Pull requests"
            description="Propose, review and merge changes from a branch."
            checked={draft.hasPullRequests}
            onChange={(checked) => updateField('hasPullRequests', checked)}
            disabled={formDisabled}
            disabledReason={!canAdmin ? 'Repository admin access required' : undefined}
          />
        </div>
        {(issuesError || pullRequestsError) && (
          <div className="field-hint text-danger live-repo-settings__toggle-error" role="alert">
            {issuesError && <span>Issues: {issuesError}</span>}
            {pullRequestsError && <span>Pull requests: {pullRequestsError}</span>}
          </div>
        )}
      </SettingsCard>

      {saveError != null && (
        <div className="live-repo-settings__save-error">
          <LiveFormError error={saveError} />
          <Button
            size="sm"
            onClick={reload}
            disabled={saving}
            title="Reload the latest settings from the server"
          >
            <RefreshCw /> Reload settings
          </Button>
        </div>
      )}

      <div className="ops-savebar live-repo-settings__savebar">
        <div
          className={cn(
            'ops-savebar__state',
            canAdmin && dirty ? 'is-dirty' : 'is-clean',
          )}
        >
          {!canAdmin ? (
            <>
              <Lock /> Read-only — repository admin access required
            </>
          ) : dirty ? (
            <>
              <CircleAlert /> You have unsaved changes
            </>
          ) : (
            <>
              <Check /> All changes saved
            </>
          )}
        </div>
        <Button onClick={discard} disabled={!canAdmin || !dirty || saving}>
          Discard
        </Button>
        <Button
          variant="primary"
          onClick={() => void save()}
          loading={saving}
          disabled={!canAdmin || !dirty || clientInvalid || saving || archiving || deleting}
        >
          <Save /> Save changes
        </Button>
      </div>

      <SettingsCard
        title="Danger zone"
        description="Archive or permanently remove this repository. Both actions require repository admin access."
        className="ops-danger-zone"
      >
        <div className="live-repo-settings__danger">
          <div className="ops-danger-row">
            <div>
              <div className="ops-danger-row__title">
                {archived ? 'Unarchive this repository' : 'Archive this repository'}
              </div>
              <div className="ops-danger-row__desc">
                {archived
                  ? 'Restores normal read and write access. Most users can create issues, push branches and open pull requests again.'
                  : 'Marks the repository read-only for most users while keeping its code and history intact. You can unarchive it later.'}
              </div>
            </div>
            <Button
              variant={archived ? 'primary' : 'default'}
              onClick={() => openArchive(!archived)}
              disabled={!canAdmin || saving || archiving || deleting}
            >
              {archived ? <ArchiveRestore /> : <Archive />}{' '}
              {archived ? 'Unarchive' : 'Archive repository'}
            </Button>
          </div>

          <div className="ops-danger-row">
            <div>
              <div className="ops-danger-row__title">Delete this repository</div>
              <div className="ops-danger-row__desc">
                Permanently removes <span className="mono">{settings.fullName}</span>, its code,
                branches, issues, pull requests and workflow history. This cannot be undone.
              </div>
            </div>
            <Button
              variant="danger"
              onClick={openDelete}
              disabled={!canAdmin || saving || archiving || deleting}
            >
              <Trash2 /> Delete repository
            </Button>
          </div>
        </div>
      </SettingsCard>

      <Modal
        open={archiveTarget !== null}
        onClose={closeArchive}
        dismissable={!archiving}
        title={archiveTarget === false ? 'Unarchive repository?' : 'Archive repository?'}
        description={
          archiveTarget === false
            ? `Restore normal read and write access for ${settings.fullName}.`
            : `Make ${settings.fullName} read-only for most users.`
        }
        footer={
          <>
            <Button onClick={closeArchive} disabled={archiving}>
              Cancel
            </Button>
            <Button
              variant={archiveTarget === false ? 'primary' : 'danger'}
              loading={archiving}
              onClick={() => void confirmArchive()}
            >
              {archiveTarget === false ? (
                <>
                  <ArchiveRestore /> Unarchive
                </>
              ) : (
                <>
                  <Archive /> Archive repository
                </>
              )}
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <LiveFormError error={archiveError} />
          <div
            className={cn(
              'ops-callout',
              archiveTarget === false ? 'ops-callout--info' : 'ops-callout--warning',
            )}
          >
            {archiveTarget === false ? <Info /> : <TriangleAlert />}
            <div>
              <strong>
                {archiveTarget === false
                  ? 'This restores normal access'
                  : 'This does not delete anything'}
              </strong>
              <span>
                {archiveTarget === false
                  ? 'The repository becomes writable again for everyone with access. Existing issues, pull requests and branches are unchanged.'
                  : 'The repository becomes read-only for most users; code and history stay intact and can be cloned. You can unarchive it from the danger zone at any time.'}
              </span>
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleteOpen}
        onClose={closeDelete}
        dismissable={!deleting}
        size="md"
        title={`Delete ${settings.fullName}?`}
        description="This action cannot be undone. Deleting the repository permanently removes its code, issues and pull requests."
        footer={
          <>
            <Button onClick={closeDelete} disabled={deleting}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="live-delete-repository-form"
              variant="danger"
              loading={deleting}
              disabled={
                !canAdmin ||
                deleteConfirm !== settings.fullName ||
                saving ||
                archiving ||
                deleting
              }
            >
              <Trash2 /> Delete repository
            </Button>
          </>
        }
      >
        <form
          id="live-delete-repository-form"
          className="ops-form"
          onSubmit={(event) => {
            event.preventDefault();
            void confirmDelete();
          }}
          noValidate
        >
          <LiveFormError error={deleteError} />
          <div className="field">
            <label className="field-label" htmlFor="repo-delete-confirm">
              Type <code className="mono">{settings.fullName}</code> to confirm
            </label>
            <input
              id="repo-delete-confirm"
              className={cn(
                'input mono',
                deleteConfirm.length > 0 &&
                  deleteConfirm !== settings.fullName &&
                  'is-invalid',
              )}
              value={deleteConfirm}
              onChange={(event) => setDeleteConfirm(event.target.value)}
              placeholder={settings.fullName}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={deleting}
              aria-invalid={
                deleteConfirm.length > 0 && deleteConfirm !== settings.fullName
              }
              aria-describedby="repo-delete-confirm-hint"
            />
            <span
              id="repo-delete-confirm-hint"
              className={cn(
                'field-hint',
                deleteConfirm.length > 0 &&
                  deleteConfirm !== settings.fullName &&
                  'text-danger',
              )}
            >
              {deleteConfirm.length > 0 && deleteConfirm !== settings.fullName
                ? 'The text must match the full owner/name exactly.'
                : 'The confirmation is case-sensitive and includes the owner and slash.'}
            </span>
          </div>
          <div className="ops-callout ops-callout--danger">
            <TriangleAlert />
            <div>
              <strong>This permanently deletes the repository.</strong>
              <span>
                Clone anything you want to keep before confirming. Issues, pull requests,
                branches, tags and workflow history are removed with the repository.
              </span>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}
