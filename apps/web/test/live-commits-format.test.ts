import test from 'node:test';
import assert from 'node:assert/strict';
import type { RepoCommitSummary } from '@opengit/shared';
import {
  bodyPreview,
  changedFileCount,
  collectCommitUsers,
  commitAuthorUser,
  commitBodyText,
  commitFileStatusMeta,
  commitHref,
  commitListSummary,
  commitRefOptions,
  commitsHref,
  compareHrefForRepo,
  defaultCommitRef,
  formatCommitDate,
  formatCommitStats,
  mergeCommitPages,
  messageCleanup,
  nextCommitPage,
  repoHref,
  shortSha,
} from '../src/live/commits/commits-format.ts';

/**
 * Pure formatter tests for the commit history. No DOM/fetch involved; Node's
 * native runner imports the module directly.
 */

function commit(overrides: Partial<RepoCommitSummary> = {}): RepoCommitSummary {
  return {
    sha: 'a'.repeat(40),
    shortSha: 'aaaaaaa',
    message: 'Fix the handshake',
    body: '',
    authorName: 'Kenji Sato',
    authorEmail: 'kenji@example.com',
    authorLogin: 'kenji-s',
    avatarUrl: null,
    committedAt: '2026-12-15T09:00:00.000Z',
    verified: false,
    parents: [],
    stats: { additions: 3, deletions: 1, total: 4 },
    href: `/repos/nimbus-labs/nimbus/commit/${'a'.repeat(40)}`,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Routes + basic formatting                                           */
/* ------------------------------------------------------------------ */

test('route helpers encode owner/repo/sha segments', () => {
  assert.equal(repoHref('nimbus labs', 'nimbus/ui'), '/repos/nimbus%20labs/nimbus%2Fui');
  assert.equal(commitsHref('nimbus labs', 'nimbus/ui'), '/repos/nimbus%20labs/nimbus%2Fui/commits');
  assert.equal(
    commitHref('nimbus labs', 'nimbus/ui', 'a b/c'),
    '/repos/nimbus%20labs/nimbus%2Fui/commit/a%20b%2Fc',
  );
  assert.equal(compareHrefForRepo('nimbus-labs', 'nimbus'), '/repos/nimbus-labs/nimbus/compare');
});

test('shortSha truncates to seven characters by default and tolerates blanks', () => {
  assert.equal(shortSha('0123456789abcdef'), '0123456');
  assert.equal(shortSha('0123456789abcdef', 4), '0123');
  assert.equal(shortSha('  abcdef  '), 'abcdef');
  assert.equal(shortSha(''), '');
  assert.equal(shortSha(null), '');
  assert.equal(shortSha('abcdef', 0), 'abcdef');
});

test('message cleanup collapses whitespace and supplies a fallback', () => {
  assert.equal(messageCleanup('  Fix\n  the   handshake  '), 'Fix the handshake');
  assert.equal(messageCleanup('   '), 'No commit message');
  assert.equal(messageCleanup(null), 'No commit message');
});

test('body preview is single-line, bounded and empty for no body', () => {
  assert.equal(bodyPreview(''), '');
  assert.equal(bodyPreview('  one\n\n two   three  '), 'one two three');
  assert.equal(bodyPreview('abcdefghij', 5), 'abcde…');
  assert.equal(bodyPreview('short', 20), 'short');
});

test('commit body keeps newlines and normalises CRLF', () => {
  assert.equal(commitBodyText('  line one\r\nline two  \r\n'), 'line one\nline two');
  assert.equal(commitBodyText(null), '');
});

test('commit dates are stable UTC labels with a safe fallback', () => {
  assert.equal(formatCommitDate('2026-12-15T09:00:00.000Z'), 'Dec 15, 2026');
  assert.equal(formatCommitDate('not a date'), 'Unknown date');
  assert.equal(formatCommitDate(null), 'Unknown date');
});

/* ------------------------------------------------------------------ */
/* Stats and statuses                                                  */
/* ------------------------------------------------------------------ */

test('formatCommitStats returns signed additions/deletions or null', () => {
  assert.equal(formatCommitStats(null), null);
  assert.equal(formatCommitStats(undefined), null);
  assert.deepEqual(formatCommitStats({ additions: 12, deletions: 3, total: 15 }), {
    additions: '+12',
    deletions: '−3',
    total: '15',
    summary: '+12 −3',
  });
  assert.deepEqual(formatCommitStats({ additions: 0, deletions: 0, total: 0 }), {
    additions: '+0',
    deletions: '−0',
    total: '0',
    summary: '+0 −0',
  });
});

test('commit file statuses have labels, letters and badge tones', () => {
  assert.deepEqual(commitFileStatusMeta('added'), {
    label: 'Added',
    letter: 'A',
    tone: 'success',
  });
  assert.deepEqual(commitFileStatusMeta('modified'), {
    label: 'Modified',
    letter: 'M',
    tone: 'warning',
  });
  assert.deepEqual(commitFileStatusMeta('deleted'), {
    label: 'Deleted',
    letter: 'D',
    tone: 'danger',
  });
  assert.deepEqual(commitFileStatusMeta('renamed'), {
    label: 'Renamed',
    letter: 'R',
    tone: 'info',
  });
  assert.equal(commitFileStatusMeta('copied').tone, 'info');
  assert.equal(commitFileStatusMeta('changed').label, 'Changed');
  assert.deepEqual(commitFileStatusMeta('something-else'), {
    label: 'Unknown',
    letter: '?',
    tone: 'muted',
  });
  assert.equal(commitFileStatusMeta(null).tone, 'muted');
});

/* ------------------------------------------------------------------ */
/* Ref selector and pagination                                         */
/* ------------------------------------------------------------------ */

const overview = {
  defaultBranch: 'main',
  branches: [
    { name: 'zeta', isProtected: false },
    { name: 'main', isProtected: true },
    { name: 'feature/quic', isProtected: false },
    { name: 'main', isProtected: true },
  ],
  tags: [{ name: 'v1.0.0' }, { name: 'v2.0.0' }, { name: 'main' }, { name: 'v1.0.0' }],
};

test('defaultCommitRef prefers the default branch, then the first branch', () => {
  assert.equal(defaultCommitRef(overview), 'main');
  assert.equal(defaultCommitRef({ defaultBranch: '  ', branches: [{ name: 'dev' }] }), 'dev');
  assert.equal(defaultCommitRef({}), '');
  assert.equal(defaultCommitRef(null), '');
});

test('commitRefOptions orders the default branch first, then branches, then tags', () => {
  const options = commitRefOptions(overview, 'dev');
  assert.deepEqual(
    options.map((option) => `${option.group}:${option.value}`),
    [
      'branch:main',
      'branch:dev',
      'branch:feature/quic',
      'branch:zeta',
      'tag:v1.0.0',
      'tag:v2.0.0',
    ],
  );
  const main = options.find((option) => option.value === 'main');
  assert.equal(main?.label, 'main (default)');
  assert.equal(main?.isDefault, true);
  assert.equal(main?.isProtected, true);
  const dev = options.find((option) => option.value === 'dev');
  assert.equal(dev?.isDefault, false);
  assert.equal(dev?.group, 'branch');
  assert.equal(options.some((option) => option.group === 'tag' && option.value === 'main'), false);
});

test('commitRefOptions includes the default branch even when branches is empty', () => {
  const options = commitRefOptions({ defaultBranch: 'main', branches: [] });
  assert.deepEqual(options, [
    {
      value: 'main',
      label: 'main (default)',
      group: 'branch',
      isDefault: true,
      isProtected: false,
    },
  ]);
});

test('nextCommitPage advances only while hasMore is true', () => {
  assert.equal(nextCommitPage({ page: 1, hasMore: false }), null);
  assert.equal(nextCommitPage({ page: 1, hasMore: true }), 2);
  assert.equal(nextCommitPage({ page: 4, hasMore: true }), 5);
  assert.equal(nextCommitPage({ page: 0, hasMore: true }), 2);
  assert.equal(nextCommitPage(null), null);
});

test('mergeCommitPages appends new shas and drops duplicates already visible', () => {
  const one = commit({ sha: 'a'.repeat(40), shortSha: 'aaaaaaa' });
  const two = commit({ sha: 'b'.repeat(40), shortSha: 'bbbbbbb' });
  const three = commit({ sha: 'c'.repeat(40), shortSha: 'ccccccc' });
  const merged = mergeCommitPages([one, two], [two, three, two]);
  assert.deepEqual(
    merged.map((entry) => entry.sha),
    [one.sha, two.sha, three.sha],
  );
  assert.deepEqual(mergeCommitPages([], [one]), [one]);
  assert.deepEqual(mergeCommitPages([one], []), [one]);
});

test('commitListSummary shows totals only when they add information', () => {
  assert.equal(commitListSummary(1, null), '1 commit');
  assert.equal(commitListSummary(3, null), '3 commits');
  assert.equal(commitListSummary(30, 120), '30 of 120 commits');
  assert.equal(commitListSummary(30, 30), '30 commits');
  assert.equal(commitListSummary(0, undefined), '0 commits');
  assert.equal(commitListSummary(3, 2), '3 commits');
});

test('changedFileCount prefers parsed files and falls back to the changed list', () => {
  assert.equal(
    changedFileCount({
      files: [{ path: 'a' } as never],
      changedFiles: [{ path: 'a', status: 'modified' }],
    }),
    1,
  );
  assert.equal(
    changedFileCount({
      files: [],
      changedFiles: [
        { path: 'a', status: 'modified' },
        { path: 'b', status: 'added' },
      ],
    }),
    2,
  );
});

/* ------------------------------------------------------------------ */
/* Author directory                                                    */
/* ------------------------------------------------------------------ */

test('commitAuthorUser maps login/name and falls back when login is missing', () => {
  const linked = commitAuthorUser({
    authorName: 'Kenji Sato',
    authorEmail: 'kenji@example.com',
    authorLogin: 'kenji-s',
    avatarUrl: 'https://example.com/a.png',
  });
  assert.equal(linked.login, 'kenji-s');
  assert.equal(linked.name, 'Kenji Sato');
  assert.equal(linked.initials, 'KS');
  assert.equal(linked.avatarUrl, 'https://example.com/a.png');
  assert.equal(linked.email, 'kenji@example.com');

  const unlinked = commitAuthorUser({
    authorName: 'Grace Hopper',
    authorEmail: 'grace@example.com',
    authorLogin: null,
    avatarUrl: null,
  });
  assert.equal(unlinked.login, 'Grace Hopper');
  assert.equal(unlinked.name, 'Grace Hopper');
  assert.equal(unlinked.avatarUrl, undefined);
});

test('collectCommitUsers dedupes by login and keeps the first actor', () => {
  const users = collectCommitUsers([
    commit({ authorLogin: 'kenji-s', authorName: 'Kenji Sato' }),
    commit({ authorLogin: 'kenji-s', authorName: 'Kenji S.' }),
    commit({ authorLogin: null, authorName: 'Grace Hopper' }),
  ]);
  assert.equal(users.length, 2);
  assert.equal(users[0]?.name, 'Kenji Sato');
  assert.equal(users[1]?.login, 'Grace Hopper');
});
