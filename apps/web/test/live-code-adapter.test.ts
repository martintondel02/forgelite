import test from 'node:test';
import assert from 'node:assert/strict';
import type { FileResponse, RepoSummary, TreeEntry } from '@forgelite/shared';
import type { CodeBranchInfo, CodeTagInfo } from '../src/live/code/live-code-api.ts';
import {
  absoluteAppUrl,
  breadcrumbsForPath,
  codeHref,
  codeModeFromPathname,
  effectiveRef,
  encodeRepoPath,
  encodeRepoRef,
  entryKindLabel,
  errorCode,
  fileDisplayState,
  findReadmeEntry,
  formatFileSize,
  isMarkdownPath,
  isNotFoundError,
  languageLabel,
  lineCount,
  normalizeRepoPath,
  parentRepoPath,
  pathModeMismatch,
  rawFileUrl,
  readmeRank,
  repoRootHref,
  repoSurfaceHref,
  repoVisibility,
  sortBranches,
  sortTags,
  sortTreeEntries,
  splitRepoPath,
} from '../src/live/code/code-adapter.ts';

/** Node tests for the pure live-code explorer helpers. */

const repo: RepoSummary = {
  id: 1,
  owner: { login: 'nimbus-labs', type: 'organization', avatarUrl: '' },
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: null,
  private: false,
  empty: false,
  defaultBranch: 'main',
  htmlUrl: 'http://example.test/nimbus-labs/nimbus',
  cloneUrl: 'http://example.test/nimbus-labs/nimbus.git',
  sshUrl: 'ssh://git@example.test:2222/nimbus-labs/nimbus.git',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const file = (overrides: Partial<FileResponse> = {}): FileResponse => ({
  ref: 'main',
  commitSha: 'a'.repeat(40),
  path: 'src/index.ts',
  name: 'index.ts',
  size: 120,
  language: 'TypeScript',
  binary: false,
  truncated: false,
  content: 'export const answer = 42;\n',
  rawUrl: '/api/repos/nimbus-labs/nimbus/raw?ref=main&path=src%2Findex.ts',
  ...overrides,
});

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

test('normalizeRepoPath trims separators and drops traversal segments', () => {
  assert.equal(normalizeRepoPath(undefined), '');
  assert.equal(normalizeRepoPath(null), '');
  assert.equal(normalizeRepoPath('/docs//guide/./intro/'), 'docs/guide/intro');
  assert.equal(normalizeRepoPath('..\\..\\etc\\passwd'), 'etc/passwd');
  assert.equal(normalizeRepoPath('/'), '');
});

test('split and parent paths are canonical', () => {
  assert.deepEqual(splitRepoPath('/crates/nimbus-core/src'), ['crates', 'nimbus-core', 'src']);
  assert.deepEqual(splitRepoPath(''), []);
  assert.equal(parentRepoPath('a/b/c'), 'a/b');
  assert.equal(parentRepoPath('a'), '');
  assert.equal(parentRepoPath(''), '');
});

test('refs and paths encode safely for canonical routes', () => {
  assert.equal(encodeRepoRef('feature/quic'), 'feature%2Fquic');
  assert.equal(encodeRepoRef(' release/0.5 '), 'release%2F0.5');
  assert.equal(encodeRepoPath('docs/getting started.md'), 'docs/getting%20started.md');
  assert.equal(codeHref('nimbus-labs', 'nimbus', 'feature/quic', '', 'tree'), '/repos/nimbus-labs/nimbus/tree/feature%2Fquic');
  assert.equal(
    codeHref('nimbus labs', 'nimbus/ui', 'release/0.5', 'docs/getting started.md', 'blob'),
    '/repos/nimbus%20labs/nimbus%2Fui/blob/release%2F0.5/docs/getting%20started.md',
  );
});

test('mode is derived from canonical blob/tree URLs', () => {
  assert.equal(codeModeFromPathname('/repos/nimbus-labs/nimbus/blob/main/src/index.ts'), 'blob');
  assert.equal(codeModeFromPathname('/repos/nimbus-labs/nimbus/tree/main/docs'), 'tree');
  assert.equal(codeModeFromPathname('/repos/nimbus-labs/nimbus'), 'tree');
  assert.equal(codeModeFromPathname('/repos/nimbus-labs/nimbus/blob'), 'blob');
});

test('repository surface and root routes are canonical', () => {
  assert.equal(repoRootHref('nimbus-labs', 'nimbus'), '/repos/nimbus-labs/nimbus');
  assert.equal(repoSurfaceHref('nimbus-labs', 'nimbus', 'pulls'), '/repos/nimbus-labs/nimbus/pulls');
  assert.equal(repoSurfaceHref('nimbus-labs', 'nimbus', 'issues'), '/repos/nimbus-labs/nimbus/issues');
  assert.equal(repoSurfaceHref('nimbus-labs', 'nimbus', 'actions'), '/repos/nimbus-labs/nimbus/actions');
});

test('absolute raw URLs are origin-prefixed only once', () => {
  assert.equal(absoluteAppUrl('/api/x?y=1', 'https://app.test'), 'https://app.test/api/x?y=1');
  assert.equal(absoluteAppUrl('https://cdn.test/file', 'https://app.test'), 'https://cdn.test/file');
  assert.equal(
    rawFileUrl(file(), 'https://app.test'),
    'https://app.test/api/repos/nimbus-labs/nimbus/raw?ref=main&path=src%2Findex.ts',
  );
});

/* ------------------------------------------------------------------ */
/* Breadcrumbs                                                         */
/* ------------------------------------------------------------------ */

test('breadcrumbs mark the current crumb and link directories as trees', () => {
  const crumbs = breadcrumbsForPath('nimbus-labs', 'nimbus', 'feature/quic', 'crates/core/src/lib.rs', 'blob', 'nimbus');
  assert.deepEqual(
    crumbs.map((crumb) => [crumb.label, crumb.path, crumb.current]),
    [
      ['nimbus', '', false],
      ['crates', 'crates', false],
      ['core', 'crates/core', false],
      ['src', 'crates/core/src', false],
      ['lib.rs', 'crates/core/src/lib.rs', true],
    ],
  );
  assert.equal(crumbs[0]?.href, '/repos/nimbus-labs/nimbus/tree/feature%2Fquic');
  assert.match(crumbs[1]?.href ?? '', /\/tree\/feature%2Fquic\/crates$/);
  assert.match(crumbs[4]?.href ?? '', /\/blob\/feature%2Fquic\/crates\/core\/src\/lib\.rs$/);
});

test('breadcrumbs for the root are the current repository crumb', () => {
  const crumbs = breadcrumbsForPath('nimbus-labs', 'nimbus', 'main', '', 'tree');
  assert.equal(crumbs.length, 1);
  assert.equal(crumbs[0]?.current, true);
  assert.equal(crumbs[0]?.label, 'nimbus');
});

test('breadcrumbs keep directory mode for the last crumb in tree view', () => {
  const crumbs = breadcrumbsForPath('nimbus-labs', 'nimbus', 'main', 'docs/guides', 'tree');
  assert.equal(crumbs.at(-1)?.current, true);
  assert.match(crumbs.at(-1)?.href ?? '', /\/tree\/main\/docs\/guides$/);
});

/* ------------------------------------------------------------------ */
/* Refs and tree ordering                                              */
/* ------------------------------------------------------------------ */

const branch = (name: string, isProtected = false): CodeBranchInfo => ({
  name,
  sha: 'a'.repeat(40),
  isProtected,
  updatedAt: null,
});

test('effectiveRef prefers a trimmed requested ref, then the default branch', () => {
  assert.equal(effectiveRef(' feature/quic ', { defaultBranch: 'main' }), 'feature/quic');
  assert.equal(effectiveRef(undefined, { defaultBranch: 'develop' }), 'develop');
  assert.equal(effectiveRef('', { defaultBranch: '' }), 'main');
  assert.equal(effectiveRef(undefined, null), 'main');
});

test('sortBranches puts the default branch first and sorts the rest', () => {
  const sorted = sortBranches([branch('zeta'), branch('develop'), branch('main')], 'main');
  assert.deepEqual(sorted.map((entry) => entry.name), ['main', 'develop', 'zeta']);
  assert.equal((sorted[0] as CodeBranchInfo).isProtected, false);
});

test('sortTags orders newest first and unknown dates last', () => {
  const tag = (name: string, createdAt: string | null): CodeTagInfo => ({
    name,
    sha: 'a'.repeat(40),
    createdAt,
  });
  const sorted = sortTags([
    tag('old', '2026-01-01T00:00:00.000Z'),
    tag('new', '2026-12-01T00:00:00.000Z'),
    tag('unknown', null),
  ]);
  assert.deepEqual(sorted.map((entry) => entry.name), ['new', 'old', 'unknown']);
});

test('sortTreeEntries places directories before files and sorts by name', () => {
  const entry = (name: string, type: TreeEntry['type']): TreeEntry => ({
    name,
    path: name,
    type,
    size: type === 'dir' ? null : 10,
    sha: 'a'.repeat(40),
  });
  const sorted = sortTreeEntries([
    entry('src', 'dir'),
    entry('README.md', 'file'),
    entry('docs', 'dir'),
    entry('main.ts', 'file'),
  ]);
  assert.deepEqual(sorted.map((item) => item.name), ['docs', 'src', 'main.ts', 'README.md']);
});

/* ------------------------------------------------------------------ */
/* README                                                              */
/* ------------------------------------------------------------------ */

test('readmeRank recognises common readme names case-insensitively', () => {
  assert.equal(readmeRank('README.md'), 0);
  assert.equal(readmeRank('readme.markdown'), 1);
  assert.equal(readmeRank('Readme.rst'), 2);
  assert.equal(readmeRank('README.TXT'), 3);
  assert.equal(readmeRank('readme'), 4);
  assert.equal(readmeRank('README.adoc'), 5);
  assert.equal(readmeRank('CONTRIBUTING.md'), null);
  assert.equal(readmeRank('readme.md.bak'), null);
});

test('findReadmeEntry picks the highest-priority file and ignores directories', () => {
  const entry = (name: string, type: TreeEntry['type'] = 'file'): TreeEntry => ({
    name,
    path: name,
    type,
    size: type === 'dir' ? null : 10,
    sha: 'a'.repeat(40),
  });
  assert.equal(findReadmeEntry([entry('README.rst'), entry('README.md'), entry('README.md', 'dir')])?.name, 'README.md');
  assert.equal(findReadmeEntry([entry('src', 'dir'), entry('package.json')]), null);
  assert.equal(findReadmeEntry([]), null);
});

test('markdown paths are detected by extension', () => {
  assert.equal(isMarkdownPath('README.md'), true);
  assert.equal(isMarkdownPath('docs/design.MDX'), true);
  assert.equal(isMarkdownPath('notes.markdown'), true);
  assert.equal(isMarkdownPath('README.rst'), false);
});

/* ------------------------------------------------------------------ */
/* File display states and formatters                                  */
/* ------------------------------------------------------------------ */

test('fileDisplayState distinguishes code, empty, binary and truncated files', () => {
  assert.equal(fileDisplayState(file()), 'code');
  assert.equal(fileDisplayState(file({ content: '' })), 'empty');
  assert.equal(fileDisplayState(file({ binary: true, content: null })), 'binary');
  assert.equal(fileDisplayState(file({ truncated: true, content: null })), 'truncated');
  assert.equal(fileDisplayState(file({ content: null })), 'truncated');
});

test('formatFileSize and line count handle edge cases', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(3 * 1024 * 1024), '3.0 MB');
  assert.equal(formatFileSize(null), '—');
  assert.equal(lineCount('a\nb\n'), 2);
  assert.equal(lineCount(''), 0);
  assert.equal(lineCount(null), 0);
});

test('small labels fall back honestly', () => {
  assert.equal(languageLabel('TypeScript'), 'TypeScript');
  assert.equal(languageLabel(null), 'Plain text');
  assert.equal(languageLabel('  '), 'Plain text');
  assert.equal(entryKindLabel('dir'), 'Folder');
  assert.equal(entryKindLabel('file'), 'File');
  assert.equal(entryKindLabel('submodule'), 'Submodule');
  assert.deepEqual(repoVisibility(repo), { label: 'Public', tone: 'success' });
  assert.deepEqual(repoVisibility({ ...repo, private: true }), { label: 'Private', tone: 'muted' });
});

/* ------------------------------------------------------------------ */
/* Error classification                                                */
/* ------------------------------------------------------------------ */

test('not-found errors are recognised without importing the API client', () => {
  assert.equal(isNotFoundError({ status: 404, code: 'not_found' }), true);
  assert.equal(isNotFoundError({ status: 500 }), false);
  assert.equal(isNotFoundError(null), false);
  assert.equal(errorCode({ code: 'not_a_directory' }), 'not_a_directory');
  assert.equal(errorCode(new Error('boom')), null);
});

test('path/mode mismatches map to the mode that should be used', () => {
  assert.equal(pathModeMismatch({ status: 400, code: 'not_a_directory' }), 'file');
  assert.equal(pathModeMismatch({ status: 400, code: 'not_a_file' }), 'directory');
  assert.equal(pathModeMismatch({ status: 404, code: 'not_found' }), null);
  assert.equal(pathModeMismatch(null), null);
});
