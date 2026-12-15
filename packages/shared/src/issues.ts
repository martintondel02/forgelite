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
