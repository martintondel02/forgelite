import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Download,
  FileCode2,
  FolderGit2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  AGENT_TOKEN_SCOPES,
  type AgentTask,
  type CliCommandRecord,
  type CreatePersonalAccessTokenResponse,
  type InstanceInfo,
  type OpenGitUser,
  type RepoSummary,
} from '@opengit/shared';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  Modal,
  RelativeTime,
  SegmentedControl,
  Skeleton,
  Tabs,
} from '../../components/ui';
import { PageHeader, SettingsCard } from '../../components/ops/primitives';
import { cn } from '../../lib/utils';
import { errorMessage } from '../api';
import {
  LiveErrorCard,
  LiveFormError,
  LiveToastStack,
  useLiveToasts,
} from '../live-ui';
import { fetchRepos } from '../pulls-api';
import { createPersonalAccessToken } from '../settings/settings-api';
import {
  AGENT_CATALOG,
  DEFAULT_AGENT_ID,
  agentById,
  type AgentCatalogEntry,
  type AgentId,
} from './agent-catalog';
import {
  AGENT_CLI_INSTALL_COMMAND,
  AGENT_TOKENS_SETTINGS_HREF,
  agentScopeNote,
  agentStatusLabel,
  agentStatusTone,
  agentTaskPullHref,
  buildAgentPrompt,
  buildAgentTokenName,
  cliActorLabel,
  cliActorTone,
  cliExitLabel,
  cliExitTone,
  filterAgentTasksByLogin,
  filterCliCommandsByActor,
  filterCliCommandsByLogin,
  filterCliCommandsByTask,
  formatCliArgs,
  formatCliDuration,
  normalizeAgentAppUrl,
  normalizeAgentGitBaseUrl,
  sortAgentTasks,
  type CliActorFilter,
} from './agents-format';
import { deleteAgentTask, fetchAgentTasks, fetchCliCommands } from './agents-api';
import '../../styles/ops.css';
import './live-agents.css';

/**
 * Live Agents workspace at `/agents`.
 *
 * Three tabs: **Set up agent** generates a reusable `AGENTS.md` / `CLAUDE.md`
 * playbook from real account, instance and repository values, **Activity**
 * lists the tasks the signed-in user’s agents reported through the BFF (with
 * the CLI commands attached to each task), and **Usage** lists the CLI
 * commands agents and humans ran on this instance, from the caller’s own
 * redacted usage records.
 *
 * Security notes:
 * - the one-time agent token lives only in this component’s state, is wiped
 *   when the user leaves the setup tab and when the workspace unmounts, and is
 *   never written to Web Storage, the prompt, logs or a URL;
 * - the prompt never receives the token (the builder has no token input);
 * - task and usage payloads are normalised before rendering; PR links are
 *   built only from a validated `owner/name` and positive PR number, then
 *   re-checked as app-relative;
 * - only the signed-in user’s own tasks and CLI usage are listed.
 */

export interface LiveAgentsWorkspaceProps {
  user: OpenGitUser;
  instance: InstanceInfo | null;
}

type AgentsTab = 'setup' | 'activity' | 'usage';

function shortTaskId(taskId: string): string {
  return taskId.length > 12 ? `${taskId.slice(0, 12)}…` : taskId;
}

type ReposState =
  | { status: 'loading' }
  | { status: 'ready'; repos: RepoSummary[] }
  | { status: 'error'; error: unknown };

const TASK_POLL_MS = 10_000;

function repoDisplayName(repo: RepoSummary): string {
  return `${repo.owner.login}/${repo.name}`;
}

function TasksSkeleton() {
  return (
    <div className="lag-skeleton" aria-busy="true" aria-label="Loading agent activity">
      {[0, 1, 2].map((index) => (
        <div className="card lag-task lag-task--skeleton" key={index}>
          <div className="lag-task__head">
            <Skeleton width={82} height={20} />
            <Skeleton width={150} height={11} />
          </div>
          <Skeleton
            width={`${46 + index * 9}%`}
            height={14}
            style={{ marginTop: 14 }}
          />
          <Skeleton
            width={`${30 + index * 8}%`}
            height={10}
            style={{ marginTop: 10 }}
          />
        </div>
      ))}
    </div>
  );
}

function UsageSkeleton() {
  return (
    <div className="lag-skeleton" aria-busy="true" aria-label="Loading CLI usage">
      {[0, 1, 2].map((index) => (
        <div className="card lag-usage__row lag-usage__row--skeleton" key={index}>
          <div className="lag-usage__main">
            <div className="lag-usage__head">
              <Skeleton width={148 + index * 18} height={14} />
              <Skeleton width={58} height={18} />
            </div>
            <Skeleton width={`${52 + index * 7}%`} height={11} style={{ marginTop: 10 }} />
            <Skeleton width={`${34 + index * 9}%`} height={10} style={{ marginTop: 10 }} />
          </div>
          <Skeleton width={92} height={20} />
        </div>
      ))}
    </div>
  );
}

function CliExitBadge({ exitCode }: { exitCode: number | null }) {
  return <Badge variant={cliExitTone(exitCode)}>{cliExitLabel(exitCode)}</Badge>;
}

function CliUsageRow({ command }: { command: CliCommandRecord }) {
  const args = formatCliArgs(command.args);
  const duration = formatCliDuration(command.durationMs);
  const actorName =
    command.actor === 'agent' ? (command.agent ?? command.login) : command.login;

  return (
    <li className="card lag-usage__row">
      <div className="lag-usage__main">
        <div className="lag-usage__head">
          <code className="lag-usage__cmd mono">
            <span className="lag-usage__bin">opengit</span> {command.command}
          </code>
          <Badge variant={cliActorTone(command.actor)}>
            {cliActorLabel(command.actor)}
          </Badge>
          <span className="lag-usage__who">{actorName}</span>
        </div>
        {args && <code className="lag-usage__args mono">{args}</code>}
        <div className="lag-usage__facts">
          <span className="lag-usage__time ops-muted">
            <Clock3 />
            <RelativeTime value={command.createdAt} />
          </span>
          {command.repo && <span className="lag-usage__fact mono">{command.repo}</span>}
          {command.branch && (
            <span className="lag-usage__fact">
              <span className="ops-muted">branch</span>{' '}
              <code className="mono">{command.branch}</code>
            </span>
          )}
          {command.taskId && (
            <span className="lag-usage__fact">
              <span className="ops-muted">task</span>{' '}
              <code className="mono" title={command.taskId}>
                {shortTaskId(command.taskId)}
              </code>
            </span>
          )}
        </div>
      </div>
      <div className="lag-usage__result">
        <CliExitBadge exitCode={command.exitCode} />
        {duration && <span className="lag-usage__duration ops-muted">{duration}</span>}
      </div>
    </li>
  );
}

function AgentTaskCard({
  task,
  commands,
  onDismiss,
}: {
  task: AgentTask;
  commands: ReadonlyArray<CliCommandRecord>;
  onDismiss: (task: AgentTask) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [commandsExpanded, setCommandsExpanded] = useState(false);
  const events = task.events;
  const visibleEvents = expanded ? events : events.slice(-3);
  const hiddenCount = Math.max(0, events.length - 3);
  const visibleCommands = commandsExpanded ? commands : commands.slice(0, 3);
  const hiddenCommandCount = Math.max(0, commands.length - 3);
  const prHref =
    task.prNumber !== null ? agentTaskPullHref(task.repo, task.prNumber) : null;

  return (
    <article className="card lag-task">
      <header className="lag-task__head">
        <div className="lag-task__identity">
          <Badge variant={agentStatusTone(task.status)}>
            {agentStatusLabel(task.status)}
          </Badge>
          <span className="lag-task__agent">{task.agent}</span>
          <span className="lag-task__sep" aria-hidden="true">
            ·
          </span>
          <span className="lag-task__repo mono">{task.repo}</span>
        </div>
        <div className="lag-task__head-actions">
          <span className="lag-task__updated ops-muted">
            <Clock3 />
            Updated <RelativeTime value={task.updatedAt} />
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ops-danger-ghost"
            onClick={() => onDismiss(task)}
            aria-label={`Dismiss task: ${task.title}`}
          >
            <Trash2 />
            Dismiss
          </Button>
        </div>
      </header>

      <div className="lag-task__body">
        <h3 className="lag-task__title">{task.title}</h3>
        {task.summary && <p className="lag-task__summary">{task.summary}</p>}

        {(task.branch || prHref) && (
          <div className="lag-task__facts">
            {task.branch && (
              <span className="lag-task__branch">
                <span className="ops-muted">Branch</span>
                <code className="mono">{task.branch}</code>
              </span>
            )}
            {prHref && task.prNumber !== null && (
              <a className="lag-task__pr" href={prHref}>
                Pull request #{task.prNumber}
              </a>
            )}
          </div>
        )}

        {commands.length > 0 && (
          <div className="lag-task__commands">
            <div className="lag-task__timeline-head">
              <span className="field-label">CLI commands</span>
              {hiddenCommandCount > 0 && (
                <button
                  type="button"
                  className="ops-link-button"
                  aria-expanded={commandsExpanded}
                  onClick={() => setCommandsExpanded((value) => !value)}
                >
                  {commandsExpanded
                    ? 'Show recent only'
                    : `Show all ${commands.length} commands`}
                  {commandsExpanded ? <ChevronUp /> : <ChevronDown />}
                </button>
              )}
            </div>
            <ol className="lag-commands">
              {visibleCommands.map((command) => (
                <li className="lag-commands__item" key={command.id}>
                  <span
                    className={cn(
                      'lag-commands__dot',
                      `is-${cliExitTone(command.exitCode)}`,
                    )}
                    aria-hidden="true"
                  />
                  <div className="lag-commands__copy">
                    <div className="lag-commands__head">
                      <code className="lag-commands__cmd mono">
                        opengit {command.command}
                      </code>
                      <Badge variant={cliExitTone(command.exitCode)}>
                        {cliExitLabel(command.exitCode)}
                      </Badge>
                    </div>
                    {formatCliArgs(command.args) && (
                      <code className="lag-commands__args mono">
                        {formatCliArgs(command.args)}
                      </code>
                    )}
                    <div className="lag-commands__meta">
                      <RelativeTime value={command.createdAt} />
                      <Badge variant={cliActorTone(command.actor)}>
                        {cliActorLabel(command.actor)}
                      </Badge>
                      <span className="ops-muted">
                        {command.actor === 'agent'
                          ? (command.agent ?? command.login)
                          : command.login}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}

        {events.length > 0 && (
          <div className="lag-task__timeline">
            <div className="lag-task__timeline-head">
              <span className="field-label">Timeline</span>
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="ops-link-button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded ? 'Show recent only' : `Show all ${events.length} events`}
                  {expanded ? <ChevronUp /> : <ChevronDown />}
                </button>
              )}
            </div>
            <ol className="lag-timeline">
              {visibleEvents.map((event, index) => (
                <li className="lag-timeline__item" key={`${event.at}-${index}`}>
                  <span className="lag-timeline__dot" aria-hidden="true" />
                  <div className="lag-timeline__copy">
                    <div className="lag-timeline__meta">
                      <RelativeTime value={event.at} />
                      {event.status && (
                        <Badge variant={agentStatusTone(event.status)}>
                          {agentStatusLabel(event.status)}
                        </Badge>
                      )}
                    </div>
                    <p className="lag-timeline__message">{event.message}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </article>
  );
}

export function LiveAgentsWorkspace({ user, instance }: LiveAgentsWorkspaceProps) {
  const { toasts, pushToast, dismissToast } = useLiveToasts();
  const [tab, setTab] = useState<AgentsTab>('setup');

  /* ----------------------------- Setup ---------------------------------- */
  const [agentId, setAgentId] = useState<AgentId>(DEFAULT_AGENT_ID);
  const selectedAgent: AgentCatalogEntry =
    agentById(agentId) ?? AGENT_CATALOG[0]!;

  const [repoState, setRepoState] = useState<ReposState>({ status: 'loading' });
  const [repoReloadId, setRepoReloadId] = useState(0);
  const [selectedRepoKey, setSelectedRepoKey] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setRepoState({ status: 'loading' });
    fetchRepos(controller.signal)
      .then((repos) => {
        if (!active) return;
        setRepoState({ status: 'ready', repos });
        setSelectedRepoKey((current) => {
          if (current && repos.some((repo) => repo.fullName === current)) return current;
          return repos[0]?.fullName ?? '';
        });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setRepoState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [repoReloadId]);

  const repos = repoState.status === 'ready' ? repoState.repos : [];
  const selectedRepo =
    repos.find((repo) => repo.fullName === selectedRepoKey) ?? null;

  /* ------------------------ One-time agent token ------------------------- */
  const [createdNames, setCreatedNames] = useState<string[]>([]);
  const [tokenStamp, setTokenStamp] = useState<Date>(() => new Date());
  const [createdToken, setCreatedToken] =
    useState<CreatePersonalAccessTokenResponse | null>(null);
  const createdTokenRef = useRef<CreatePersonalAccessTokenResponse | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);

  const tokenName = useMemo(
    () => buildAgentTokenName(selectedAgent.name, tokenStamp, createdNames),
    [selectedAgent.name, tokenStamp, createdNames],
  );

  const wipeToken = useCallback(() => {
    createdTokenRef.current = null;
    setCreatedToken(null);
    setCreateError(null);
  }, []);

  useEffect(() => {
    createdTokenRef.current = createdToken;
  }, [createdToken]);

  /* SECURITY: the plaintext token disappears on unmount/route change. */
  useEffect(
    () => () => {
      createdTokenRef.current = null;
      setCreatedToken(null);
    },
    [],
  );

  function changeTab(next: AgentsTab) {
    if (next !== 'setup') wipeToken();
    setTab(next);
  }

  async function createToken() {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const response = await createPersonalAccessToken({
        name: tokenName,
        scopes: [...AGENT_TOKEN_SCOPES],
      });
      createdTokenRef.current = response;
      setCreatedToken(response);
      setCreatedNames((names) =>
        Array.from(new Set([...names, tokenName, response.accessToken.name])),
      );
      setTokenStamp(new Date());
      pushToast({
        title: 'Agent token created',
        description: 'Copy it now — the value is shown only once.',
        variant: 'success',
      });
    } catch (error) {
      setCreateError(error);
    } finally {
      setCreating(false);
    }
  }

  function createAnotherToken() {
    wipeToken();
    setTokenStamp(new Date());
  }

  /* ------------------------------ Prompt -------------------------------- */
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const gitBaseUrl = instance?.publicGitUrl ?? '';

  const prompt = useMemo(() => {
    if (!selectedRepo) return null;
    return buildAgentPrompt({
      agent: selectedAgent,
      login: user.login,
      repo: {
        owner: selectedRepo.owner.login,
        name: selectedRepo.name,
        defaultBranch: selectedRepo.defaultBranch,
      },
      appUrl: appOrigin,
      gitBaseUrl,
    });
  }, [selectedRepo, selectedAgent, user.login, appOrigin, gitBaseUrl]);

  const promptBlockedReason = !normalizeAgentAppUrl(appOrigin)
    ? 'The current app origin is not an http(s) URL, so the prompt cannot be generated.'
    : !normalizeAgentGitBaseUrl(gitBaseUrl)
      ? 'This instance did not report a valid public Git URL, so the clone command cannot be generated.'
      : 'The selected repository, default branch or account contains values that cannot be used safely in the prompt.';

  function downloadPrompt() {
    if (!prompt) return;
    const blob = new Blob([prompt], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = selectedAgent.promptFile;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    /* Revoke after the click has handed the blob to the browser. */
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  /* ------------------------------ Activity ------------------------------ */
  const tasksRef = useRef<AgentTask[] | null>(null);
  const inFlightRef = useRef<AbortController | null>(null);
  const [tasks, setTasks] = useState<AgentTask[] | null>(null);
  const [tasksError, setTasksError] = useState<unknown>(null);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AgentTask | null>(null);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState(false);

  const loadTasks = useCallback(async (options: { silent?: boolean } = {}) => {
    if (inFlightRef.current) return;
    const controller = new AbortController();
    inFlightRef.current = controller;
    const silent = options.silent === true;
    if (!silent) setRefreshing(true);
    /* With no snapshot yet, show the skeleton while retrying instead of the
     * previous error. A refresh that has data keeps showing that data. */
    if (tasksRef.current === null) setTasksError(null);

    try {
      const next = await fetchAgentTasks(controller.signal);
      if (controller.signal.aborted) return;
      tasksRef.current = next;
      setTasks(next);
      setTasksError(null);
      setRefreshError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (tasksRef.current !== null) setRefreshError(error);
      else setTasksError(error);
    } finally {
      if (inFlightRef.current === controller) inFlightRef.current = null;
      if (!silent) setRefreshing(false);
    }
  }, []);

  /* Fetch on mount so the Activity tab can show a real count before it is
   * opened. The effect is stable, so this runs once per workspace mount. */
  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  /* Fetch again whenever Activity becomes the active tab. */
  useEffect(() => {
    if (tab === 'activity') void loadTasks();
  }, [tab, loadTasks]);

  /* Poll only while Activity is open; ticks skip a hidden document. */
  useEffect(() => {
    if (tab !== 'activity') return;
    const tick = () => {
      if (document.visibilityState === 'hidden') return;
      void loadTasks({ silent: true });
    };
    const timer = window.setInterval(tick, TASK_POLL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [tab, loadTasks]);

  /* ------------------------------ CLI usage ----------------------------- */
  const commandsRef = useRef<CliCommandRecord[] | null>(null);
  const commandsInFlightRef = useRef<AbortController | null>(null);
  const [commands, setCommands] = useState<CliCommandRecord[] | null>(null);
  const [commandsError, setCommandsError] = useState<unknown>(null);
  const [commandsRefreshError, setCommandsRefreshError] = useState<unknown>(null);
  const [commandsRefreshing, setCommandsRefreshing] = useState(false);
  const [usageFilter, setUsageFilter] = useState<CliActorFilter>('all');

  const loadCommands = useCallback(async (options: { silent?: boolean } = {}) => {
    if (commandsInFlightRef.current) return;
    const controller = new AbortController();
    commandsInFlightRef.current = controller;
    const silent = options.silent === true;
    if (!silent) setCommandsRefreshing(true);
    /* Same snapshot discipline as tasks: retries show the skeleton until a
     * snapshot exists, refreshes keep showing the previous data. */
    if (commandsRef.current === null) setCommandsError(null);

    try {
      const next = await fetchCliCommands({ signal: controller.signal });
      if (controller.signal.aborted) return;
      commandsRef.current = next;
      setCommands(next);
      setCommandsError(null);
      setCommandsRefreshError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (commandsRef.current !== null) setCommandsRefreshError(error);
      else setCommandsError(error);
    } finally {
      if (commandsInFlightRef.current === controller) commandsInFlightRef.current = null;
      if (!silent) setCommandsRefreshing(false);
    }
  }, []);

  /* Fetch on mount so the Usage tab can show a real count before it is
   * opened. The effect is stable, so this runs once per workspace mount. */
  useEffect(() => {
    void loadCommands();
  }, [loadCommands]);

  /* Fetch again whenever Activity (per-task trace) or Usage becomes active. */
  useEffect(() => {
    if (tab === 'activity' || tab === 'usage') void loadCommands();
  }, [tab, loadCommands]);

  /* Poll commands only while Activity or Usage is open; ticks skip a hidden
   * document. */
  useEffect(() => {
    if (tab !== 'activity' && tab !== 'usage') return;
    const tick = () => {
      if (document.visibilityState === 'hidden') return;
      void loadCommands({ silent: true });
    };
    const timer = window.setInterval(tick, TASK_POLL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [tab, loadCommands]);

  /* Abort any in-flight task/usage request on unmount/route change. */
  useEffect(
    () => () => {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      commandsInFlightRef.current?.abort();
      commandsInFlightRef.current = null;
    },
    [],
  );

  const ownTasks = useMemo(
    () => (tasks ? filterAgentTasksByLogin(tasks, user.login) : null),
    [tasks, user.login],
  );
  const taskCount = ownTasks ? ownTasks.length : undefined;
  const ownCommands = useMemo(
    () => (commands ? filterCliCommandsByLogin(commands, user.login) : null),
    [commands, user.login],
  );
  const usageCount = ownCommands ? ownCommands.length : undefined;
  const filteredCommands = useMemo(
    () => (ownCommands ? filterCliCommandsByActor(ownCommands, usageFilter) : null),
    [ownCommands, usageFilter],
  );
  const usageActorCounts = useMemo(() => {
    const counts = { agent: 0, human: 0 };
    for (const command of ownCommands ?? []) {
      if (command.actor === 'agent') counts.agent += 1;
      else counts.human += 1;
    }
    return counts;
  }, [ownCommands]);
  const commandsByTask = useMemo(() => {
    const map = new Map<string, CliCommandRecord[]>();
    for (const task of ownTasks ?? []) {
      const list = filterCliCommandsByTask(ownCommands ?? [], task.id);
      if (list.length > 0) map.set(task.id, list);
    }
    return map;
  }, [ownTasks, ownCommands]);

  function openDismiss(task: AgentTask) {
    setDeleteError(null);
    setDeleteTarget(task);
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    const removed = deleteTarget;
    setDeleting(true);
    setDeleteError(null);

    /* Optimistic remove; restore the card (sorted) if the server refuses. */
    const next = (tasksRef.current ?? []).filter((task) => task.id !== removed.id);
    tasksRef.current = next;
    setTasks(next);
    try {
      await deleteAgentTask(removed.id);
      setDeleteTarget(null);
      pushToast({
        title: 'Task dismissed',
        description: removed.title,
        variant: 'info',
      });
    } catch (error) {
      const current = tasksRef.current ?? [];
      const restored = sortAgentTasks([
        ...current.filter((task) => task.id !== removed.id),
        removed,
      ]);
      tasksRef.current = restored;
      setTasks(restored);
      setDeleteError(error);
      pushToast({
        title: 'Couldn’t dismiss the task',
        description: errorMessage(error),
        variant: 'danger',
      });
    } finally {
      setDeleting(false);
    }
  }

  const forgejoCreateUrl = normalizeAgentGitBaseUrl(instance?.publicGitUrl);

  /* ------------------------------- Render ------------------------------- */
  const tabItems = [
    { id: 'setup', label: 'Set up agent', icon: KeyRound },
    { id: 'activity', label: 'Activity', icon: Activity, count: taskCount },
    { id: 'usage', label: 'Usage', icon: Terminal, count: usageCount },
  ];

  return (
    <div className="page-wrap ops-page lag-page route-enter">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <Bot /> Agents
          </span>
        }
        title="Agents"
        description="Set up a coding agent with a CLI-first playbook, follow the work it reports to OpenGit, and see which CLI commands agents and humans ran. Tokens and the playbook stay between you and your instance."
      />

      <Tabs
        items={tabItems}
        value={tab}
        onChange={(id) =>
          changeTab(id === 'activity' ? 'activity' : id === 'usage' ? 'usage' : 'setup')
        }
        ariaLabel="Agents workspace"
      />

      {tab === 'setup' ? (
        <div className="lag-setup">
          <SettingsCard
            title="1 · Choose your agent"
            description="Pick the coding agent you will run. The prompt and file name follow its conventions."
          >
            <div className="lag-agent-grid" role="radiogroup" aria-label="Coding agent">
              {AGENT_CATALOG.map((agent) => {
                const selected = agent.id === selectedAgent.id;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={cn('lag-agent-card', selected && 'is-selected')}
                    onClick={() => setAgentId(agent.id)}
                  >
                    <span className="lag-agent-card__head">
                      <Bot />
                      <span className="lag-agent-card__name">{agent.name}</span>
                      {selected && <Check className="lag-agent-card__check" />}
                    </span>
                    <span className="lag-agent-card__tagline">{agent.tagline}</span>
                    <span className="lag-agent-card__file mono">{agent.promptFile}</span>
                  </button>
                );
              })}
            </div>
          </SettingsCard>

          <SettingsCard
            title="2 · Repository"
            description="The agent works in this repository. The prompt uses its real owner/name and default branch."
          >
            {repoState.status === 'loading' ? (
              <div className="lag-repo-loading" aria-busy="true" aria-label="Loading repositories">
                <Skeleton width="100%" height={34} />
                <Skeleton width="48%" height={10} style={{ marginTop: 10 }} />
              </div>
            ) : repoState.status === 'error' ? (
              <div className="lag-inline-error">
                <LiveFormError error={repoState.error} />
                <Button
                  size="sm"
                  onClick={() => setRepoReloadId((value) => value + 1)}
                >
                  <RefreshCw />
                  Try again
                </Button>
              </div>
            ) : repos.length === 0 ? (
              <EmptyState
                icon={FolderGit2}
                title="No repositories available"
                body="OpenGit found no repository your account can access. Create a repository or get access to one, then reload this page."
                actions={
                  forgejoCreateUrl ? (
                    <a
                      className="btn btn-primary"
                      href={forgejoCreateUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      Open Forgejo to create one
                    </a>
                  ) : undefined
                }
              />
            ) : (
              <>
                <label className="field lag-repo-field">
                  <span className="field-label">Repository</span>
                  <select
                    className="input"
                    value={selectedRepoKey}
                    onChange={(event) => setSelectedRepoKey(event.target.value)}
                  >
                    {repos.map((repo) => (
                      <option key={repo.fullName} value={repo.fullName}>
                        {repoDisplayName(repo)} · {repo.private ? 'private' : 'public'}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedRepo && (
                  <p className="field-hint">
                    Default branch <code className="mono">{selectedRepo.defaultBranch}</code>.
                    The agent never pushes to it directly.
                  </p>
                )}
              </>
            )}
          </SettingsCard>

          <SettingsCard
            title="3 · Create agent token"
            description="The agent uses a Forgejo personal access token for Git, the OpenGit CLI and reporting its task progress. The token is shown once here."
          >
            {createError != null && <LiveFormError error={createError} />}

            <div className="lag-token-name">
              <span className="field-label">Token name</span>
              <code className="mono">
                {createdToken?.accessToken.name ?? tokenName}
              </code>
            </div>

            <ul className="lag-scope-list" aria-label="Fixed agent token scopes">
              {AGENT_TOKEN_SCOPES.map((scope) => (
                <li key={scope}>
                  <code className="mono">{scope}</code>
                  <span>{agentScopeNote(scope)}</span>
                </li>
              ))}
            </ul>

            {createdToken ? (
              <div className="lag-token-reveal">
                <div className="ops-callout ops-callout--warning">
                  <AlertTriangle />
                  <div>
                    <strong>Copy it now — it will not be shown again</strong>
                    <span>
                      OpenGit does not keep the plaintext value. If you lose it, revoke
                      this token in settings and create another.
                    </span>
                  </div>
                </div>
                <div className="lag-token-box">
                  <code className="mono">{createdToken.token}</code>
                  <CopyButton
                    value={createdToken.token}
                    label="Copy token"
                    copiedLabel="Token copied"
                    showLabel
                  />
                </div>
                <div className="lag-token-foot">
                  <a className="ops-link-button" href={AGENT_TOKENS_SETTINGS_HREF}>
                    <KeyRound />
                    Manage tokens in settings
                  </a>
                  <Button size="sm" onClick={createAnotherToken}>
                    Create another token
                  </Button>
                </div>
              </div>
            ) : (
              <div className="lag-token-actions">
                <Button
                  variant="primary"
                  loading={creating}
                  onClick={() => void createToken()}
                >
                  <KeyRound />
                  Create agent token
                </Button>
                <span className="ops-muted">
                  The one-time value appears only in the create response.
                </span>
              </div>
            )}

            <div className="ops-callout ops-callout--info">
              <ShieldCheck />
              <div>
                <strong>Already have a token?</strong>
                <span>Set OPENGIT_TOKEN to it and skip this step.</span>
              </div>
            </div>
          </SettingsCard>

          <SettingsCard
            title="4 · Install the CLI"
            description="The OpenGit CLI wraps clone, task reporting, commits and pull requests. It is optional: the generated playbook also includes a raw git + curl fallback."
          >
            <div className="lag-cli-install">
              <pre className="lag-cli-install__cmd mono">
                <code>{AGENT_CLI_INSTALL_COMMAND}</code>
              </pre>
              <CopyButton
                value={AGENT_CLI_INSTALL_COMMAND}
                label="Copy install command"
                copiedLabel="Install command copied"
                showLabel
              />
            </div>
            <p className="field-hint lag-cli-install__hint">
              The CLI is distributed as a GitHub release tarball and installs as{' '}
              <code className="mono">opengit</code>. Agent mode is set with{' '}
              <code className="mono">OPENGIT_AGENT</code>; unset it for human mode.{' '}
              <code className="mono">OPENGIT_REPO</code> selects the repository, and no
              version is pinned.
            </p>
          </SettingsCard>

          <SettingsCard
            title="5 · Prompt for your agent"
            description={
              selectedRepo
                ? `A CLI-first reusable playbook for ${repoDisplayName(selectedRepo)} with a raw git + curl fallback. Save it alongside the repository so every run follows the same rules.`
                : 'Choose a repository first; the prompt uses its real details.'
            }
          >
            {!selectedRepo ? (
              <EmptyState
                icon={FileCode2}
                title="Select a repository to generate the prompt"
                body="The playbook includes the repository, its default branch and the Git URL, so it can only be generated from a real repository."
              />
            ) : prompt === null ? (
              <div className="ops-callout ops-callout--warning">
                <AlertTriangle />
                <div>
                  <strong>Can’t generate the prompt yet</strong>
                  <span>{promptBlockedReason}</span>
                </div>
              </div>
            ) : (
              <>
                <div className="lag-run-hint">
                  <div className="lag-run-hint__head">
                    <Terminal />
                    <span>How to run {selectedAgent.name}</span>
                  </div>
                  <ol className="lag-steps">
                    {selectedAgent.setupSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  <pre className="lag-run-hint__cmd mono">
                    <code>{selectedAgent.runHint}</code>
                  </pre>
                </div>

                <p className="field-hint lag-prompt__hint">
                  The playbook uses the optional OpenGit CLI first and keeps a raw git +
                  curl fallback. <code className="mono">OPENGIT_AGENT</code> marks CLI usage
                  as agent mode; unset it for human mode. The token is never included in the
                  playbook.
                </p>

                <div className="lag-prompt">
                  <div className="lag-prompt__head">
                    <span className="field-label">
                      Playbook · save as{' '}
                      <code className="mono">{selectedAgent.promptFile}</code>
                    </span>
                    <div className="lag-prompt__actions">
                      <CopyButton
                        value={prompt}
                        label="Copy prompt"
                        copiedLabel="Prompt copied"
                        showLabel
                      />
                      <Button size="sm" onClick={downloadPrompt}>
                        <Download />
                        Download {selectedAgent.promptFile}
                      </Button>
                    </div>
                  </div>
                  <pre
                    className="lag-prompt__code mono"
                    tabIndex={0}
                    aria-label={`${selectedAgent.name} prompt`}
                  >
                    <code>{prompt}</code>
                  </pre>
                </div>
              </>
            )}
          </SettingsCard>

          <div className="ops-callout ops-callout--info">
            <ShieldCheck />
            <div>
              <strong>The token stays out of the playbook</strong>
              <span>
                The prompt only references <code className="mono">$OPENGIT_TOKEN</code>.
                Set that variable in the agent’s shell yourself; never commit the value.
              </span>
            </div>
          </div>
        </div>
      ) : tab === 'activity' ? (
        <div className="lag-activity">
          {tasks === null ? (
            tasksError != null ? (
              <LiveErrorCard
                title="Couldn’t load agent activity"
                error={tasksError}
                onRetry={() => void loadTasks()}
                retrying={refreshing}
                hint={
                  <span>
                    Loaded from <span className="mono">GET /api/agents/tasks</span>. Only
                    your own agent tasks are shown.
                  </span>
                }
              />
            ) : (
              <TasksSkeleton />
            )
          ) : (
            <>
              <div className="lag-activity__bar">
                <span className="ops-muted lag-activity__summary">
                  <Activity />
                  {ownTasks?.length ?? 0}{' '}
                  {ownTasks?.length === 1 ? 'task' : 'tasks'} reported by your agents
                </span>
                <Button
                  size="sm"
                  onClick={() => void loadTasks()}
                  loading={refreshing}
                >
                  <RefreshCw />
                  Refresh
                </Button>
              </div>

              {refreshError != null && (
                <div className="lag-inline-note lag-inline-note--warning" role="status">
                  <AlertTriangle />
                  <span>
                    Couldn’t refresh activity — showing the last loaded tasks.{' '}
                    {errorMessage(refreshError)}
                  </span>
                  <button
                    type="button"
                    className="ops-link-button"
                    onClick={() => void loadTasks()}
                  >
                    Retry
                  </button>
                </div>
              )}

              {ownTasks && ownTasks.length === 0 ? (
                <div className="card lag-empty-card">
                  <EmptyState
                    icon={Bot}
                    title="No agent activity yet"
                    body="Tasks reported by your coding agents show up here. Set up an agent and start a task to watch its progress."
                    actions={
                      <Button variant="primary" onClick={() => changeTab('setup')}>
                        <KeyRound />
                        Set up an agent
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="lag-task-list">
                  {(ownTasks ?? []).map((task) => (
                    <AgentTaskCard
                      key={task.id}
                      task={task}
                      commands={commandsByTask.get(task.id) ?? []}
                      onDismiss={openDismiss}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="lag-usage">
          {commands === null ? (
            commandsError != null ? (
              <LiveErrorCard
                title="Couldn’t load CLI usage"
                error={commandsError}
                onRetry={() => void loadCommands()}
                retrying={commandsRefreshing}
                hint={
                  <span>
                    Loaded from{' '}
                    <span className="mono">GET /api/agents/commands?limit=200</span>. Only
                    your own CLI usage is shown.
                  </span>
                }
              />
            ) : (
              <UsageSkeleton />
            )
          ) : (
            <>
              <div className="lag-usage__bar">
                <div className="lag-usage__intro">
                  <h2 className="lag-usage__title">
                    <Terminal />
                    CLI usage
                  </h2>
                  <p className="lag-usage__desc">
                    Which commands were run, by agents and humans.
                  </p>
                </div>
                <div className="lag-usage__controls">
                  <SegmentedControl
                    value={usageFilter}
                    onChange={setUsageFilter}
                    options={[
                      { value: 'all', label: 'All' },
                      { value: 'agent', label: 'Agents' },
                      { value: 'human', label: 'Humans' },
                    ]}
                    ariaLabel="Filter CLI usage by actor"
                  />
                  <Button
                    size="sm"
                    onClick={() => void loadCommands()}
                    loading={commandsRefreshing}
                  >
                    <RefreshCw />
                    Refresh
                  </Button>
                </div>
              </div>

              {commandsRefreshError != null && (
                <div className="lag-inline-note lag-inline-note--warning" role="status">
                  <AlertTriangle />
                  <span>
                    Couldn’t refresh CLI usage — showing the last loaded commands.{' '}
                    {errorMessage(commandsRefreshError)}
                  </span>
                  <button
                    type="button"
                    className="ops-link-button"
                    onClick={() => void loadCommands()}
                  >
                    Retry
                  </button>
                </div>
              )}

              <div className="lag-usage__summary ops-muted">
                <Terminal />
                <span>
                  {filteredCommands?.length ?? 0}{' '}
                  {(filteredCommands?.length ?? 0) === 1 ? 'command' : 'commands'}
                  {usageFilter !== 'all' && ownCommands
                    ? ` of ${ownCommands.length}`
                    : ''}{' '}
                  · {usageActorCounts.agent} by agents · {usageActorCounts.human} by humans
                </span>
              </div>

              {ownCommands && ownCommands.length === 0 ? (
                <div className="card lag-empty-card">
                  <EmptyState
                    icon={Terminal}
                    title="No CLI usage yet"
                    body={
                      <>
                        Install the CLI and run your agent's playbook, or run{' '}
                        <code className="mono">opengit</code> as a human. Usage records
                        contain redacted arguments and never the token.
                      </>
                    }
                    actions={
                      <Button variant="primary" onClick={() => changeTab('setup')}>
                        <KeyRound />
                        Set up an agent
                      </Button>
                    }
                  />
                </div>
              ) : filteredCommands && filteredCommands.length === 0 ? (
                <div className="card lag-empty-card">
                  <EmptyState
                    icon={Terminal}
                    title={
                      usageFilter === 'agent'
                        ? 'No agent CLI usage yet'
                        : 'No human CLI usage yet'
                    }
                    body="Switch the filter to see the other CLI commands, or run the CLI with the matching mode."
                    actions={
                      <Button onClick={() => setUsageFilter('all')}>
                        Show all commands
                      </Button>
                    }
                  />
                </div>
              ) : (
                <ul className="lag-usage__list">
                  {(filteredCommands ?? []).map((command) => (
                    <CliUsageRow key={command.id} command={command} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        title="Dismiss this task?"
        description={
          deleteTarget
            ? `${deleteTarget.title} · ${deleteTarget.repo}`
            : undefined
        }
        footer={
          <>
            <Button
              disabled={deleting}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteError(null);
              }}
            >
              Keep task
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={() => void confirmDelete()}
            >
              <Trash2 />
              Dismiss task
            </Button>
          </>
        }
      >
        <LiveFormError error={deleteError} />
        <div className="ops-callout ops-callout--warning">
          <AlertTriangle />
          <div>
            <strong>This only removes the task from your Agents activity.</strong>
            <span>The agent’s branch and pull request are not deleted.</span>
          </div>
        </div>
      </Modal>

      <LiveToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
