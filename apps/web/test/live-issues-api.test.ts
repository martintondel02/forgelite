import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueListResponse } from '@forgelite/shared';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  buildIssueListQuery,
  buildIssueListUrl,
  createIssue,
  createIssueComment,
  fetchIssueDetail,
  fetchIssueList,
  issuePath,
  repoIssuesPath,
  updateIssueState,
} from '../src/live/issues/issues-api.ts';

/**
 * Node 24 native tests for the live issue client. They pin the BFF contract the
 * live views rely on: URL/query encoding, HTTP methods, request bodies and CSRF
 * handling through the shared API client.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

const calls: FetchCall[] = [];
let queued: Response[] = [];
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

const emptyList: IssueListResponse = {
  items: [],
  counts: { open: 0, closed: 0 },
  generatedAt: '2026-12-15T00:00:00.000Z',
};

/* ------------------------------------------------------------------ */
/* URL building                                                        */
/* ------------------------------------------------------------------ */

test('repoIssuesPath and issuePath encode untrusted segments', () => {
  assert.equal(
    repoIssuesPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/issues',
  );
  assert.equal(
    issuePath('nimbus labs', 'nimbus/ui', 142),
    '/api/repos/nimbus%20labs/nimbus%2Fui/issues/142',
  );
});

test('buildIssueListQuery defaults to the open tab', () => {
  assert.equal(buildIssueListQuery(), '?state=open');
  assert.equal(buildIssueListUrl('nimbus-labs', 'nimbus'), '/api/repos/nimbus-labs/nimbus/issues?state=open');
});

test('buildIssueListQuery serialises every filter in a stable order', () => {
  const query = buildIssueListQuery({
    state: 'all',
    page: 2,
    limit: 25,
    q: '  crash on boot  ',
    labels: 'bug',
  });
  assert.equal(query, '?state=all&page=2&limit=25&q=crash+on+boot&labels=bug');
});

test('buildIssueListQuery omits empty q/labels and undefined paging', () => {
  assert.equal(
    buildIssueListQuery({ state: 'closed', q: '   ', labels: '' }),
    '?state=closed',
  );
});

test('fetchIssueList passes the query and returns the contract payload unchanged', async () => {
  queued.push(jsonResponse(200, emptyList));
  const result = await fetchIssueList('nimbus-labs', 'nimbus', {
    state: 'closed',
    page: 3,
    limit: 30,
    q: 'flaky test',
    labels: 'bug,transport',
  });
  assert.deepEqual(result, emptyList);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/issues?state=closed&page=3&limit=30&q=flaky+test&labels=bug%2Ctransport',
  );
});

test('GET issue detail does not send a CSRF header even when a token exists', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { number: 7 }));
  await fetchIssueDetail('nimbus-labs', 'nimbus', 7);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/issues/7');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

/* ------------------------------------------------------------------ */
/* Mutations                                                           */
/* ------------------------------------------------------------------ */

test('createIssue posts the shared request with the CSRF header', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(201, { number: 9, title: 'Flaky test' }));
  const detail = await createIssue('nimbus-labs', 'nimbus', {
    title: 'Flaky test',
    body: 'It fails one run in five.',
  });
  assert.equal(detail.number, 9);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/issues');
  assert.deepEqual(calls[0]?.body, {
    title: 'Flaky test',
    body: 'It fails one run in five.',
  });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

test('createIssue encodes repo coordinates and returns the created detail unchanged', async () => {
  const created = {
    id: 77,
    number: 9,
    title: 'Flaky transport test',
    body: 'Steps:\n\n1. run the suite',
    state: 'open',
    stateReason: null,
    author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
    assignees: [],
    labels: [],
    commentsCount: 0,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    milestone: null,
    comments: [],
  };
  queued.push(jsonResponse(201, created));
  const detail = await createIssue('nimbus labs', 'nimbus/ui', {
    title: 'Flaky transport test',
    body: 'Steps:\n\n1. run the suite',
  });
  assert.deepEqual(detail, created);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus%20labs/nimbus%2Fui/issues');
  assert.deepEqual(calls[0]?.body, {
    title: 'Flaky transport test',
    body: 'Steps:\n\n1. run the suite',
  });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

test('createIssueComment posts the comment body', async () => {
  setCsrfToken('csrf-abc');
  queued.push(
    jsonResponse(201, {
      id: 12,
      author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
      body: 'Reproduced locally.',
      createdAt: '2026-12-15T09:00:00.000Z',
    }),
  );
  const comment = await createIssueComment('nimbus-labs', 'nimbus', 7, {
    body: 'Reproduced locally.',
  });
  assert.equal(comment.id, 12);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/issues/7/comments');
  assert.deepEqual(calls[0]?.body, { body: 'Reproduced locally.' });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('updateIssueState patches { state }', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { number: 7, state: 'closed' }));
  await updateIssueState('nimbus-labs', 'nimbus', 7, 'closed');
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/issues/7');
  assert.deepEqual(calls[0]?.body, { state: 'closed' });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('mutations omit the CSRF header before a session token is bootstrapped', async () => {
  queued.push(jsonResponse(200, { number: 7 }));
  await updateIssueState('nimbus-labs', 'nimbus', 7, 'open');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

test('a 404 detail response rejects with a normalised ApiError', async () => {
  queued.push(
    jsonResponse(404, {
      error: { code: 'issue_not_found', message: 'No issue #404 in this repository.' },
    }),
  );
  await assert.rejects(
    () => fetchIssueDetail('nimbus-labs', 'nimbus', 404),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'issue_not_found');
      assert.equal(error.url, '/api/repos/nimbus-labs/nimbus/issues/404');
      return true;
    },
  );
});

test('field errors from a rejected create request are preserved', async () => {
  queued.push(
    jsonResponse(400, {
      error: {
        code: 'validation_error',
        message: 'The issue could not be created.',
        fieldErrors: { title: 'Title is required' },
      },
    }),
  );
  await assert.rejects(
    () => createIssue('nimbus-labs', 'nimbus', { title: '', body: '' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.deepEqual(error.fieldErrors, { title: 'Title is required' });
      return true;
    },
  );
});
