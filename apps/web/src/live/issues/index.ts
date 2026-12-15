/**
 * Public surface of the live Issues slice.
 *
 * Integration (live shell / router):
 *   import { LiveIssuesWorkspace } from './issues';
 *
 *   <LiveIssuesWorkspace
 *     owner={route.owner}
 *     repo={route.repo}
 *     number={route.view === 'repo-issue' ? route.issueNumber : undefined}
 *     onOpenIssue={(n) => navigate(`/repos/${owner}/${repo}/issues/${n}`)}
 *     onIssueCreated={(n) => navigate(`/repos/${owner}/${repo}/issues/${n}`)}
 *     onBackToList={() => navigate(`/repos/${owner}/${repo}/issues`)}
 *   />
 *
 * The API client and pure adapter are exported too, so future surfaces (e.g.
 * a global command palette or the dashboard's assigned-issues widget) can
 * reuse the typed issue transport without duplicating URL logic.
 */

export { LiveIssuesView, type LiveIssuesViewProps } from './live-issues-view';
export {
  LiveIssueDetailView,
  type LiveIssueDetailViewProps,
} from './live-issue-detail-view';
export {
  LiveIssuesWorkspace,
  type LiveIssuesWorkspaceProps,
} from './live-issues-workspace';
export {
  LiveNewIssueModal,
  type LiveNewIssueModalProps,
} from './live-new-issue-modal';

export {
  buildIssueListQuery,
  buildIssueListUrl,
  createIssue,
  createIssueComment,
  fetchIssueDetail,
  fetchIssueList,
  fetchLabels,
  fetchMilestones,
  issueMetadataPath,
  issuePath,
  repoIssuesPath,
  repoLabelsPath,
  repoMilestonesPath,
  updateIssueMetadata,
  updateIssueState,
  type FetchIssueListOptions,
  type IssueListState,
  type MilestoneListState,
} from './issues-api';

export {
  addMetadataAssignee,
  applyMetadataDraft,
  buildMetadataPatch,
  collectAssigneeOptions,
  createMetadataBaseline,
  createMetadataDraft,
  formatMilestoneOption,
  isMetadataDirty,
  normalizeAssigneeInput,
  normalizeLabelOptions,
  normalizeMilestoneOptions,
  pickMetadataFieldErrors,
  removeMetadataAssignee,
  setMetadataMilestone,
  summarizeMetadataPatch,
  toggleMetadataAssignee,
  toggleMetadataLabel,
  type AssigneeOption,
  type MetadataBaseline,
  type MetadataDraft,
  type MetadataField,
  type MetadataFieldErrors,
} from './issue-metadata';

export {
  closedEventLabel,
  collectIssueUsersFromDetail,
  collectIssueUsersFromSummaries,
  collectLabelOptions,
  issueHref,
  issueStateLabel,
  issuesHref,
  mapIssueActor,
  mapIssueComment,
  mapIssueDetail,
  mapIssueSummary,
  mapViewer,
  mergeIssuePages,
  normalizeLabelColor,
  sortIssueRows,
  type IssueCommentModel,
  type IssueDetailModel,
  type IssueListSort,
  type IssueRowModel,
  type LabelOption,
} from './issue-adapter';
