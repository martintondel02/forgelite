import type {
  IssueDetail,
  IssueLabelOption,
  IssueMilestoneOption,
  PatchIssueMetadataRequest,
} from '@forgelite/shared';
import type { IssueDetailModel } from './issue-adapter.ts';
import { normalizeLabelColor } from './issue-adapter.ts';

/**
 * Pure model + edit-state helpers for issue metadata (labels, assignees,
 * milestone).
 *
 * The BFF patch contract only carries the fields that changed, so the editor
 * needs a baseline snapshot to diff against. Keeping the mapping, diffing and
 * option normalisation here means the view stays render-focused and Node's
 * native test runner can cover the rules without a DOM.
 */

/** One selectable assignee. Logins are canonical; names are presentation only. */
export interface AssigneeOption {
  login: string;
  name: string;
}

export interface MetadataDraft {
  /** Label names, in catalogue order (names are what the BFF prefers). */
  labels: string[];
  /** Logins. */
  assignees: string[];
  /** Milestone id, or null for "no milestone". */
  milestone: number | null;
}

export interface MetadataBaseline extends MetadataDraft {
  /**
   * The issue's current milestone title. Needed when the title is not present
   * in the fetched catalogue: the editor must not silently clear it.
   */
  milestoneTitle: string | null;
}

export type MetadataField = 'labels' | 'assignees' | 'milestone';
export type MetadataFieldErrors = Partial<Record<MetadataField, string>>;

export interface AssigneeOptionsInput {
  viewer?: { login: string; name?: string } | null;
  /** Extra logins to keep selectable (e.g. a draft that is ahead of the issue). */
  selected?: string[];
}

/* ------------------------------------------------------------------ */
/* Option normalisation                                                */
/* ------------------------------------------------------------------ */

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function unwrapOptionList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const items = (payload as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return [];
}

/**
 * Validate the repository label catalogue. Malformed rows are dropped; colours
 * are normalised through the same helper the read-only pills use, and duplicate
 * ids/names cannot produce duplicate checkboxes.
 */
export function normalizeLabelOptions(payload: unknown): IssueLabelOption[] {
  const seenIds = new Set<number>();
  const seenNames = new Set<string>();
  const options: IssueLabelOption[] = [];

  for (const raw of unwrapOptionList(payload)) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const id = asId(record.id);
    const name = asString(record.name);
    if (id === null || name === null) continue;
    const key = name.toLowerCase();
    if (seenIds.has(id) || seenNames.has(key)) continue;
    seenIds.add(id);
    seenNames.add(key);
    options.push({
      id,
      name,
      color: normalizeLabelColor(typeof record.color === 'string' ? record.color : undefined),
      description: asString(record.description),
    });
  }

  return options.sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Validate the milestone catalogue. Open milestones lead (they are the useful
 * ones when triaging), then by due date, then title.
 */
export function normalizeMilestoneOptions(payload: unknown): IssueMilestoneOption[] {
  const seen = new Set<number>();
  const options: IssueMilestoneOption[] = [];

  for (const raw of unwrapOptionList(payload)) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const id = asId(record.id);
    const title = asString(record.title);
    if (id === null || title === null || seen.has(id)) continue;
    seen.add(id);
    const state = record.state === 'closed' ? 'closed' : 'open';
    const dueOn = asString(record.dueOn) ?? undefined;
    options.push({ id, title, state, dueOn });
  }

  return options.sort((left, right) => {
    if (left.state !== right.state) return left.state === 'open' ? -1 : 1;
    /* Soonest due date first; undated milestones follow in title order. */
    if (left.dueOn && right.dueOn) return left.dueOn.localeCompare(right.dueOn);
    if (left.dueOn) return -1;
    if (right.dueOn) return 1;
    return left.title.localeCompare(right.title);
  });
}

/* ------------------------------------------------------------------ */
/* Draft / baseline                                                    */
/* ------------------------------------------------------------------ */

function matchingMilestoneId(
  title: string | null,
  milestones: IssueMilestoneOption[],
): number | null {
  if (!title) return null;
  return milestones.find((milestone) => milestone.title === title)?.id ?? null;
}

export function createMetadataDraft(
  issue: IssueDetailModel,
  milestones: IssueMilestoneOption[],
): MetadataDraft {
  return {
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((assignee) => assignee.login),
    milestone: matchingMilestoneId(issue.milestone, milestones),
  };
}

export function createMetadataBaseline(
  issue: IssueDetailModel,
  milestones: IssueMilestoneOption[],
): MetadataBaseline {
  return {
    ...createMetadataDraft(issue, milestones),
    milestoneTitle: issue.milestone,
  };
}

function sameStringSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((value) => set.has(value));
}

export function isMetadataDirty(baseline: MetadataDraft, draft: MetadataDraft): boolean {
  return (
    !sameStringSet(baseline.labels, draft.labels) ||
    !sameStringSet(baseline.assignees, draft.assignees) ||
    baseline.milestone !== draft.milestone
  );
}

/**
 * Build the minimal PATCH body: omitted fields stay untouched on the server.
 * Returns null when nothing changed, which lets the view close the editor
 * without a pointless round trip. Arrays are sorted for a stable request body.
 */
export function buildMetadataPatch(
  baseline: MetadataDraft,
  draft: MetadataDraft,
): PatchIssueMetadataRequest | null {
  const patch: PatchIssueMetadataRequest = {};
  let changed = false;

  if (!sameStringSet(baseline.labels, draft.labels)) {
    patch.labels = [...draft.labels].sort((left, right) => left.localeCompare(right));
    changed = true;
  }
  if (!sameStringSet(baseline.assignees, draft.assignees)) {
    patch.assignees = [...draft.assignees].sort((left, right) => left.localeCompare(right));
    changed = true;
  }
  if (baseline.milestone !== draft.milestone) {
    patch.milestone = draft.milestone;
    changed = true;
  }

  return changed ? patch : null;
}

/* ------------------------------------------------------------------ */
/* Selection helpers                                                   */
/* ------------------------------------------------------------------ */

export function toggleMetadataLabel(draft: MetadataDraft, name: string): MetadataDraft {
  const selected = draft.labels.includes(name);
  return {
    ...draft,
    labels: selected
      ? draft.labels.filter((label) => label !== name)
      : [...draft.labels, name],
  };
}

export function toggleMetadataAssignee(draft: MetadataDraft, login: string): MetadataDraft {
  const selected = draft.assignees.includes(login);
  return {
    ...draft,
    assignees: selected
      ? draft.assignees.filter((assignee) => assignee !== login)
      : [...draft.assignees, login],
  };
}

export function addMetadataAssignee(draft: MetadataDraft, login: string): MetadataDraft {
  return draft.assignees.includes(login)
    ? draft
    : { ...draft, assignees: [...draft.assignees, login] };
}

export function removeMetadataAssignee(draft: MetadataDraft, login: string): MetadataDraft {
  return {
    ...draft,
    assignees: draft.assignees.filter((assignee) => assignee !== login),
  };
}

export function setMetadataMilestone(
  draft: MetadataDraft,
  milestone: number | null,
): MetadataDraft {
  return { ...draft, milestone };
}

/**
 * Normalise a typed assignee login. Mirrors the BFF's own patch-schema pattern
 * exactly so the editor never rejects a login the server would accept; the BFF
 * still owns existence and permission checks.
 */
export function normalizeAssigneeInput(raw: string): string | null {
  const value = raw.trim().replace(/^@+/, '');
  if (!value || value.length > 100) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)) return null;
  return value;
}

/**
 * Selectable assignees for this issue: everyone already attached to the issue
 * (author, assignees, commenters), the signed-in viewer, and any logins kept by
 * the draft. There is no repository-collaborator endpoint in this phase, so the
 * list is intentionally derived from real issue data plus free-typed logins.
 */
export function collectAssigneeOptions(
  issue: IssueDetailModel,
  input: AssigneeOptionsInput = {},
): AssigneeOption[] {
  const map = new Map<string, AssigneeOption>();

  function add(login: string | null | undefined, name?: string): void {
    if (!login) return;
    const normalized = login.trim();
    if (!normalized || map.has(normalized)) return;
    map.set(normalized, {
      login: normalized,
      name: (name ?? '').trim() || normalized.replace(/[-_]/g, ' '),
    });
  }

  add(issue.author.login, issue.author.name);
  for (const assignee of issue.assignees) add(assignee.login, assignee.name);
  for (const comment of issue.comments) add(comment.author.login, comment.author.name);
  if (input.viewer) add(input.viewer.login, input.viewer.name);
  for (const login of input.selected ?? []) add(login);

  return [...map.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/* ------------------------------------------------------------------ */
/* Presentation helpers                                                */
/* ------------------------------------------------------------------ */

function formatDueDate(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  return new Date(parsed).toISOString().slice(0, 10);
}

/** One-line milestone label for a `<select>` / summary row. */
export function formatMilestoneOption(milestone: IssueMilestoneOption): string {
  const suffix =
    milestone.state === 'closed'
      ? ' (closed)'
      : milestone.dueOn
        ? ` · due ${formatDueDate(milestone.dueOn)}`
        : '';
  return `${milestone.title}${suffix}`;
}

/** Short, human description of a patch for the success toast. */
export function summarizeMetadataPatch(patch: PatchIssueMetadataRequest): string {
  const parts: string[] = [];
  if (patch.labels) {
    parts.push(`${patch.labels.length} ${patch.labels.length === 1 ? 'label' : 'labels'} selected`);
  }
  if (patch.assignees) {
    parts.push(
      `${patch.assignees.length} ${patch.assignees.length === 1 ? 'assignee' : 'assignees'} selected`,
    );
  }
  if (patch.milestone !== undefined) {
    parts.push(patch.milestone === null ? 'milestone cleared' : 'milestone updated');
  }
  return parts.join(' · ') || 'Issue metadata saved';
}

/**
 * Pull only the metadata field errors out of the shared error contract. Zod
 * reports array-item problems as `assignees.0`/`labels.2`, so prefixed keys are
 * mapped back to their field instead of degrading to a generic banner.
 */
export function pickMetadataFieldErrors(
  fieldErrors: Record<string, string> | undefined,
): MetadataFieldErrors {
  const result: MetadataFieldErrors = {};
  for (const key of ['labels', 'assignees', 'milestone'] as const) {
    const direct = fieldErrors?.[key];
    const prefixedKey = Object.keys(fieldErrors ?? {}).find((candidate) =>
      candidate.startsWith(`${key}.`),
    );
    const candidate = direct ?? (prefixedKey ? fieldErrors?.[prefixedKey] : undefined);
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      result[key] = candidate.trim();
    }
  }
  return result;
}

/**
 * Apply a draft to the current issue model. Used for the optimistic sidebar
 * update before the PATCH round trip; the refreshed `IssueDetail` remains the
 * source of truth after the save.
 */
export function applyMetadataDraft(
  issue: IssueDetailModel,
  draft: MetadataDraft,
  milestones: IssueMilestoneOption[],
): IssueDetailModel {
  const milestoneTitle =
    draft.milestone === null
      ? null
      : milestones.find((milestone) => milestone.id === draft.milestone)?.title ?? null;
  return {
    ...issue,
    labels: draft.labels.map((name) => ({
      name,
      color: issue.labels.find((label) => label.name === name)?.color ?? '#8b949e',
    })),
    assignees: draft.assignees.map((login) => {
      const known = issue.assignees.find((assignee) => assignee.login === login);
      return (
        known ?? {
          login,
          name: login.replace(/[-_]/g, ' '),
          initials: login.slice(0, 2).toUpperCase(),
          hue: 210,
        }
      );
    }),
    milestone: milestoneTitle,
  };
}
