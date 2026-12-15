import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  PullRequestDetail,
  PullRequestSummary,
  RepoSummary,
} from '@forgelite/shared';
import {
  collectUsersFromDetail,
  collectUsersFromSummaries,
  mapCheck,
  mapCommit,
  mapDiffFile,
  mapPullDetail,
  mapPullSummary,
  mapRepoSummary,
  mapTimelineItem,
} from '../src/live/pr-adapter.ts';
import { registerLiveUsers, user } from '../src/data/users.ts';

/**
 * Node 24 native tests for the live pull-request adapter. No new dependencies;
 * same runner as the other `test/*.test.ts` files.
 */

const repo: RepoSummary = {
  id: 42,
  owner: { login: 'nimbus-labs', type: 'organization', avatarUrl: '/avatars/nimbus-labs' },
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: 'Transport experiments',
  private: true,
  empty: false,
  defaultBranch: 'main',
  htmlUrl: 'https://git.example.com/nimbus-labs/nimbus',
  cloneUrl: 'https://git.example.com/nimbus-labs/nimbus.git',
  sshUrl: 'ssh://git@git.example.com:2222/nimbus-labs/nimbus.git',
  updatedAt: '2026-12-14T09:30:00.000Z',
} satisfies RepoSummary;

const baseSummary = {
  id: 1,
  number: 142,
  title: 'feat: QUIC transport handshake',
  state: 'open',
  draft: false,
  author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '/avatars/kenji-s' },
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-14T08:00:00.000Z',
  baseRef: 'main',
  headRef: 'feature/quic',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  labels: [{ name: 'transport', color: 'ff8800' }],
  reviewers: [
    { login: 'elena-k', state: 'approved', submittedAt: '2026-12-13T10:00:00.000Z' },
    { login: 'priya-d', state: 'pending' },
  ],
  assignees: ['kenji-s'],
  additions: 180,
  deletions: 32,
  changedFiles: 4,
  commentsCount: 7,
  mergeable: true,
  mergeableState: 'clean',
  reviewDecision: 'approved',
} satisfies PullRequestSummary;

function detail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    ...baseSummary,
    body: 'Implements 0-RTT handshakes.',
    commits: [
      {
        sha: 'b'.repeat(40),
        shortSha: 'bbbbbbb',
        message: 'feat: 0-RTT handshake',
        author: 'Kenji Sato',
        authorLogin: 'kenji-s',
        createdAt: '2026-12-12T10:00:00.000Z',
        verified: true,
        parents: ['a'.repeat(40)],
      },
    ],
    files: [
      {
        path: 'src/transport/quic.rs',
        status: 'modified',
        additions: 12,
        deletions: 2,
        binary: false,
        language: 'Rust',
        hunks: [
          {
            header: '@@ -1,4 +1,6 @@',
            oldStart: 1,
            newStart: 1,
            lines: [
              { type: 'context', content: 'fn main() {', oldLine: 1, newLine: 1 },
              { type: 'add', content: '  quic();', newLine: 2 },
              { type: 'del', content: '  tcp();', oldLine: 2 },
            ],
          },
        ],
      },
    ],
    reviews: [
      {
        id: 9,
        author: { login: 'elena-k', name: 'Elena Kovacs', avatarUrl: '/avatars/elena-k' },
        state: 'approved',
        body: 'Looks good.',
        submittedAt: '2026-12-13T10:00:00.000Z',
        commentsCount: 0,
      },
    ],
    timeline: [
      {
        id: 'ev-1',
        kind: 'opened',
        author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '/avatars/kenji-s' },
        createdAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'ev-2',
        kind: 'comment',
        author: { login: 'priya-d', name: 'Priya Deshmukh', avatarUrl: '/avatars/priya-d' },
        body: 'Does this include the fallback path?',
        createdAt: '2026-12-11T10:00:00.000Z',
      },
      {
        id: 'ev-3',
        kind: 'commit',
        commitSha: 'b'.repeat(40),
        commitMessage: 'feat: 0-RTT handshake',
        createdAt: '2026-12-12T10:00:00.000Z',
      },
      {
        id: 'ev-4',
        kind: 'review',
        author: { login: 'elena-k', name: 'Elena Kovacs', avatarUrl: '/avatars/elena-k' },
        body: 'Looks good.',
        reviewState: 'approved',
        createdAt: '2026-12-13T10:00:00.000Z',
      },
    ],
    checks: [
      {
        id: 'check-1',
        name: 'unit',
        workflow: 'ci',
        status: 'completed',
        conclusion: 'success',
        startedAt: '2026-12-14T08:00:00.000Z',
      },
    ],
    canMerge: true,
    mergeBlockers: [],
    threads: [],
    ...overrides,
  } as PullRequestDetail;
}

test('mapRepoSummary carries live repo identity and never invents PR counts', () => {
  const mapped = mapRepoSummary(repo);
  assert.equal(mapped.id, '42');
  assert.equal(mapped.owner, 'nimbus-labs');
  assert.equal(mapped.name, 'nimbus');
  assert.equal(mapped.visibility, 'private');
  assert.equal(mapped.defaultBranch, 'main');
  assert.equal(mapped.openPRs, 0);
  assert.equal(mapped.stars, 0);
  assert.equal(mapped.updatedAt, '2026-12-14T09:30:00.000Z');
  assert.equal(mapped.empty, false);
});

test('mapPullSummary maps list rows, labels and real comment counts', () => {
  const mapped = mapPullSummary(baseSummary, '42');
  assert.equal(mapped.id, 'pr-42-142');
  assert.equal(mapped.repoId, '42');
  assert.equal(mapped.author, 'kenji-s');
  assert.equal(mapped.state, 'open');
  assert.equal(mapped.commentCount, 7);
  assert.deepEqual(mapped.reviewers[0], {
    login: 'elena-k',
    state: 'approved',
    submittedAt: '2026-12-13T10:00:00.000Z',
  });
  assert.deepEqual(mapped.labels, [{ name: 'transport', color: '#ff8800' }]);
  assert.equal(mapped.reviewDecision, 'approved');
  /* A summary is not a detail: no fake diffs/checks/timeline. */
  assert.deepEqual(mapped.diff, []);
  assert.deepEqual(mapped.checks, []);
  assert.deepEqual(mapped.comments, []);
});

test('mapPullDetail maps body, timeline, reviews, files, commits and checks', () => {
  const mapped = mapPullDetail(detail(), '42');

  assert.equal(mapped.body, 'Implements 0-RTT handshakes.');
  assert.equal(mapped.mergeable, true);
  assert.equal(mapped.mergeableState, 'clean');
  assert.deepEqual(mapped.mergeBlockers, []);
  assert.equal(mapped.reviewThreads.length, 0);

  /* Opened + comment + commit + review, sorted by time, de-duplicated. */
  assert.deepEqual(
    mapped.comments.map((item) => item.type),
    ['opened', 'comment', 'commit', 'review'],
  );
  assert.equal(mapped.comments[1]?.body, 'Does this include the fallback path?');
  assert.equal(mapped.comments[3]?.reviewState, 'approved');

  assert.equal(mapped.commits[0]?.sha, 'b'.repeat(40));
  assert.equal(mapped.commits[0]?.shortSha, 'bbbbbbb');
  assert.equal(mapped.commits[0]?.verified, true);

  const file = mapped.diff[0]!;
  assert.equal(file.path, 'src/transport/quic.rs');
  assert.equal(file.language, 'Rust');
  assert.equal(file.hunks[0]?.lines.length, 3);
  assert.equal(file.hunks[0]?.lines[1]?.type, 'add');

  assert.equal(mapped.checks[0]?.duration, '—');
  assert.equal(mapped.checks[0]?.conclusion, 'success');
});

test('mapPullDetail maps inline review threads and their users', () => {
  const mapped = mapPullDetail(
    detail({
      threads: [
        {
          id: 'thread-3',
          path: 'src/transport/quic.rs',
          side: 'new',
          line: 5,
          hunkHeader: '@@ -1,3 +1,4 @@',
          fileLevel: false,
          state: 'open',
          resolved: false,
          comments: [
            {
              id: 77,
              reviewId: null,
              author: { login: 'priya-d', name: 'Priya Deshmukh', avatarUrl: '/avatars/priya-d' },
              body: 'Can this be a constant?',
              createdAt: '2026-12-14T09:30:00.000Z',
              path: 'src/transport/quic.rs',
              side: 'new',
              line: 5,
              startLine: null,
              diffHunk: null,
              resolved: false,
            },
          ],
        },
      ],
    }),
    '42',
  );
  assert.equal(mapped.reviewThreads.length, 1);
  assert.equal(mapped.reviewThreads[0]?.id, 'thread-3');
  assert.equal(mapped.reviewThreads[0]?.comments[0]?.body, 'Can this be a constant?');
  /* Thread participants are registered in the live user directory. */
  assert.equal(user('priya-d').name, 'Priya Deshmukh');
});

test('server merge blockers override the prototype derivation', () => {
  const mapped = mapPullDetail(
    detail({ canMerge: false, mergeBlockers: ['A required check is still running.'] }),
    '42',
  );
  assert.equal(mapped.mergeable, false);
  assert.equal(mapped.mergeableState, 'blocked');
  assert.deepEqual(mapped.mergeBlockers, ['A required check is still running.']);
});

test('timeline kinds map to the prototype vocabulary', () => {
  const source = {
    id: 'x',
    createdAt: '2026-12-14T10:00:00.000Z',
    author: { login: 'rafael-m', name: 'Rafael Mendes', avatarUrl: '' },
  };
  assert.equal(mapTimelineItem({ ...source, kind: 'opened' }).type, 'opened');
  assert.equal(mapTimelineItem({ ...source, kind: 'comment', body: 'hi' }).type, 'comment');
  assert.equal(
    mapTimelineItem({ ...source, kind: 'head_ref_force_pushed', meta: 'old..new' }).type,
    'head_ref_force_pushed',
  );
  assert.equal(mapTimelineItem({ ...source, kind: 'review_requested', meta: 'elena-k' }).type, 'review_requested');
  assert.equal(mapTimelineItem({ ...source, kind: 'merged', meta: 'Squashed into main' }).type, 'merged');
  assert.equal(mapTimelineItem({ ...source, kind: 'event', event: 'ready' }).type, 'event');
});

test('diff, commit and check mappers are lossless enough for the screens', () => {
  const mappedFile = mapDiffFile(detail().files[0]!);
  assert.equal(mappedFile.status, 'modified');
  assert.equal(mappedFile.additions, 12);
  assert.equal(mappedFile.hunks[0]?.oldStart, 1);
  assert.equal(mappedFile.hunks[0]?.lines[2]?.oldLine, 2);

  const mappedCommit = mapCommit(detail().commits[0]!);
  assert.equal(mappedCommit.date, '2026-12-12T10:00:00.000Z');
  assert.deepEqual(mappedCommit.parents, ['a'.repeat(40)]);

  const mappedCheck = mapCheck(detail().checks[0]!);
  assert.equal(mappedCheck.status, 'completed');
  assert.deepEqual(mappedCheck.steps, []);
});

test('user collection registers real names before login-only fallbacks', () => {
  const users = collectUsersFromDetail(detail());
  const byLogin = new Map(users.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get('kenji-s')?.name, 'Kenji Sato');
  assert.equal(byLogin.get('priya-d')?.name, 'Priya Deshmukh');
  assert.equal(byLogin.get('elena-k')?.name, 'Elena Kovacs');
  /* Reviewer logins without an actor get a readable fallback, never dropped. */
  assert.equal(byLogin.get('priya-d')?.avatarUrl, '/avatars/priya-d');

  const listUsers = collectUsersFromSummaries([baseSummary]);
  assert.deepEqual(
    listUsers.map((entry) => entry.login).sort(),
    ['elena-k', 'kenji-s', 'priya-d'],
  );
});

test('mapped users become visible through the prototype user() helper', () => {
  const users = collectUsersFromDetail(detail());
  registerLiveUsers(users);
  assert.equal(user('kenji-s').name, 'Kenji Sato');
  assert.equal(user('kenji-s').avatarUrl, '/avatars/kenji-s');
  assert.equal(user('elena-k').name, 'Elena Kovacs');
});
