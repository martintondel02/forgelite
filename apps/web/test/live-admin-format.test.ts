import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adminUsersRange,
  buildAdminStats,
  clampAdminPage,
  normalizeAdminOverview,
  normalizeAdminRunnerList,
  normalizeAdminRunnerSummary,
  normalizeAdminUserList,
  normalizeAdminUserSummary,
  runnerStatusCounts,
  runnerStatusView,
} from '../src/live/admin/admin-format.ts';

/**
 * Pure admin mappers: defensive normalisation of the read contracts and the
 * counters/pagination descriptors the overview renders. No invented metrics.
 */

const OVERVIEW = {
  users: 12,
  repositories: 34,
  issues: 56,
  pullRequests: 7,
  activeRunners: 2,
  queuedJobs: 1,
  generatedAt: '2026-12-15T10:00:00.000Z',
};

test('normalizeAdminOverview zeroes invalid counters instead of inventing data', () => {
  assert.deepEqual(normalizeAdminOverview(OVERVIEW), OVERVIEW);
  const partial = normalizeAdminOverview({
    users: 3,
    repositories: -1,
    issues: 'many',
    activeRunners: Number.NaN,
    generatedAt: 42,
  });
  assert.deepEqual(partial, {
    users: 3,
    repositories: 0,
    issues: 0,
    pullRequests: 0,
    activeRunners: 0,
    queuedJobs: 0,
    generatedAt: '',
  });
  assert.equal(normalizeAdminOverview(null), null);
});

test('normalizeAdminUserSummary requires id/login and defaults the display name', () => {
  assert.equal(normalizeAdminUserSummary({ login: 'no-id' }), null);
  assert.deepEqual(
    normalizeAdminUserSummary({
      id: 3,
      login: ' elena-k ',
      fullName: '  ',
      email: null,
      isAdmin: true,
      active: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    }),
    {
      id: 3,
      login: 'elena-k',
      fullName: 'elena-k',
      isAdmin: true,
      active: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  );
});

test('normalizeAdminUserList falls back to items.length for a missing total', () => {
  const users = normalizeAdminUserList({
    items: [
      { id: 1, login: 'a', isAdmin: false, active: true, createdAt: '2026-01-01' },
      { id: 2, login: 'b', isAdmin: false, active: true, createdAt: '2026-01-01' },
    ],
    generatedAt: 'now',
  });
  assert.equal(users?.total, 2);
  assert.equal(users?.items.length, 2);
  assert.equal(normalizeAdminUserList({ items: null }), null);
  assert.equal(normalizeAdminUserList(null), null);
});

test('normalizeAdminRunnerSummary maps status and keeps labels/version nullable', () => {
  assert.equal(normalizeAdminRunnerSummary({ id: 1 }), null);
  assert.deepEqual(
    normalizeAdminRunnerSummary({
      id: 1,
      name: 'runner-a',
      status: 'bogus',
      labels: ['linux', 2],
      lastOnlineAt: '  ',
      version: '7.0.1',
    }),
    {
      id: 1,
      name: 'runner-a',
      status: 'unknown',
      labels: ['linux'],
      lastOnlineAt: null,
      version: '7.0.1',
    },
  );
});

test('normalizeAdminRunnerList rejects payloads without an items array', () => {
  assert.deepEqual(normalizeAdminRunnerList({ items: [], generatedAt: 'now' }), {
    items: [],
    generatedAt: 'now',
  });
  assert.equal(normalizeAdminRunnerList({ runners: [] }), null);
});

test('buildAdminStats maps every overview counter without fake trends', () => {
  const stats = buildAdminStats(OVERVIEW);
  assert.deepEqual(
    stats.map((stat) => [stat.id, stat.value]),
    [
      ['users', 12],
      ['repositories', 34],
      ['issues', 56],
      ['pull-requests', 7],
      ['runners', 2],
      ['queued-jobs', 1],
    ],
  );
  assert.equal(stats.find((stat) => stat.id === 'runners')?.tone, 'success');
  assert.equal(stats.find((stat) => stat.id === 'queued-jobs')?.tone, 'warning');

  const empty = buildAdminStats({
    users: 0,
    repositories: 0,
    issues: 0,
    pullRequests: 0,
    activeRunners: 0,
    queuedJobs: 0,
    generatedAt: 'now',
  });
  assert.equal(empty.find((stat) => stat.id === 'runners')?.tone, 'warning');
  assert.equal(empty.find((stat) => stat.id === 'queued-jobs')?.tone, 'default');
});

test('runner status labels map to the shared badge tones', () => {
  assert.deepEqual(runnerStatusView('online'), { label: 'Online', tone: 'success' });
  assert.deepEqual(runnerStatusView('offline'), { label: 'Offline', tone: 'danger' });
  assert.deepEqual(runnerStatusView('unknown'), { label: 'Unknown', tone: 'muted' });
  assert.deepEqual(
    runnerStatusCounts([
      { id: 1, name: 'a', status: 'online', labels: [], lastOnlineAt: null, version: null },
      { id: 2, name: 'b', status: 'offline', labels: [], lastOnlineAt: null, version: null },
      { id: 3, name: 'c', status: 'unknown', labels: [], lastOnlineAt: null, version: null },
    ]),
    { total: 3, online: 1, offline: 1, unknown: 1 },
  );
});

test('adminUsersRange clamps pages and reports a 1-based range', () => {
  assert.deepEqual(adminUsersRange(1, 20, 45), {
    start: 1,
    end: 20,
    page: 1,
    pageCount: 3,
  });
  assert.deepEqual(adminUsersRange(3, 20, 45), {
    start: 41,
    end: 45,
    page: 3,
    pageCount: 3,
  });
  assert.deepEqual(adminUsersRange(99, 20, 45), {
    start: 41,
    end: 45,
    page: 3,
    pageCount: 3,
  });
  assert.deepEqual(adminUsersRange(1, 20, 0), {
    start: 0,
    end: 0,
    page: 1,
    pageCount: 1,
  });
  assert.equal(clampAdminPage(-2, 3), 1);
  assert.equal(clampAdminPage(9, 3), 3);
  assert.equal(clampAdminPage(2, 0), 1);
});
