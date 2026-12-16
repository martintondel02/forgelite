import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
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
} from '../src/live/agents/agents-api.ts';

/**
 * Agents action client tests: URLs, methods, CSRF headers, response
 * normalisation and error paths. Node 24 native runner; no DOM or server.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

const calls: FetchCall[] = [];
let queued: Array<Response | Error> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: () => true,
};

beforeEach(() => {
  calls.length = 0;
  queued = [];
  setCsrfToken(null);
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({
      url: String(input),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const response = queued.shift();
    if (!response) throw new Error(`No mocked response queued for ${String(input)}`);
    if (response instanceof Error) throw response;
    return response;
  };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = originalFetch;
  delete (globalThis as Record<string, unknown>).window;
  setCsrfToken(null);
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ID_A = 'agt_0123456789abcdef01234567';
const ID_B = 'agt_fedcba9876543210fedcba98';
const CMD_A = 'cmd_0123456789abcdef01234567';
const CMD_B = 'cmd_fedcba9876543210fedcba98';

function command(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    login: 'elena-k',
    actor: 'agent',
    agent: 'DeepSeek Harness',
    command: 'task start',
    args: ['--title=…'],
    repo: 'nimbus-labs/nimbus',
    branch: 'fix/parser',
    taskId: ID_A,
    exitCode: 0,
    durationMs: 1200,
    createdAt: '2026-12-15T12:00:00.000Z',
    ...overrides,
  };
}

function task(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    login: 'elena-k',
    agent: 'DeepSeek Harness',
    repo: 'nimbus-labs/nimbus',
    title: 'Fix parser',
    branch: 'fix/parser',
    status: 'running',
    prNumber: null,
    summary: null,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T11:00:00.000Z',
    events: [],
    ...overrides,
  };
}

test('agentTasksPath and agentTaskPath build and encode the documented routes', () => {
  assert.equal(AGENT_TASKS_PATH, '/api/agents/tasks');
  assert.equal(AGENT_TASKS_LIMIT, 50);
  assert.equal(agentTasksPath(), '/api/agents/tasks?limit=50');
  assert.equal(agentTasksPath(25), '/api/agents/tasks?limit=25');
  assert.equal(agentTasksPath(0), '/api/agents/tasks?limit=1');
  assert.equal(agentTasksPath(999), '/api/agents/tasks?limit=100');
  assert.equal(agentTasksPath(Number.NaN), '/api/agents/tasks?limit=50');

  assert.equal(agentTaskPath(ID_A), `/api/agents/tasks/${ID_A}`);
  assert.equal(agentTaskPath('id/with space'), '/api/agents/tasks/id%2Fwith%20space');
});

test('fetchAgentTasks GETs the list with the limit and normalises/sorts valid tasks', async () => {
  queued.push(
    jsonResponse(200, {
      items: [
        task(ID_A, { title: 'older', updatedAt: '2026-12-15T10:00:00.000Z' }),
        task(ID_B, { title: 'newer', updatedAt: '2026-12-15T12:00:00.000Z' }),
        { id: 'not-a-task', repo: 'bad', status: 'running' },
        task(ID_A, { title: 'duplicate', updatedAt: '2026-12-15T09:00:00.000Z' }),
      ],
      generatedAt: '2026-12-15T12:00:00.000Z',
    }),
  );

  const tasks = await fetchAgentTasks();

  assert.equal(tasks.length, 2);
  assert.deepEqual(
    tasks.map((entry) => [entry.id, entry.title]),
    [
      [ID_B, 'newer'],
      [ID_A, 'older'],
    ],
  );
  assert.deepEqual(calls[0], {
    url: '/api/agents/tasks?limit=50',
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
  assert.equal('X-CSRF-Token' in (calls[0]?.headers ?? {}), false);
});

test('fetchAgentTasks accepts a bare array envelope', async () => {
  queued.push(jsonResponse(200, [task(ID_A)]));
  const tasks = await fetchAgentTasks();
  assert.deepEqual(tasks.map((entry) => entry.id), [ID_A]);
  assert.equal(calls[0]?.url, agentTasksPath());
});

test('fetchAgentTasks rejects unreadable payloads with invalid_response', async () => {
  for (const payload of [{ tokens: [] }, { items: 'nope' }, 'nope', null, 42]) {
    queued.push(jsonResponse(200, payload));
    await assert.rejects(fetchAgentTasks(), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 502);
      assert.equal(error.code, 'invalid_response');
      assert.equal(error.url, '/api/agents/tasks?limit=50');
      return true;
    });
  }
});

test('fetchAgentTasks surfaces a normalised API error', async () => {
  queued.push(
    jsonResponse(500, {
      error: { code: 'upstream_unavailable', message: 'The task store is unavailable.' },
    }),
  );

  await assert.rejects(fetchAgentTasks(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 500);
    assert.equal(error.code, 'upstream_unavailable');
    assert.equal(error.message, 'The task store is unavailable.');
    return true;
  });
});

test('fetchAgentTasks reports a network failure as ApiError status 0', async () => {
  queued.push(new TypeError('connection refused'));
  await assert.rejects(fetchAgentTasks(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    assert.equal(error.code, 'network_error');
    return true;
  });
});

test('deleteAgentTask DELETEs the encoded id with the CSRF header', async () => {
  setCsrfToken('csrf-agents');
  queued.push(new Response(null, { status: 204 }));

  await deleteAgentTask(ID_A);

  assert.deepEqual(calls[0], {
    url: `/api/agents/tasks/${ID_A}`,
    method: 'DELETE',
    headers: { Accept: 'application/json', 'X-CSRF-Token': 'csrf-agents' },
    body: undefined,
  });

  queued.push(new Response(null, { status: 204 }));
  await deleteAgentTask('id/with space');
  assert.equal(calls[1]?.url, '/api/agents/tasks/id%2Fwith%20space');
  assert.equal(calls[1]?.method, 'DELETE');
  assert.equal(calls[1]?.headers['X-CSRF-Token'], 'csrf-agents');
});

test('deleteAgentTask leaves the CSRF header off when no token is cached', async () => {
  setCsrfToken(null);
  queued.push(new Response(null, { status: 204 }));
  await deleteAgentTask(ID_B);
  assert.equal(calls[0]?.url, `/api/agents/tasks/${ID_B}`);
  assert.equal('X-CSRF-Token' in (calls[0]?.headers ?? {}), false);
});

test('deleteAgentTask surfaces a normalised API error', async () => {
  setCsrfToken('csrf-agents');
  queued.push(
    jsonResponse(404, { error: { code: 'not_found', message: 'That task no longer exists.' } }),
  );

  await assert.rejects(deleteAgentTask(ID_A), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'not_found');
    assert.equal(error.message, 'That task no longer exists.');
    return true;
  });
});

test('agentCommandsPath builds and clamps the documented commands route', () => {
  assert.equal(AGENT_COMMANDS_PATH, '/api/agents/commands');
  assert.equal(AGENT_COMMANDS_LIMIT, 200);
  assert.equal(agentCommandsPath(), '/api/agents/commands?limit=200');
  assert.equal(agentCommandsPath({ limit: 25 }), '/api/agents/commands?limit=25');
  assert.equal(agentCommandsPath({ limit: 0 }), '/api/agents/commands?limit=1');
  assert.equal(agentCommandsPath({ limit: 999 }), '/api/agents/commands?limit=200');
  assert.equal(agentCommandsPath({ limit: Number.NaN }), '/api/agents/commands?limit=200');
  assert.equal(
    agentCommandsPath({ taskId: ID_A, actor: 'agent' }),
    `/api/agents/commands?limit=200&taskId=${ID_A}&actor=agent`,
  );
  assert.equal(
    agentCommandsPath({ taskId: 'id/with space' }),
    '/api/agents/commands?limit=200&taskId=id%2Fwith%20space',
  );
  assert.equal(
    agentCommandsPath({ taskId: '  ', actor: 'human' }),
    '/api/agents/commands?limit=200&actor=human',
  );
  assert.equal(
    agentCommandsPath({ actor: 'root' as never }),
    '/api/agents/commands?limit=200',
  );
});

test('fetchCliCommands GETs the commands list with the default limit and normalises/sorts', async () => {
  queued.push(
    jsonResponse(200, {
      items: [
        command(CMD_A, { command: 'clone', createdAt: '2026-12-15T10:00:00.000Z' }),
        command(CMD_B, { command: 'pr create', createdAt: '2026-12-15T12:00:00.000Z' }),
        {
          id: 'not-a-command',
          actor: 'agent',
          command: 'status',
          createdAt: '2026-12-15T12:00:00.000Z',
        },
        command(CMD_A, {
          command: 'duplicate older',
          createdAt: '2026-12-15T09:00:00.000Z',
        }),
      ],
      generatedAt: '2026-12-15T12:00:00.000Z',
    }),
  );

  const commands = await fetchCliCommands();

  assert.deepEqual(
    commands.map((entry) => [entry.id, entry.command]),
    [
      [CMD_B, 'pr create'],
      [CMD_A, 'clone'],
    ],
  );
  assert.deepEqual(calls[0], {
    url: '/api/agents/commands?limit=200',
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
  assert.equal('X-CSRF-Token' in (calls[0]?.headers ?? {}), false);
});

test('fetchCliCommands forwards limit, taskId and actor query parameters', async () => {
  queued.push(
    jsonResponse(200, { items: [], generatedAt: '2026-12-15T12:00:00.000Z' }),
  );
  const commands = await fetchCliCommands({ limit: 25, taskId: ID_A, actor: 'human' });
  assert.deepEqual(commands, []);
  assert.equal(calls[0]?.url, `/api/agents/commands?limit=25&taskId=${ID_A}&actor=human`);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal('X-CSRF-Token' in (calls[0]?.headers ?? {}), false);
});

test('fetchCliCommands accepts a bare array envelope', async () => {
  queued.push(jsonResponse(200, [command(CMD_A)]));
  const commands = await fetchCliCommands();
  assert.deepEqual(commands.map((entry) => entry.id), [CMD_A]);
  assert.equal(calls[0]?.url, agentCommandsPath());
});

test('fetchCliCommands rejects unreadable payloads with invalid_response', async () => {
  for (const payload of [{ tokens: [] }, { items: 'nope' }, 'nope', null, 42]) {
    queued.push(jsonResponse(200, payload));
    await assert.rejects(fetchCliCommands(), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 502);
      assert.equal(error.code, 'invalid_response');
      assert.equal(error.url, '/api/agents/commands?limit=200');
      return true;
    });
  }
});

test('fetchCliCommands surfaces a normalised API error', async () => {
  queued.push(
    jsonResponse(503, {
      error: { code: 'upstream_unavailable', message: 'The usage store is unavailable.' },
    }),
  );

  await assert.rejects(fetchCliCommands(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 503);
    assert.equal(error.code, 'upstream_unavailable');
    assert.equal(error.message, 'The usage store is unavailable.');
    return true;
  });
});

test('fetchCliCommands reports a network failure as ApiError status 0', async () => {
  queued.push(new TypeError('connection refused'));
  await assert.rejects(fetchCliCommands(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    assert.equal(error.code, 'network_error');
    return true;
  });
});
