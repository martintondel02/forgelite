/** Issue list/detail and comment contracts. */

export type IssueState = 'open' | 'closed'

export interface IssueActor {
  login: string
  name: string
  avatarUrl: string
}

export interface IssueLabel {
  name: string
  color: string
}

export interface IssueSummary {
  id: number
  number: number
  title: string
  body: string
  state: IssueState
  stateReason: 'completed' | 'not_planned' | null
  author: IssueActor
  assignees: string[]
  labels: IssueLabel[]
  commentsCount: number
  createdAt: string
  updatedAt: string
  closedAt?: string
  milestone: string | null
}

export interface IssueListResponse {
  items: IssueSummary[]
  counts: { open: number; closed: number }
  generatedAt: string
}

export interface IssueComment {
  id: number
  author: IssueActor
  body: string
  createdAt: string
}

export interface IssueDetail extends IssueSummary {
  comments: IssueComment[]
}

export interface CreateIssueRequest {
  title: string
  body: string
}

export interface CreateIssueCommentRequest {
  body: string
}

export interface EditIssueStateRequest {
  state: IssueState
}

/** Repository label catalogue for issue metadata editing. */
export interface IssueLabelOption {
  id: number
  name: string
  color: string
  description: string | null
}

/** Repository milestone catalogue for issue metadata editing. */
export interface IssueMilestoneOption {
  id: number
  title: string
  state: 'open' | 'closed'
  dueOn?: string
}

/** Replace the editable metadata of an issue; omitted fields are untouched. */
export interface PatchIssueMetadataRequest {
  /** Label names (preferred) or numeric label ids. */
  labels?: Array<string | number>
  /** Logins. */
  assignees?: string[]
  /** Milestone id, or null to clear. */
  milestone?: number | null
}
