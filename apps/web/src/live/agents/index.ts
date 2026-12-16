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
  AGENT_CLI_INSTALL_COMMAND,
  AGENT_SCOPE_NOTES,
  AGENT_TASK_EVENT_LIMIT,
  AGENT_TASK_ID_PATTERN,
  AGENT_TASK_LIMITS,
  AGENT_TASK_STATUS_VALUES,
  AGENT_TOKENS_SETTINGS_HREF,
  CLI_COMMAND_ID_PATTERN,
  CLI_COMMAND_LIMITS,
  CLI_COMMAND_LIST_LIMIT,
  CLI_COMMAND_MAX_DURATION_MS,
  agentPullHref,
  agentScopeNote,
  agentStatusLabel,
  agentStatusTone,
  agentTaskPullHref,
  buildAgentPrompt,
  buildAgentTokenName,
  cliActorLabel,
  cliActorTone,
  cliExitFailed,
  cliExitLabel,
  cliExitTone,
  filterAgentTasksByLogin,
  filterCliCommandsByActor,
  filterCliCommandsByLogin,
  filterCliCommandsByTask,
  formatCliArgs,
  formatCliDuration,
  isAgentTaskId,
  isAgentTaskStatus,
  isCliActor,
  isCliCommandId,
  isSafeAgentRepoSegment,
  isValidAgentPrNumber,
  normalizeAgentAppUrl,
  normalizeAgentGitBaseUrl,
  normalizeAgentRepo,
  normalizeAgentTask,
  normalizeAgentTaskEvents,
  normalizeAgentTaskList,
  normalizeCliCommand,
  normalizeCliCommandArgs,
  normalizeCliCommandList,
  normalizeCliCommands,
  sortAgentTasks,
  sortCliCommands,
  type AgentPromptInput,
  type AgentPromptRepoInput,
  type AgentStatusTone,
  type CliActorFilter,
  type CliActorTone,
  type CliExitTone,
} from './agents-format';

export {
  AGENT_COMMANDS_LIMIT,
  AGENT_COMMANDS_PATH,
  AGENT_TASKS_LIMIT,
  AGENT_TASKS_PATH,
  agentCommandsPath,
  agentTaskPath,
  agentTasksPath,
  deleteAgentTask,
  fetchAgentTasks,
  fetchCliCommands,
  type AgentCommandsQuery,
  type FetchCliCommandsOptions,
} from './agents-api';
