import type {
  ForgeLiteUser,
  PullActor,
  PullCheck,
  PullCommit,
  PullDiffFile,
  PullLabel,
  PullRequestDetail as LivePullRequestDetail,
  PullRequestSummary as LivePullRequestSummary,
  PullReview,
  PullReviewer,
  PullReviewThread,
  PullTimelineItem,
  RepoSummary,
} from '@forgelite/shared';
import type {
  CheckRun,
  Commit,
  DiffFile,
  Label,
  PullRequest,
  Repo,
  Reviewer,
  TimelineItem,
  User,
} from '../types.ts';
import { hueFor, initialsFor } from './names.ts';
import { mapPullThreads } from './thread-adapter.ts';

/* Note: `.ts` extensions keep this module importable by Node's native test
 * runner as well as Vite/tsc (`allowImportingTsExtensions` is enabled). */

/**
 * Adapter between the BFF's transport contracts (`@forgelite/shared`) and the
 * prototype view models. The live slice renders the existing pull-request
 * screens unchanged; this module is the only place that knows both shapes.
 *
 * Everything here is pure so it can be covered by Node's native test runner.
 */

const DEFAULT_LANGUAGE = 'TypeScript' as const;
const DEFAULT_LANGUAGE_COLOR = '#3178c6';
const FALLBACK_LABEL_COLOR = '#8b949e';

function normalizeLabelColor(color: string | undefined): string {
  const value = (color ?? '').trim();
  if (/^[0-9a-f]{6}$/i.test(value)) return `#${value}`;
  if (/^[0-9a-f]{3}$/i.test(value)) return `#${value}`;
  if (value) return value;
  return FALLBACK_LABEL_COLOR;
}

function mapLabel(label: PullLabel): Label {
  return { name: label.name, color: normalizeLabelColor(label.color) };
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

export function mapPullActor(actor: PullActor): User {
  const name = actor.name?.trim() || actor.login;
  return {
    login: actor.login,
    name,
    initials: initialsFor(actor.name, actor.login),
    hue: hueFor(actor.login),
    avatarUrl: actor.avatarUrl || undefined,
  };
}

/** Login-only references (reviewers, assignees) until a full actor is known. */
export function mapFallbackUser(login: string): User {
  return {
    login,
    name: login.replace(/[-_]/g, ' '),
    initials: initialsFor(undefined, login),
    hue: hueFor(login),
  };
}

export function mapForgeLiteUser(user: ForgeLiteUser): User {
  return {
    login: user.login,
    name: user.name || user.login,
    email: user.email ?? undefined,
    initials: initialsFor(user.name, user.login),
    hue: hueFor(user.login),
    avatarUrl: user.avatarUrl || undefined,
  };
}

export function mapReviewer(reviewer: PullReviewer): Reviewer {
  return {
    login: reviewer.login,
    state: reviewer.state,
    submittedAt: reviewer.submittedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Repositories                                                        */
/* ------------------------------------------------------------------ */

export function mapRepoSummary(source: RepoSummary): Repo {
  const updatedAt = source.updatedAt;
  return {
    id: String(source.id),
    owner: source.owner.login,
    name: source.name,
    description: source.description ?? '',
    visibility: source.private ? 'private' : 'public',
    /* The PR screens don't render language metadata; keep neutral defaults. */
    language: DEFAULT_LANGUAGE,
    languageColor: DEFAULT_LANGUAGE_COLOR,
    stars: 0,
    forks: 0,
    watchers: 0,
    openIssues: 0,
    openPRs: 0,
    defaultBranch: source.defaultBranch,
    branches: [{ name: source.defaultBranch, sha: '', updatedAt }],
    tags: [],
    topics: [],
    updatedAt,
    pushedAt: updatedAt,
    createdAt: updatedAt,
    license: '',
    empty: source.empty,
    sizeKb: 0,
    languages: [],
    about: source.description ?? undefined,
  };
}

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */

function reviewSummaryLabel(
  state: 'approved' | 'changes_requested' | 'commented' | undefined,
): string {
  if (state === 'approved') return 'Approved these changes';
  if (state === 'changes_requested') return 'Requested changes';
  return 'Left a review comment';
}

function timelineBase(item: PullTimelineItem): Pick<TimelineItem, 'id' | 'author' | 'createdAt'> {
  return {
    id: `tl-${item.id}`,
    author: item.author?.login,
    createdAt: item.createdAt,
  };
}

export function mapTimelineItem(item: PullTimelineItem): TimelineItem {
  const base = timelineBase(item);
  switch (item.kind) {
    case 'opened':
      return { ...base, type: 'opened' };
    case 'comment':
      return { ...base, type: 'comment', body: item.body };
    case 'review':
      return {
        ...base,
        type: 'review',
        body: item.body,
        reviewState: item.reviewState,
        reviewSummary: item.reviewSummary ?? reviewSummaryLabel(item.reviewState),
      };
    case 'commit':
      return {
        ...base,
        type: 'commit',
        commitSha: item.commitSha,
        commitMessage: item.commitMessage,
      };
    case 'merged':
      return { ...base, type: 'merged', meta: item.meta ?? item.event };
    case 'closed':
      return { ...base, type: 'closed', meta: item.meta };
    case 'reopened':
      return { ...base, type: 'reopened' };
    case 'review_requested':
      return { ...base, type: 'review_requested', meta: item.meta };
    case 'head_ref_force_pushed':
      return { ...base, type: 'head_ref_force_pushed', meta: item.meta };
    case 'event':
    default:
      return { ...base, type: 'event', event: item.event, meta: item.meta };
  }
}

const REVIEW_TIMELINE_STATES = new Set(['approved', 'changes_requested', 'commented']);

function mapReviewTimeline(review: PullReview): TimelineItem | null {
  if (!REVIEW_TIMELINE_STATES.has(review.state)) return null;
  const reviewState = review.state as 'approved' | 'changes_requested' | 'commented';
  return {
    id: `rv-${review.id}`,
    type: 'review',
    author: review.author.login,
    body: review.body || undefined,
    createdAt: review.submittedAt,
    reviewState,
    reviewSummary: reviewSummaryLabel(reviewState),
  };
}

function buildTimeline(detail: LivePullRequestDetail): TimelineItem[] {
  const items = detail.timeline.map(mapTimelineItem);
  const seenReviews = new Set(
    items
      .filter((item) => item.type === 'review')
      .map((item) => `${item.author ?? ''}|${item.createdAt}`),
  );
  for (const review of detail.reviews) {
    const key = `${review.author.login}|${review.submittedAt}`;
    if (seenReviews.has(key)) continue;
    const item = mapReviewTimeline(review);
    if (item) {
      items.push(item);
      seenReviews.add(key);
    }
  }
  return items.sort(
    (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );
}

/* ------------------------------------------------------------------ */
/* Diff, commits and checks                                            */
/* ------------------------------------------------------------------ */

export function mapDiffFile(file: PullDiffFile): DiffFile {
  return {
    path: file.path,
    oldPath: file.oldPath,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    binary: file.binary,
    hunks: file.hunks.map((hunk) => ({
      header: hunk.header,
      oldStart: hunk.oldStart,
      newStart: hunk.newStart,
      lines: hunk.lines.map((line) => ({
        type: line.type,
        content: line.content,
        oldLine: line.oldLine,
        newLine: line.newLine,
      })),
    })),
    language: file.language,
  };
}

export function mapCommit(commit: PullCommit): Commit {
  return {
    sha: commit.sha,
    shortSha: commit.shortSha,
    message: commit.message,
    body: commit.body,
    author: commit.author,
    date: commit.createdAt,
    verified: commit.verified,
    parents: commit.parents,
  };
}

export function mapCheck(check: PullCheck): CheckRun {
  return {
    id: check.id,
    name: check.name,
    workflow: check.workflow,
    status: check.status,
    conclusion: check.conclusion,
    duration: '—',
    description: check.description,
    startedAt: check.startedAt,
    detailsUrl: check.detailsUrl,
    steps: [],
  };
}

/* ------------------------------------------------------------------ */
/* Pull requests                                                       */
/* ------------------------------------------------------------------ */

export function mapPullSummary(source: LivePullRequestSummary, repoId: string): PullRequest {
  return {
    id: `pr-${repoId}-${source.number}`,
    number: source.number,
    repoId,
    title: source.title,
    body: '',
    state: source.state,
    draft: source.draft,
    author: source.author.login,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    closedAt: source.closedAt,
    mergedAt: source.mergedAt,
    baseRef: source.baseRef,
    headRef: source.headRef,
    baseSha: source.baseSha,
    headSha: source.headSha,
    labels: source.labels.map(mapLabel),
    reviewers: source.reviewers.map(mapReviewer),
    assignees: source.assignees,
    additions: source.additions,
    deletions: source.deletions,
    changedFiles: source.changedFiles,
    comments: [],
    commentCount: source.commentsCount,
    reviewThreads: [],
    checks: [],
    diff: [],
    commits: [],
    mergeable: source.mergeable,
    mergeableState: source.mergeableState ?? undefined,
    reviewDecision: source.reviewDecision,
  };
}

export function mapPullDetail(source: LivePullRequestDetail, repoId: string): PullRequest {
  const summary = mapPullSummary(source, repoId);
  return {
    ...summary,
    body: source.body,
    comments: buildTimeline(source),
    reviewThreads: mapPullThreads(source.threads),
    checks: source.checks.map(mapCheck),
    diff: source.files.map(mapDiffFile),
    commits: source.commits.map(mapCommit),
    mergeable: source.canMerge,
    mergeableState: source.canMerge ? 'clean' : 'blocked',
    mergeBlockers: source.mergeBlockers,
    reviewDecision: source.reviewDecision,
  };
}

/* ------------------------------------------------------------------ */
/* User directory population                                           */
/* ------------------------------------------------------------------ */

function pushUser(target: Map<string, User>, entry: User): void {
  if (!entry.login) return;
  if (target.has(entry.login)) return;
  target.set(entry.login, entry);
}

/** Actors first (they carry display names/avatars), then login-only mentions. */
function collectFromSources(
  summaries: Array<Pick<LivePullRequestSummary, 'author' | 'reviewers' | 'assignees'>>,
  timeline: PullTimelineItem[] = [],
  reviews: PullReview[] = [],
  threads: PullReviewThread[] = [],
): User[] {
  const users = new Map<string, User>();

  for (const item of summaries) pushUser(users, mapPullActor(item.author));
  for (const actor of timeline) {
    if (actor.author) pushUser(users, mapPullActor(actor.author));
  }
  for (const review of reviews) pushUser(users, mapPullActor(review.author));
  for (const thread of threads) {
    for (const comment of thread.comments) pushUser(users, mapPullActor(comment.author));
    if (thread.resolvedBy) pushUser(users, mapPullActor(thread.resolvedBy));
  }

  for (const item of summaries) {
    for (const reviewer of item.reviewers) pushUser(users, mapFallbackUser(reviewer.login));
    for (const assignee of item.assignees) pushUser(users, mapFallbackUser(assignee));
  }

  return Array.from(users.values());
}

export function collectUsersFromSummaries(
  summaries: LivePullRequestSummary[],
): User[] {
  return collectFromSources(summaries);
}

export function collectUsersFromDetail(detail: LivePullRequestDetail): User[] {
  return collectFromSources(
    [detail],
    detail.timeline,
    detail.reviews,
    Array.isArray(detail.threads) ? detail.threads : [],
  );
}
