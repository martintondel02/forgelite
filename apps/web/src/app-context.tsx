import { createContext, useContext, type Dispatch, type SetStateAction } from 'react';
import type {
  AccessToken,
  FileOverride,
  Issue,
  Notification,
  Org,
  PullRequest,
  Repo,
  Route,
  Runner,
  Theme,
  Toast,
  User,
  Webhook,
  WorkflowRun,
} from './types';

/**
 * Optional live-mode feature switches. In demo mode this is `undefined`, which
 * means every prototype control is enabled; the live slice turns off controls
 * that have no BFF endpoint yet instead of letting them pretend to persist.
 */
export interface AppCapabilities {
  createPullRequest?: boolean;
  inlineComments?: boolean;
  rerunChecks?: boolean;
  editPullMetadata?: boolean;
  markReady?: boolean;
  reactions?: boolean;
  mergeCli?: boolean;
  /** Edit/delete thread comments (no live endpoint yet). */
  threadEditing?: boolean;
  /** Draft inline threads are local until the review is submitted. */
  pendingDraftThreads?: boolean;
  /** Upstream models comment edits as delete + create (same thread anchor). */
  threadEditRecreates?: boolean;
}

/** Inline comment attached to a create-review request. */
export interface PullReviewInlineComment {
  path: string;
  body: string;
  side: 'new' | 'old';
  line: number;
  startLine?: number;
}

/** Anchor for replying to a persisted inline review thread. */
export interface PullThreadAnchor {
  id: string;
  path: string;
  side: 'new' | 'old';
  line: number;
  startLine?: number;
}

export type PullActionVerdict = 'approve' | 'request_changes' | 'comment';
export type PullActionMergeStrategy = 'merge' | 'squash' | 'rebase';

/** Persistence bridge the reused pull-request screens call in live mode. */
export interface PullActions {
  /** `comments` carries inline comments drafted on the Files changed tab. */
  submitReview: (
    pr: PullRequest,
    verdict: PullActionVerdict,
    body: string,
    comments?: PullReviewInlineComment[],
  ) => Promise<void>;
  merge: (
    pr: PullRequest,
    strategy: PullActionMergeStrategy,
    deleteBranch: boolean,
  ) => Promise<void>;
  setState: (pr: PullRequest, state: 'open' | 'closed', comment?: string) => Promise<void>;
  addComment: (pr: PullRequest, body: string) => Promise<void>;
  replyToThread: (pr: PullRequest, thread: PullThreadAnchor, body: string) => Promise<void>;
  resolveThread: (pr: PullRequest, threadId: string, resolved: boolean) => Promise<void>;
  editThreadComment: (
    pr: PullRequest,
    threadId: string,
    commentId: string,
    body: string,
  ) => Promise<void>;
  deleteThreadComment: (
    pr: PullRequest,
    threadId: string,
    commentId: string,
  ) => Promise<void>;
}

/**
 * The single interaction contract shared by the shell and every feature
 * module. Feature views own their internals; the shell owns routing, theme,
 * notifications, and the mutable slices of mock data that need to survive
 * navigation during a session.
 */
export interface AppContextValue {
  route: Route;
  navigate: (to: string, options?: { replace?: boolean; keepScroll?: boolean }) => void;

  currentUser: User;
  activeOrg: Org;
  orgs: Org[];
  setActiveOrg: (login: string) => void;

  repos: Repo[];
  addRepo: (repo: Repo) => void;

  /** Live-mode only: repository lookup that also finds API repositories. */
  getRepo?: (repoId: string) => Repo | undefined;
  /** Live-mode only: controls that aren't backed by an endpoint are hidden. */
  capabilities?: AppCapabilities;
  /** Live-mode only: server persistence for pull-request mutations. */
  pullActions?: PullActions;

  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;

  commandOpen: boolean;
  commandMode: 'global' | 'files';
  openCommand: (mode?: 'global' | 'files') => void;
  closeCommand: () => void;

  notificationsOpen: boolean;
  setNotificationsOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  createRepoOpen: boolean;
  setCreateRepoOpen: (open: boolean) => void;
  newIssueOpen: boolean;
  newIssueRepoId: string | null;
  openNewIssue: (repoId?: string) => void;
  setNewIssueOpen: (open: boolean) => void;

  toasts: Toast[];
  pushToast: (toast: Toast | Omit<Toast, 'id'>) => string;
  dismissToast: (id: string) => void;

  notifications: Notification[];
  setNotifications: Dispatch<SetStateAction<Notification[]>>;
  pulls: PullRequest[];
  setPulls: Dispatch<SetStateAction<PullRequest[]>>;
  issues: Issue[];
  setIssues: Dispatch<SetStateAction<Issue[]>>;
  runs: WorkflowRun[];
  setRuns: Dispatch<SetStateAction<WorkflowRun[]>>;
  webhooks: Webhook[];
  setWebhooks: Dispatch<SetStateAction<Webhook[]>>;
  tokens: AccessToken[];
  setTokens: Dispatch<SetStateAction<AccessToken[]>>;
  runners: Runner[];
  setRunners: Dispatch<SetStateAction<Runner[]>>;
  fileOverrides: FileOverride[];
  setFileOverrides: Dispatch<SetStateAction<FileOverride[]>>;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) {
    throw new Error('useApp must be used inside <AppContext.Provider>');
  }
  return value;
}
