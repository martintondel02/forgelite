import type {
  ForgeLiteUser,
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueLabel,
  IssueSummary,
} from '@forgelite/shared';
import type { Label, User } from '../../types.ts';
import { hueFor, initialsFor } from '../names.ts';

/**
 * Adapter between the BFF's issue transport contracts (`@forgelite/shared`)
 * and the small view models the live issues screens render.
 *
 * The prototype's issue screens are AppContext-driven and use fixture-shaped
 * types; the live slice only needs the subset that real data can fill. Keeping
 * the mapping here means the views never know about `IssueActor`/`IssueSummary`
 * and the mapping is testable with Node's native test runner (no DOM).
 */

export type IssueListSort = 'newest' | 'oldest' | 'comments';

export interface IssueRowModel {
  id: number;
  number: number;
  title: string;
  body: string;
  state: IssueSummary['state'];
  stateReason: IssueSummary['stateReason'];
  author: User;
  assignees: User[];
  labels: Label[];
  commentsCount: number;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  milestone: string | null;
}

export interface IssueCommentModel {
  id: number;
  author: User;
  body: string;
  createdAt: string;
}

export interface IssueDetailModel extends IssueRowModel {
  comments: IssueCommentModel[];
}

export interface LabelOption {
  name: string;
  color: string;
}

const FALLBACK_LABEL_COLOR = '#8b949e';

/**
 * Forgejo returns label colours without a leading `#` (and sometimes as a
 * three-digit shorthand). Normalise to a CSS-safe value, falling back to the
 * neutral label colour rather than rendering an invisible pill.
 */
export function normalizeLabelColor(color: string | undefined | null): string {
  const value = (color ?? '').trim();
  if (/^[0-9a-f]{6}$/i.test(value)) return `#${value}`;
  if (/^[0-9a-f]{3}$/i.test(value)) return `#${value}`;
  if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value)) return value;
  return FALLBACK_LABEL_COLOR;
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

/** A full actor (author / commenter) with a real avatar URL when supplied. */
export function mapIssueActor(actor: IssueActor): User {
  const name = actor.name?.trim() || actor.login;
  return {
    login: actor.login,
    name,
    initials: initialsFor(actor.name, actor.login),
    hue: hueFor(actor.login),
    avatarUrl: actor.avatarUrl || undefined,
  };
}

/** Login-only references (assignees) until a full actor is known. */
export function mapFallbackUser(login: string): User {
  return {
    login,
    name: login.replace(/[-_]/g, ' '),
    initials: initialsFor(undefined, login),
    hue: hueFor(login),
  };
}

/** The signed-in BFF user, for the composer identity and avatar. */
export function mapViewer(user: ForgeLiteUser): User {
  return {
    login: user.login,
    name: user.name?.trim() || user.login,
    email: user.email ?? undefined,
    initials: initialsFor(user.name, user.login),
    hue: hueFor(user.login),
    avatarUrl: user.avatarUrl || undefined,
  };
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

export function mapIssueLabel(label: IssueLabel): Label {
  return { name: label.name, color: normalizeLabelColor(label.color) };
}

/* ------------------------------------------------------------------ */
/* Issues                                                              */
/* ------------------------------------------------------------------ */

export function mapIssueSummary(summary: IssueSummary): IssueRowModel {
  const row: IssueRowModel = {
    id: summary.id,
    number: summary.number,
    title: summary.title,
    body: summary.body,
    state: summary.state,
    stateReason: summary.stateReason,
    author: mapIssueActor(summary.author),
    assignees: summary.assignees.map(mapFallbackUser),
    labels: summary.labels.map(mapIssueLabel),
    commentsCount: summary.commentsCount,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    milestone: summary.milestone,
  };
  if (summary.closedAt) row.closedAt = summary.closedAt;
  return row;
}

export function mapIssueComment(comment: IssueComment): IssueCommentModel {
  return {
    id: comment.id,
    author: mapIssueActor(comment.author),
    body: comment.body,
    createdAt: comment.createdAt,
  };
}

export function mapIssueDetail(detail: IssueDetail): IssueDetailModel {
  return {
    ...mapIssueSummary(detail),
    /* The detail payload is authoritative for the timeline; use its length so
     * a stale count from a list snapshot can never disagree with the rendered
     * comments. */
    commentsCount: detail.comments.length,
    closedAt: detail.closedAt,
    comments: detail.comments.map(mapIssueComment),
  };
}

/* ------------------------------------------------------------------ */
/* Live-user registration helpers                                      */
/* ------------------------------------------------------------------ */

function upsertUser(map: Map<string, User>, entry: User): void {
  const existing = map.get(entry.login);
  /* Prefer the richer actor record (with an avatar) when both exist. */
  if (!existing || (!existing.avatarUrl && entry.avatarUrl)) map.set(entry.login, entry);
}

function collectUsers(
  entries: Array<{ author: IssueActor; assignees: string[] }>,
): User[] {
  const map = new Map<string, User>();
  for (const entry of entries) {
    upsertUser(map, mapIssueActor(entry.author));
  }
  for (const entry of entries) {
    for (const login of entry.assignees) {
      if (!map.has(login)) upsertUser(map, mapFallbackUser(login));
    }
  }
  return [...map.values()];
}

/** Unique authors + assignees, for `registerLiveUsers` (real avatars). */
export function collectIssueUsersFromSummaries(items: IssueSummary[]): User[] {
  return collectUsers(items);
}

export function collectIssueUsersFromDetail(detail: IssueDetail): User[] {
  const map = new Map<string, User>();
  upsertUser(map, mapIssueActor(detail.author));
  for (const login of detail.assignees) {
    if (!map.has(login)) upsertUser(map, mapFallbackUser(login));
  }
  for (const comment of detail.comments) {
    upsertUser(map, mapIssueActor(comment.author));
  }
  return [...map.values()];
}

/* ------------------------------------------------------------------ */
/* List query helpers (pure)                                           */
/* ------------------------------------------------------------------ */

/** Append a freshly loaded page, de-duplicating by issue number. */
export function mergeIssuePages(
  existing: IssueRowModel[],
  incoming: IssueRowModel[],
): IssueRowModel[] {
  const seen = new Set(existing.map((row) => row.number));
  const merged = [...existing];
  for (const row of incoming) {
    if (seen.has(row.number)) continue;
    seen.add(row.number);
    merged.push(row);
  }
  return merged;
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Client-side ordering of the loaded issue pages. The BFF list endpoint only
 * supports state/search/label filters, so "newest / oldest / most commented"
 * are applied to the rows already fetched (and remain stable across pages).
 */
export function sortIssueRows(
  rows: IssueRowModel[],
  sort: IssueListSort,
): IssueRowModel[] {
  const copy = [...rows];
  copy.sort((left, right) => {
    if (sort === 'comments') {
      return (
        right.commentsCount - left.commentsCount ||
        timestamp(right.createdAt) - timestamp(left.createdAt) ||
        right.number - left.number
      );
    }
    const delta = timestamp(left.createdAt) - timestamp(right.createdAt);
    return (sort === 'oldest' ? delta : -delta) || left.number - right.number;
  });
  return copy;
}

/**
 * Label options observed in the loaded rows. The list contract carries labels
 * per issue, not a repository label catalogue, so the filter only offers labels
 * that real loaded data contains (plus the active one, which must stay visible).
 */
export function collectLabelOptions(
  rows: IssueRowModel[],
  activeLabel?: string,
): LabelOption[] {
  const map = new Map<string, LabelOption>();
  for (const row of rows) {
    for (const label of row.labels) {
      if (!map.has(label.name)) map.set(label.name, { name: label.name, color: label.color });
    }
  }
  const options = [...map.values()].sort((left, right) => left.name.localeCompare(right.name));
  if (activeLabel && !map.has(activeLabel)) {
    options.unshift({ name: activeLabel, color: FALLBACK_LABEL_COLOR });
  }
  return options;
}

/* ------------------------------------------------------------------ */
/* URLs                                                                */
/* ------------------------------------------------------------------ */

const encode = encodeURIComponent;

export function issuesHref(owner: string, repo: string): string {
  return `/repos/${encode(owner)}/${encode(repo)}/issues`;
}

export function issueHref(owner: string, repo: string, number: number): string {
  return `${issuesHref(owner, repo)}/${number}`;
}

/** Human label for the issue state, used by the list rows and the detail pill. */
export function issueStateLabel(state: IssueSummary['state']): string {
  return state === 'open' ? 'Open' : 'Closed';
}

/** Human copy for the closed timeline event; no actor is invented. */
export function closedEventLabel(
  stateReason: IssueSummary['stateReason'],
): string {
  if (stateReason === 'completed') return 'Issue closed as completed';
  if (stateReason === 'not_planned') return 'Issue closed as not planned';
  return 'Issue closed';
}
