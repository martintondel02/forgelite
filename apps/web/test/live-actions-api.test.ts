import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  RUN_LIST_STATUS_FILTERS,
  buildJobLogUrl,
  buildQueryString,
  buildRunListUrl,
  encodePathSegment,
  fetchJobLog,
  fetchRunDetail,
  fetchRunList,
  jobLogPath,
  runDetailPath,
  runListPath,
} from '../src/live/actions/api.ts';
import { ApiError } from '../src/live/api.ts';

/**
 * Actions URL/contract tests. Node 24 runs the TypeScript directly; the
 * global fetch/window doubles mirror the existing live-api tests so the real
 * `apiRequest` client is exercised end to end (URL, credentials, JSON parse,
 * ApiError normalisation).
 */

interface FetchCall {
  url: string;
  init: RequestInit;
}

const calls: FetchCall[] = [];
let queuedResponses: Array<Response | Error> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: () => true,
};

beforeEach(() => {
  calls.length = 0;
  queuedResponses = [];
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({ url: String(input), init });
    const response = queuedResponses.shift();
    if (!response) throw new Error(`No mocked response queued for ${String(input)}`);
    if (response instanceof Error) throw response;
    return response;
  };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = originalFetch;
  delete (globalThis as Record<string, unknown>).window;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const RUN_LIST_BODY = {
  items: [
    {
      id: 1849,
      number: 1849,
      workflow: 'ci.yml',
      title: 'fix(raft): avoid stepping down during partition heal',
      branch: 'fix/raft-partition-heal',
      sha: '0123456789abcdef0123456789abcdef01234567',
      shortSha: '0123456',
      event: 'push',
      actor: { login: 'bob', name: 'Bob Example', avatarUrl: '' },
      status: 'completed',
      conclusion: 'success',
      createdAt: '2026-01-02T03:04:05.000Z',
      durationMs: 134_000,
      attempt: 1,
      htmlUrl: 'https://git.example.test/acme/proj/actions/runs/1849',
    },
  ],
  total: 1,
  generatedAt: '2026-01-02T03:10:00.000Z',
};

/* ----------------------------- URL encoding ---------------------------- */

test('encodePathSegment escapes path separators, queries, hashes and spaces', () => {
  assert.equal(encodePathSegment('acme/proj#1?x=y z'), 'acme%2Fproj%231%3Fx%3Dy%20z');
  assert.equal(encodePathSegment(42), '42');
});

test('path builders encode every untrusted segment', () => {
  assert.equal(runListPath('acme corp', 'proj#1'), '/api/repos/acme%20corp/proj%231/actions/runs');
  assert.equal(
    runDetailPath('acme', 'proj', 'run/2'),
    '/api/repos/acme/proj/actions/runs/run%2F2',
  );
  assert.equal(
    jobLogPath('acme', 'proj', 7, 9),
    '/api/repos/acme/proj/actions/runs/7/jobs/9/logs',
  );
});

test('buildQueryString keeps order, numbers stay unquoted and empty values are omitted', () => {
  assert.equal(buildQueryString({}), '');
  assert.equal(buildQueryString({ limit: undefined, page: 2, status: '' }), '?page=2');
  assert.equal(
    buildQueryString({ limit: 25, page: 2, status: 'failure' }),
    '?limit=25&page=2&status=failure',
  );
});

test('buildRunListUrl composes the encoded list path with the optional filters', () => {
  assert.equal(
    buildRunListUrl('a b', 'r#1', { limit: 25, page: 2, status: 'failure' }),
    '/api/repos/a%20b/r%231/actions/runs?limit=25&page=2&status=failure',
  );
  assert.equal(buildRunListUrl('acme', 'proj'), '/api/repos/acme/proj/actions/runs');
});

test('buildJobLogUrl encodes ids and forwards attempt/step selectors', () => {
  assert.equal(
    buildJobLogUrl('a b', 'r#1', 'run/2', 9, { attempt: 2, step: 3 }),
    '/api/repos/a%20b/r%231/actions/runs/run%2F2/jobs/9/logs?attempt=2&step=3',
  );
  assert.equal(
    buildJobLogUrl('acme', 'proj', 7, 9),
    '/api/repos/acme/proj/actions/runs/7/jobs/9/logs',
  );
});

test('the status filter list matches the upstream enum the BFF accepts', () => {
  assert.deepEqual([...RUN_LIST_STATUS_FILTERS], [
    'unknown',
    'waiting',
    'running',
    'success',
    'failure',
    'cancelled',
    'skipped',
    'blocked',
  ]);
});

/* ------------------------------ Run list ------------------------------ */

test('fetchRunList hits the encoded BFF route and returns the shared contract', async () => {
  queuedResponses.push(jsonResponse(200, RUN_LIST_BODY));

  const result = await fetchRunList('acme corp', 'proj#1', {
    limit: 25,
    page: 2,
    status: 'failure',
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]!.url,
    '/api/repos/acme%20corp/proj%231/actions/runs?limit=25&page=2&status=failure',
  );
  assert.equal(calls[0]!.init.credentials, 'include');
  assert.equal(calls[0]!.init.method, 'GET');
  assert.deepEqual(result, RUN_LIST_BODY);
});

test('fetchRunList omits the query string when no filters are supplied', async () => {
  queuedResponses.push(jsonResponse(200, { items: [], total: 0, generatedAt: '2026-01-01T00:00:00.000Z' }));
  await fetchRunList('acme', 'proj');
  assert.equal(calls[0]!.url, '/api/repos/acme/proj/actions/runs');
});

/* ----------------------------- Run detail ----------------------------- */

test('fetchRunDetail targets the run id and parses the JSON response', async () => {
  const detail = {
    id: 7,
    number: 7,
    workflow: 'ci.yml',
    title: 'Run',
    branch: 'main',
    sha: 'abcdef',
    shortSha: 'abcdef',
    event: 'push',
    actor: null,
    status: 'in_progress',
    conclusion: null,
    createdAt: '2026-01-02T03:04:05.000Z',
    durationMs: null,
    attempt: 1,
    htmlUrl: 'https://git.example.test/acme/proj/actions/runs/7',
    jobs: [],
  };
  queuedResponses.push(jsonResponse(200, detail));

  const result = await fetchRunDetail('acme', 'proj', 'run/7');

  assert.equal(calls[0]!.url, '/api/repos/acme/proj/actions/runs/run%2F7');
  assert.deepEqual(result, detail);
});

/* ------------------------------- Job log ------------------------------ */

test('fetchJobLog forwards attempt/step and parses the ANSI-preserved payload', async () => {
  const log = {
    runId: 7,
    jobId: 9,
    step: 3,
    text: '\u001b[32mPASS\u001b[0m build',
    truncated: true,
    fetchedAt: '2026-01-02T03:10:00.000Z',
  };
  queuedResponses.push(jsonResponse(200, log));

  const result = await fetchJobLog('acme', 'proj', 7, 9, { attempt: 2, step: 3 });

  assert.equal(
    calls[0]!.url,
    '/api/repos/acme/proj/actions/runs/7/jobs/9/logs?attempt=2&step=3',
  );
  assert.deepEqual(result, log);
});

test('fetchJobLog surfaces the BFF 404 as a normalised ApiError', async () => {
  queuedResponses.push(
    jsonResponse(404, {
      error: {
        code: 'logs_not_found',
        message: 'No logs are available for this job yet.',
      },
    }),
  );

  await assert.rejects(fetchJobLog('acme', 'proj', 7, 9), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'logs_not_found');
    assert.match(error.message, /No logs are available/);
    return true;
  });
});

test('an external AbortSignal cancels the in-flight request', async () => {
  (globalThis as Record<string, unknown>).fetch = (
    _input: string | URL | Request,
    init: RequestInit = {},
  ) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    });

  const controller = new AbortController();
  const pending = fetchRunDetail('acme', 'proj', 7, controller.signal);
  controller.abort();

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof DOMException);
    assert.equal(error.name, 'AbortError');
    return true;
  });
});
