import type {
  CreateRepositoryRequest,
  DeleteRepositoryResponse,
  RepoBranchSummary,
  RepoGeneralSettings,
  RepoGeneralSettingsResponse,
  RepoOwner,
  RepoOwnersResponse,
  RepoSummary,
  UpdateRepoGeneralSettingsRequest,
} from '@opengit/shared';

/**
 * Pure helpers for repository creation and general settings.
 *
 * Kept free of React and fetch so Node's native test runner can import this
 * file directly. The validators describe what Forgejo accepts; the API client
 * still surfaces any server-side `fieldErrors` for values changed upstream.
 */

/* ------------------------------------------------------------------ */
/* Limits, patterns and defaults                                       */
/* ------------------------------------------------------------------ */

export const REPO_NAME_MAX_LENGTH = 100;
export const REPO_DESCRIPTION_MAX_LENGTH = 255;
export const REPO_DEFAULT_BRANCH_MAX_LENGTH = 200;
export const REPO_WEBSITE_MAX_LENGTH = 255;
export const DEFAULT_REPO_BRANCH = 'main';

/** Starts with a letter or digit, then letters, digits, dot, underscore or hyphen. */
export const REPO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * Git-safe branch characters. Additional sequence rules are checked by
 * `validateDefaultBranch` below.
 */
export const REPO_DEFAULT_BRANCH_PATTERN = /^[A-Za-z0-9._/@+-]+$/;

/* ------------------------------------------------------------------ */
/* Defensive string helpers                                            */
/* ------------------------------------------------------------------ */

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

/** Trim an owner login. Owner values come from the owners endpoint. */
export function normalizeOwner(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Validate a repository name (1–100 chars; letters, digits, `.`, `_`, `-`). */
export function validateRepoName(value: string): string | undefined {
  const name = value.trim();
  if (name.length === 0) return 'Enter a repository name.';
  if (name.length > REPO_NAME_MAX_LENGTH) {
    return `Keep the repository name to ${REPO_NAME_MAX_LENGTH} characters or fewer.`;
  }
  if (name === '.' || name === '..') {
    return 'Choose a repository name other than “.” or “..”.';
  }
  if (!REPO_NAME_PATTERN.test(name)) {
    if (!/^[A-Za-z0-9]/.test(name)) {
      return "Start the repository name with a letter or number. Use letters, numbers, '.', '_' or '-' only.";
    }
    return "Use letters, numbers, '.', '_' or '-' only — no spaces.";
  }
  return undefined;
}

/**
 * Best-effort safe suggestion for an invalid name. Returns an empty string
 * when nothing sensible can be salvaged; callers should not show a suggestion
 * then.
 */
export function suggestSafeRepoName(value: string): string {
  let safe = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    /* A repository name must start with a letter or digit. */
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  if (safe === '.' || safe === '..') safe = '';
  if (safe.length > REPO_NAME_MAX_LENGTH) {
    safe = safe.slice(0, REPO_NAME_MAX_LENGTH).replace(/[^A-Za-z0-9]+$/g, '');
  }
  return safe;
}

/**
 * Validate a default branch name. Mirrors the ref rules the BFF/Forgejo
 * enforce: no leading `-`, `.` or `/`, no `..`, `//` or `@{`, no trailing
 * `/`, `.` or `.lock`, and only `[A-Za-z0-9._/@+-]`.
 */
export function validateDefaultBranch(value: string): string | undefined {
  const branch = value.trim();
  if (branch.length === 0) return 'Enter a default branch name.';
  if (branch.length > REPO_DEFAULT_BRANCH_MAX_LENGTH) {
    return `Keep the branch name to ${REPO_DEFAULT_BRANCH_MAX_LENGTH} characters or fewer.`;
  }
  if (branch.startsWith('-')) return "A branch name cannot start with '-'.";
  if (branch.startsWith('.')) return "A branch name cannot start with '.'.";
  if (branch.startsWith('/')) return "A branch name cannot start with '/'.";
  if (branch === '@') return "A branch name cannot be '@'.";
  if (branch.includes('..')) return "A branch name cannot contain '..'.";
  if (branch.includes('//')) return "A branch name cannot contain '//'.";
  if (branch.includes('@{')) return "A branch name cannot contain '@{'.";
  if (branch.endsWith('/')) return "A branch name cannot end with '/'.";
  if (branch.endsWith('.')) return "A branch name cannot end with '.'.";
  if (branch.endsWith('.lock')) return "A branch name cannot end with '.lock'.";
  const segments = branch.split('/');
  if (segments.some((segment) => segment.startsWith('.'))) {
    return "No part of a branch name can start with '.'.";
  }
  if (segments.some((segment) => segment.endsWith('.lock'))) {
    return "No part of a branch name can end with '.lock'.";
  }
  if (!REPO_DEFAULT_BRANCH_PATTERN.test(branch)) {
    return "Use letters, numbers and '.', '_', '/', '@', '+', '-' only.";
  }
  return undefined;
}

/** Descriptions are limited to 255 characters; an empty value is valid. */
export function validateDescription(value: string | null | undefined): string | undefined {
  const description = typeof value === 'string' ? value : '';
  if (description.length > REPO_DESCRIPTION_MAX_LENGTH) {
    return `Keep the description to ${REPO_DESCRIPTION_MAX_LENGTH} characters or fewer.`;
  }
  return undefined;
}

/** Empty is valid (it clears the website); otherwise a full http(s) URL. */
export function validateWebsite(value: string | null | undefined): string | undefined {
  const website = typeof value === 'string' ? value.trim() : '';
  if (website.length === 0) return undefined;
  if (website.length > REPO_WEBSITE_MAX_LENGTH) {
    return `Keep the website URL to ${REPO_WEBSITE_MAX_LENGTH} characters or fewer.`;
  }
  if (/\s/.test(website)) return 'Enter a website URL without spaces.';
  try {
    const parsed = new URL(website);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Enter a URL that starts with http:// or https://.';
    }
    if (!parsed.hostname) return 'Enter a valid website URL.';
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return 'Enter a website URL without a username or password.';
    }
  } catch {
    return 'Enter a valid website URL, for example https://example.com.';
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Create repository                                                   */
/* ------------------------------------------------------------------ */

export type RepoVisibility = 'private' | 'public';

export interface RepoCreateDraft {
  owner: string;
  name: string;
  description: string;
  visibility: RepoVisibility;
  /** `true` maps to `autoInit` (README + initial commit). */
  initialize: boolean;
  defaultBranch: string;
}

export interface RepoCreateDraftErrors {
  owner?: string;
  name?: string;
  description?: string;
  defaultBranch?: string;
}

export function defaultRepoCreateDraft(owner = ''): RepoCreateDraft {
  return {
    owner: normalizeOwner(owner),
    name: '',
    description: '',
    visibility: 'private',
    initialize: true,
    defaultBranch: DEFAULT_REPO_BRANCH,
  };
}

export function hasRepoCreateDraftErrors(errors: RepoCreateDraftErrors): boolean {
  return Object.values(errors).some((message) => typeof message === 'string' && message.length > 0);
}

export function validateRepoCreateDraft(draft: RepoCreateDraft): RepoCreateDraftErrors {
  const errors: RepoCreateDraftErrors = {};
  if (normalizeOwner(draft.owner).length === 0) errors.owner = 'Choose an owner.';
  const nameError = validateRepoName(draft.name);
  if (nameError) errors.name = nameError;
  const descriptionError = validateDescription(draft.description);
  if (descriptionError) errors.description = descriptionError;
  if (draft.initialize) {
    const branchError = validateDefaultBranch(draft.defaultBranch);
    if (branchError) errors.defaultBranch = branchError;
  }
  return errors;
}

/** Build the JSON body for `POST /api/repos`. Only non-empty optional fields are sent. */
export function buildCreateRepositoryRequest(draft: RepoCreateDraft): CreateRepositoryRequest {
  const request: CreateRepositoryRequest = {
    owner: normalizeOwner(draft.owner),
    name: draft.name.trim(),
    private: draft.visibility !== 'public',
    autoInit: draft.initialize,
  };
  const description = draft.description.trim();
  if (description.length > 0) request.description = description;
  if (draft.initialize) request.defaultBranch = draft.defaultBranch.trim();
  return request;
}

export interface RepoCreateFieldErrors {
  owner?: string;
  name?: string;
  description?: string;
  defaultBranch?: string;
}

export interface RepoCreateFieldErrorMapping {
  fields: RepoCreateFieldErrors;
  /** Messages for fields that have no dedicated control in the form. */
  form?: string;
}

/** Map BFF `fieldErrors` onto the create form. Unknown keys become a form notice. */
export function pickRepoCreateFieldErrors(
  fieldErrors: Record<string, string> | undefined,
): RepoCreateFieldErrorMapping {
  const fields: RepoCreateFieldErrors = {};
  const other: string[] = [];
  if (!fieldErrors) return { fields };
  for (const [key, raw] of Object.entries(fieldErrors)) {
    const message = typeof raw === 'string' ? raw.trim() : '';
    if (message.length === 0) continue;
    if (key === 'owner') {
      if (!fields.owner) fields.owner = message;
    } else if (key === 'name' || key === 'repo' || key === 'repository') {
      if (!fields.name) fields.name = message;
    } else if (key === 'description') {
      if (!fields.description) fields.description = message;
    } else if (key === 'defaultBranch' || key === 'default_branch') {
      if (!fields.defaultBranch) fields.defaultBranch = message;
    } else {
      other.push(message);
    }
  }
  return other.length > 0 ? { fields, form: other.join(' ') } : { fields };
}

/* ------------------------------------------------------------------ */
/* General settings                                                    */
/* ------------------------------------------------------------------ */

export interface RepoGeneralSettingsDraft {
  description: string;
  website: string;
  private: boolean;
  defaultBranch: string;
  hasIssues: boolean;
  hasPullRequests: boolean;
}

export interface RepoGeneralSettingsFieldErrors {
  description?: string;
  website?: string;
  defaultBranch?: string;
  /** Server-only: visibility is controlled by the radio group. */
  visibility?: string;
  /** Server-only: Issues feature toggle. */
  issues?: string;
  /** Server-only: pull request feature toggle. */
  pullRequests?: string;
}

export interface RepoGeneralSettingsFieldErrorMapping {
  fields: RepoGeneralSettingsFieldErrors;
  form?: string;
}

export function generalSettingsDraft(settings: RepoGeneralSettings): RepoGeneralSettingsDraft {
  return {
    description: settings.description ?? '',
    website: settings.website ?? '',
    private: settings.private,
    defaultBranch: settings.defaultBranch,
    hasIssues: settings.hasIssues,
    hasPullRequests: settings.hasPullRequests,
  };
}

export function validateRepoGeneralSettingsDraft(
  draft: RepoGeneralSettingsDraft,
): RepoGeneralSettingsFieldErrors {
  const errors: RepoGeneralSettingsFieldErrors = {};
  const descriptionError = validateDescription(draft.description);
  if (descriptionError) errors.description = descriptionError;
  const websiteError = validateWebsite(draft.website);
  if (websiteError) errors.website = websiteError;
  const branchError = validateDefaultBranch(draft.defaultBranch);
  if (branchError) errors.defaultBranch = branchError;
  return errors;
}

export function hasRepoGeneralSettingsFieldErrors(
  errors: RepoGeneralSettingsFieldErrors,
): boolean {
  return Object.values(errors).some(
    (message) => typeof message === 'string' && message.length > 0,
  );
}

/**
 * Only changed fields become part of the PATCH. Description and website are
 * trimmed; clearing either sends `null`, as the shared contract documents.
 */
export function buildRepoGeneralSettingsPatch(
  settings: RepoGeneralSettings,
  draft: RepoGeneralSettingsDraft,
): UpdateRepoGeneralSettingsRequest {
  const patch: UpdateRepoGeneralSettingsRequest = {};
  const current = generalSettingsDraft(settings);

  const nextDescription = draft.description.trim();
  if (nextDescription !== current.description.trim()) {
    patch.description = nextDescription.length > 0 ? nextDescription : null;
  }

  const nextWebsite = draft.website.trim();
  if (nextWebsite !== current.website.trim()) {
    patch.website = nextWebsite.length > 0 ? nextWebsite : null;
  }

  if (draft.private !== settings.private) patch.private = draft.private;

  const nextBranch = draft.defaultBranch.trim();
  if (nextBranch !== settings.defaultBranch) patch.defaultBranch = nextBranch;

  if (draft.hasIssues !== settings.hasIssues) patch.hasIssues = draft.hasIssues;
  if (draft.hasPullRequests !== settings.hasPullRequests) {
    patch.hasPullRequests = draft.hasPullRequests;
  }

  return patch;
}

export function hasRepoGeneralSettingsPatch(
  patch: UpdateRepoGeneralSettingsRequest,
): boolean {
  return Object.keys(patch).length > 0;
}

export function isRepoGeneralSettingsDirty(
  settings: RepoGeneralSettings,
  draft: RepoGeneralSettingsDraft,
): boolean {
  return hasRepoGeneralSettingsPatch(buildRepoGeneralSettingsPatch(settings, draft));
}

/** `{ archived }` body for the archive/unarchive action. */
export function buildArchiveRepositoryRequest(
  archived: boolean,
): UpdateRepoGeneralSettingsRequest {
  return { archived };
}

/**
 * Branch choices for the default-branch select. The current default branch is
 * always present, even when Forgejo's branch list is empty or temporarily
 * behind. An unsaved selection is also kept so the control never loses it.
 */
export function repoBranchOptions(
  settings: Pick<RepoGeneralSettings, 'defaultBranch'>,
  branches: readonly RepoBranchSummary[],
  selected?: string,
): string[] {
  const names = new Set<string>();
  if (settings.defaultBranch) names.add(settings.defaultBranch);
  for (const branch of branches) {
    if (branch.name) names.add(branch.name);
  }
  if (selected) names.add(selected);
  return Array.from(names);
}

/** Map BFF `fieldErrors` onto the general-settings form. */
export function pickRepoGeneralSettingsFieldErrors(
  fieldErrors: Record<string, string> | undefined,
): RepoGeneralSettingsFieldErrorMapping {
  const fields: RepoGeneralSettingsFieldErrors = {};
  const other: string[] = [];
  if (!fieldErrors) return { fields };
  for (const [key, raw] of Object.entries(fieldErrors)) {
    const message = typeof raw === 'string' ? raw.trim() : '';
    if (message.length === 0) continue;
    let target: keyof RepoGeneralSettingsFieldErrors | null = null;
    if (key === 'description') target = 'description';
    else if (key === 'website') target = 'website';
    else if (key === 'defaultBranch' || key === 'default_branch') target = 'defaultBranch';
    else if (key === 'private' || key === 'visibility') target = 'visibility';
    else if (key === 'hasIssues' || key === 'has_issues' || key === 'issues') target = 'issues';
    else if (
      key === 'hasPullRequests' ||
      key === 'has_pull_requests' ||
      key === 'pullRequests' ||
      key === 'pull_requests'
    ) {
      target = 'pullRequests';
    }
    if (target) {
      if (!fields[target]) fields[target] = message;
    } else {
      other.push(message);
    }
  }
  return other.length > 0 ? { fields, form: other.join(' ') } : { fields };
}

/* ------------------------------------------------------------------ */
/* Defensive normalisers                                               */
/* ------------------------------------------------------------------ */

export function normalizeRepoOwner(raw: unknown): RepoOwner | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const login = stringValue(record.login).trim();
  if (login.length === 0) return null;
  return {
    login,
    type: record.type === 'organization' ? 'organization' : 'user',
    avatarUrl: stringValue(record.avatarUrl),
  };
}

/**
 * `GET /api/repos/owners` is specified as `{ items, generatedAt }`; a bare
 * list is tolerated because older BFF builds used one.
 */
export function normalizeRepoOwnersResponse(raw: unknown): RepoOwnersResponse | null {
  let rawItems: unknown;
  let generatedAt = '';
  if (Array.isArray(raw)) {
    rawItems = raw;
  } else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    rawItems = record.items;
    generatedAt = stringValue(record.generatedAt);
  } else {
    return null;
  }
  if (!Array.isArray(rawItems)) return null;
  const items: RepoOwner[] = [];
  for (const entry of rawItems) {
    const owner = normalizeRepoOwner(entry);
    if (owner) items.push(owner);
  }
  return { items, generatedAt };
}

/** Validate the `POST /api/repos` response (a `RepoSummary`). */
export function normalizeRepoSummary(raw: unknown): RepoSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'number' && Number.isFinite(record.id) ? record.id : null;
  const name = stringValue(record.name).trim();
  const owner = normalizeRepoOwner(record.owner);
  if (id === null || name.length === 0 || !owner) return null;
  return {
    id,
    owner,
    name,
    fullName: stringValue(record.fullName).trim() || `${owner.login}/${name}`,
    description: nonEmptyStringOrNull(record.description),
    private: record.private !== false,
    empty: record.empty === true,
    defaultBranch: stringValue(record.defaultBranch).trim() || DEFAULT_REPO_BRANCH,
    htmlUrl: stringValue(record.htmlUrl),
    cloneUrl: stringValue(record.cloneUrl),
    sshUrl: stringValue(record.sshUrl),
    updatedAt: stringValue(record.updatedAt),
  };
}

export function normalizeRepoBranchSummary(raw: unknown): RepoBranchSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const name = stringValue(record.name).trim();
  if (name.length === 0) return null;
  return {
    name,
    sha: stringValue(record.sha),
    isProtected: record.isProtected === true,
    updatedAt: nullableString(record.updatedAt),
  };
}

export function normalizeRepoGeneralSettings(raw: unknown): RepoGeneralSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const owner = stringValue(record.owner).trim();
  const name = stringValue(record.name).trim();
  if (owner.length === 0 || name.length === 0) return null;
  return {
    owner,
    name,
    fullName: stringValue(record.fullName).trim() || `${owner}/${name}`,
    description: nullableString(record.description),
    website: nullableString(record.website),
    /* Privacy-safe defaults when a field is missing from an older BFF. */
    private: record.private !== false,
    archived: record.archived === true,
    defaultBranch: stringValue(record.defaultBranch).trim() || DEFAULT_REPO_BRANCH,
    hasIssues: record.hasIssues !== false,
    hasPullRequests: record.hasPullRequests !== false,
    canAdmin: record.canAdmin === true,
    updatedAt: stringValue(record.updatedAt),
  };
}

export function normalizeRepoGeneralSettingsResponse(
  raw: unknown,
): RepoGeneralSettingsResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const settings = normalizeRepoGeneralSettings(record.settings);
  if (!settings) return null;
  const branches: RepoBranchSummary[] = [];
  if (Array.isArray(record.branches)) {
    for (const entry of record.branches) {
      const branch = normalizeRepoBranchSummary(entry);
      if (branch) branches.push(branch);
    }
  }
  return {
    settings,
    branches,
    generatedAt: stringValue(record.generatedAt),
  };
}

export function normalizeDeleteRepositoryResponse(
  raw: unknown,
): DeleteRepositoryResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.deleted !== 'boolean') return null;
  return { deleted: record.deleted, fullName: stringValue(record.fullName) };
}
