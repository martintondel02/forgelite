import { useEffect, useMemo, useRef, useState } from 'react';
import { Globe2, Lock, Plus, Sparkles } from 'lucide-react';
import { useApp } from '../app-context';
import type { Repo } from '../types';
import { Avatar, Button, Modal } from './ui';

export function CreateRepoModal() {
  const {
    createRepoOpen,
    setCreateRepoOpen,
    activeOrg,
    repos,
    addRepo,
    navigate,
    pushToast,
  } = useApp();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (createRepoOpen) {
      setName('');
      setDescription('');
      setVisibility('private');
      setTouched(false);
    }
  }, [createRepoOpen]);

  const trimmed = name.trim();
  const nameValid = /^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed);
  const existing = useMemo(
    () =>
      repos.some(
        (repo) =>
          repo.owner === activeOrg.login &&
          repo.name.toLowerCase() === trimmed.toLowerCase(),
      ),
    [activeOrg.login, repos, trimmed],
  );
  const error = !trimmed
    ? ''
    : !nameValid
      ? 'Use lowercase letters, numbers, dots, hyphens or underscores. Must start with a letter or number.'
      : existing
        ? `A repository named “${trimmed}” already exists in ${activeOrg.login}.`
        : '';
  const canCreate = Boolean(trimmed) && nameValid && !existing;

  function create() {
    setTouched(true);
    if (!canCreate) {
      inputRef.current?.focus();
      return;
    }
    const now = new Date().toISOString();
    const id = `${activeOrg.login}-${trimmed}`;
    const repo: Repo = {
      id,
      owner: activeOrg.login,
      name: trimmed,
      description:
        description.trim() ||
        'A brand-new ForgeLite repository. Add a description to help your team find it.',
      visibility,
      language: 'Markdown',
      languageColor: '#083fa1',
      stars: 0,
      forks: 0,
      watchers: 1,
      openIssues: 0,
      openPRs: 0,
      defaultBranch: 'main',
      branches: [],
      tags: [],
      topics: [],
      updatedAt: now,
      pushedAt: now,
      createdAt: now,
      license: 'No license',
      empty: true,
      sizeKb: 0,
      languages: [],
      about: undefined,
      socialPreviewHue: 24,
    };
    addRepo(repo);
    setCreateRepoOpen(false);
    pushToast({
      title: 'Repository created',
      description: `${repo.owner}/${repo.name} is ready. Push your first commit to get started.`,
      variant: 'success',
      action: { label: 'Open repository', href: `/repos/${repo.owner}/${repo.name}` },
    });
    navigate(`/repos/${repo.owner}/${repo.name}`);
  }

  return (
    <Modal
      open={createRepoOpen}
      onClose={() => setCreateRepoOpen(false)}
      title="Create a new repository"
      description={`Repositories belong to an owner. This one will live under ${activeOrg.name}.`}
      size="lg"
      initialFocusRef={inputRef}
      footer={
        <>
          <span className="modal-footer__hint">
            Press <kbd className="kbd">Esc</kbd> to cancel
          </span>
          <Button onClick={() => setCreateRepoOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={create} disabled={!canCreate}>
            <Plus />
            Create repository
          </Button>
        </>
      }
    >
      <div className="create-repo">
        <div className="repo-owner-card">
          <Avatar
            login={activeOrg.login}
            name={activeOrg.name}
            initials={activeOrg.initials}
            hue={activeOrg.hue}
            size="lg"
            square
          />
          <div className="grow">
            <div className="repo-owner-card__eyebrow">Owner</div>
            <div className="repo-owner-card__name">{activeOrg.login}</div>
            <div className="repo-owner-card__meta">
              {activeOrg.plan} plan · {activeOrg.memberCount} members
            </div>
          </div>
        </div>

        <label className="field">
          <span className="field-label">
            Repository name <span className="create-repo__required">*</span>
          </span>
          <div className="create-repo__name-row">
            <span className="create-repo__owner-prefix">{activeOrg.login}/</span>
            <input
              ref={inputRef}
              className="input create-repo__name-input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setTouched(true);
              }}
              placeholder="project-nimbus"
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'create-repo-error' : undefined}
            />
          </div>
          {error ? (
            <span className="create-repo__error" id="create-repo-error">
              {error}
            </span>
          ) : (
            <span className="field-hint">
              Great repository names are short and memorable. Lowercase letters, hyphens and
              numbers work best.
            </span>
          )}
        </label>

        <label className="field">
          <span className="field-label">Description</span>
          <input
            className="input"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="A short, human description of what this repository does."
            maxLength={180}
          />
          <span className="field-hint">{description.length}/180 characters</span>
        </label>

        <fieldset className="field create-repo__visibility">
          <legend className="field-label">Visibility</legend>
          <div className="create-repo__visibility-grid">
            <button
              type="button"
              className={`visibility-option ${visibility === 'private' ? 'visibility-option--active' : ''}`}
              onClick={() => setVisibility('private')}
              aria-pressed={visibility === 'private'}
            >
              <span className="visibility-option__icon">
                <Lock />
              </span>
              <span>
                <span className="visibility-option__title">Private</span>
                <span className="visibility-option__body">
                  Only you and people you invite can see this repository.
                </span>
              </span>
              <span className="visibility-option__check" aria-hidden="true">
                {visibility === 'private' ? '●' : '○'}
              </span>
            </button>
            <button
              type="button"
              className={`visibility-option ${visibility === 'public' ? 'visibility-option--active' : ''}`}
              onClick={() => setVisibility('public')}
              aria-pressed={visibility === 'public'}
            >
              <span className="visibility-option__icon">
                <Globe2 />
              </span>
              <span>
                <span className="visibility-option__title">Public</span>
                <span className="visibility-option__body">
                  Anyone on this ForgeLite instance can view and clone it.
                </span>
              </span>
              <span className="visibility-option__check" aria-hidden="true">
                {visibility === 'public' ? '●' : '○'}
              </span>
            </button>
          </div>
        </fieldset>

        <div className="create-repo__callout">
          <span className="create-repo__callout-icon">
            <Sparkles />
          </span>
          <div>
            <div className="create-repo__callout-title">Start from an empty repository</div>
            <p>
              You’ll get tailored setup commands for <span className="mono">git</span>, HTTPS,
              SSH and the ForgeLite CLI. The <span className="mono">main</span> branch will be
              created on your first push.
            </p>
          </div>
        </div>
      </div>
    </Modal>
  );
}
