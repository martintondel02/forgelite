import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setCsrfToken } from '../src/live/api.ts';
import {
  MAX_SEARCH_RESULT_LIMIT,
  SEARCH_PATH,
  SEARCH_RESULT_LIMIT,
  buildSearchUrl,
  emptySearchResponse,
  fetchSearch,
  normalizeSearchLimit,
  normalizeSearchResponse,
  sanitizeSearchResults,
} from '../src/live/command/search-api.ts';
import {
  FILE_SEARCH_ENABLED,
  USER_SEARCH_ENABLED,
  groupSearchResults,
  highlightQuery,
} from '../src/live/command/search-format.ts';

/**
 * Global search contract tests: URL construction, request shape, payload
 * defence (untrusted hrefs/rows) and the deterministic result grouping used by
 * the command palette.
 */

interface FetchCall {
  url: string;
  method: string;
  signal: AbortSignal | null | undefined;
}

const calls: FetchCall[] = [];
let queued: Array<Response | (() => Promise<Response>)> = [];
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
      signal: init.signal,
    });
    const next = queued.shift();
    if (!next) throw new Error(`No mocked response queued for ${String(input)}`);
    return typeof next === 'function' ? next() : next;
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

function result(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'repo:1',
    kind: 'repository',
    title: 'nimbus',
    subtitle: 'Fault-tolerant transport-agnostic sync engine',
    href: '/repos/nimbus-labs/nimbus',
    meta: 'Rust',
    ...overrides,
  };
}

test('buildSearchUrl trims, encodes and defaults the limit', () => {
  assert.equal(
    buildSearchUrl('  nimbus ui  '),
    `${SEARCH_PATH}?q=nimbus%20ui&limit=${SEARCH_RESULT_LIMIT}`,
  );
  assert.equal(
    buildSearchUrl('a&b=c #142'),
    `${SEARCH_PATH}?q=a%26b%3Dc%20%23142&limit=8`,
  );
  assert.equal(buildSearchUrl('x', 0), `${SEARCH_PATH}?q=x&limit=1`);
  assert.equal(buildSearchUrl('x', 99), `${SEARCH_PATH}?q=x&limit=${MAX_SEARCH_RESULT_LIMIT}`);
  assert.equal(buildSearchUrl('x', Number.NaN), `${SEARCH_PATH}?q=x&limit=8`);
  assert.equal(normalizeSearchLimit(4.8), 4);
  assert.equal(normalizeSearchLimit(undefined), SEARCH_RESULT_LIMIT);
});

test('fetchSearch short-circuits an empty query without touching the network', async () => {
  const response = await fetchSearch('   ');
  assert.equal(calls.length, 0);
  assert.deepEqual(response.items, []);
  assert.equal(response.query, '');
  assert.equal(response.truncated, false);
});

test('fetchSearch GETs the shared endpoint and forwards the AbortSignal', async () => {
  queued.push(
    jsonResponse(200, {
      query: 'nimbus',
      items: [result()],
      truncated: false,
      generatedAt: '2026-12-15T03:00:00.000Z',
    }),
  );
  const controller = new AbortController();

  const response = await fetchSearch(' nimbus ', { signal: controller.signal });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.url, '/api/search?q=nimbus&limit=8');
  assert.ok(calls[0]?.signal);
  assert.equal(response.query, 'nimbus');
  assert.equal(response.items[0]?.kind, 'repository');
  assert.equal(response.items[0]?.meta, 'Rust');
});

test('sanitizeSearchResults drops malformed rows, non-app hrefs and duplicates', () => {
  const items = sanitizeSearchResults([
    result({ id: 'ok' }),
    result({ id: 'ok', title: 'duplicate id' }),
    result({ id: 'bad-href', href: 'https://evil.example/steal' }),
    result({ id: 'protocol-relative', href: '//evil.example/steal' }),
    result({ id: 'bad-kind', kind: 'admin' }),
    result({ id: 'no-title', title: '   ' }),
    { id: 'not-an-object', kind: 'repository' },
    null,
  ]);

  assert.deepEqual(
    items.map((entry) => entry.id),
    ['ok'],
  );
  assert.equal(items[0]?.href, '/repos/nimbus-labs/nimbus');
});

test('sanitizeSearchResults keeps every shared result kind, including file', () => {
  const items = sanitizeSearchResults([
    result({ id: 'repo', kind: 'repository' }),
    result({ id: 'pr', kind: 'pull' }),
    result({ id: 'issue', kind: 'issue' }),
    result({ id: 'person', kind: 'user' }),
    result({ id: 'file', kind: 'file' }),
  ]);
  assert.deepEqual(
    items.map((entry) => entry.kind),
    ['repository', 'pull', 'issue', 'user', 'file'],
  );
});

test('normalizeSearchResponse tolerates a partial envelope', () => {
  const normalized = normalizeSearchResponse('nimbus', { truncated: true });
  assert.equal(normalized.query, 'nimbus');
  assert.deepEqual(normalized.items, []);
  assert.equal(normalized.truncated, true);
  assert.equal(typeof normalized.generatedAt, 'string');
  assert.deepEqual(emptySearchResponse('x').items, []);
});

test('groupSearchResults orders repositories, pulls, issues and people', () => {
  assert.equal(USER_SEARCH_ENABLED, true);
  const groups = groupSearchResults([
    result({ id: 'person', kind: 'user', title: 'Elena Kovacs' }),
    result({ id: 'issue', kind: 'issue', title: 'Migration behind NAT', href: '/repos/a/b/issues/1' }),
    result({ id: 'repo', kind: 'repository', title: 'nimbus' }),
    result({ id: 'pull', kind: 'pull', title: '#142 QUIC transport', href: '/repos/a/b/pulls/142' }),
  ]);

  assert.deepEqual(
    groups.map((group) => [group.kind, group.label, group.items.map((entry) => entry.id)]),
    [
      ['repository', 'Repositories', ['repo']],
      ['pull', 'Pull requests', ['pull']],
      ['issue', 'Issues', ['issue']],
      ['user', 'People', ['person']],
    ],
  );
});

test('groupSearchResults omits file results while the code index is missing', () => {
  assert.equal(FILE_SEARCH_ENABLED, false);
  const groups = groupSearchResults([
    result({ id: 'repo', kind: 'repository' }),
    result({ id: 'file', kind: 'file', title: 'src/lib/router.ts', href: '/repos/a/b/blob/main/src/lib/router.ts' }),
  ]);
  assert.deepEqual(
    groups.flatMap((group) => group.items.map((entry) => entry.id)),
    ['repo'],
  );
});

test('groupSearchResults de-duplicates ids across groups and keeps BFF order', () => {
  const groups = groupSearchResults([
    result({ id: 'a', kind: 'pull', title: '#1 first', href: '/repos/x/y/pulls/1' }),
    result({ id: 'a', kind: 'pull', title: '#1 duplicate', href: '/repos/x/y/pulls/1' }),
    result({ id: 'b', kind: 'pull', title: '#2 second', href: '/repos/x/y/pulls/2' }),
  ]);
  assert.deepEqual(
    groups[0]?.items.map((entry) => entry.title),
    ['#1 first', '#2 second'],
  );
});

test('highlightQuery returns case-insensitive whole-token matches', () => {
  assert.deepEqual(highlightQuery('nimbus QUIC transport', 'quic'), [
    { text: 'nimbus ', hit: false },
    { text: 'QUIC', hit: true },
    { text: ' transport', hit: false },
  ]);
  assert.deepEqual(highlightQuery('#142 QUIC transport', 'nimbus 142'), [
    { text: '#', hit: false },
    { text: '142', hit: true },
    { text: ' QUIC transport', hit: false },
  ]);
});

test('highlightQuery returns a single plain segment when nothing matches', () => {
  assert.deepEqual(highlightQuery('nimbus', ''), [{ text: 'nimbus', hit: false }]);
  assert.deepEqual(highlightQuery('nimbus', 'zzz'), [{ text: 'nimbus', hit: false }]);
  assert.deepEqual(highlightQuery('', 'nimbus'), [{ text: '', hit: false }]);
});
