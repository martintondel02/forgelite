import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent,
} from 'react';
import {
  ArrowLeft,
  BookOpen,
  Building2,
  Check,
  FolderPlus,
  GitBranch,
  Globe2,
  Info,
  LoaderCircle,
  Lock,
  Plus,
  RefreshCw,
  UserRound,
} from 'lucide-react';
import type { OpenGitUser, RepoOwner, RepoSummary } from '@opengit/shared';
import { Badge, Button } from '../../components/ui';
import { PageHeader, SettingsCard, ToggleRow } from '../../components/ops/primitives';
import { cn } from '../../lib/utils';
import { ApiError, errorMessage } from '../api';
import { LiveFormError } from '../live-ui';
import { hueFor, initialsFor } from '../names';
import { createRepository, fetchRepoOwners } from './repos-api';
import {
  DEFAULT_REPO_BRANCH,
  REPO_DEFAULT_BRANCH_MAX_LENGTH,
  REPO_DESCRIPTION_MAX_LENGTH,
  REPO_NAME_MAX_LENGTH,
  buildCreateRepositoryRequest,
  defaultRepoCreateDraft,
  hasRepoCreateDraftErrors,
  pickRepoCreateFieldErrors,
  suggestSafeRepoName,
  validateRepoCreateDraft,
  type RepoCreateDraft,
  type RepoCreateDraftErrors,
  type RepoCreateFieldErrors,
} from './repo-management-format';
import '../../styles/ops.css';
import './live-repos.css';

/** Live repository creation at `/new`. */
export interface LiveNewRepositoryProps {
  user: OpenGitUser;
  onCreated: (repo: RepoSummary) => void;
  onCancel: () => void;
}

type OwnersState =
  | { status: 'loading' }
  | { status: 'ready'; items: RepoOwner[] }
  | { status: 'error'; error: unknown };

type CreateField = keyof RepoCreateDraftErrors;

const PERSONAL_FALLBACK = (user: OpenGitUser): RepoOwner => ({
  login: user.login,
  type: 'user',
  avatarUrl: user.avatarUrl,
});

export function LiveNewRepository({ user, onCreated, onCancel }: LiveNewRepositoryProps) {
  const [draft, setDraft] = useState<RepoCreateDraft>(() => defaultRepoCreateDraft(user.login));
  const [touched, setTouched] = useState<Partial<Record<CreateField, boolean>>>({});
  const [serverFieldErrors, setServerFieldErrors] = useState<RepoCreateFieldErrors>({});
  const [serverError, setServerError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [owners, setOwners] = useState<OwnersState>({ status: 'loading' });
  const [ownersReload, setOwnersReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setOwners({ status: 'loading' });
    fetchRepoOwners(controller.signal)
      .then((response) => {
        if (!active) return;
        setOwners({ status: 'ready', items: response.items });
        /* Keep a valid selection; otherwise fall back to the personal login. */
        setDraft((previous) => {
          if (previous.owner && response.items.some((item) => item.login === previous.owner)) {
            return previous;
          }
          const personal =
            response.items.find(
              (item) => item.type === 'user' && item.login === user.login,
            ) ?? response.items.find((item) => item.login === user.login);
          if (personal) return { ...previous, owner: personal.login };
          return previous.owner ? previous : { ...previous, owner: user.login };
        });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setOwners({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [ownersReload, user.login]);

  const ownerOptions = useMemo<RepoOwner[]>(() => {
    const personal = PERSONAL_FALLBACK(user);
    if (owners.status !== 'ready') {
      return draft.owner && draft.owner !== user.login
        ? [{ login: draft.owner, type: 'organization', avatarUrl: '' }, personal]
        : [personal];
    }
    const listedPersonal =
      owners.items.find((item) => item.type === 'user' && item.login === user.login) ??
      owners.items.find((item) => item.login === user.login);
    const rest = owners.items.filter((item) => item.login !== user.login);
    return [listedPersonal ?? personal, ...rest];
  }, [owners, draft.owner, user]);

  const selectedOwner = useMemo(
    () =>
      ownerOptions.find((item) => item.login === draft.owner) ??
      PERSONAL_FALLBACK(user),
    [ownerOptions, draft.owner, user],
  );

  const clientErrors = useMemo(() => validateRepoCreateDraft(draft), [draft]);
  const invalid = hasRepoCreateDraftErrors(clientErrors);
  const ownerError = serverFieldErrors.owner ?? (touched.owner ? clientErrors.owner : undefined);
  const nameError = serverFieldErrors.name ?? (touched.name ? clientErrors.name : undefined);
  const descriptionError =
    serverFieldErrors.description ?? (touched.description ? clientErrors.description : undefined);
  const branchError =
    draft.initialize && serverFieldErrors.defaultBranch
      ? serverFieldErrors.defaultBranch
      : draft.initialize && touched.defaultBranch
        ? clientErrors.defaultBranch
        : undefined;
  const nameSuggestion = nameError ? suggestSafeRepoName(draft.name) : '';

  function clearServerField(field: CreateField) {
    setServerFieldErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function handleCancel(event: MouseEvent<HTMLAnchorElement>) {
    /* Preserve open-in-new-tab; a plain click stays inside the SPA. */
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    onCancel();
  }

  function updateDraft<K extends keyof RepoCreateDraft>(
    key: K,
    value: RepoCreateDraft[K],
  ) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setServerError(null);
    if (key === 'owner' || key === 'name' || key === 'description' || key === 'defaultBranch') {
      const field: CreateField = key;
      setTouched((previous) => ({ ...previous, [field]: true }));
      clearServerField(field);
    }
  }

  function markAllTouched() {
    setTouched({ owner: true, name: true, description: true, defaultBranch: true });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    markAllTouched();
    const errors = validateRepoCreateDraft(draft);
    if (hasRepoCreateDraftErrors(errors)) {
      const firstId = errors.name
        ? 'new-repo-name'
        : errors.owner
          ? 'new-repo-owner'
          : errors.defaultBranch
            ? 'new-repo-branch'
            : errors.description
              ? 'new-repo-description'
              : null;
      if (firstId) document.getElementById(firstId)?.focus();
      return;
    }

    setSubmitting(true);
    setServerError(null);
    setServerFieldErrors({});
    try {
      const created = await createRepository(buildCreateRepositoryRequest(draft));
      onCreated(created);
    } catch (error) {
      if (error instanceof ApiError) {
        const mapped = pickRepoCreateFieldErrors(error.fieldErrors);
        setServerFieldErrors(mapped.fields);
        setServerError(
          mapped.form ? new Error(`${errorMessage(error)} ${mapped.form}`.trim()) : error,
        );
      } else {
        setServerError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const ownerHintId = 'new-repo-owner-hint';
  const nameHintId = nameError ? 'new-repo-name-error' : 'new-repo-name-hint';
  const previewOwner = draft.owner || user.login;
  const previewPrivate = draft.visibility === 'private';

  return (
    <div className="page-wrap ops-page live-new-repo route-enter">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <FolderPlus /> Repositories
          </span>
        }
        title="New repository"
        description="Repositories hold your project’s code, issues and pull requests. Pick an owner and a name now — visibility, default branch and features can be changed later in General settings."
        actions={
          <a className="btn" href="/" onClick={handleCancel}>
            <ArrowLeft /> Cancel
          </a>
        }
      />

      <form className="live-new-repo__layout" onSubmit={handleSubmit} noValidate>
        <div className="live-new-repo__main">
          <SettingsCard
            title="Repository details"
            description="How this repository appears in lists, search and its URL."
          >
            <div className="ops-form">
              <LiveFormError error={serverError} />

              <div className="field">
                <label className="field-label" htmlFor="new-repo-owner">
                  Owner
                </label>
                <div className="live-new-repo__owner-row">
                  <span
                    className="avatar avatar--square avatar--sm"
                    style={{ '--avatar-hue': hueFor(selectedOwner.login) } as CSSProperties}
                    aria-hidden="true"
                  >
                    {initialsFor(null, selectedOwner.login)}
                  </span>
                  <div className="live-new-repo__owner-select">
                    <select
                      id="new-repo-owner"
                      className="select"
                      value={draft.owner}
                      onChange={(event) => updateDraft('owner', event.target.value)}
                      disabled={submitting || owners.status === 'loading'}
                      aria-describedby={ownerHintId}
                      aria-busy={owners.status === 'loading'}
                      aria-invalid={Boolean(ownerError)}
                    >
                      {ownerOptions.map((item) => (
                        <option key={item.login} value={item.login}>
                          {item.login}
                          {item.login === user.login ? ' (you)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {ownerError ? (
                  <span id={ownerHintId} className="field-hint text-danger" role="alert">
                    {ownerError}
                  </span>
                ) : owners.status === 'loading' ? (
                  <span id={ownerHintId} className="field-hint live-new-repo__owner-hint">
                    <LoaderCircle className="spin" aria-hidden="true" />
                    <span>Loading owners and organizations…</span>
                  </span>
                ) : owners.status === 'error' ? (
                  <span id={ownerHintId} className="field-hint live-new-repo__owner-hint">
                    <span className="text-danger">
                      Couldn’t load organizations. You can still create under your personal
                      account.
                    </span>
                    <button
                      type="button"
                      className="ops-link-button"
                      onClick={() => setOwnersReload((value) => value + 1)}
                    >
                      <RefreshCw /> Retry
                    </button>
                  </span>
                ) : (
                  <span id={ownerHintId} className="field-hint live-new-repo__owner-hint">
                    {selectedOwner.type === 'organization' ? (
                      <>
                        <Building2 aria-hidden="true" />
                        <span>
                          Organization — the repository will be owned by{' '}
                          <span className="mono">{selectedOwner.login}</span>.
                        </span>
                      </>
                    ) : (
                      <>
                        <UserRound aria-hidden="true" />
                        <span>
                          Your personal account. Organizations listed here come from your
                          Forgejo membership.
                        </span>
                      </>
                    )}
                  </span>
                )}
              </div>

              <div className="field">
                <label className="field-label" htmlFor="new-repo-name">
                  Repository name
                </label>
                <div
                  className={cn(
                    'live-new-repo__name-row',
                    nameError && 'is-invalid',
                  )}
                >
                  <span className="live-new-repo__name-prefix mono" aria-hidden="true">
                    {draft.owner || user.login}/
                  </span>
                  <input
                    id="new-repo-name"
                    className="input mono live-new-repo__name-input"
                    value={draft.name}
                    onChange={(event) => updateDraft('name', event.target.value)}
                    placeholder="project-nimbus"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={REPO_NAME_MAX_LENGTH}
                    disabled={submitting}
                    aria-invalid={Boolean(nameError)}
                    aria-describedby={nameHintId}
                  />
                </div>
                {nameError ? (
                  <span id="new-repo-name-error" className="field-hint text-danger">
                    {nameError}
                  </span>
                ) : (
                  <span id="new-repo-name-hint" className="field-hint">
                    {draft.name.trim().length}/{REPO_NAME_MAX_LENGTH} characters · start
                    with a letter or number; then letters, numbers and{' '}
                    <span className="mono">. _ -</span>. The full name will be{' '}
                    <span className="mono">
                      {draft.owner || user.login}/{draft.name.trim() || 'repository-name'}
                    </span>
                    .
                  </span>
                )}
                {nameSuggestion && nameSuggestion !== draft.name.trim() && (
                  <span className="field-hint live-new-repo__suggestion">
                    Safe suggestion:{' '}
                    <button
                      type="button"
                      className="ops-link-button"
                      onClick={() => updateDraft('name', nameSuggestion)}
                    >
                      {nameSuggestion}
                    </button>
                  </span>
                )}
              </div>

              <div className="field">
                <label className="field-label" htmlFor="new-repo-description">
                  Description <span className="live-new-repo__optional">optional</span>
                </label>
                <textarea
                  id="new-repo-description"
                  className={cn('textarea', descriptionError && 'is-invalid')}
                  value={draft.description}
                  onChange={(event) => updateDraft('description', event.target.value)}
                  rows={3}
                  maxLength={REPO_DESCRIPTION_MAX_LENGTH}
                  placeholder="What does this project do? A short, human description helps teammates find it."
                  disabled={submitting}
                  aria-invalid={Boolean(descriptionError)}
                  aria-describedby={
                    descriptionError ? 'new-repo-description-error' : 'new-repo-description-hint'
                  }
                />
                <span
                  id={
                    descriptionError
                      ? 'new-repo-description-error'
                      : 'new-repo-description-hint'
                  }
                  className={cn('field-hint', descriptionError && 'text-danger')}
                >
                  {descriptionError ??
                    `${draft.description.length}/${REPO_DESCRIPTION_MAX_LENGTH} characters · shown in repository lists and search.`}
                </span>
              </div>

              <fieldset className="field live-new-repo__visibility">
                <legend className="field-label">Visibility</legend>
                <div className="live-visibility-grid">
                  <label
                    className={cn(
                      'live-visibility-option',
                      previewPrivate && 'is-selected',
                      submitting && 'is-disabled',
                    )}
                  >
                    <input
                      className="sr-only"
                      type="radio"
                      name="new-repo-visibility"
                      value="private"
                      checked={previewPrivate}
                      onChange={() => updateDraft('visibility', 'private')}
                      disabled={submitting}
                    />
                    <span className="live-visibility-option__icon" aria-hidden="true">
                      <Lock />
                    </span>
                    <span className="live-visibility-option__copy">
                      <span className="live-visibility-option__title">Private</span>
                      <span className="live-visibility-option__desc">
                        Only you and people you invite can see this repository.
                      </span>
                    </span>
                    <span className="live-visibility-option__check" aria-hidden="true">
                      {previewPrivate && <Check />}
                    </span>
                  </label>
                  <label
                    className={cn(
                      'live-visibility-option',
                      !previewPrivate && 'is-selected',
                      submitting && 'is-disabled',
                    )}
                  >
                    <input
                      className="sr-only"
                      type="radio"
                      name="new-repo-visibility"
                      value="public"
                      checked={!previewPrivate}
                      onChange={() => updateDraft('visibility', 'public')}
                      disabled={submitting}
                    />
                    <span className="live-visibility-option__icon" aria-hidden="true">
                      <Globe2 />
                    </span>
                    <span className="live-visibility-option__copy">
                      <span className="live-visibility-option__title">Public</span>
                      <span className="live-visibility-option__desc">
                        Anyone with access to this OpenGit instance can view and clone it.
                      </span>
                    </span>
                    <span className="live-visibility-option__check" aria-hidden="true">
                      {!previewPrivate && <Check />}
                    </span>
                  </label>
                </div>
                <span className="field-hint">
                  Private repositories stay visible only to you, invited collaborators and site
                  administrators. You can change this later.
                </span>
              </fieldset>
            </div>
          </SettingsCard>

          <SettingsCard
            title="Initialize repository"
            description="Start with a README and a first commit, or begin from an empty repository."
          >
            <div className="ops-form">
              <div className="ops-toggle-list">
                <ToggleRow
                  title="Add a README file"
                  description="Creates the initial commit and the default branch so the repository is immediately cloneable."
                  checked={draft.initialize}
                  onChange={(checked) => updateDraft('initialize', checked)}
                  disabled={submitting}
                />
              </div>

              {draft.initialize ? (
                <div className="field live-new-repo__branch">
                  <label className="field-label" htmlFor="new-repo-branch">
                    Default branch
                  </label>
                  <input
                    id="new-repo-branch"
                    className={cn(
                      'input mono',
                      branchError && 'is-invalid',
                    )}
                    value={draft.defaultBranch}
                    onChange={(event) => updateDraft('defaultBranch', event.target.value)}
                    placeholder={DEFAULT_REPO_BRANCH}
                    maxLength={REPO_DEFAULT_BRANCH_MAX_LENGTH}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={submitting}
                    aria-invalid={Boolean(branchError)}
                    aria-describedby={
                      branchError ? 'new-repo-branch-error' : 'new-repo-branch-hint'
                    }
                  />
                  <span
                    id={branchError ? 'new-repo-branch-error' : 'new-repo-branch-hint'}
                    className={cn('field-hint', branchError && 'text-danger')}
                  >
                    {branchError ??
                      'Used for the initial README commit. You can change it later in General settings.'}
                  </span>
                </div>
              ) : (
                <div className="ops-callout ops-callout--info">
                  <Info />
                  <div>
                    <strong>Starting from an empty repository</strong>
                    <span>
                      No files or branches are created. The default branch (
                      <span className="mono">{DEFAULT_REPO_BRANCH}</span> unless set by your
                      first push) is established when you push for the first time. You can
                      change it later in General settings.
                    </span>
                  </div>
                </div>
              )}

              <p className="live-new-repo__template-note">
                <GitBranch aria-hidden="true" />
                <span>
                  Only a README is created here. Add{' '}
                  <span className="mono">.gitignore</span> and license files after the first
                  commit — creation templates are not available in this slice.
                </span>
              </p>
            </div>
          </SettingsCard>

          <div className="live-new-repo__actions">
            <span className="live-new-repo__actions-hint">
              {invalid
                ? 'Complete the required fields to create the repository.'
                : 'The repository is created in Forgejo. No credentials are stored in your browser.'}
            </span>
            <a className="btn" href="/" onClick={handleCancel}>
              Cancel
            </a>
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={invalid || submitting}
              title={invalid ? 'Complete the required fields to continue' : undefined}
            >
              <Plus /> Create repository
            </Button>
          </div>
        </div>

        <aside className="live-new-repo__aside" aria-label="Repository preview">
          <div className="card ops-card live-new-repo__preview">
            <div className="ops-card__head">
              <div className="grow">
                <h2 className="ops-card__title">Preview</h2>
                <p className="ops-card__desc">What teammates will see in repository lists.</p>
              </div>
              <Badge variant={previewPrivate ? 'muted' : 'info'}>
                {previewPrivate ? 'Private' : 'Public'}
              </Badge>
            </div>
            <div className="ops-card__body">
              <div className="live-new-repo__preview-repo">
                <span
                  className="avatar avatar--square avatar--md"
                  style={{ '--avatar-hue': hueFor(previewOwner) } as CSSProperties}
                  aria-hidden="true"
                >
                  {initialsFor(null, previewOwner)}
                </span>
                <div className="grow">
                  <div className="live-new-repo__preview-name">
                    <span className="live-new-repo__preview-owner">{previewOwner}/</span>
                    {draft.name.trim() || 'repository-name'}
                  </div>
                  <div className="live-new-repo__preview-desc">
                    {draft.description.trim() || 'No description yet.'}
                  </div>
                </div>
              </div>
              <div className="live-new-repo__preview-meta">
                <span className="ops-muted">
                  <BookOpen /> {draft.initialize ? 'README included' : 'Empty repository'}
                </span>
                {draft.initialize && (
                  <span className="ops-muted">
                    <GitBranch /> {draft.defaultBranch.trim() || DEFAULT_REPO_BRANCH}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="ops-callout ops-callout--info">
            <Info />
            <div>
              <strong>After creation</strong>
              <span>
                You’ll land on the new repository. Add files, change visibility, pick a different
                default branch, toggle Issues and pull requests, or archive the repository from
                General settings.
              </span>
            </div>
          </div>
        </aside>
      </form>
    </div>
  );
}
