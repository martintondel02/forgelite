import type { LineRange } from '../types';

/** Shared component contracts. The shell imports these exact exports. */

export interface CodeViewProps {
  repoId: string;
  refName: string;
  /** Path segments below the ref, URL-decoded. */
  path: string[];
  mode: 'tree' | 'blob';
  lineRange?: LineRange;
}

export interface PullRequestsViewProps {
  repoId: string;
  /**
   * When supplied, the "New pull request" actions navigate to the live compare
   * screen instead of opening the prototype's local creation modal. Omit it to
   * keep the demo behaviour unchanged.
   */
  onNewPullRequest?: () => void;
}

export interface PullRequestDetailViewProps {
  repoId: string;
  number: number;
  tab: 'conversation' | 'commits' | 'checks' | 'files';
}

export interface ActionsViewProps {
  repoId: string;
  /** When present, show the workflow-run detail instead of the run list. */
  runId?: string;
}

export interface RepoSettingsViewProps {
  repoId: string;
  section: string;
}

export interface UserSettingsViewProps {
  section: string;
}

export interface AdminViewProps {
  section: string;
}
