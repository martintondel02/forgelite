import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { RepoCompareResponse } from '@opengit/shared';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  buildCompareUrl,
  compareApiPath,
  createPullApiPath,
  createPullRequest,
  fetchCompare,
} from '../src/live/compare/compare-api.ts';

/**
 * Node tests for the compare / open-pull-request client. They pin URL/query
 * encoding, GET reads, the POST body + CSRF header, and the normalised errors
 * the form relies on (409 pull_request_exists, 422 validation_failed).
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

/* ------------------------------------------------------------------ */
/* URL building                                                        */
/* ------------------------------------------------------------------ */

test('endpoint paths encode untrusted owner/repo segments', () => {
  assert.equal(
    compareApiPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/compare',
  );
  assert.equal(
    createPullApiPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/pulls',
  );
});

test('buildCompareUrl omits missing/blank refs and encodes present ones', () => {
  assert.equal(
    buildCompareUrl('nimbus-labs', 'nimbus'),
    '/api/repos/nimbus-labs/nimbus/compare',
  );
  assert.equal(
    buildCompareUrl('nimbus-labs', 'nimbus', { base: '  ', head: '' }),
    '/api/repos/nimbus-labs/nimbus/compare',
  );
  assert.equal(
    buildCompareUrl('nimbus-labs', 'nimbus', {
      base: 'release/1.0',
      head: 'feature/quic',
    }),
    '/api/repos/nimbus-labs/nimbus/compare?base=release%2F1.0&head=feature%2Fquic',
  );
  assert.equal(
    buildCompareUrl('nimbus-labs', 'nimbus', { base: 'my branch' }),
    '/api/repos/nimbus-labs/nimbus/compare?base=my+branch',
  );
});

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

const comparePayload: RepoCompareResponse = {
  base: 'main',
  head: 'feature/quic',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  totalCommits: 0,
  commits: [],
  files: [],
  filesTruncated: false,
  existingPull: null,
  canOpenPullRequest: false,
  blockedReason: 'No commits between these branches.',
  generatedAt: '2026-12-15T00:00:00.000Z',
};

const detailPayload = {
  id: 1,
  number: 143,
  title: 'Fix the handshake',
  state: 'open',
  draft: false,
  author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
  createdAt: '2026-12-15T09:00:00.000Z',
  updatedAt: '2026-12-15T09:00:00.000Z',
  baseRef: 'main',
  headRef: 'feature/quic',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  labels: [],
  reviewers: [],
  assignees: [],
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  commentsCount: 0,
  mergeable: true,
  mergeableState: null,
  reviewDecision: null,
};

test('fetchCompare sends a GET with the compare query and no CSRF header', async () => {
  queued.push(jsonResponse(200, comparePayload));
  const result = await fetchCompare('nimbus-labs', 'nimbus', {
    base: 'main',
    head: 'feature/quic',
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, comparePayload);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/compare?base=main&head=feature%2Fquic',
  );
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

test('createPullRequest POSTs the shared request with the CSRF header', async () => {
  setCsrfToken('csrf-abc');
  queued.push(jsonResponse(201, detailPayload));
  const result = await createPullRequest('nimbus labs', 'nimbus/ui', {
    title: 'Fix the handshake',
    body: 'Adds a fallback path.',
    base: 'main',
    head: 'feature/quic',
  });
  assert.deepEqual(result, detailPayload);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, '/api/repos/nimbus%20labs/nimbus%2Fui/pulls');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-abc');
  assert.equal(calls[0]?.headers['Content-Type'], 'application/json');
  assert.deepEqual(calls[0]?.body, {
    title: 'Fix the handshake',
    body: 'Adds a fallback path.',
    base: 'main',
    head: 'feature/quic',
  });
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

test('a duplicate pull request normalises to a 409 pull_request_exists ApiError', async () => {
  queued.push(
    jsonResponse(409, {
      error: {
        code: 'pull_request_exists',
        message: 'A pull request already exists for these branches.',
      },
    }),
  );
  await assert.rejects(
    createPullRequest('nimbus-labs', 'nimbus', {
      title: 'Fix the handshake',
      base: 'main',
      head: 'feature/quic',
    }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'pull_request_exists');
      return true;
    },
  );
});

test('a validation failure keeps fieldErrors for the form', async () => {
  queued.push(
    jsonResponse(422, {
      error: {
        code: 'validation_failed',
        message: 'Check the highlighted fields.',
        fieldErrors: { title: 'Title is required.', body: 'Description is too long.' },
      },
    }),
  );
  await assert.rejects(
    createPullRequest('nimbus-labs', 'nimbus', {
      title: '   ',
      base: 'main',
      head: 'feature/quic',
    }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'validation_failed');
      assert.deepEqual(error.fieldErrors, {
        title: 'Title is required.',
        body: 'Description is too long.',
      });
      return true;
    },
  );
});

test('an aborted compare request rejects with the abort error, not a network ApiError', async () => {
  (globalThis as Record<string, unknown>).fetch = (
    _input: string | URL | Request,
    init: RequestInit = {},
  ) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    });

  const controller = new AbortController();
  const promise = fetchCompare('nimbus-labs', 'nimbus', {
    base: 'main',
    head: 'feature/quic',
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.notEqual(error.constructor, ApiError);
    assert.equal(error.name, 'AbortError');
    return true;
  });
});
