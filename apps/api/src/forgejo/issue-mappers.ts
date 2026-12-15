import type {
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueLabel,
  IssueLabelOption,
  IssueMilestoneOption,
  IssueState,
  IssueSummary,
} from '@forgelite/shared'
import type { ForgejoIssueComment, ForgejoLabel, ForgejoUser } from './types.js'
import { nonEmptyString } from './mappers.js'

/**
 * Raw Forgejo issue DTOs and their mapping into the `@forgelite/shared` issue
 * contract.
 *
 * Like the pull-request mappers, this is the only place raw Forgejo issue
 * payloads may be read. Every field is optional and validated defensively:
 * Forgejo may add fields or omit optional ones without breaking the BFF, and a
 * malformed element is dropped instead of surfacing `undefined` to the SPA.
 */

/** Minimal raw Forgejo milestone shape used by the issue contract. */
export interface ForgejoIssueMilestone {
  id?: number
  title?: string
  state?: string
  /** Deadline; absent/null when the milestone has no due date. */
  due_on?: string | null
  description?: string
}

/** Fields of `GET /repos/{owner}/{repo}/issues[/{index}]` the BFF reads. */
export interface ForgejoIssue {
  id?: number
  number?: number
  title?: string
  body?: string
  state?: string
  /** Forgejo only exposes a reason on newer builds; absent is a valid state. */
  state_reason?: string | null
  user?: ForgejoUser | null
  assignee?: ForgejoUser | null
  assignees?: ForgejoUser[] | null
  labels?: ForgejoLabel[] | null
  /** Number of comments, named `comments` by Forgejo's Issue struct. */
  comments?: number
  created_at?: string
  updated_at?: string
  closed_at?: string | null
  milestone?: ForgejoIssueMilestone | null
  /** Present when the same endpoint returns a pull request instead of an issue. */
  pull_request?: unknown
  html_url?: string
}

const DEFAULT_LABEL_COLOR = 'd8dee9'

/** Map a Forgejo user to the stable, transport-safe issue actor shape. */
export function toIssueActor(user: ForgejoUser | null | undefined): IssueActor {
  const login = nonEmptyString(user?.login) ?? 'unknown'
  return {
    login,
    name: nonEmptyString(user?.full_name) ?? login,
    avatarUrl: nonEmptyString(user?.avatar_url) ?? '',
  }
}

export function toIssueState(value: unknown): IssueState {
  return (nonEmptyString(value) ?? 'open').toLowerCase() === 'closed' ? 'closed' : 'open'
}

/** Only the Forgejo state reasons the shared contract models are exposed. */
export function toIssueStateReason(value: unknown): IssueSummary['stateReason'] {
  switch (nonEmptyString(value)?.toLowerCase()) {
    case 'completed':
      return 'completed'
    case 'not_planned':
      return 'not_planned'
    default:
      return null
  }
}

/** Labels are deduplicated by name; unnamed labels are dropped. */
export function toIssueLabels(labels: readonly ForgejoLabel[] | null | undefined): IssueLabel[] {
  const mapped: IssueLabel[] = []
  const seen = new Set<string>()
  for (const label of labels ?? []) {
    const name = nonEmptyString(label.name)
    if (name === null) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    mapped.push({ name, color: nonEmptyString(label.color) ?? DEFAULT_LABEL_COLOR })
  }
  return mapped
}

/** Forgejo emits Go's zero timestamp for "no deadline"; treat it as absent. */
function issueDateOrUndefined(value: unknown): string | undefined {
  const raw = nonEmptyString(value)
  if (raw === null) return undefined
  if (raw.startsWith('0001-01-01')) return undefined
  return raw
}

/** Map a repository label to the metadata-editing catalogue option. */
export function toIssueLabelOption(raw: ForgejoLabel): IssueLabelOption | null {
  if (typeof raw !== 'object' || raw === null) return null
  const id =
    typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : null
  const name = nonEmptyString(raw.name)
  if (id === null || name === null) return null
  return {
    id,
    name,
    color: nonEmptyString(raw.color) ?? DEFAULT_LABEL_COLOR,
    description: nonEmptyString(raw.description),
  }
}

/** Map a repository milestone to the metadata-editing catalogue option. */
export function toIssueMilestoneOption(raw: ForgejoIssueMilestone): IssueMilestoneOption | null {
  if (typeof raw !== 'object' || raw === null) return null
  const id =
    typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : null
  const title = nonEmptyString(raw.title)
  if (id === null || title === null) return null
  const option: IssueMilestoneOption = { id, title, state: toIssueState(raw.state) }
  const dueOn = issueDateOrUndefined(raw.due_on)
  if (dueOn !== undefined) option.dueOn = dueOn
  return option
}

function toAssigneeLogins(raw: ForgejoIssue): string[] {
  const logins: string[] = []
  const seen = new Set<string>()
  for (const user of raw.assignees ?? []) {
    const login = nonEmptyString(user.login)
    if (login === null || seen.has(login)) continue
    seen.add(login)
    logins.push(login)
  }
  const single = nonEmptyString(raw.assignee?.login)
  if (single !== null && !seen.has(single)) logins.push(single)
  return logins
}

function toCommentsCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** Map a Forgejo issue (or issue-shaped search hit) to `IssueSummary`. */
export function toIssueSummary(raw: ForgejoIssue): IssueSummary {
  const createdAt = nonEmptyString(raw.created_at) ?? new Date().toISOString()
  const summary: IssueSummary = {
    id: typeof raw.id === 'number' ? raw.id : 0,
    number: typeof raw.number === 'number' ? raw.number : 0,
    title: nonEmptyString(raw.title) ?? 'Untitled issue',
    body: typeof raw.body === 'string' ? raw.body : '',
    state: toIssueState(raw.state),
    stateReason: toIssueStateReason(raw.state_reason),
    author: toIssueActor(raw.user),
    assignees: toAssigneeLogins(raw),
    labels: toIssueLabels(raw.labels),
    commentsCount: toCommentsCount(raw.comments),
    createdAt,
    updatedAt: nonEmptyString(raw.updated_at) ?? createdAt,
    milestone: nonEmptyString(raw.milestone?.title),
  }
  const closedAt = nonEmptyString(raw.closed_at)
  if (closedAt !== null) summary.closedAt = closedAt
  return summary
}

/** Map one issue comment; malformed payloads still produce a usable element. */
export function toIssueComment(raw: ForgejoIssueComment | null | undefined): IssueComment {
  return {
    id: typeof raw?.id === 'number' ? raw.id : 0,
    author: toIssueActor(raw?.user),
    body: typeof raw?.body === 'string' ? raw.body : '',
    createdAt: nonEmptyString(raw?.created_at) ?? new Date().toISOString(),
  }
}

/**
 * Combine the issue resource and its comment list into `IssueDetail`.
 * Returns `null` only when the issue body is not an object (a protocol-shaped
 * miss that the route maps to a 404).
 */
export function toIssueDetail(raw: unknown, commentsRaw: unknown): IssueDetail | null {
  if (typeof raw !== 'object' || raw === null) return null
  const summary = toIssueSummary(raw as ForgejoIssue)
  const comments: IssueComment[] = []
  for (const comment of Array.isArray(commentsRaw) ? commentsRaw : []) {
    // Defensive: skip elements that are not objects at all.
    if (typeof comment !== 'object' || comment === null) continue
    comments.push(toIssueComment(comment as ForgejoIssueComment))
  }
  return { ...summary, comments }
}

/** True when a `/issues` list element is actually a pull request. */
export function isPullRequestIssue(raw: ForgejoIssue): boolean {
  return raw.pull_request !== undefined && raw.pull_request !== null
}

/** Read a Forgejo list payload that may be a bare array or `{ data: [...] }`. */
export function asUnknownArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value === 'object' && value !== null) {
    const data = (value as { data?: unknown }).data
    if (Array.isArray(data)) return data
  }
  return []
}

/** Read a Forgejo issue list payload that may be a bare array or `{ data: [...] }`. */
export function asIssueArray(value: unknown): ForgejoIssue[] {
  return asUnknownArray(value) as ForgejoIssue[]
}
