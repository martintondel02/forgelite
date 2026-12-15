import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FILE_SEARCH_RESULT_LIMIT,
  MAX_FILE_SEARCH_RESULT_LIMIT,
  buildFileSearchUrl,
  fetchFileSearch,
  fileBlobHref,
  normalizeFileSearchLimit,
  normalizeFileSearchResponse,
  repoFileSearchPath,
} from '../src/live/command/files-api.ts';

/**
 * Repo-scoped file-search contract tests: URL construction/encoding, untrusted
 * payload defence, ref resolution and canonical blob hrefs. Node 24 native
 * runner, no DOM or server.
 */

const context = { owner: 'nimbus-labs', repo: 'nimbus' };

test('repoFileSearchPath and buildFileSearchUrl encode repo coordinates and query', () => {
  assert.equal(
    repoFileSearchPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/search/files',
  );
  assert.equal(
    buildFileSearchUrl('nimbus-labs', 'nimbus', '  quic handshake  ', 5),
    '/api/repos/nimbus-labs/nimbus/search/files?q=quic%20handshake&limit=5',
  );
  assert.equal(
    buildFileSearchUrl('nimbus-labs', 'nimbus', 'router.ts'),
    `/api/repos/nimbus-labs/nimbus/search/files?q=router.ts&limit=${FILE_SEARCH_RESULT_LIMIT}`,
  );
});

test('normalizeFileSearchLimit clamps to 1..MAX and defaults invalid values', () => {
  assert.equal(normalizeFileSearchLimit(undefined), FILE_SEARCH_RESULT_LIMIT);
  assert.equal(normalizeFileSearchLimit(0), 1);
  assert.equal(normalizeFileSearchLimit(999), MAX_FILE_SEARCH_RESULT_LIMIT);
  assert.equal(normalizeFileSearchLimit(Number.NaN), FILE_SEARCH_RESULT_LIMIT);
  assert.equal(normalizeFileSearchLimit(6.9), 6);
});

test('fileBlobHref encodes owner, repo, ref and every path segment', () => {
  assert.equal(
    fileBlobHref('nimbus labs', 'nimbus/ui', 'feature/quic', 'src/lib/router.ts'),
    '/repos/nimbus%20labs/nimbus%2Fui/blob/feature%2Fquic/src/lib/router.ts',
  );
  assert.equal(
    fileBlobHref('a', 'b', 'main', 'src/with space/file name.ts'),
    '/repos/a/b/blob/main/src/with%20space/file%20name.ts',
  );
});

test('normalizeFileSearchResponse builds file hits and canonical blob hrefs', () => {
  const normalized = normalizeFileSearchResponse(
    {
      items: [
        { path: 'src/transport/quic.rs', language: 'Rust' },
        { filePath: 'README.md' },
        { path: 'src/lib/router.ts', ref: 'release/1.0' },
        'src/index.ts',
      ],
      truncated: true,
      generatedAt: '2026-12-15T10:00:00.000Z',
    },
    context,
  );

  assert.equal(normalized.truncated, true);
  assert.equal(normalized.generatedAt, '2026-12-15T10:00:00.000Z');
  assert.deepEqual(
    normalized.items.map((item) => [item.id, item.title, item.href]),
    [
      [
        'file-src/transport/quic.rs',
        'quic.rs',
        '/repos/nimbus-labs/nimbus/blob/main/src/transport/quic.rs',
      ],
      ['file-README.md', 'README.md', '/repos/nimbus-labs/nimbus/blob/main/README.md'],
      [
        'file-src/lib/router.ts',
        'router.ts',
        '/repos/nimbus-labs/nimbus/blob/release%2F1.0/src/lib/router.ts',
      ],
      ['file-src/index.ts', 'index.ts', '/repos/nimbus-labs/nimbus/blob/main/src/index.ts'],
    ],
  );
  assert.equal(normalized.items[0]?.meta, 'Rust');
  assert.equal(normalized.items[0]?.subtitle, 'src/transport/');
});

test('normalizeFileSearchResponse honours the response ref and context ref', () => {
  const withResponseRef = normalizeFileSearchResponse(
    { ref: 'develop', items: [{ path: 'a.ts' }] },
    context,
  );
  assert.equal(withResponseRef.ref, 'develop');
  assert.equal(withResponseRef.items[0]?.href, '/repos/nimbus-labs/nimbus/blob/develop/a.ts');

  const withContextRef = normalizeFileSearchResponse(
    { items: [{ path: 'a.ts' }] },
    { ...context, ref: 'feature/x' },
  );
  assert.equal(
    withContextRef.items[0]?.href,
    '/repos/nimbus-labs/nimbus/blob/feature%2Fx/a.ts',
  );
});

test('normalizeFileSearchResponse accepts results/files envelopes and href rows', () => {
  const fromFiles = normalizeFileSearchResponse(
    { files: [{ path: 'b.ts' }] },
    context,
  );
  assert.equal(fromFiles.items.length, 1);

  const fromHref = normalizeFileSearchResponse(
    {
      items: [
        {
          kind: 'file',
          title: 'router.ts',
          href: '/repos/nimbus-labs/nimbus/blob/main/src/lib/router.ts',
        },
      ],
    },
    context,
  );
  assert.equal(fromHref.items[0]?.href, '/repos/nimbus-labs/nimbus/blob/main/src/lib/router.ts');
  assert.equal(fromHref.items[0]?.title, 'router.ts');
});

test('normalizeFileSearchResponse drops malformed, absolute and duplicate hits', () => {
  const normalized = normalizeFileSearchResponse(
    {
      items: [
        null,
        {},
        { path: '/etc/passwd' },
        { path: 'src/a.ts' },
        { path: 'src/a.ts' },
        { href: 'https://evil.example/x' },
        { path: 42 },
      ],
    },
    context,
  );
  assert.deepEqual(
    normalized.items.map((item) => item.id),
    ['file-src/a.ts'],
  );
});

test('normalizeFileSearchResponse tolerates an empty/malformed envelope', () => {
  assert.deepEqual(normalizeFileSearchResponse(null, context), {
    items: [],
    truncated: false,
    generatedAt: null,
    ref: null,
  });
  assert.deepEqual(normalizeFileSearchResponse({}, context).items, []);
});

test('fetchFileSearch requests the repo-scoped URL and returns normalised hits', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  (globalThis as Record<string, unknown>).window = {
    setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    dispatchEvent: () => true,
  };
  (globalThis as Record<string, unknown>).fetch = async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        items: [{ path: 'src/lib/router.ts', language: 'TypeScript' }],
        generatedAt: '2026-12-15T10:00:00.000Z',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  try {
    const response = await fetchFileSearch('nimbus-labs', 'nimbus', ' router ', {
      limit: 3,
      ref: 'develop',
    });
    assert.equal(
      calls[0],
      '/api/repos/nimbus-labs/nimbus/search/files?q=router&limit=3',
    );
    assert.equal(response.query, 'router');
    assert.equal(response.items.length, 1);
    assert.equal(
      response.items[0]?.href,
      '/repos/nimbus-labs/nimbus/blob/develop/src/lib/router.ts',
    );
    assert.equal(response.generatedAt, '2026-12-15T10:00:00.000Z');
  } finally {
    (globalThis as Record<string, unknown>).fetch = originalFetch;
    delete (globalThis as Record<string, unknown>).window;
  }
});

test('fetchFileSearch short-circuits an empty query without a request', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  (globalThis as Record<string, unknown>).fetch = async () => {
    called = true;
    throw new Error('should not be called');
  };
  try {
    const response = await fetchFileSearch('nimbus-labs', 'nimbus', '   ');
    assert.deepEqual(response.items, []);
    assert.equal(called, false);
  } finally {
    (globalThis as Record<string, unknown>).fetch = originalFetch;
  }
});
