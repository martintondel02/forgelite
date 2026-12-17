import test from 'node:test';
import assert from 'node:assert/strict';
import { isLiveDashboardPath, isLiveServedPath } from '../src/live/config.ts';

/**
 * Route acceptance used by the OAuth `returnTo` clamp and deep-link handling.
 * Node 24 native test runner; `config.ts` guards `import.meta.env` so it is
 * importable outside Vite.
 */

test('dashboard paths are live-served', () => {
  for (const path of ['/', '', '/dashboard', '/dashboard/', '/index.html']) {
    assert.equal(isLiveDashboardPath(path), true, path);
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('pull request list and detail tabs are live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus/pulls',
    '/repos/nimbus-labs/nimbus/pulls/',
    '/repos/nimbus-labs/nimbus/pull/142',
    '/repos/nimbus-labs/nimbus/pull/142/conversation',
    '/repos/nimbus-labs/nimbus/pull/142/commits',
    '/repos/nimbus-labs/nimbus/pull/142/checks',
    '/repos/nimbus-labs/nimbus/pull/142/files',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('repository code tree and blob routes are live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus',
    '/repos/nimbus-labs/nimbus/',
    '/repos/nimbus-labs/nimbus/tree/main',
    '/repos/nimbus-labs/nimbus/tree/main/src/components',
    '/repos/nimbus-labs/nimbus/blob/main/src/App.tsx',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('issues list and detail are live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus/issues/',
    '/repos/nimbus-labs/nimbus/issues/42',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('actions list and run detail are live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus/actions',
    '/repos/nimbus-labs/nimbus/actions/',
    '/repos/nimbus-labs/nimbus/actions/runs/1234',
    '/repos/nimbus-labs/nimbus/actions/runs/abc-def',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('account settings sections backed by the BFF are live-served', () => {
  for (const path of ['/settings/profile', '/settings/profile/', '/settings/tokens']) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('the read-only admin overview is live-served', () => {
  for (const path of ['/admin/overview', '/admin/overview/']) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('repository webhook settings are live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus/settings/webhooks',
    '/repos/nimbus-labs/nimbus/settings/webhooks/',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('user profile routes are live-served', () => {
  for (const path of ['/users/elena-k', '/users/elena-k/']) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('the agents workspace is live-served', () => {
  for (const path of ['/agents', '/agents/']) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('repository creation, commit history, compare and general settings are live-served', () => {
  for (const path of [
    '/new',
    '/new/',
    '/repos/nimbus-labs/nimbus/commits',
    '/repos/nimbus-labs/nimbus/commits/',
    '/repos/nimbus-labs/nimbus/commit/deadbeef',
    '/repos/nimbus-labs/nimbus/commit/0123456789abcdef',
    '/repos/nimbus-labs/nimbus/compare',
    '/repos/nimbus-labs/nimbus/compare/',
    '/repos/nimbus-labs/nimbus/settings',
    '/repos/nimbus-labs/nimbus/settings/general',
  ]) {
    assert.equal(isLiveServedPath(path), true, path);
  }
});

test('unwired or malformed routes are not live-served', () => {
  for (const path of [
    '/repos/nimbus-labs/nimbus/actions/runs',
    '/repos/nimbus-labs/nimbus/issues/not-a-number',
    '/repos/nimbus-labs/nimbus/actions/runs/12/logs',
    '/repos/nimbus-labs/nimbus/pull/not-a-number',
    '/repos/nimbus-labs/nimbus/commits/extra',
    '/repos/nimbus-labs/nimbus/compare/extra',
    '/repos/nimbus-labs/nimbus/commit/',
    '/repos/nimbus-labs/nimbus/commit/a/b',
    '/repos/nimbus-labs/nimbus/settings/access',
    '/admin',
    '/admin/runners',
    '/admin/audit',
    '/settings',
    '/settings/appearance',
    '/settings/notifications',
    '/settings/tokens/7',
    '/users',
    '/users/',
    '/users/elena-k/settings',
    '/agents/tasks',
  ]) {
    assert.equal(isLiveServedPath(path), false, path);
  }
});
