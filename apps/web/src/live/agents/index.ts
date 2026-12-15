/**
 * Public surface of the live Agents slice.
 *
 * Integration (live shell):
 *   import { LiveAgentsWorkspace } from './agents';
 *   <LiveAgentsWorkspace user={user} instance={instance} />
 */

export {
  LiveAgentsWorkspace,
  type LiveAgentsWorkspaceProps,
} from './LiveAgentsWorkspace';

export {
  AGENT_CATALOG,
  DEFAULT_AGENT_ID,
  agentById,
  type AgentCatalogEntry,
  type AgentId,
  type AgentPromptFile,
} from './agent-catalog';

export {
  AGENT_SCOPE_NOTES,
  AGENT_TASK_EVENT_LIMIT,
  AGENT_TASK_ID_PATTERN,
  AGENT_TASK_LIMITS,
  AGENT_TASK_STATUS_VALUES,
  AGENT_TOKENS_SETTINGS_HREF,
  agentPullHref,
  agentScopeNote,
  agentStatusLabel,
  agentStatusTone,
  agentTaskPullHref,
  buildAgentPrompt,
  buildAgentTokenName,
  filterAgentTasksByLogin,
  isAgentTaskId,
  isAgentTaskStatus,
  isSafeAgentRepoSegment,
  isValidAgentPrNumber,
  normalizeAgentAppUrl,
  normalizeAgentGitBaseUrl,
  normalizeAgentRepo,
  normalizeAgentTask,
  normalizeAgentTaskEvents,
  normalizeAgentTaskList,
  sortAgentTasks,
  type AgentPromptInput,
  type AgentPromptRepoInput,
  type AgentStatusTone,
} from './agents-format';

export {
  AGENT_TASKS_LIMIT,
  AGENT_TASKS_PATH,
  agentTaskPath,
  agentTasksPath,
  deleteAgentTask,
  fetchAgentTasks,
} from './agents-api';
