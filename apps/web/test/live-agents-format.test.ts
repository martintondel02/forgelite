import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentTask } from '@opengit/shared';
import {
  AGENT_CATALOG,
  DEFAULT_AGENT_ID,
  agentById,
  type AgentCatalogEntry,
} from '../src/live/agents/agent-catalog.ts';
import {
  AGENT_TASK_EVENT_LIMIT,
  AGENT_TASK_STATUS_VALUES,
  agentPullHref,
  agentStatusLabel,
  agentStatusTone,
  agentTaskPullHref,
  buildAgentPrompt,
  buildAgentTokenName,
  filterAgentTasksByLogin,
  isAgentTaskId,
  normalizeAgentAppUrl,
  normalizeAgentGitBaseUrl,
  normalizeAgentRepo,
  normalizeAgentTask,
  normalizeAgentTaskEvents,
  normalizeAgentTaskList,
  sortAgentTasks,
} from '../src/live/agents/agents-format.ts';

/**
 * Pure Agents-page helpers: catalog integrity, prompt content/safety, token
 * naming, task normalisation and status presentation. Node 24 native runner.
 */

const ID_A = 'agt_0123456789abcdef01234567';
const ID_B = 'agt_fedcba9876543210fedcba98';

const BASE_INPUT = {
  login: 'elena-k',
  repo: { owner: 'nimbus-labs', name: 'nimbus', defaultBranch: 'main' },
  appUrl: 'https://opengit.example.test',
  gitBaseUrl: 'https://git.example.test',
};

function promptFor(agent: AgentCatalogEntry): string {
  const prompt = buildAgentPrompt({ ...BASE_INPUT, agent });
  assert.ok(prompt, `expected a prompt for ${agent.id}`);
  return prompt;
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: ID_A,
    login: 'elena-k',
    agent: 'DeepSeek Harness',
    repo: 'nimbus-labs/nimbus',
    title: 'Fix parser',
    branch: 'fix/parser',
    status: 'running',
    prNumber: 12,
    summary: 'Parser fixed.',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T11:00:00.000Z',
    events: [],
    ...overrides,
  };
}

/* ------------------------------- Catalog ------------------------------ */

test('agent catalog has five unique agents with complete, agent-specific guidance', () => {
  assert.equal(AGENT_CATALOG.length, 5);

  const ids = AGENT_CATALOG.map((agent) => agent.id);
  const names = AGENT_CATALOG.map((agent) => agent.name);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(names).size, names.length);

  for (const agent of AGENT_CATALOG) {
    assert.ok(agent.name.trim().length > 0);
    assert.ok(agent.tagline.trim().length > 0);
    assert.ok(agent.runHint.trim().length > 0);
    assert.ok(agent.setupSteps.length >= 2);
    assert.ok(
      agent.promptFile === 'AGENTS.md' || agent.promptFile === 'CLAUDE.md',
      `${agent.id} promptFile`,
    );
  }

  const deepseek = agentById('deepseek-harness');
  assert.ok(deepseek);
  assert.equal(deepseek?.promptFile, 'AGENTS.md');
  assert.match(deepseek?.runHint ?? '', /dsh web/);
  assert.match(deepseek?.runHint ?? '', /dsh --profile headless "<task>"/);
  const deepseekCopy = `${deepseek?.tagline} ${(deepseek?.setupSteps ?? []).join(' ')}`;
  assert.match(deepseekCopy, /AGENTS\.md/);
  assert.match(deepseekCopy, /CLAUDE\.md/);

  const claude = agentById('claude-code');
  assert.equal(claude?.promptFile, 'CLAUDE.md');
  assert.match(claude?.runHint ?? '', /\bclaude\b/);

  const opencode = agentById('opencode');
  assert.equal(opencode?.promptFile, 'AGENTS.md');
  assert.match(opencode?.runHint ?? '', /\bopencode\b/);

  const codex = agentById('codex');
  assert.equal(codex?.promptFile, 'AGENTS.md');
  assert.match(codex?.runHint ?? '', /\bcodex\b/);

  const generic = agentById('generic');
  assert.equal(generic?.promptFile, 'AGENTS.md');
  assert.match(generic?.tagline ?? '', /shell-capable/i);

  assert.equal(agentById('unknown-agent'), undefined);
  assert.equal(agentById(undefined), undefined);
  assert.equal(agentById(DEFAULT_AGENT_ID)?.id, DEFAULT_AGENT_ID);
});

/* ------------------------------- Prompt ------------------------------ */

test('the prompt contains real context, the env block, clone/credential helper and task endpoints', () => {
  for (const agent of AGENT_CATALOG) {
    const prompt = promptFor(agent);

    /* Repo, account, agent, URLs and default branch. */
    assert.ok(prompt.includes('`nimbus-labs/nimbus`'), `${agent.id}: repo`);
    assert.ok(prompt.includes('`elena-k`'), `${agent.id}: login`);
    assert.ok(prompt.includes(`\`${agent.name}\``), `${agent.id}: agent name`);
    assert.ok(prompt.includes('https://opengit.example.test'), `${agent.id}: app url`);
    assert.ok(prompt.includes('https://git.example.test'), `${agent.id}: git url`);
    assert.ok(prompt.includes('Default branch: `main`'), `${agent.id}: default branch`);

    /* Env block — never the real token. */
    assert.ok(prompt.includes('export OPENGIT_URL="https://opengit.example.test"'));
    assert.ok(prompt.includes('export OPENGIT_GIT_URL="https://git.example.test"'));
    assert.ok(prompt.includes('export OPENGIT_USER="elena-k"'));
    assert.ok(prompt.includes('export OPENGIT_TOKEN="<your agent token>"'));
    assert.equal(/Bearer [A-Za-z0-9_-]{8,}/.test(prompt), false, `${agent.id}: no bearer secret`);
    assert.equal(prompt.includes('flt_pat_'), false);
    assert.equal(prompt.toLowerCase().includes('never print, commit or paste the token'), true);

    /* Clone via credential helper, then repo-local helper config. */
    assert.ok(
      prompt.includes(
        `git -c credential.helper='!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f' clone "$OPENGIT_GIT_URL/nimbus-labs/nimbus.git" "nimbus"`,
      ),
      `${agent.id}: clone helper`,
    );
    assert.ok(prompt.includes('cd "nimbus"'));
    assert.ok(
      prompt.includes(
        'git config credential.helper \'!f() { echo username="$OPENGIT_USER"; echo password="$OPENGIT_TOKEN"; }; f\'',
      ),
      `${agent.id}: repo-local helper`,
    );

    /* Task reporting (agent-only curl) with the selected agent and repo. */
    assert.ok(
      prompt.includes(
        `curl -sS -X POST "$OPENGIT_URL/api/agent/tasks" -H "Authorization: Bearer $OPENGIT_TOKEN" -H "Content-Type: application/json" -d '{"agent":"${agent.name}","repo":"nimbus-labs/nimbus","title":"<short task>","branch":"<topic>","message":"Starting"}'`,
      ),
      `${agent.id}: POST task`,
    );
    assert.ok(prompt.includes('export TASK_ID="<id from the response>"'));
    assert.ok(prompt.includes('`PATCH /api/agent/tasks/$TASK_ID`'));
    assert.ok(prompt.includes('"status":"running","message":"<short progress note>"'));
    assert.ok(
      prompt.includes(
        '"status":"completed","prNumber":123,"summary":"<one-line outcome>","message":"<what changed>"',
      ),
    );
    for (const status of AGENT_TASK_STATUS_VALUES) {
      assert.ok(prompt.includes(`\`${status}\``), `${agent.id}: status ${status}`);
    }
    assert.ok(prompt.includes('These commands are for the agent, not the browser'));
    assert.ok(prompt.includes('First response'));
    assert.ok(prompt.includes('## How to run'));
    assert.ok(prompt.includes(agent.runHint), `${agent.id}: run hint`);

    /* Workflow rules and AGit PR flow. */
    assert.ok(prompt.includes('Never push to the default branch (`main`)'));
    assert.ok(prompt.includes('add or update tests'));
    assert.ok(prompt.includes(`OpenGit-Agent: ${agent.name}`));
    assert.ok(prompt.includes('Do not call the Forgejo API directly — it is not publicly available.'));
    assert.ok(
      prompt.includes(
        'git push origin HEAD:refs/for/main/<topic> -o title="<PR title>" -o description="<one-line summary>"',
      ),
      `${agent.id}: AGit refspec`,
    );
    assert.ok(prompt.includes('`/pulls/<number>`'));
    assert.ok(prompt.includes('-o force-push=true'));
    assert.ok(prompt.includes('PR descriptions must be one line'));
    assert.ok(prompt.includes("description=\"{base64}$(printf '%s' '<multiline description>' | base64 | tr -d '\\n')\""));
    assert.ok(prompt.includes('update the task to `blocked`'));
    assert.ok(prompt.includes('`failed`'));

    /* Save-as filename matches the agent, and the other file is not implied. */
    assert.ok(prompt.includes(`Save this file as \`${agent.promptFile}\``));
    const otherFile = agent.promptFile === 'AGENTS.md' ? 'CLAUDE.md' : 'AGENTS.md';
    assert.equal(prompt.includes(otherFile), false, `${agent.id}: must not mention ${otherFile}`);
  }
});

test('the prompt rejects unsafe or missing interpolated values', () => {
  const agent = AGENT_CATALOG[0]!;

  for (const appUrl of [
    '',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://opengit.example.test',
    '//evil.example.test',
    'https://user:password@opengit.example.test',
    'https://opengit.example.test"; echo pwned; "',
    'https://opengit.example.test/$HOME',
    'https://opengit.example.test/`id`',
    'https://opengit.example.test/a b',
    'file:///etc/passwd',
  ]) {
    assert.equal(
      buildAgentPrompt({ ...BASE_INPUT, agent, appUrl }),
      null,
      `appUrl ${appUrl}`,
    );
  }

  for (const gitBaseUrl of [
    '',
    'git@git.example.test:org',
    'ssh://git.example.test/org',
    'javascript:alert(1)',
    'https://git.example.test/repo?x=1',
    'https://git.example.test/repo#frag',
    'https://user:password@git.example.test',
    'https://git.example.test/a b',
    'https://git.example.test"; rm -rf /',
  ]) {
    assert.equal(
      buildAgentPrompt({ ...BASE_INPUT, agent, gitBaseUrl }),
      null,
      `gitBaseUrl ${gitBaseUrl}`,
    );
  }

  for (const login of ['', 'elena"; rm -rf /', 'elena\nrm', '../elena', 'elena k', 'a'.repeat(101)]) {
    assert.equal(
      buildAgentPrompt({ ...BASE_INPUT, agent, login }),
      null,
      `login ${login}`,
    );
  }

  for (const defaultBranch of [
    '',
    'main; rm -rf /',
    'main$(id)',
    'main`id`',
    'main branch',
    '../main',
    'main..x',
    'main@{1}',
    '-main',
    'main//x',
    '/main',
    'main/',
    'main.lock',
    'a'.repeat(201),
  ]) {
    assert.equal(
      buildAgentPrompt(
        { ...BASE_INPUT, agent, repo: { ...BASE_INPUT.repo, defaultBranch } },
      ),
      null,
      `branch ${defaultBranch}`,
    );
  }

  for (const repo of [
    { owner: '../x', name: 'nimbus' },
    { owner: 'nimbus', name: '../x' },
    { owner: 'nimbus labs', name: 'nimbus' },
    { owner: 'nimbus', name: 'nimbus;rm' },
    { owner: '', name: 'nimbus' },
  ]) {
    assert.equal(
      buildAgentPrompt({ ...BASE_INPUT, agent, repo: { ...repo, defaultBranch: 'main' } }),
      null,
      `repo ${repo.owner}/${repo.name}`,
    );
  }

  for (const name of ['', 'Agent`id`', 'Agent\nrm', 'Agent "quoted"', 'A'.repeat(61)]) {
    assert.equal(
      buildAgentPrompt({ ...BASE_INPUT, agent: { ...agent, name } }),
      null,
      `agent name ${name}`,
    );
  }

  assert.equal(buildAgentPrompt({ ...BASE_INPUT, agent, appUrl: 'https://opengit.example.test/sub' })?.includes('https://opengit.example.test'), true);
  assert.equal(normalizeAgentAppUrl('https://opengit.example.test/some/path'), 'https://opengit.example.test');
  assert.equal(normalizeAgentAppUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(normalizeAgentAppUrl('javascript:alert(1)'), null);
  assert.equal(normalizeAgentGitBaseUrl('https://git.example.test/base/'), 'https://git.example.test/base');
  assert.equal(normalizeAgentGitBaseUrl('https://git.example.test/'), 'https://git.example.test');
  assert.equal(normalizeAgentGitBaseUrl('https://git.example.test/base?x=1'), null);
});

test('the prompt shell-escapes an apostrophe in the agent name', () => {
  const agent = { ...AGENT_CATALOG[0]!, name: "O'Reilly Agent" };
  const prompt = buildAgentPrompt({ ...BASE_INPUT, agent });
  assert.ok(prompt);
  assert.ok(prompt?.includes("OpenGit-Agent: O'Reilly Agent"));
  const expectedPayload = String.raw`'{"agent":"O'\''Reilly Agent","repo":"nimbus-labs/nimbus","title":"<short task>","branch":"<topic>","message":"Starting"}'`;
  assert.ok(prompt?.includes(`-d ${expectedPayload}`));
});

test('a slash-containing default branch is supported in the AGit refspec', () => {
  const prompt = buildAgentPrompt({
    ...BASE_INPUT,
    agent: AGENT_CATALOG[0]!,
    repo: { ...BASE_INPUT.repo, defaultBranch: 'release/1.0' },
  });
  assert.ok(prompt);
  assert.ok(prompt?.includes('Default branch: `release/1.0`'));
  assert.ok(prompt?.includes('HEAD:refs/for/release/1.0/<topic>'));
});

/* ---------------------------- Token naming --------------------------- */

test('token names are readable, bounded and unique per timestamp/agent/session', () => {
  const now = new Date('2026-12-15T20:28:52.000Z');
  const name = buildAgentTokenName('DeepSeek Harness', now);
  assert.equal(name, 'opengit-agent-deepseek-harness-20261215-202852');
  assert.ok(name.length <= 64);

  assert.equal(buildAgentTokenName('DeepSeek Harness', now, [name]), `${name}-2`);
  assert.equal(
    buildAgentTokenName('DeepSeek Harness', now, [name, `${name}-2`]),
    `${name}-3`,
  );
  /* Existing names are matched case-insensitively. */
  assert.equal(
    buildAgentTokenName('DeepSeek Harness', now, [name.toUpperCase()]),
    `${name}-2`,
  );
  /* A different agent gets a different slug, and a later second a new stamp. */
  assert.equal(
    buildAgentTokenName('Claude Code', now),
    'opengit-agent-claude-code-20261215-202852',
  );
  assert.equal(
    buildAgentTokenName('DeepSeek Harness', new Date('2026-12-15T20:28:53.000Z')),
    'opengit-agent-deepseek-harness-20261215-202853',
  );
  /* Catalog entries can be passed directly. */
  assert.equal(
    buildAgentTokenName(AGENT_CATALOG[2]!, now),
    buildAgentTokenName('Claude Code', now),
  );
  /* Long slugs are clipped inside the 64-character Forgejo limit. */
  const long = buildAgentTokenName('A'.repeat(120), now);
  assert.ok(long.length <= 64);
  assert.ok(long.startsWith('opengit-agent-'));
  /* Invalid dates do not throw. */
  assert.match(buildAgentTokenName('Codex', new Date(Number.NaN)), /^opengit-agent-codex-/);
});

/* -------------------------- Task normalisation ----------------------- */

test('normalizeAgentTask keeps valid fields, bounds strings and sorts/drops events', () => {
  const task = normalizeAgentTask({
    ...makeTask({ title: 'x'.repeat(500), branch: 'b'.repeat(500), summary: 's'.repeat(5000) }),
    unknownField: 'dropped',
    events: [
      { at: '2026-12-15T11:00:00.000Z', message: 'second', status: 'completed' },
      { at: '2026-12-15T10:00:00.000Z', message: 'first', status: null },
      { at: 'not-a-date', message: 'bad at', status: 'running' },
      { at: '2026-12-15T10:30:00.000Z', message: '', status: 'running' },
      { at: '2026-12-15T10:45:00.000Z', message: 'bad status', status: 'queued' },
    ],
  });

  assert.ok(task);
  assert.equal(task?.title.length, 160);
  assert.equal(task?.branch?.length, 200);
  assert.equal(task?.summary?.length, 2000);
  assert.equal(task?.prNumber, 12);
  assert.deepEqual(
    task?.events.map((event) => [event.message, event.status]),
    [
      ['first', null],
      ['second', 'completed'],
    ],
  );
  assert.equal('unknownField' in (task ?? {}), false);
});

test('normalizeAgentTask drops invalid ids, repos, statuses, dates and missing required text', () => {
  const valid = makeTask();

  for (const id of [
    'agt_',
    'agt_0123456789abcdef0123456',
    'agt_0123456789abcdef012345678',
    'agt_0123456789ABCDEF01234567',
    'agt_0123456789abcdef0123456g',
    'other_0123456789abcdef01234567',
    '',
  ]) {
    assert.equal(normalizeAgentTask({ ...valid, id }), null, `id ${id}`);
  }

  for (const repo of ['nimbus', 'nimbus/', '/nimbus', 'nimbus-labs/nimbus/extra', '../x', 'nimbus labs/nimbus', 'nimbus-labs/nimbus;rm']) {
    assert.equal(normalizeAgentTask({ ...valid, repo }), null, `repo ${repo}`);
  }

  assert.equal(normalizeAgentTask({ ...valid, status: 'queued' }), null);
  assert.equal(normalizeAgentTask({ ...valid, status: null }), null);
  assert.equal(normalizeAgentTask({ ...valid, createdAt: 'not-a-date' }), null);
  assert.equal(normalizeAgentTask({ ...valid, updatedAt: '' }), null);
  assert.equal(normalizeAgentTask({ ...valid, login: '' }), null);
  assert.equal(normalizeAgentTask({ ...valid, agent: '' }), null);
  assert.equal(normalizeAgentTask({ ...valid, title: '' }), null);
  assert.equal(normalizeAgentTask({ ...valid, prNumber: '12' })?.prNumber, null);
  assert.equal(normalizeAgentTask({ ...valid, prNumber: 0 })?.prNumber, null);
  assert.equal(normalizeAgentTask({ ...valid, prNumber: -1 })?.prNumber, null);
  assert.equal(normalizeAgentTask({ ...valid, prNumber: 1.5 })?.prNumber, null);
  assert.equal(normalizeAgentTask({ ...valid, prNumber: 10_000_000 })?.prNumber, null);
  assert.equal(normalizeAgentTask(null), null);
  assert.equal(normalizeAgentTask('nope'), null);
});

test('normalizeAgentTaskEvents enforces chronological order and the 50-event cap', () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    message: `event ${index}`,
    status: null,
  }));
  const normalized = normalizeAgentTaskEvents([...many].reverse());
  assert.equal(normalized.length, AGENT_TASK_EVENT_LIMIT);
  assert.equal(normalized[0]?.message, 'event 10');
  assert.equal(normalized[49]?.message, 'event 59');
  assert.equal(normalizeAgentTaskEvents(null).length, 0);
  assert.equal(normalizeAgentTaskEvents('nope').length, 0);
});

test('normalizeAgentTaskList handles envelopes/bare arrays, drops bad rows and sorts newest first', () => {
  const list = normalizeAgentTaskList({
    items: [
      makeTask({ id: ID_A, title: 'older', updatedAt: '2026-12-15T10:00:00.000Z' }),
      makeTask({ id: ID_B, title: 'newer', updatedAt: '2026-12-15T12:00:00.000Z' }),
      { ...makeTask({ id: ID_B }), title: 'duplicate older', updatedAt: '2026-12-15T11:00:00.000Z' },
      { id: 'not-a-task', repo: 'bad', status: 'running' },
      null,
      'nope',
    ],
    generatedAt: '2026-12-15T12:00:00.000Z',
  });

  assert.deepEqual(
    list?.map((task) => [task.id, task.title]),
    [
      [ID_B, 'newer'],
      [ID_A, 'older'],
    ],
  );
  assert.equal(list?.length, 2);

  const bare = normalizeAgentTaskList([makeTask({ id: ID_A })]);
  assert.deepEqual(bare?.map((task) => task.id), [ID_A]);

  assert.equal(normalizeAgentTaskList({}), null);
  assert.equal(normalizeAgentTaskList({ items: 'nope' }), null);
  assert.equal(normalizeAgentTaskList(null), null);
  assert.equal(normalizeAgentTaskList('nope'), null);
});

test('sortAgentTasks orders by updatedAt, then id, without mutating input', () => {
  const older = makeTask({ id: ID_B, updatedAt: '2026-12-15T10:00:00.000Z' });
  const newer = makeTask({ id: ID_A, updatedAt: '2026-12-15T12:00:00.000Z' });
  const input = [older, newer];
  assert.deepEqual(
    sortAgentTasks(input).map((task) => task.id),
    [ID_A, ID_B],
  );
  assert.deepEqual(input.map((task) => task.id), [ID_B, ID_A]);

  const sameTimeA = makeTask({ id: ID_A, updatedAt: '2026-12-15T12:00:00.000Z' });
  const sameTimeB = makeTask({ id: ID_B, updatedAt: '2026-12-15T12:00:00.000Z' });
  assert.deepEqual(
    sortAgentTasks([sameTimeB, sameTimeA]).map((task) => task.id),
    [ID_A, ID_B],
  );
});

test('own-task filtering is case-insensitive and rejects an empty login', () => {
  const own = makeTask({ id: ID_A, login: 'elena-k' });
  const other = makeTask({ id: ID_B, login: 'someone-else' });
  assert.deepEqual(
    filterAgentTasksByLogin([own, other], 'Elena-K').map((task) => task.id),
    [ID_A],
  );
  assert.deepEqual(filterAgentTasksByLogin([own], ''), []);
  assert.deepEqual(filterAgentTasksByLogin([own], 'nobody'), []);
});

/* ---------------------------- Status + hrefs ------------------------- */

test('status labels and tones cover every shared status', () => {
  /* Pins the local mirror to the shared contract’s order. */
  assert.deepEqual(AGENT_TASK_STATUS_VALUES, ['running', 'completed', 'failed', 'blocked']);
  assert.deepEqual(
    AGENT_TASK_STATUS_VALUES.map((status) => agentStatusLabel(status)),
    ['Running', 'Completed', 'Failed', 'Blocked'],
  );
  assert.deepEqual(
    AGENT_TASK_STATUS_VALUES.map((status) => agentStatusTone(status)),
    ['info', 'success', 'danger', 'warning'],
  );
});

test('PR hrefs encode segments, stay app-relative and reject unsafe values', () => {
  assert.equal(
    agentPullHref('nimbus labs', 'nimbus/ui', 7),
    '/repos/nimbus%20labs/nimbus%2Fui/pull/7',
  );
  assert.equal(agentTaskPullHref('nimbus-labs/nimbus', 12), '/repos/nimbus-labs/nimbus/pull/12');

  for (const [repo, number] of [
    ['nimbus-labs/nimbus', 0],
    ['nimbus-labs/nimbus', -3],
    ['nimbus-labs/nimbus', 1.5],
    ['nimbus-labs/nimbus', null],
    ['../evil', 4],
    ['nimbus-labs', 4],
    ['nimbus-labs/nimbus', Number.NaN],
  ] as const) {
    assert.equal(agentTaskPullHref(repo, number), null, `${repo} #${String(number)}`);
  }

  assert.equal(agentPullHref('..', 'nimbus', 1), null);
  assert.equal(agentPullHref('nimbus', 'nimbus\u0000x', 1), null);
  assert.equal(agentPullHref('nimbus', 'nimbus', 1.5), null);
  const href = agentPullHref('nimbus', 'nimbus', 1);
  assert.ok(href?.startsWith('/repos/'));
  assert.equal(href?.startsWith('//'), false);
  assert.equal(href?.includes('javascript:'), false);
});

test('repo, id and URL helpers reject malformed values', () => {
  assert.equal(normalizeAgentRepo('nimbus-labs/nimbus'), 'nimbus-labs/nimbus');
  assert.equal(normalizeAgentRepo('  nimbus-labs/nimbus  '), 'nimbus-labs/nimbus');
  for (const repo of ['nimbus', 'nimbus/', '/nimbus', 'a/b/c', '../x', 'a/..', 'a/b c', 'a//b', '']) {
    assert.equal(normalizeAgentRepo(repo), null, repo);
  }

  assert.equal(isAgentTaskId(ID_A), true);
  assert.equal(isAgentTaskId(ID_B), true);
  assert.equal(isAgentTaskId('agt_0123456789abcdef0123456'), false);
  assert.equal(isAgentTaskId('agt_0123456789ABCDEF01234567'), false);
  assert.equal(isAgentTaskId(42), false);
});
