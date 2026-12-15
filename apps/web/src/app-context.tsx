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
