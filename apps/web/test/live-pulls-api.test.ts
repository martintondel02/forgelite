import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setCsrfToken } from '../src/live/api.ts';
import {
  createPullComment,
  createPullThreadReply,
  deletePullThreadComment,
  editPullThreadComment,
  fetchPullDetail,
  fetchPullList,
  fetchRepos,
  mergePullRequest,
  resolvePullThread,
  submitPullReview,
  updatePullState,
} from '../src/live/pulls-api.ts';

/**
 * Node 24 native tests for the live pull-request action client. They assert
 * the BFF contract details the prototype views rely on: URLs, method/body
 * shapes and CSRF handling through the shared API client.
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

test('fetchRepos unwraps the RepoListResponse envelope', async () => {
  const repo = { id: 7, name: 'nimbus', owner: { login: 'nimbus-labs' } };
  queued.push(
    jsonResponse(200, { items: [repo], generatedAt: '2026-12-15T00:00:00.000Z' }),
  );
  const repos = await fetchRepos();
  assert.deepEqual(repos, [repo]);
  assert.deepEqual(calls[0], {
    url: '/api/repos',
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
});

test('fetchRepos tolerates a missing items array', async () => {
  queued.push(jsonResponse(200, { generatedAt: '2026-12-15T00:00:00.000Z' }));
  assert.deepEqual(await fetchRepos(), []);
});

test('fetchPullList encodes owner/repo and passes the state filter', async () => {
  const payload = { items: [], counts: { open: 0, closed: 0, merged: 0 }, generatedAt: 'now' };
  queued.push(jsonResponse(200, payload));
  const list = await fetchPullList('nimbus labs', 'nimbus/ui', 'open');
  assert.deepEqual(list, payload);
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus%20labs/nimbus%2Fui/pulls?state=open',
  );
  assert.equal(calls[0]?.method, 'GET');
});

test('fetchPullDetail builds the repo-scoped detail URL', async () => {
  queued.push(jsonResponse(200, { number: 142 }));
  await fetchPullDetail('nimbus-labs', 'nimbus', 142);
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142');
});

test('submitPullReview posts the shared request with the CSRF header', async () => {
  setCsrfToken('csrf-abc');
  queued.push(new Response(null, { status: 204 }));
  await submitPullReview('nimbus-labs', 'nimbus', 142, {
    event: 'REQUEST_CHANGES',
    body: 'Please add a fallback path.',
  });
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142/reviews');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
  assert.deepEqual(calls[0]?.body, {
    event: 'REQUEST_CHANGES',
    body: 'Please add a fallback path.',
  });
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

test('submitPullReview forwards draft inline comments with the review', async () => {
  setCsrfToken('csrf-abc');
  queued.push(new Response(null, { status: 204 }));
  await submitPullReview('nimbus-labs', 'nimbus', 142, {
    event: 'COMMENT',
    body: 'One naming nit.',
    comments: [
      {
        path: 'src/transport/quic.rs',
        body: 'Please name this constant.',
        side: 'new',
        line: 42,
        startLine: 40,
      },
    ],
  });
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142/reviews');
  assert.deepEqual(calls[0]?.body, {
    event: 'COMMENT',
    body: 'One naming nit.',
    comments: [
      {
        path: 'src/transport/quic.rs',
        body: 'Please name this constant.',
        side: 'new',
        line: 42,
        startLine: 40,
      },
    ],
  });
});

test('createPullThreadReply posts the reply anchor and body', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { number: 142 }));
  await createPullThreadReply('nimbus-labs', 'nimbus', 142, 'thread-17', {
    body: 'Good catch, fixed.',
    path: 'src/transport/quic.rs',
    side: 'old',
    line: 40,
    startLine: 38,
  });
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/pulls/142/threads/thread-17/replies',
  );
  assert.deepEqual(calls[0]?.body, {
    body: 'Good catch, fixed.',
    path: 'src/transport/quic.rs',
    side: 'old',
    line: 40,
    startLine: 38,
  });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('editPullThreadComment PATCHes the encoded thread/comment path', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { number: 142 }));
  await editPullThreadComment(
    'nimbus-labs',
    'nimbus',
    142,
    'thread/17',
    'comment 9',
    'Updated wording.',
  );
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/pulls/142/threads/thread%2F17/comments/comment%209',
  );
  assert.deepEqual(calls[0]?.body, { body: 'Updated wording.' });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('deletePullThreadComment DELETEs the encoded comment path without a body', async () => {
  setCsrfToken('csrf-abc');
  queued.push(new Response(null, { status: 204 }));
  await deletePullThreadComment('nimbus-labs', 'nimbus', 142, 'thread-17', '101');
  assert.equal(calls[0]?.method, 'DELETE');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/pulls/142/threads/thread-17/comments/101',
  );
  assert.equal(calls[0]?.body, undefined);
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('resolvePullThread posts the resolved flag and encodes the thread id', async () => {
  setCsrfToken('csrf-abc');
  queued.push(
    jsonResponse(200, {
      threadId: 'thread/17',
      resolved: true,
      resolvedBy: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
      resolvedAt: '2026-12-14T11:00:00.000Z',
    }),
  );
  const result = await resolvePullThread('nimbus-labs', 'nimbus', 142, 'thread/17', true);
  assert.equal(result.resolved, true);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/pulls/142/threads/thread%2F17/resolve',
  );
  assert.deepEqual(calls[0]?.body, { resolved: true });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('mergePullRequest posts the merge strategy and branch preference', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { merged: true, message: 'Merged', sha: 'c'.repeat(40) }));
  const result = await mergePullRequest('nimbus-labs', 'nimbus', 142, {
    strategy: 'squash',
    deleteBranch: false,
  });
  assert.equal(result.merged, true);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142/merge');
  assert.deepEqual(calls[0]?.body, { strategy: 'squash', deleteBranch: false });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});

test('createPullComment posts a conversation comment', async () => {
  setCsrfToken('csrf-abc');
  queued.push(
    jsonResponse(200, {
      id: 7,
      author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
      body: 'Thanks!',
      createdAt: '2026-12-14T10:00:00.000Z',
    }),
  );
  const comment = await createPullComment('nimbus-labs', 'nimbus', 142, 'Thanks!');
  assert.equal(comment.id, 7);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142/comments');
  assert.deepEqual(calls[0]?.body, { body: 'Thanks!' });
});

test('updatePullState patches close/reopen state', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(200, { number: 142, state: 'closed' }));
  await updatePullState('nimbus-labs', 'nimbus', 142, 'closed');
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/pulls/142');
  assert.deepEqual(calls[0]?.body, { state: 'closed' });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
});
