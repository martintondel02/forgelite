import test from 'node:test';
import assert from 'node:assert/strict';
import type { NotificationItem } from '../src/live/command/notifications-api.ts';
import {
  filterNotifications,
  formatUnreadBadge,
  groupNotifications,
  notificationRepoLabel,
  subjectLabel,
  unreadCountOf,
} from '../src/live/command/notifications-format.ts';

const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function item(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: '1',
    unread: false,
    pinned: false,
    subjectType: 'Pull',
    title: 'transport: QUIC migration',
    repoFullName: 'nimbus-labs/nimbus',
    repoOwner: 'nimbus-labs',
    repoName: 'nimbus',
    href: '/repos/nimbus-labs/nimbus/pulls/142',
    updatedAt: new Date(NOW - HOUR).toISOString(),
    ...overrides,
  };
}

test('groupNotifications puts pinned threads first, then today, then earlier', () => {
  const groups = groupNotifications(
    [
      item({ id: 'earlier', updatedAt: new Date(NOW - 3 * 24 * HOUR).toISOString() }),
      item({ id: 'today-old', updatedAt: new Date(NOW - 5 * HOUR).toISOString() }),
      item({ id: 'pinned', pinned: true, updatedAt: new Date(NOW - 10 * 24 * HOUR).toISOString() }),
      item({ id: 'today-new', updatedAt: new Date(NOW - HOUR).toISOString() }),
    ],
    NOW,
  );

  assert.deepEqual(
    groups.map((group) => [group.key, group.label, group.items.map((entry) => entry.id)]),
    [
      ['pinned', 'Pinned', ['pinned']],
      ['today', 'Today', ['today-new', 'today-old']],
      ['earlier', 'Earlier', ['earlier']],
    ],
  );
});

test('groupNotifications omits empty groups', () => {
  const groups = groupNotifications([item({ id: 'only' })], NOW);
  assert.deepEqual(
    groups.map((group) => group.key),
    ['today'],
  );
});

test('groupNotifications treats invalid timestamps as older history', () => {
  const groups = groupNotifications([item({ id: 'broken', updatedAt: 'not-a-date' })], NOW);
  assert.equal(groups[0]?.key, 'earlier');
  assert.equal(groups[0]?.items[0]?.id, 'broken');
});

test('filterNotifications keeps unread only when asked', () => {
  const items = [
    item({ id: 'read', unread: false }),
    item({ id: 'unread', unread: true }),
  ];
  assert.deepEqual(
    filterNotifications(items, 'unread').map((entry) => entry.id),
    ['unread'],
  );
  assert.deepEqual(
    filterNotifications(items, 'all').map((entry) => entry.id),
    ['read', 'unread'],
  );
  /* The filter must not mutate the inbox snapshot from state. */
  assert.equal(items.length, 2);
});

test('subjectLabel maps Forgejo subject types and falls back safely', () => {
  assert.equal(subjectLabel('Pull'), 'Pull request');
  assert.equal(subjectLabel('pull_request'), 'Pull request');
  assert.equal(subjectLabel('MergeRequest'), 'Merge request');
  assert.equal(subjectLabel('Issue'), 'Issue');
  assert.equal(subjectLabel('Release'), 'Release');
  assert.equal(subjectLabel('Commit'), 'Commit');
  assert.equal(subjectLabel('Repository'), 'Repository');
  assert.equal(subjectLabel('unknown'), 'Notification');
  assert.equal(subjectLabel(''), 'Notification');
  assert.equal(subjectLabel('something-new'), 'Something-new');
});

test('notificationRepoLabel prefers the full name and tolerates missing repo data', () => {
  const base = item();
  assert.equal(notificationRepoLabel(base), 'nimbus-labs/nimbus');
  assert.equal(
    notificationRepoLabel(item({ repoFullName: null })),
    'nimbus-labs/nimbus',
  );
  assert.equal(
    notificationRepoLabel(item({ repoFullName: null, repoOwner: null, repoName: null })),
    'Forgejo',
  );
});

test('unread helpers cap the bell badge and phrase the accessible label', () => {
  const items = [item({ unread: true }), item({ unread: true }), item({ unread: false })];
  assert.equal(unreadCountOf(items), 2);
  assert.equal(formatUnreadBadge(0), '');
  assert.equal(formatUnreadBadge(-1), '');
  assert.equal(formatUnreadBadge(1), '1');
  assert.equal(formatUnreadBadge(9), '9');
  assert.equal(formatUnreadBadge(10), '9+');
  assert.equal(formatUnreadBadge(Number.NaN), '');
});
