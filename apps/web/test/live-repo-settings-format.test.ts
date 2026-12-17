import test from 'node:test';
import assert from 'node:assert/strict';
import type { RepoBranchSummary, RepoGeneralSettings } from '@opengit/shared';
import {
  REPO_DESCRIPTION_MAX_LENGTH,
  REPO_NAME_MAX_LENGTH,
  buildArchiveRepositoryRequest,
  buildCreateRepositoryRequest,
  buildRepoGeneralSettingsPatch,
  defaultRepoCreateDraft,
  generalSettingsDraft,
  hasRepoCreateDraftErrors,
  hasRepoGeneralSettingsFieldErrors,
  isRepoGeneralSettingsDirty,
  normalizeDeleteRepositoryResponse,
  normalizeOwner,
  normalizeRepoGeneralSettingsResponse,
  normalizeRepoOwnersResponse,
  normalizeRepoSummary,
  pickRepoCreateFieldErrors,
  pickRepoGeneralSettingsFieldErrors,
  repoBranchOptions,
  suggestSafeRepoName,
  validateDefaultBranch,
  validateDescription,
  validateRepoCreateDraft,
  validateRepoGeneralSettingsDraft,
  validateRepoName,
  validateWebsite,
  type RepoCreateDraft,
  type RepoGeneralSettingsDraft,
} from '../src/live/repos/repo-management-format.ts';

/**
 * Pure repository creation/general-settings helpers: name, branch, website
 * and description validation, draft/patch builders, dirty checks and API
 * error mapping. Node 24 native runner; no DOM or server.
 */

const SETTINGS: RepoGeneralSettings = {
  owner: 'nimbus-labs',
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: 'Nimbus control plane',
  website: 'https://nimbus.example.test',
  private: true,
  archived: false,
  defaultBranch: 'main',
  hasIssues: true,
  hasPullRequests: true,
  canAdmin: true,
  updatedAt: '2026-12-15T10:00:00.000Z',
};

const BRANCHES: RepoBranchSummary[] = [
  { name: 'main', sha: 'a'.repeat(40), isProtected: true, updatedAt: null },
  { name: 'trunk', sha: 'b'.repeat(40), isProtected: false, updatedAt: null },
];

test('validateRepoName accepts safe 1–100 character names and explains rejections', () => {
  for (const name of ['a', 'nimbus', 'Nimbus_2', 'my.repo-name', 'a'.repeat(REPO_NAME_MAX_LENGTH)]) {
    assert.equal(validateRepoName(name), undefined, `${name} should be valid`);
  }
  assert.match(validateRepoName('') ?? '', /Enter a repository name/);
  assert.match(validateRepoName('   ') ?? '', /Enter a repository name/);
  assert.match(validateRepoName('.') ?? '', /other than/);
  assert.match(validateRepoName('..') ?? '', /other than/);
  assert.match(validateRepoName('.hidden') ?? '', /Start the repository name/);
  assert.match(validateRepoName('_hidden') ?? '', /Start the repository name/);
  assert.match(validateRepoName('-hidden') ?? '', /Start the repository name/);
  assert.match(validateRepoName('has space') ?? '', /letters, numbers/);
  assert.match(validateRepoName('slash/name') ?? '', /letters, numbers/);
  assert.match(validateRepoName('emoji✨') ?? '', /letters, numbers/);
  assert.match(validateRepoName('a'.repeat(REPO_NAME_MAX_LENGTH + 1)) ?? '', /100 characters/);
});

test('suggestSafeRepoName repairs unsafe input and never exceeds the limit', () => {
  assert.equal(suggestSafeRepoName('My Repo!!'), 'My-Repo');
  assert.equal(suggestSafeRepoName('  --hello--world--  '), 'hello-world');
  assert.equal(suggestSafeRepoName('.hidden'), 'hidden');
  assert.equal(suggestSafeRepoName('_leading_'), 'leading');
  assert.equal(suggestSafeRepoName('!!!'), '');
  assert.equal(suggestSafeRepoName('..'), '');
  const long = suggestSafeRepoName('a'.repeat(120));
  assert.equal(long.length, REPO_NAME_MAX_LENGTH);
  assert.equal(validateRepoName(long), undefined);
});

test('validateDefaultBranch enforces git-safe branch names', () => {
  for (const branch of [
    'main',
    'trunk',
    'release/1.2',
    'feature/x-y_z@+',
    'a'.repeat(200),
  ]) {
    assert.equal(validateDefaultBranch(branch), undefined, `${branch} should be valid`);
  }
  assert.match(validateDefaultBranch('') ?? '', /Enter a default branch/);
  assert.match(validateDefaultBranch('-main') ?? '', /start with '-'/);
  assert.match(validateDefaultBranch('.main') ?? '', /start with '\.'/);
  assert.match(validateDefaultBranch('/main') ?? '', /start with '\/'/);
  assert.match(validateDefaultBranch('@') ?? '', /cannot be '@'/);
  assert.match(validateDefaultBranch('foo..bar') ?? '', /'\.\.'/);
  assert.match(validateDefaultBranch('foo//bar') ?? '', /'\/\/'/);
  assert.match(validateDefaultBranch('foo@{bar') ?? '', /'@\{'/);
  assert.match(validateDefaultBranch('foo/') ?? '', /end with '\/'/);
  assert.match(validateDefaultBranch('foo.') ?? '', /end with '\.'/);
  assert.match(validateDefaultBranch('foo.lock') ?? '', /end with '\.lock'/);
  assert.match(validateDefaultBranch('feature/.hidden') ?? '', /start with '\.'/);
  assert.match(validateDefaultBranch('feature/x.lock') ?? '', /end with '\.lock'/);
  assert.match(validateDefaultBranch('foo bar') ?? '', /letters, numbers/);
  assert.match(validateDefaultBranch('foo~bar') ?? '', /letters, numbers/);
  assert.match(validateDefaultBranch('a'.repeat(201)) ?? '', /200 characters/);
});

test('validateDescription enforces the 255 character limit', () => {
  assert.equal(validateDescription(''), undefined);
  assert.equal(validateDescription('a'.repeat(REPO_DESCRIPTION_MAX_LENGTH)), undefined);
  assert.match(
    validateDescription('a'.repeat(REPO_DESCRIPTION_MAX_LENGTH + 1)) ?? '',
    /255 characters/,
  );
});

test('validateWebsite accepts empty and full http(s) URLs only', () => {
  for (const website of [
    '',
    '   ',
    'https://example.com',
    'http://example.com/path?x=1',
    'https://sub.example.test:8443/a',
  ]) {
    assert.equal(validateWebsite(website), undefined, `${website} should be valid`);
  }
  const websitePrefix = 'https://example.com/';
  const maxWebsite = websitePrefix + 'a'.repeat(255 - websitePrefix.length);
  assert.equal(maxWebsite.length, 255);
  assert.equal(validateWebsite(maxWebsite), undefined);
  assert.match(validateWebsite('example.com') ?? '', /valid website URL/);
  assert.match(validateWebsite('ftp://example.com') ?? '', /http:\/\/ or https:\/\//);
  assert.match(validateWebsite('javascript:alert(1)') ?? '', /http:\/\/ or https:\/\//);
  assert.match(validateWebsite('https://exa mple.com') ?? '', /without spaces/);
  assert.match(validateWebsite('https://') ?? '', /valid website URL/);
  assert.match(validateWebsite('https://user:pass@example.com') ?? '', /without a username or password/);
  const tooLongWebsite = websitePrefix + 'a'.repeat(256 - websitePrefix.length);
  assert.match(validateWebsite(tooLongWebsite) ?? '', /255 characters/);
});

test('normalizeOwner trims and tolerates empty input', () => {
  assert.equal(normalizeOwner('  nimbus-labs  '), 'nimbus-labs');
  assert.equal(normalizeOwner(''), '');
  assert.equal(normalizeOwner(null), '');
  assert.equal(normalizeOwner(undefined), '');
});

test('default create draft is private, initialized with main', () => {
  assert.deepEqual(defaultRepoCreateDraft('octo'), {
    owner: 'octo',
    name: '',
    description: '',
    visibility: 'private',
    initialize: true,
    defaultBranch: 'main',
  });
});

test('buildCreateRepositoryRequest trims and omits empty optional fields', () => {
  const full: RepoCreateDraft = {
    owner: '  nimbus-labs ',
    name: ' nimbus ',
    description: ' A repo ',
    visibility: 'public',
    initialize: true,
    defaultBranch: ' trunk ',
  };
  assert.deepEqual(buildCreateRepositoryRequest(full), {
    owner: 'nimbus-labs',
    name: 'nimbus',
    description: 'A repo',
    private: false,
    autoInit: true,
    defaultBranch: 'trunk',
  });

  const empty = buildCreateRepositoryRequest({
    ...defaultRepoCreateDraft('octo'),
    name: 'nimbus',
    initialize: false,
    defaultBranch: '-ignored',
  });
  assert.deepEqual(empty, {
    owner: 'octo',
    name: 'nimbus',
    private: true,
    autoInit: false,
  });
});

test('validateRepoCreateDraft only validates the branch when initializing', () => {
  const base = defaultRepoCreateDraft('octo');
  const errors = validateRepoCreateDraft({
    ...base,
    owner: '   ',
    name: 'bad name',
    description: 'a'.repeat(REPO_DESCRIPTION_MAX_LENGTH + 1),
    defaultBranch: '-bad',
  });
  assert.match(errors.owner ?? '', /Choose an owner/);
  assert.ok(errors.name);
  assert.ok(errors.description);
  assert.ok(errors.defaultBranch);
  assert.equal(hasRepoCreateDraftErrors(errors), true);
  assert.equal(hasRepoCreateDraftErrors({}), false);

  const empty = validateRepoCreateDraft({
    ...base,
    name: 'nimbus',
    initialize: false,
    defaultBranch: '-ignored',
  });
  assert.deepEqual(empty, {});
});

test('pickRepoCreateFieldErrors maps aliases and folds unknown keys into a form notice', () => {
  const mapping = pickRepoCreateFieldErrors({
    owner: ' Cannot create here.',
    name: ' Already taken.',
    description: ' Too long.',
    default_branch: ' Bad branch.',
    private: ' Visibility rejected.',
    autoInit: ' Init rejected.',
    repo: ' Alias should not overwrite.',
  });
  assert.deepEqual(mapping.fields, {
    owner: 'Cannot create here.',
    name: 'Already taken.',
    description: 'Too long.',
    defaultBranch: 'Bad branch.',
  });
  assert.equal(mapping.form, 'Visibility rejected. Init rejected.');
  assert.deepEqual(pickRepoCreateFieldErrors(undefined), { fields: {} });
  assert.equal(pickRepoCreateFieldErrors({ repository: 'Taken.' }).fields.name, 'Taken.');
});

test('generalSettingsDraft and the patch builder only send changed fields', () => {
  const draft = generalSettingsDraft(SETTINGS);
  assert.deepEqual(draft, {
    description: 'Nimbus control plane',
    website: 'https://nimbus.example.test',
    private: true,
    defaultBranch: 'main',
    hasIssues: true,
    hasPullRequests: true,
  });
  assert.equal(isRepoGeneralSettingsDirty(SETTINGS, draft), false);
  assert.deepEqual(buildRepoGeneralSettingsPatch(SETTINGS, draft), {});

  const changed: RepoGeneralSettingsDraft = {
    ...draft,
    description: '  Updated description  ',
    website: ' https://new.example.test ',
    private: false,
    defaultBranch: 'trunk',
    hasIssues: false,
    hasPullRequests: false,
  };
  assert.deepEqual(buildRepoGeneralSettingsPatch(SETTINGS, changed), {
    description: 'Updated description',
    website: 'https://new.example.test',
    private: false,
    defaultBranch: 'trunk',
    hasIssues: false,
    hasPullRequests: false,
  });
  assert.equal(isRepoGeneralSettingsDirty(SETTINGS, changed), true);
});

test('clearing description and website sends null, not an empty string', () => {
  const draft = generalSettingsDraft(SETTINGS);
  assert.deepEqual(
    buildRepoGeneralSettingsPatch(SETTINGS, { ...draft, description: '   ', website: '' }),
    { description: null, website: null },
  );

  const emptySettings: RepoGeneralSettings = {
    ...SETTINGS,
    description: null,
    website: null,
  };
  assert.deepEqual(
    buildRepoGeneralSettingsPatch(emptySettings, generalSettingsDraft(emptySettings)),
    {},
  );
});

test('validateRepoGeneralSettingsDraft checks description, website and default branch', () => {
  const draft = generalSettingsDraft(SETTINGS);
  assert.deepEqual(validateRepoGeneralSettingsDraft(draft), {});

  const errors = validateRepoGeneralSettingsDraft({
    ...draft,
    description: 'a'.repeat(REPO_DESCRIPTION_MAX_LENGTH + 1),
    website: 'ftp://example.test',
    defaultBranch: 'bad branch',
  });
  assert.ok(errors.description);
  assert.ok(errors.website);
  assert.ok(errors.defaultBranch);
  assert.equal(hasRepoGeneralSettingsFieldErrors(errors), true);
  assert.equal(hasRepoGeneralSettingsFieldErrors({}), false);
});

test('buildArchiveRepositoryRequest builds the archive and unarchive PATCH bodies', () => {
  assert.deepEqual(buildArchiveRepositoryRequest(true), { archived: true });
  assert.deepEqual(buildArchiveRepositoryRequest(false), { archived: false });
});

test('repoBranchOptions always includes the current default and an unsaved selection', () => {
  assert.deepEqual(repoBranchOptions({ defaultBranch: 'main' }, BRANCHES), [
    'main',
    'trunk',
  ]);
  assert.deepEqual(repoBranchOptions({ defaultBranch: 'develop' }, []), ['develop']);
  assert.deepEqual(
    repoBranchOptions({ defaultBranch: 'main' }, [{ ...BRANCHES[0], name: 'trunk' }], 'feature/x'),
    ['main', 'trunk', 'feature/x'],
  );
});

test('pickRepoGeneralSettingsFieldErrors maps camelCase and snake_case keys', () => {
  const mapping = pickRepoGeneralSettingsFieldErrors({
    description: ' Too long. ',
    website: ' Not a URL. ',
    default_branch: ' Bad branch. ',
    private: ' Visibility rejected. ',
    has_issues: ' Issues rejected. ',
    hasPullRequests: ' Pull requests rejected. ',
    archived: ' Archive rejected. ',
    name: ' Rename rejected. ',
  });
  assert.deepEqual(mapping.fields, {
    description: 'Too long.',
    website: 'Not a URL.',
    defaultBranch: 'Bad branch.',
    visibility: 'Visibility rejected.',
    issues: 'Issues rejected.',
    pullRequests: 'Pull requests rejected.',
  });
  assert.equal(mapping.form, 'Archive rejected. Rename rejected.');
  assert.deepEqual(pickRepoGeneralSettingsFieldErrors(undefined), { fields: {} });
  assert.equal(pickRepoGeneralSettingsFieldErrors({ hasIssues: 'No.' }).fields.issues, 'No.');
});

test('settings normalisers tolerate missing optional fields and reject unreadable payloads', () => {
  const response = normalizeRepoGeneralSettingsResponse({
    settings: {
      owner: 'nimbus-labs',
      name: 'nimbus',
      private: false,
      canAdmin: true,
      defaultBranch: 'trunk',
    },
    branches: [
      { name: 'trunk', sha: 'abc', isProtected: true, updatedAt: null },
      { name: '', sha: 'bad' },
      null,
    ],
    generatedAt: '2026-12-15T10:01:00.000Z',
  });
  assert.ok(response);
  assert.equal(response?.settings.fullName, 'nimbus-labs/nimbus');
  assert.equal(response?.settings.private, false);
  assert.equal(response?.settings.canAdmin, true);
  assert.equal(response?.settings.defaultBranch, 'trunk');
  assert.equal(response?.settings.hasIssues, true);
  assert.equal(response?.settings.hasPullRequests, true);
  assert.equal(response?.branches.length, 1);
  assert.equal(response?.generatedAt, '2026-12-15T10:01:00.000Z');

  const partial = normalizeRepoGeneralSettingsResponse({
    settings: { owner: 'o', name: 'r' },
  });
  assert.ok(partial);
  assert.equal(partial?.settings.private, true);
  assert.equal(partial?.settings.archived, false);
  assert.equal(partial?.settings.canAdmin, false);
  assert.equal(partial?.settings.defaultBranch, 'main');
  assert.deepEqual(partial?.branches, []);

  assert.equal(normalizeRepoGeneralSettingsResponse({ settings: { name: 'r' } }), null);
  assert.equal(normalizeRepoGeneralSettingsResponse({ settings: null }), null);
  assert.equal(normalizeRepoGeneralSettingsResponse(null), null);
});

test('owner list normaliser accepts the envelope and a bare list', () => {
  const envelope = normalizeRepoOwnersResponse({
    items: [
      { login: 'elena-k', type: 'user', avatarUrl: '' },
      { login: 'nimbus-labs', type: 'organization', avatarUrl: 'x' },
      { login: '  ' },
      null,
    ],
    generatedAt: '2026-12-15T10:00:00.000Z',
  });
  assert.equal(envelope?.items.length, 2);
  assert.equal(envelope?.items[1]?.type, 'organization');
  assert.equal(envelope?.generatedAt, '2026-12-15T10:00:00.000Z');

  const bare = normalizeRepoOwnersResponse([{ login: 'octo' }]);
  assert.deepEqual(bare, {
    items: [{ login: 'octo', type: 'user', avatarUrl: '' }],
    generatedAt: '',
  });
  assert.equal(normalizeRepoOwnersResponse({ items: 'nope' }), null);
  assert.equal(normalizeRepoOwnersResponse({ owners: [] }), null);
});

test('repo summary and delete normalisers validate their core shapes', () => {
  const summary = normalizeRepoSummary({
    id: 7,
    owner: { login: 'nimbus-labs', type: 'organization' },
    name: 'nimbus',
  });
  assert.ok(summary);
  assert.equal(summary?.fullName, 'nimbus-labs/nimbus');
  assert.equal(summary?.private, true);
  assert.equal(summary?.defaultBranch, 'main');
  assert.equal(normalizeRepoSummary({ owner: { login: 'o' }, name: 'r' }), null);
  assert.equal(normalizeRepoSummary({ id: 1, name: 'r' }), null);

  assert.deepEqual(
    normalizeDeleteRepositoryResponse({ deleted: true, fullName: 'o/r' }),
    { deleted: true, fullName: 'o/r' },
  );
  assert.equal(normalizeDeleteRepositoryResponse({ fullName: 'o/r' }), null);
  assert.equal(normalizeDeleteRepositoryResponse(null), null);
});
