import test from 'node:test';
import assert from 'node:assert/strict';
import type { PullReviewThread } from '@forgelite/shared';
import {
  draftThreadsToReviewComments,
  mapPullThread,
  mapPullThreads,
  threadReplyAnchor,
} from '../src/live/thread-adapter.ts';
import type { ReviewThread } from '../src/types.ts';

/**
 * Node 24 native tests for the inline review-thread adapter (transport DTOs →
 * prototype `ReviewThread`, draft threads → create-review comments).
 */

const author = { login: 'elena-k', name: 'Elena Kovacs', avatarUrl: '/avatars/elena-k' };

function thread(overrides: Partial<PullReviewThread> = {}): PullReviewThread {
  return {
    id: 'thread-17',
    path: 'src/transport/quic.rs',
    side: 'new',
    line: 42,
    startLine: 40,
    hunkHeader: '@@ -38,6 +38,9 @@ fn handshake()',
    fileLevel: false,
    state: 'open',
    resolved: false,
    comments: [
      {
        id: 101,
        reviewId: null,
        author,
        body: 'Should this fall back to TCP?',
        createdAt: '2026-12-14T09:00:00.000Z',
        path: 'src/transport/quic.rs',
        side: 'new',
        line: 42,
        startLine: 40,
        diffHunk: '@@ -38,6 +38,9 @@',
        resolved: false,
      },
    ],
    ...overrides,
  };
}

test('mapPullThread maps ids, anchor fields, comments and resolve state', () => {
  const mapped = mapPullThread(thread());
  assert.equal(mapped.id, 'thread-17');
  assert.equal(mapped.filePath, 'src/transport/quic.rs');
  assert.equal(mapped.side, 'new');
  assert.equal(mapped.line, 42);
  assert.equal(mapped.startLine, 40);
  assert.equal(mapped.hunkHeader, '@@ -38,6 +38,9 @@ fn handshake()');
  assert.equal(mapped.fileLevel, false);
  assert.equal(mapped.resolved, false);
  assert.equal(mapped.comments.length, 1);
  assert.deepEqual(mapped.comments[0], {
    id: '101',
    author: 'elena-k',
    body: 'Should this fall back to TCP?',
    createdAt: '2026-12-14T09:00:00.000Z',
    edited: false,
    persisted: true,
  });
});

test('mapPullThread maps resolved threads, resolver and file-level comments', () => {
  const mapped = mapPullThread(
    thread({
      id: 'thread-18',
      fileLevel: true,
      hunkHeader: undefined,
      state: 'resolved',
      resolved: true,
      resolvedBy: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
      resolvedAt: '2026-12-14T11:00:00.000Z',
    }),
  );
  assert.equal(mapped.resolved, true);
  assert.equal(mapped.resolvedBy, 'kenji-s');
  assert.equal(mapped.resolvedAt, '2026-12-14T11:00:00.000Z');
  assert.equal(mapped.fileLevel, true);
  /* hunkHeader is required by the prototype card; fall back to a safe string. */
  assert.equal(mapped.hunkHeader, '');
});

test('resolved state wins even if the flat flag disagrees', () => {
  const mapped = mapPullThread(thread({ resolved: false, state: 'resolved' }));
  assert.equal(mapped.resolved, true);
});

test('mapPullThreads tolerates a missing threads array', () => {
  assert.deepEqual(mapPullThreads(undefined), []);
  assert.deepEqual(mapPullThreads(null), []);
  assert.deepEqual(mapPullThreads([]), []);
});

test('threadReplyAnchor echoes the server thread id and code anchor', () => {
  const mapped = mapPullThread(thread());
  const anchor = threadReplyAnchor(mapped);
  assert.deepEqual(anchor, {
    id: 'thread-17',
    path: 'src/transport/quic.rs',
    side: 'new',
    line: 42,
    startLine: 40,
  });
});

test('draftThreadsToReviewComments maps drafts, trims and drops empty bodies', () => {
  const base: ReviewThread = mapPullThread(thread());
  const drafts: ReviewThread[] = [
    { ...base, id: 'draft-1', comments: [{ ...base.comments[0]!, body: '  Fix the naming.  ' }] },
    {
      ...base,
      id: 'draft-2',
      fileLevel: true,
      line: 7,
      startLine: undefined,
      comments: [{ ...base.comments[0]!, body: 'File-level note' }],
    },
    { ...base, id: 'draft-3', comments: [] },
    { ...base, id: 'draft-4', comments: [{ ...base.comments[0]!, body: '   ' }] },
  ];

  assert.deepEqual(draftThreadsToReviewComments(drafts), [
    {
      path: 'src/transport/quic.rs',
      body: 'Fix the naming.',
      side: 'new',
      line: 42,
      startLine: 40,
    },
    {
      path: 'src/transport/quic.rs',
      body: 'File-level note',
      side: 'new',
      line: 7,
      startLine: undefined,
    },
  ]);
});
