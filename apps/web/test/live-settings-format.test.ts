import test from 'node:test';
import assert from 'node:assert/strict';
import type { UserSettings } from '@forgelite/shared';
import {
  PROFILE_LIMITS,
  TOKEN_SCOPE_GROUPS,
  buildCreateTokenRequest,
  buildProfilePatch,
  draftFromSettings,
  hasProfileErrors,
  hasProfilePatch,
  isProfileDirty,
  isWebsiteInputValid,
  maskTokenValue,
  normalizeCreatedToken,
  normalizePersonalAccessToken,
  normalizeTokenList,
  normalizeUserSettings,
  pickProfileFieldErrors,
  sortTokens,
  tokenScopeLabel,
  tokenStats,
  validateProfileDraft,
  validateTokenDraft,
  visibleTokenScopes,
} from '../src/live/settings/settings-format.ts';

/**
 * Pure account-settings mappers: payload normalisation, minimal profile PATCH
 * construction and token helpers. No React, DOM or fetch involved.
 */

const SETTINGS: UserSettings = {
  login: 'elena-k',
  fullName: 'Elena Kovács',
  email: 'elena@example.test',
  bio: 'Distributed systems.',
  company: 'Nimbus Labs',
  location: 'Berlin',
  website: 'https://elena.example.test',
  avatarUrl: '',
};

test('normalizeUserSettings trims identity and tolerates missing optional fields', () => {
  const normalised = normalizeUserSettings({
    login: '  elena-k  ',
    fullName: 'Elena',
    email: '   ',
    bio: 3,
    avatarUrl: 'https://example.test/a.png',
  });
  assert.deepEqual(normalised, {
    login: 'elena-k',
    fullName: 'Elena',
    email: null,
    bio: '',
    location: '',
    website: '',
    avatarUrl: 'https://example.test/a.png',
  });
  assert.equal(normalizeUserSettings(null), null);
  assert.equal(normalizeUserSettings({ fullName: 'no login' }), null);
});

test('draftFromSettings exposes only the editable profile fields', () => {
  assert.deepEqual(draftFromSettings(SETTINGS), {
    fullName: 'Elena Kovács',
    bio: 'Distributed systems.',
    location: 'Berlin',
    website: 'https://elena.example.test',
  });
});

test('validateProfileDraft requires a full name and checks optional fields', () => {
  const base = draftFromSettings(SETTINGS);
  assert.deepEqual(validateProfileDraft(base), {});

  assert.match(validateProfileDraft({ ...base, fullName: ' ' }).fullName ?? '', /at least 2/);
  assert.match(
    validateProfileDraft({ ...base, fullName: 'x'.repeat(PROFILE_LIMITS.fullName + 1) }).fullName ??
      '',
    /under/,
  );
  assert.match(
    validateProfileDraft({ ...base, bio: 'x'.repeat(PROFILE_LIMITS.bio + 1) }).bio ?? '',
    /under/,
  );
  assert.match(validateProfileDraft({ ...base, website: 'not a url' }).website ?? '', /http/);
  assert.match(validateProfileDraft({ ...base, website: 'ftp://example.test' }).website ?? '', /http/);
  assert.equal(hasProfileErrors(validateProfileDraft({ ...base, fullName: '' })), true);
  assert.equal(hasProfileErrors(validateProfileDraft(base)), false);
});

test('website validation accepts http(s) URLs and bare domains only', () => {
  assert.equal(isWebsiteInputValid(''), true);
  assert.equal(isWebsiteInputValid('https://example.test/profile'), true);
  assert.equal(isWebsiteInputValid('http://example.test'), true);
  assert.equal(isWebsiteInputValid('example.test'), true);
  assert.equal(isWebsiteInputValid('example.test/path'), true);
  assert.equal(isWebsiteInputValid('ftp://example.test'), false);
  assert.equal(isWebsiteInputValid('two words.test'), false);
});

test('buildProfilePatch only includes fields the user changed, trimmed', () => {
  const draft = {
    ...draftFromSettings(SETTINGS),
    fullName: '  Elena Kovács ',
    location: '  Zurich ',
  };
  assert.deepEqual(buildProfilePatch(SETTINGS, draft), { location: 'Zurich' });
  assert.equal(isProfileDirty(SETTINGS, draft), true);

  const untouched = draftFromSettings(SETTINGS);
  assert.deepEqual(buildProfilePatch(SETTINGS, untouched), {});
  assert.equal(hasProfilePatch(buildProfilePatch(SETTINGS, untouched)), false);
  assert.equal(isProfileDirty(SETTINGS, untouched), false);
});

test('pickProfileFieldErrors keeps only known profile fields', () => {
  assert.deepEqual(
    pickProfileFieldErrors({
      fullName: 'Reserved.',
      website: 'Invalid URL.',
      email: 'Not editable.',
    }),
    { fullName: 'Reserved.', website: 'Invalid URL.' },
  );
  assert.deepEqual(pickProfileFieldErrors({ bio: '   ' }), {});
});

/* -------------------------------- Scopes ------------------------------ */

test('scope catalog uses unique Forgejo scope identifiers', () => {
  const ids = TOKEN_SCOPE_GROUPS.flatMap((group) => group.scopes.map((scope) => scope.id));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['read:repository', 'write:repository', 'read:user', 'all']) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(tokenScopeLabel('read:repository'), 'read:repository');
  assert.equal(tokenScopeLabel('custom:scope'), 'custom:scope');
});

test('buildCreateTokenRequest requires and dedupes explicit scopes', () => {
  assert.deepEqual(buildCreateTokenRequest({ name: '  CI key  ', scopes: [] }), {
    name: 'CI key',
    scopes: [],
  });
  assert.deepEqual(
    buildCreateTokenRequest({
      name: 'CI key',
      scopes: ['read:repository', 'read:repository', ' write:repository '],
    }),
    { name: 'CI key', scopes: ['read:repository', 'write:repository'] },
  );
});

test('validateTokenDraft enforces a name and at least one scope', () => {
  assert.deepEqual(validateTokenDraft({ name: 'CI key', scopes: ['read:repository'] }), {});
  assert.match(validateTokenDraft({ name: 'ab', scopes: ['read:repository'] }).name ?? '', /at least 3/);
  assert.match(
    validateTokenDraft({ name: 'x'.repeat(65), scopes: ['read:repository'] }).name ?? '',
    /under 64/,
  );
  assert.match(validateTokenDraft({ name: 'CI key', scopes: [] }).scopes ?? '', /at least one scope/i);
});

/* -------------------------------- Tokens ------------------------------ */

test('normalizePersonalAccessToken rejects unreadable rows and keeps lastUsedAt', () => {
  assert.equal(normalizePersonalAccessToken(null), null);
  assert.equal(normalizePersonalAccessToken({ name: 'no id' }), null);
  const token = normalizePersonalAccessToken({
    id: 7,
    name: 'CI',
    scopes: ['read:repository', 3],
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: '2026-01-02T00:00:00.000Z',
  });
  assert.deepEqual(token, {
    id: 7,
    name: 'CI',
    scopes: ['read:repository'],
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: '2026-01-02T00:00:00.000Z',
  });
});

test('normalizeTokenList accepts arrays and envelopes, sorts newest first', () => {
  const rows = [
    { id: 1, name: 'old', scopes: [], createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null },
    { id: 2, name: 'new', scopes: [], createdAt: '2026-02-01T00:00:00.000Z', lastUsedAt: null },
  ];
  assert.deepEqual(
    normalizeTokenList(rows)?.map((token) => token.name),
    ['new', 'old'],
  );
  assert.deepEqual(
    normalizeTokenList({ items: rows })?.map((token) => token.name),
    ['new', 'old'],
  );
  assert.equal(normalizeTokenList({ items: 'nope' }), null);
  assert.equal(normalizeTokenList(null), null);
  assert.equal(sortTokens([]).length, 0);
});

test('normalizeCreatedToken requires both the value and its metadata', () => {
  const token = {
    id: 7,
    name: 'CI',
    scopes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: null,
  };
  assert.deepEqual(normalizeCreatedToken({ token: 'flt_pat_x', accessToken: token }), {
    token: 'flt_pat_x',
    accessToken: token,
  });
  assert.equal(normalizeCreatedToken({ accessToken: token }), null);
  assert.equal(normalizeCreatedToken({ token: 'x' }), null);
});

test('tokenStats and visibleTokenScopes summarise the list', () => {
  const tokens = [
    {
      id: 1,
      name: 'a',
      scopes: ['read:repository', 'write:repository'],
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: '2026-01-02T00:00:00.000Z',
    },
    {
      id: 2,
      name: 'b',
      scopes: ['read:user'],
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: null,
    },
  ];
  assert.deepEqual(tokenStats(tokens), { total: 2, scopes: 3, used: 1 });
  assert.deepEqual(visibleTokenScopes(tokens[0]!.scopes, 1), {
    visible: ['read:repository'],
    hidden: 1,
  });
  assert.deepEqual(visibleTokenScopes([], 4), { visible: [], hidden: 0 });
});

test('maskTokenValue never exposes a full short token', () => {
  const masked = maskTokenValue('flt_pat_1234567890abcdef');
  assert.match(masked, /^flt_pat_/);
  assert.ok(!masked.includes('1234567890abcdef'));
  assert.equal(maskTokenValue('short'), '•'.repeat(8));
});
