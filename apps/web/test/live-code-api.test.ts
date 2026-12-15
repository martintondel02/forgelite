import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FileResponse, RepoSummary, TreeResponse } from '@forgelite/shared';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  buildFileUrl,
  buildTreeUrl,
  fetchRepoFile,
  fetchRepoOverview,
  fetchRepoTree,
  repoFilePath,
  repoOverviewPath,
  repoTreesPath,
} from '../src/live/code/live-code-api.ts';

/**
 * Node tests for the live code client. They pin the BFF contract the explorer
 * relies on: encoded paths/refs/query strings, GET-only reads, no CSRF header
 * on reads, and normalised error codes for mode/path mismatches.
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

const repo: RepoSummary = {
  id: 1,
  owner: { login: 'nimbus-labs', type: 'organization', avatarUrl: '' },
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: 'Transport control plane for the nimbus edge.',
  private: false,
  empty: false,
  defaultBranch: 'main',
  htmlUrl: 'http://127.0.0.1:3000/nimbus-labs/nimbus',
  cloneUrl: 'http://127.0.0.1:3000/nimbus-labs/nimbus.git',
  sshUrl: 'ssh://git@127.0.0.1:2222/nimbus-labs/nimbus.git',
  updatedAt: '2026-12-15T09:00:00.000Z',
};

const tree: TreeResponse = {
  ref: 'main',
  commitSha: 'a'.repeat(40),
  path: '',
  entries: [
    { name: 'README.md', path: 'README.md', type: 'file', size: 1200, sha: 'b'.repeat(40) },
    { name: 'crates', path: 'crates', type: 'dir', size: null, sha: 'c'.repeat(40) },
  ],
};

const file: FileResponse = {
  ref: 'main',
  commitSha: 'a'.repeat(40),
  path: 'README.md',
  name: 'README.md',
  size: 1200,
  language: 'Markdown',
  binary: false,
  truncated: false,
  content: '# Nimbus\n',
  rawUrl: '/api/repos/nimbus-labs/nimbus/raw?ref=main&path=README.md',
};

/* ------------------------------------------------------------------ */
/* URL building                                                        */
/* ------------------------------------------------------------------ */

test('endpoint paths encode untrusted owner/repo segments', () => {
  assert.equal(repoOverviewPath('nimbus labs', 'nimbus/ui'), '/api/repos/nimbus%20labs/nimbus%2Fui/overview');
  assert.equal(repoTreesPath('nimbus labs', 'nimbus/ui'), '/api/repos/nimbus%20labs/nimbus%2Fui/tree');
  assert.equal(repoFilePath('nimbus labs', 'nimbus/ui'), '/api/repos/nimbus%20labs/nimbus%2Fui/file');
});

test('buildTreeUrl omits ref/path for the repository root', () => {
  assert.equal(buildTreeUrl('nimbus-labs', 'nimbus'), '/api/repos/nimbus-labs/nimbus/tree');
  assert.equal(
    buildTreeUrl('nimbus-labs', 'nimbus', { ref: '   ', path: '' }),
    '/api/repos/nimbus-labs/nimbus/tree',
  );
});

test('buildTreeUrl encodes refs and nested paths', () => {
  const url = buildTreeUrl('nimbus-labs', 'nimbus', {
    ref: 'feature/quic',
    path: 'crates/nimbus core/src',
  });
  assert.equal(
    url,
    '/api/repos/nimbus-labs/nimbus/tree?ref=feature%2Fquic&path=crates%2Fnimbus+core%2Fsrc',
  );
});

test('buildFileUrl always includes the required path and optional ref first', () => {
  assert.equal(
    buildFileUrl('nimbus-labs', 'nimbus', { path: 'docs/getting started.md' }),
    '/api/repos/nimbus-labs/nimbus/file?path=docs%2Fgetting+started.md',
  );
  assert.equal(
    buildFileUrl('nimbus-labs', 'nimbus', { ref: 'release/0.5', path: 'README.md' }),
    '/api/repos/nimbus-labs/nimbus/file?ref=release%2F0.5&path=README.md',
  );
});

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

test('fetchRepoOverview reads the overview without a CSRF header', async () => {
  queued.push(jsonResponse(200, { repo, defaultBranch: 'main', branches: [], tags: [], latestCommit: null, generatedAt: '2026-12-15T00:00:00.000Z' }));
  const overview = await fetchRepoOverview('nimbus-labs', 'nimbus');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/overview');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
  assert.equal(overview.repo.fullName, 'nimbus-labs/nimbus');
  assert.equal(overview.defaultBranch, 'main');
});

test('fetchRepoTree passes the encoded ref/path query and returns entries', async () => {
  queued.push(jsonResponse(200, tree));
  const result = await fetchRepoTree('nimbus-labs', 'nimbus', {
    ref: 'feature/quic',
    path: 'crates/nimbus-core',
    signal: new AbortController().signal,
  });
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus-labs/nimbus/tree?ref=feature%2Fquic&path=crates%2Fnimbus-core',
  );
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
  assert.deepEqual(result, tree);
});

test('fetchRepoFile reads the file endpoint and returns the shared contract', async () => {
  queued.push(jsonResponse(200, file));
  const result = await fetchRepoFile('nimbus-labs', 'nimbus', { ref: 'main', path: 'README.md' });
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/file?ref=main&path=README.md');
  assert.deepEqual(result, file);
});

test('a missing repo normalises to a 404 ApiError', async () => {
  queued.push(jsonResponse(404, { error: { code: 'not_found', message: 'Repository not found.' } }));
  await assert.rejects(fetchRepoOverview('nimbus-labs', 'missing'), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'not_found');
    return true;
  });
});

test('path/mode mismatches keep their stable error code', async () => {
  queued.push(
    jsonResponse(400, {
      error: { code: 'not_a_directory', message: 'The requested path is a file.' },
    }),
  );
  await assert.rejects(
    fetchRepoTree('nimbus-labs', 'nimbus', { ref: 'main', path: 'README.md' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.equal(error.code, 'not_a_directory');
      return true;
    },
  );
});
