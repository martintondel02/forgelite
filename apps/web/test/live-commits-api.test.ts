import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type {
  RepoCommitDetailResponse,
  RepoCommitListResponse,
} from '@opengit/shared';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  buildCommitListUrl,
  commitDetailApiPath,
  commitsApiPath,
  fetchCommitDetail,
  fetchCommitList,
} from '../src/live/commits/commits-api.ts';

/**
 * Node tests for the live commit-history client. They pin the BFF contract:
 * owner/repo/sha path encoding, optional query fields, GET-only reads, no
 * CSRF header on reads, and normalised errors/aborts.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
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

test('endpoint paths encode untrusted owner/repo/sha segments', () => {
  assert.equal(
    commitsApiPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/commits',
  );
  assert.equal(
    commitDetailApiPath('nimbus labs', 'nimbus/ui', 'a b/c'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/commits/a%20b%2Fc',
  );
});

test('buildCommitListUrl omits blank ref and invalid page/limit values', () => {
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus'),
    '/api/repos/nimbus-labs/nimbus/commits',
  );
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus', { ref: '   ', page: 0, limit: 0 }),
    '/api/repos/nimbus-labs/nimbus/commits',
  );
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus', {
      page: Number.NaN,
      limit: -3,
    }),
    '/api/repos/nimbus-labs/nimbus/commits',
  );
});

test('buildCommitListUrl encodes ref and clamps the page size', () => {
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus', {
      ref: 'feature/quic',
      page: 2,
      limit: 30,
    }),
    '/api/repos/nimbus-labs/nimbus/commits?ref=feature%2Fquic&page=2&limit=30',
  );
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus', { page: 2.9, limit: 100 }),
    '/api/repos/nimbus-labs/nimbus/commits?page=2&limit=50',
  );
  assert.equal(
    buildCommitListUrl('nimbus-labs', 'nimbus', { ref: 'release 1.0' }),
    '/api/repos/nimbus-labs/nimbus/commits?ref=release+1.0',
  );
});

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

const listResponse: RepoCommitListResponse = {
  ref: 'main',
  items: [],
  page: 1,
  perPage: 30,
  hasMore: false,
  total: 0,
  generatedAt: '2026-12-15T00:00:00.000Z',
};

const detailResponse: RepoCommitDetailResponse = {
  commit: {
    sha: 'a'.repeat(40),
    shortSha: 'aaaaaaa',
    message: 'Fix the handshake',
    body: '',
    authorName: 'Kenji Sato',
    authorEmail: 'kenji@example.com',
    authorLogin: 'kenji-s',
    avatarUrl: null,
    committedAt: '2026-12-15T09:00:00.000Z',
    verified: true,
    parents: [],
    stats: { additions: 3, deletions: 1, total: 4 },
    href: '/repos/nimbus-labs/nimbus/commit/' + 'a'.repeat(40),
  },
  files: [],
  changedFiles: [],
  truncated: false,
  generatedAt: '2026-12-15T00:00:00.000Z',
};

test('fetchCommitList sends a GET with ref/page/limit and no CSRF header', async () => {
  queued.push(jsonResponse(200, listResponse));
  const result = await fetchCommitList('nimbus-labs', 'nimbus', {
    ref: 'feature/quic',
    page: 2,
    limit: 30,
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, listResponse);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/commits?ref=feature%2Fquic&page=2&limit=30',
  );
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

test('fetchCommitDetail reads the encoded commit path', async () => {
  queued.push(jsonResponse(200, detailResponse));
  const result = await fetchCommitDetail('nimbus-labs', 'nimbus', 'a'.repeat(40));
  assert.deepEqual(result, detailResponse);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(
    calls[0]?.url,
    `/api/repos/nimbus-labs/nimbus/commits/${'a'.repeat(40)}`,
  );
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

test('a missing ref or commit normalises to a 404 ApiError', async () => {
  queued.push(
    jsonResponse(404, { error: { code: 'not_found', message: 'Commit not found.' } }),
  );
  await assert.rejects(
    fetchCommitDetail('nimbus-labs', 'nimbus', 'deadbeef'),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'not_found');
      assert.equal(error.message, 'Commit not found.');
      return true;
    },
  );
});

test('an aborted commit request rejects with the abort error, not a network ApiError', async () => {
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
  const promise = fetchCommitList('nimbus-labs', 'nimbus', {
    ref: 'main',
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
