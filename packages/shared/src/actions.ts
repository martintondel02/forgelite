/**
 * Forgejo Actions workflow-run and log contracts for the ForgeLite SPA.
 * The BFF maps Forgejo's ActionRun/ActionRunJob DTOs into these shapes.
 */

export type WorkflowRunStatus =
  | 'queued'
  | 'waiting'
  | 'in_progress'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'blocked'
  | 'unknown'

export type WorkflowRunConclusion =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | null

export interface WorkflowActor {
  login: string
  name: string
  avatarUrl: string
}

export interface WorkflowRunSummary {
  id: number
  number: number
  workflow: string
  title: string
  branch: string
  sha: string
  shortSha: string
  event: string
  actor: WorkflowActor | null
  status: WorkflowRunStatus
  conclusion: WorkflowRunConclusion
  createdAt: string
  startedAt?: string
  stoppedAt?: string
  durationMs: number | null
  attempt: number
  htmlUrl: string
}

export interface WorkflowStep {
  number: number
  name: string
  status: WorkflowRunStatus
  conclusion: WorkflowRunConclusion
  startedAt?: string
  stoppedAt?: string
}

export interface WorkflowJob {
  id: number
  runId: number
  name: string
  status: WorkflowRunStatus
  conclusion: WorkflowRunConclusion
  attempt: number
  runner: string | null
  needs: string[]
  startedAt?: string
  stoppedAt?: string
  htmlUrl: string
  steps: WorkflowStep[]
}

export interface WorkflowRunDetail extends WorkflowRunSummary {
  jobs: WorkflowJob[]
}

export interface WorkflowRunListResponse {
  items: WorkflowRunSummary[]
  total: number
  generatedAt: string
}

export interface WorkflowLogResponse {
  runId: number
  jobId?: number
  step?: number
  text: string
  truncated: boolean
  fetchedAt: string
}
