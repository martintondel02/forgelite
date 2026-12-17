/* ------------------------------------------------------------------ *
 * OpenGit — shared domain types
 * All timestamps are ISO strings. Hash-based data is intentionally mock.
 * ------------------------------------------------------------------ */

export type Theme = 'dark' | 'light';

export interface User {
  login: string;
  name: string;
  email?: string;
  bio?: string;
  company?: string;
  location?: string;
  website?: string;
  role?: string;
  /** Initials shown in the generated avatar. */
  initials: string;
  /** Base hue used by the deterministic avatar treatment. */
  hue: number;
  /** Optional emoji/status. */
  status?: string;
  isBot?: boolean;
  /** Forgejo avatar URL. Only set for live users; demo users render generated avatars. */
  avatarUrl?: string;
}

export interface Org {
  login: string;
  name: string;
  description: string;
  initials: string;
  hue: number;
  plan: 'Team' | 'Enterprise' | 'Personal' | 'Community';
  memberCount: number;
  repoCount: number;
  verified?: boolean;
}

export interface Branch {
  name: string;
  sha: string;
  updatedAt: string;
  protected?: boolean;
  author?: string;
}

export interface Tag {
  name: string;
  sha: string;
  date: string;
  notes?: string;
  prerelease?: boolean;
}

export type LanguageName =
  | 'Rust'
  | 'TypeScript'
  | 'Go'
  | 'HCL'
  | 'Markdown'
  | 'Shell'
  | 'YAML'
  | 'JSON'
  | 'CSS';

export interface LanguageStat {
  name: LanguageName;
  percent: number;
  color: string;
}

export interface Repo {
  id: string;
  owner: string;
  name: string;
  description: string;
  visibility: 'public' | 'private' | 'internal';
  language: LanguageName;
  languageColor: string;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  openPRs: number;
  defaultBranch: string;
  branches: Branch[];
  tags: Tag[];
  topics: string[];
  updatedAt: string;
  pushedAt: string;
  createdAt: string;
  license: string;
  homepage?: string;
  empty?: boolean;
  archived?: boolean;
  template?: boolean;
  sizeKb: number;
  languages: LanguageStat[];
  release?: {
    tag: string;
    title: string;
    date: string;
    notes: string;
    downloads: number;
  };
  /** Extra metadata shown in the repository header dropdown. */
  about?: string;
  socialPreviewHue?: number;
}

/* ------------------------------- Code ------------------------------ */

export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  children?: FileNode[];
}

export interface RepoFile {
  path: string;
  language: string;
  content: string;
  /** Human-readable byte size. Omit for generated files. */
  size?: number;
}

export interface Commit {
  sha: string;
  shortSha: string;
  message: string;
  body?: string;
  author: string;
  date: string;
  additions?: number;
  deletions?: number;
  filesChanged?: number;
  verified?: boolean;
  parents?: string[];
  coAuthors?: string[];
}

export interface RepoCode {
  tree: FileNode[];
  files: Record<string, RepoFile>;
  commits: Commit[];
  readme?: string;
  readmePath?: string;
  /** Extra branch labels used by the file finder. */
  contributionHint?: string;
}

/* --------------------------- Pull requests ------------------------- */

export type PRState = 'open' | 'closed' | 'merged';
export type ReviewDecision =
  | 'approved'
  | 'changes_requested'
  | 'review_required'
  | null;

export interface Label {
  name: string;
  color: string;
  description?: string;
}

export interface Reviewer {
  login: string;
  state: 'pending' | 'approved' | 'changes_requested' | 'commented';
  submittedAt?: string;
}

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  edited?: boolean;
  reactions?: { emoji: string; count: number }[];
  /** Live-mode: true once the comment exists on the server (edit/delete safe). */
  persisted?: boolean;
}

export interface ReviewThread {
  id: string;
  filePath: string;
  side: 'new' | 'old';
  line: number;
  startLine?: number;
  hunkHeader: string;
  diffLineIndex?: number;
  comments: ReviewComment[];
  resolved: boolean;
  resolvedBy?: string;
  resolvedAt?: string;
  /** Set when it's a file-level comment. */
  fileLevel?: boolean;
  /** Live-mode: local draft that will be published with the next review. */
  draft?: boolean;
}

export type TimelineType =
  | 'opened'
  | 'comment'
  | 'review'
  | 'commit'
  | 'event'
  | 'merged'
  | 'review_requested'
  | 'assigned'
  | 'labeled'
  | 'closed'
  | 'reopened'
  | 'head_ref_force_pushed';

export interface TimelineItem {
  id: string;
  type: TimelineType;
  author?: string;
  body?: string;
  createdAt: string;
  reviewState?: 'approved' | 'changes_requested' | 'commented';
  reviewSummary?: string;
  commitSha?: string;
  commitMessage?: string;
  event?: string;
  meta?: string;
  reactions?: { emoji: string; count: number }[];
  threadId?: string;
}

export type CheckStatus = 'queued' | 'in_progress' | 'completed';
export type CheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'skipped'
  | 'cancelled'
  | 'action_required';

export interface CheckRun {
  id: string;
  name: string;
  workflow: string;
  status: CheckStatus;
  conclusion?: CheckConclusion;
  duration: string;
  description?: string;
  startedAt?: string;
  detailsUrl?: string;
  steps?: { name: string; status: 'done' | 'running' | 'pending'; duration?: string }[];
}

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  binary?: boolean;
  hunks: DiffHunk[];
  language?: string;
}

export interface PullRequest {
  id: string;
  number: number;
  repoId: string;
  title: string;
  body: string;
  state: PRState;
  draft?: boolean;
  author: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  mergedAt?: string;
  mergedBy?: string;
  mergeStrategy?: 'merge' | 'squash' | 'rebase';
  baseRef: string;
  headRef: string;
  baseSha: string;
  headSha: string;
  labels: Label[];
  reviewers: Reviewer[];
  assignees: string[];
  milestone?: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  comments: TimelineItem[];
  reviewThreads: ReviewThread[];
  checks: CheckRun[];
  /** Live-mode aggregate counts that don't need a materialised timeline. */
  commentCount?: number;
  diff: DiffFile[];
  commits: Commit[];
  mergeable: boolean;
  mergeableState?: string;
  /** Live-mode server merge blockers, shown verbatim by the merge UI. */
  mergeBlockers?: string[];
  reviewDecision?: ReviewDecision;
  linkedIssues?: number[];
  /** Files collapsed by default in the files-changed view. */
  generatedFiles?: string[];
}

/* ------------------------------- Issues ---------------------------- */

export interface Issue {
  id: string;
  number: number;
  repoId: string;
  title: string;
  body: string;
  state: 'open' | 'closed';
  stateReason?: 'completed' | 'not_planned';
  author: string;
  assignees: string[];
  labels: Label[];
  comments: TimelineItem[];
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  milestone?: string;
}

/* ------------------------------ Actions ---------------------------- */

export type RunStatus =
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'waiting'
  | 'cancelled';
export type RunConclusion =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | null;

export interface WorkflowStep {
  id: string;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'skipped' | 'cancelled';
  duration: string;
  startedAt?: string;
  /** ANSI-coloured log lines for this step. */
  log: string[];
}

export interface WorkflowJob {
  id: string;
  name: string;
  status: RunStatus;
  conclusion?: RunConclusion;
  duration: string;
  startedAt?: string;
  runner: string;
  needs: string[];
  steps: WorkflowStep[];
  /** Optional job-level preamble used when expanding the whole job. */
  preamble?: string[];
  log: string[];
}

export interface WorkflowRun {
  id: string;
  number: number;
  repoId: string;
  workflow: string;
  title: string;
  branch: string;
  sha: string;
  shortSha: string;
  event: string;
  actor: string;
  status: RunStatus;
  conclusion: RunConclusion;
  createdAt: string;
  duration: string;
  attempt: number;
  jobs: WorkflowJob[];
  isLatest?: boolean;
}

/* ------------------------ Settings / admin ------------------------- */

export interface WebhookDelivery {
  id: string;
  event: string;
  status: number;
  duration: number;
  deliveredAt: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseHeaders: Record<string, string>;
  responseBody: string;
  ok: boolean;
}

export interface Webhook {
  id: string;
  repoId: string;
  url: string;
  events: string[];
  active: boolean;
  contentType: 'application/json' | 'application/x-www-form-urlencoded';
  secret: string;
  lastStatus?: number;
  lastDeliveredAt?: string;
  deliveries: WebhookDelivery[];
  createdAt: string;
}

export interface AccessToken {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
  revoked?: boolean;
}

export interface Notification {
  id: string;
  type: 'pull_request' | 'issue' | 'check' | 'mention' | 'review' | 'release';
  title: string;
  subtitle?: string;
  repoId: string;
  actor: string;
  unread: boolean;
  createdAt: string;
  href: string;
  reason?: string;
}

export interface Runner {
  id: string;
  name: string;
  status: 'online' | 'busy' | 'offline';
  labels: string[];
  os: string;
  arch: string;
  version: string;
  jobs: number;
  lastSeen: string;
  uptime: string;
  cpu: number;
  memory: number;
}

export interface ServiceHealth {
  name: string;
  status: 'operational' | 'degraded' | 'down';
  latency: string;
  uptime: string;
  detail: string;
}

export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  target: string;
  ip: string;
  createdAt: string;
}

export interface ContributionDay {
  date: string;
  count: number;
}

/* ------------------------------- Router ---------------------------- */

export interface LineRange {
  start: number;
  end: number;
}

export interface Route {
  pathname: string;
  hash: string;
  query: URLSearchParams;
  segments: string[];
  lineRange?: LineRange;
  /** Coarse view identifier used by the shell. */
  view:
    | 'home'
    | 'agents'
    | 'new-repo'
    | 'repo-code'
    | 'repo-pulls'
    | 'repo-pull'
    | 'repo-issues'
    | 'repo-issue'
    | 'repo-actions'
    | 'repo-run'
    | 'repo-commit'
    | 'repo-commits'
    | 'repo-compare'
    | 'repo-settings'
    | 'user-settings'
    | 'admin'
    | 'user-profile'
    | 'not-found';
  owner?: string;
  repo?: string;
  refName?: string;
  filePath?: string;
  prNumber?: number;
  issueNumber?: number;
  runId?: string;
  commitSha?: string;
  settingsSection?: string;
  userLogin?: string;
  prTab?: 'conversation' | 'commits' | 'checks' | 'files';
}

/* ------------------------------ UI helpers ------------------------- */

export interface Toast {
  id: string;
  title: string;
  description?: string;
  variant?: 'default' | 'success' | 'danger' | 'info';
  action?: { label: string; href?: string };
}

export interface FileOverride {
  repoId: string;
  path: string;
  content: string;
  created: boolean;
  commit: Commit;
}

export interface CreatedRepoSeed {
  repo: Repo;
  code: RepoCode;
  notice?: string;
}
