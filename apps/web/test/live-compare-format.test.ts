import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PULL_BODY_LENGTH,
  MAX_PULL_TITLE_LENGTH,
  compareBranchCount,
  compareFileStatusMeta,
  compareHref,
  comparePullBlocker,
  defaultPullTitle,
  existingPullHref,
  existingPullLabel,
  hasPullFormErrors,
  headTreeHref,
  pullWebHref,
  resolveCompareSelection,
  summarizeCompare,
  swapCompareRefs,
  validatePullBody,
  validatePullRequestInput,
  validatePullTitle,
} from '../src/live/compare/compare-format.ts';

/**
 * Pure helper tests for the compare / open-PR view: default selection, URL
 * building, form validation, summary text and existing/blocked states.
 */

const overview = {
  defaultBranch: 'main',
  branches: [
    { name: 'release' },
    { name: 'main' },
    { name: 'feature/quic' },
    { name: 'main' },
  ],
};

/* ------------------------------------------------------------------ */
/* Defaults and branch options                                         */
/* ------------------------------------------------------------------ */

test('default selection uses the default branch and the first different branch', () => {
  const selection = resolveCompareSelection(overview);
  assert.equal(selection.base, 'main');
  assert.equal(selection.head, 'feature/quic');
  assert.equal(compareBranchCount(overview), 3);
  assert.deepEqual(
    selection.branches.map((option) => option.value),
    ['main', 'feature/quic', 'release'],
  );
  assert.equal(selection.branches[0]?.label, 'main (default)');
  assert.equal(selection.branches[0]?.isDefault, true);
});

test('only one branch means head equals base (BFF then explains the block)', () => {
  const selection = resolveCompareSelection({
    defaultBranch: 'main',
    branches: [{ name: 'main' }],
  });
  assert.equal(selection.base, 'main');
  assert.equal(selection.head, 'main');
  assert.equal(compareBranchCount({ defaultBranch: 'main', branches: [{ name: 'main' }] }), 1);
});

test('empty branch data resolves to empty refs without inventing a branch', () => {
  const selection = resolveCompareSelection({ defaultBranch: '', branches: [] });
  assert.equal(selection.base, '');
  assert.equal(selection.head, '');
  assert.deepEqual(selection.branches, []);
  assert.equal(compareBranchCount(null), 0);
});

test('explicit base/head win and are never rewritten', () => {
  const selection = resolveCompareSelection(overview, 'release', 'feature/quic');
  assert.equal(selection.base, 'release');
  assert.equal(selection.head, 'feature/quic');
});

test('a base-only deep link picks a different head; a head-only link uses the default base', () => {
  const baseOnly = resolveCompareSelection(overview, 'release');
  assert.equal(baseOnly.base, 'release');
  assert.equal(baseOnly.head, 'main');
  const headOnly = resolveCompareSelection(overview, undefined, 'release');
  assert.equal(headOnly.base, 'main');
  assert.equal(headOnly.head, 'release');
});

test('requested refs missing from the overview are kept for the URL and selectors', () => {
  const selection = resolveCompareSelection(
    { defaultBranch: 'main', branches: [{ name: 'main' }, { name: 'feature' }] },
    'dev',
    'feature',
  );
  assert.equal(selection.base, 'dev');
  assert.equal(selection.head, 'feature');
  assert.deepEqual(
    selection.branches.map((option) => option.value),
    ['main', 'feature', 'dev'],
  );
  assert.equal(selection.branches.find((option) => option.value === 'dev')?.isRequested, true);
  assert.equal(selection.branches.find((option) => option.value === 'feature')?.isRequested, false);
});

test('a default branch missing from branches still becomes the base', () => {
  const selection = resolveCompareSelection({
    defaultBranch: 'main',
    branches: [{ name: 'feature' }],
  });
  assert.equal(selection.base, 'main');
  assert.equal(selection.head, 'feature');
  assert.equal(compareBranchCount({ defaultBranch: 'main', branches: [{ name: 'feature' }] }), 2);
});

test('swapCompareRefs exchanges base and head', () => {
  assert.deepEqual(swapCompareRefs({ base: 'main', head: 'feature' }), {
    base: 'feature',
    head: 'main',
  });
});

/* ------------------------------------------------------------------ */
/* URLs                                                                */
/* ------------------------------------------------------------------ */

test('compareHref encodes owner/repo and query values', () => {
  assert.equal(
    compareHref('nimbus labs', 'nimbus/ui', 'release/1.0', 'feature/quic'),
    '/repos/nimbus%20labs/nimbus%2Fui/compare?base=release%2F1.0&head=feature%2Fquic',
  );
  assert.equal(
    compareHref('nimbus-labs', 'nimbus', 'my branch', 'other branch'),
    '/repos/nimbus-labs/nimbus/compare?base=my+branch&head=other+branch',
  );
  assert.equal(compareHref('nimbus-labs', 'nimbus'), '/repos/nimbus-labs/nimbus/compare');
  assert.equal(
    compareHref('nimbus-labs', 'nimbus', 'main', ''),
    '/repos/nimbus-labs/nimbus/compare?base=main',
  );
});

test('pullWebHref encodes owner/repo and keeps the number in the path', () => {
  assert.equal(pullWebHref('nimbus labs', 'nimbus/ui', 143), '/repos/nimbus%20labs/nimbus%2Fui/pull/143');
});

test('headTreeHref encodes the ref and each path segment', () => {
  assert.equal(
    headTreeHref('nimbus-labs', 'nimbus', 'feature/quic', 'crates/nimbus core/src'),
    '/repos/nimbus-labs/nimbus/tree/feature%2Fquic/crates/nimbus%20core/src',
  );
  assert.equal(
    headTreeHref('nimbus-labs', 'nimbus', 'feature/quic', ''),
    '/repos/nimbus-labs/nimbus/tree/feature%2Fquic',
  );
});

/* ------------------------------------------------------------------ */
/* Form validation                                                     */
/* ------------------------------------------------------------------ */

test('pull title must be present and at most 256 characters', () => {
  assert.equal(validatePullTitle(''), 'Add a title for the pull request.');
  assert.equal(validatePullTitle('   '), 'Add a title for the pull request.');
  assert.equal(validatePullTitle('Fix the handshake'), null);
  assert.equal(validatePullTitle('a'.repeat(MAX_PULL_TITLE_LENGTH)), null);
  assert.match(validatePullTitle('a'.repeat(MAX_PULL_TITLE_LENGTH + 1)) ?? '', /256 characters/);
  assert.equal(validatePullTitle('  ' + 'a'.repeat(MAX_PULL_TITLE_LENGTH) + '  '), null);
});

test('pull body is optional and capped at 20,000 characters', () => {
  assert.equal(validatePullBody(''), null);
  assert.equal(validatePullBody(undefined), null);
  assert.equal(validatePullBody('a'.repeat(MAX_PULL_BODY_LENGTH)), null);
  assert.match(validatePullBody('a'.repeat(MAX_PULL_BODY_LENGTH + 1)) ?? '', /20,000 characters/);
});

test('validatePullRequestInput collects field errors and hasPullFormErrors reports them', () => {
  const errors = validatePullRequestInput({
    title: '',
    body: 'a'.repeat(MAX_PULL_BODY_LENGTH + 1),
  });
  assert.deepEqual(Object.keys(errors).sort(), ['body', 'title']);
  assert.equal(hasPullFormErrors(errors), true);
  assert.deepEqual(validatePullRequestInput({ title: 'Valid', body: '' }), {});
  assert.equal(hasPullFormErrors({}), false);
});

/* ------------------------------------------------------------------ */
/* Prefill and summary                                                 */
/* ------------------------------------------------------------------ */

test('defaultPullTitle prefers the first commit subject, then the head branch', () => {
  assert.equal(
    defaultPullTitle({
      head: 'feature/quic',
      commits: [{ message: '  Fix\n the   handshake  ' }] as never,
    }),
    'Fix the handshake',
  );
  assert.equal(
    defaultPullTitle({ head: 'feature/quic', commits: [] }),
    'feature/quic',
  );
  assert.equal(
    defaultPullTitle({
      head: 'feature/quic',
      commits: [{ message: '   ' }] as never,
    }),
    'feature/quic',
  );
  assert.equal(defaultPullTitle(null), '');
});

test('summarizeCompare reports counts and a truncation notice for capped commits', () => {
  const capped = summarizeCompare({
    totalCommits: 120,
    commits: Array.from({ length: 100 }, () => ({}) as never),
    files: [{ path: 'a' } as never, { path: 'b' } as never],
  });
  assert.equal(capped.commitsLabel, '120 commits');
  assert.equal(capped.filesLabel, '2 files changed');
  assert.equal(capped.truncatedCommits, true);
  assert.equal(capped.truncationNotice, 'Showing the first 100 of 120 commits.');
  assert.equal(capped.filesTruncated, false);
  assert.equal(capped.fileTruncationNotice, '');

  const normal = summarizeCompare({
    totalCommits: 1,
    commits: [{} as never],
    files: [{ path: 'a' } as never],
  });
  assert.equal(normal.commitsLabel, '1 commit');
  assert.equal(normal.filesLabel, '1 file changed');
  assert.equal(normal.truncatedCommits, false);
  assert.equal(normal.truncationNotice, '');
  assert.equal(normal.filesTruncated, false);
  assert.equal(normal.fileTruncationNotice, '');
  const cappedFiles = summarizeCompare({
    totalCommits: 2,
    commits: [{ message: 'a' }, { message: 'b' }] as never,
    files: Array.from({ length: 500 }, (_, index) => ({
      path: `f${index}.txt`,
      status: 'modified' as const,
    })),
    filesTruncated: true,
  });
  assert.equal(cappedFiles.filesLabel, '500 files changed');
  assert.equal(cappedFiles.filesTruncated, true);
  assert.equal(cappedFiles.fileTruncationNotice, 'Only the first 500 affected files are shown.');
});

/* ------------------------------------------------------------------ */
/* Existing / blocked states                                           */
/* ------------------------------------------------------------------ */

test('existing pull request labels include state, number and title', () => {
  assert.equal(
    existingPullLabel({
      number: 12,
      title: '  Fix the   handshake ',
      state: 'open',
      href: '/repos/o/r/pull/12',
    }),
    'Open pull request #12: Fix the handshake',
  );
  assert.equal(
    existingPullLabel({ number: 3, title: '', state: 'merged', href: '' }),
    'Merged pull request #3: Untitled pull request',
  );
  assert.equal(
    existingPullLabel({ number: 4, title: 'Legacy', state: 'closed', href: '' }),
    'Closed pull request #4: Legacy',
  );
});

test('existingPullHref prefers an app-relative link and otherwise builds one', () => {
  const pull = {
    number: 12,
    title: 'Fix',
    state: 'open' as const,
    href: '/repos/custom/repo/pull/12',
  };
  assert.equal(
    existingPullHref(pull, 'nimbus-labs', 'nimbus'),
    '/repos/custom/repo/pull/12',
  );
  assert.equal(
    existingPullHref({ ...pull, href: '' }, 'nimbus-labs', 'nimbus'),
    '/repos/nimbus-labs/nimbus/pull/12',
  );
  assert.equal(
    existingPullHref({ ...pull, href: 'https://evil.example/pull/12' }, 'nimbus-labs', 'nimbus'),
    '/repos/nimbus-labs/nimbus/pull/12',
  );
});

test('comparePullBlocker returns the server reason when a pull request cannot open', () => {
  const base = {
    existingPull: null,
    canOpenPullRequest: true,
    blockedReason: null,
    base: 'main',
    head: 'feature',
  };
  assert.equal(comparePullBlocker(base), null);
  assert.equal(
    comparePullBlocker({
      ...base,
      canOpenPullRequest: false,
      blockedReason: 'Choose two different branches to compare.',
    }),
    'Choose two different branches to compare.',
  );
  const existing = {
    number: 7,
    title: 'Existing',
    state: 'open' as const,
    href: '/repos/o/r/pull/7',
  };
  assert.equal(
    comparePullBlocker({
      ...base,
      canOpenPullRequest: false,
      existingPull: existing,
      blockedReason: null,
    }),
    'An open pull request already exists for main → feature.',
  );
  assert.equal(
    comparePullBlocker({ ...base, canOpenPullRequest: false, blockedReason: null }),
    'This comparison can’t be opened as a pull request.',
  );
});

test('compare file statuses reuse the commit labels/tones', () => {
  assert.equal(compareFileStatusMeta('added').label, 'Added');
  assert.equal(compareFileStatusMeta('modified').tone, 'warning');
  assert.equal(compareFileStatusMeta('unknown-thing').tone, 'muted');
});
