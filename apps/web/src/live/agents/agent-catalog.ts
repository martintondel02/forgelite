/**
 * Supported coding agents for the `/agents` setup page.
 *
 * This catalog is static UI copy, not data from the instance: the prompt
 * builder and the setup cards read from here so both stay in sync. The
 * instructions reflect how each agent actually discovers its project guidance:
 *
 * - DeepSeek Harness reads `AGENTS.md` and `CLAUDE.md` and starts with
 *   `dsh web` or `dsh --profile headless "<task>"`.
 * - Claude Code reads `CLAUDE.md` and starts with `claude`.
 * - OpenCode and Codex read `AGENTS.md` and start with `opencode` / `codex`.
 * - Generic covers any other shell-capable agent.
 */

export type AgentPromptFile = 'AGENTS.md' | 'CLAUDE.md';

export type AgentId = 'deepseek-harness' | 'opencode' | 'claude-code' | 'codex' | 'generic';

export interface AgentCatalogEntry {
  id: AgentId;
  name: string;
  tagline: string;
  /** Project-instructions file the agent reads from the repository root. */
  promptFile: AgentPromptFile;
  /** Commands that start the agent from the repository root. */
  runHint: string;
  /** Human-facing setup steps shown on the setup tab. */
  setupSteps: readonly string[];
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    tagline:
      'DeepSeek’s terminal coding harness. Reads AGENTS.md (or CLAUDE.md) and runs a web workspace or a headless task.',
    promptFile: 'AGENTS.md',
    runHint:
      'dsh web\n# or run a one-shot task:\ndsh --profile headless "<task>"',
    setupSteps: [
      'Save the generated prompt as AGENTS.md in the repository root. DeepSeek Harness also reads CLAUDE.md.',
      'Start the interactive workspace with `dsh web`, or run one task with `dsh --profile headless "<task>"`.',
      'Set OPENGIT_TOKEN in the agent’s shell before it starts; never paste it into the repository or prompt.',
    ],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    tagline: 'Open-source terminal coding agent. Reads AGENTS.md from the project root.',
    promptFile: 'AGENTS.md',
    runHint: 'opencode',
    setupSteps: [
      'Save the generated prompt as AGENTS.md in the repository root.',
      'Run `opencode` from the repository root and point it at the repository.',
      'Set OPENGIT_TOKEN in the shell that launches OpenCode; never commit it.',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    tagline: 'Anthropic’s terminal coding agent. Reads the project’s CLAUDE.md.',
    promptFile: 'CLAUDE.md',
    runHint: 'claude',
    setupSteps: [
      'Save the generated prompt as CLAUDE.md in the repository root.',
      'Run `claude` from the repository root.',
      'Set OPENGIT_TOKEN in the shell that launches Claude Code; never commit it.',
    ],
  },
  {
    id: 'codex',
    name: 'Codex',
    tagline: 'OpenAI’s terminal coding agent. Reads AGENTS.md from the repository.',
    promptFile: 'AGENTS.md',
    runHint: 'codex',
    setupSteps: [
      'Save the generated prompt as AGENTS.md in the repository root.',
      'Run `codex` from the repository root.',
      'Set OPENGIT_TOKEN in the shell that launches Codex; never commit it.',
    ],
  },
  {
    id: 'generic',
    name: 'Generic',
    tagline:
      'Any shell-capable coding agent that can read files and run git and curl from the repository.',
    promptFile: 'AGENTS.md',
    runHint: 'your-agent "<task>"',
    setupSteps: [
      'Save the generated prompt as AGENTS.md in the repository root, or paste it into the agent’s instructions.',
      'Start your agent from the repository root. It must be able to run git and curl in a shell.',
      'Set OPENGIT_TOKEN in the agent’s environment; never paste it into the repository or prompt.',
    ],
  },
] as const;

export const DEFAULT_AGENT_ID: AgentId = 'deepseek-harness';

export function agentById(id: string | null | undefined): AgentCatalogEntry | undefined {
  if (!id) return undefined;
  return AGENT_CATALOG.find((agent) => agent.id === id);
}
