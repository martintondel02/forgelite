import { useCallback } from 'react';
import { LiveIssueDetailView } from './live-issue-detail-view';
import { LiveIssuesView } from './live-issues-view';
import { issueHref, issuesHref } from './issue-adapter';

/**
 * One route-friendly entry point for the live issue surface.
 *
 * `number === undefined` renders the list; a number renders the detail. Both
 * callbacks are optional — without them the component performs canonical
 * full-page navigation, which keeps deep links and direct renders working even
 * before the live router is wired. The shell can also render the two views
 * directly if it prefers to manage the transition itself.
 */
export interface LiveIssuesWorkspaceProps {
  owner: string;
  repo: string;
  /** When present, renders the issue detail instead of the list. */
  number?: number;
  /** Override list-row navigation (e.g. SPA navigation in the live shell). */
  onOpenIssue?: (number: number) => void;
  /** Called after the API accepts a new issue; route to its detail page here. */
  onIssueCreated?: (number: number) => void;
  /** Override detail → list navigation. */
  onBackToList?: () => void;
  /** Page size for the list; the BFF receives it as `limit`. */
  pageSize?: number;
}

export function LiveIssuesWorkspace({
  owner,
  repo,
  number,
  onOpenIssue,
  onIssueCreated,
  onBackToList,
  pageSize,
}: LiveIssuesWorkspaceProps) {
  const openIssue = useCallback(
    (target: number) => {
      if (onOpenIssue) onOpenIssue(target);
      else window.location.assign(issueHref(owner, repo, target));
    },
    [onOpenIssue, owner, repo],
  );

  const backToList = useCallback(() => {
    if (onBackToList) onBackToList();
    else window.location.assign(issuesHref(owner, repo));
  }, [onBackToList, owner, repo]);

  if (number !== undefined) {
    return (
      <LiveIssueDetailView
        owner={owner}
        repo={repo}
        number={number}
        onBackToList={backToList}
      />
    );
  }

  return (
    <LiveIssuesView
      owner={owner}
      repo={repo}
      onOpenIssue={openIssue}
      onIssueCreated={onIssueCreated}
      pageSize={pageSize}
    />
  );
}
