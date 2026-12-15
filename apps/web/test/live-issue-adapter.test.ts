import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  ForgeLiteUser,
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueSummary,
} from '@forgelite/shared';
import {
  closedEventLabel,
  collectIssueUsersFromDetail,
  collectIssueUsersFromSummaries,
  collectLabelOptions,
  issueHref,
  issueStateLabel,
  issuesHref,
  mapIssueActor,
  mapIssueDetail,
  mapIssueSummary,
  mapViewer,
  mergeIssuePages,
  normalizeLabelColor,
  sortIssueRows,
  type IssueRowModel,
} from '../src/live/issues/issue-adapter.ts';

/**
 * Node 24 native tests for the pure issue adapter. The adapter is the only
 * module that knows both the BFF contract and the view models, so these tests
 * cover actor/label/date mapping, user-registration collection, list merging
 * and ordering, and the canonical route helpers.
 */

const actor = (login: string, name = '', avatarUrl = ''): IssueActor => ({
  login,
  name,
  avatarUrl,
});

const baseSummary = (overrides: Partial<IssueSummary> = {}): IssueSummary => ({
  id: 101,
  number: 7,
  title: 'QUIC handshake drops on resume',
  body: 'Resuming a session drops the stream after one RTT.',
  state: 'open',
  stateReason: null,
  author: actor('kenji-s', 'Kenji Sato', 'https://git.example.com/avatars/kenji'),
  assignees: ['priya-d'],
  labels: [
    { name: 'bug', color: 'ff8800' },
    { name: 'transport', color: '#3178c6' },
  ],
  commentsCount: 2,
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-14T08:00:00.000Z',
  milestone: null,
  ...overrides,
});

const baseComment = (overrides: Partial<IssueComment> = {}): IssueComment => ({
  id: 55,
  author: actor('priya-d', 'Priya Deshmukh', 'https://git.example.com/avatars/priya'),
  body: 'I can reproduce this with the loopback harness.',
  createdAt: '2026-12-11T09:30:00.000Z',
  ...overrides,
});

function baseDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    ...baseSummary(),
    comments: [
      baseComment(),
      baseComment({
        id: 56,
        author: actor('elena-k', 'Elena Kovacs'),
        body: 'Thanks — tracking against #118.',
        createdAt: '2026-12-12T11:00:00.000Z',
      }),
    ],
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* People mapping                                                      */
/* ------------------------------------------------------------------ */

test('mapIssueActor keeps the real avatar and falls back to the login for the name', () => {
  const user = mapIssueActor(actor('kenji-s', '', 'https://git.example.com/avatars/kenji'));
  assert.equal(user.login, 'kenji-s');
  assert.equal(user.name, 'kenji-s');
  assert.equal(user.avatarUrl, 'https://git.example.com/avatars/kenji');
  assert.equal(user.initials, 'KE');
  assert.equal(typeof user.hue, 'number');
  assert.ok(user.hue >= 0 && user.hue < 360);

  const named = mapIssueActor(actor('elena-k', 'Elena Kovacs'));
  assert.equal(named.name, 'Elena Kovacs');
  assert.equal(named.initials, 'EK');
  assert.equal(named.avatarUrl, undefined);
});

test('mapViewer maps the signed-in BFF user', () => {
  const sessionUser: ForgeLiteUser = {
    login: 'martin-tondel',
    name: 'Martin Tondel',
    email: 'martin@example.com',
    avatarUrl: '',
    isAdmin: false,
  };
  const viewer = mapViewer(sessionUser);
  assert.equal(viewer.login, 'martin-tondel');
  assert.equal(viewer.name, 'Martin Tondel');
  assert.equal(viewer.email, 'martin@example.com');
  assert.equal(viewer.avatarUrl, undefined);
  assert.equal(viewer.initials, 'MT');
});

/* ------------------------------------------------------------------ */
/* Labels and issues                                                   */
/* ------------------------------------------------------------------ */

test('normalizeLabelColor accepts Forgejo colours and falls back safely', () => {
  assert.equal(normalizeLabelColor('ff8800'), '#ff8800');
  assert.equal(normalizeLabelColor('#3178c6'), '#3178c6');
  assert.equal(normalizeLabelColor('abc'), '#abc');
  assert.equal(normalizeLabelColor(''), '#8b949e');
  assert.equal(normalizeLabelColor(undefined), '#8b949e');
  assert.equal(normalizeLabelColor('not-a-colour'), '#8b949e');
});

test('mapIssueSummary maps the full row model', () => {
  const row = mapIssueSummary(baseSummary());
  assert.equal(row.id, 101);
  assert.equal(row.number, 7);
  assert.equal(row.state, 'open');
  assert.equal(row.stateReason, null);
  assert.equal(row.author.login, 'kenji-s');
  assert.equal(row.author.avatarUrl, 'https://git.example.com/avatars/kenji');
  assert.deepEqual(row.assignees.map((user) => user.login), ['priya-d']);
  assert.equal(row.assignees[0]?.name, 'priya d');
  assert.deepEqual(row.labels, [
    { name: 'bug', color: '#ff8800' },
    { name: 'transport', color: '#3178c6' },
  ]);
  assert.equal(row.commentsCount, 2);
  assert.equal(row.milestone, null);
  assert.equal('closedAt' in row, false);
});

test('mapIssueSummary keeps closedAt and milestone when present', () => {
  const row = mapIssueSummary(
    baseSummary({
      state: 'closed',
      stateReason: 'completed',
      closedAt: '2026-12-13T12:00:00.000Z',
      milestone: 'v0.5 transport',
    }),
  );
  assert.equal(row.state, 'closed');
  assert.equal(row.stateReason, 'completed');
  assert.equal(row.closedAt, '2026-12-13T12:00:00.000Z');
  assert.equal(row.milestone, 'v0.5 transport');
});

test('mapIssueDetail maps comments and trusts the detail timeline length', () => {
  const detail = mapIssueDetail(baseDetail({ commentsCount: 9 }));
  assert.equal(detail.comments.length, 2);
  assert.equal(detail.commentsCount, 2);
  assert.equal(detail.comments[0]?.author.login, 'priya-d');
  assert.equal(detail.comments[0]?.body, 'I can reproduce this with the loopback harness.');
  assert.equal(detail.comments[1]?.author.login, 'elena-k');
});

/* ------------------------------------------------------------------ */
/* Live-user registration helpers                                      */
/* ------------------------------------------------------------------ */

test('collectIssueUsersFromSummaries dedupes authors and assignees', () => {
  const users = collectIssueUsersFromSummaries([
    baseSummary(),
    baseSummary({
      id: 102,
      number: 8,
      author: actor('priya-d', 'Priya Deshmukh', 'https://git.example.com/avatars/priya'),
      assignees: ['kenji-s', 'elena-k'],
    }),
  ]);
  const logins = users.map((user) => user.login);
  assert.deepEqual(logins.sort(), ['elena-k', 'kenji-s', 'priya-d']);
  const kenji = users.find((user) => user.login === 'kenji-s');
  assert.equal(kenji?.avatarUrl, 'https://git.example.com/avatars/kenji');
  const priya = users.find((user) => user.login === 'priya-d');
  assert.equal(priya?.avatarUrl, 'https://git.example.com/avatars/priya');
  const elena = users.find((user) => user.login === 'elena-k');
  assert.equal(elena?.name, 'elena k');
});

test('collectIssueUsersFromDetail includes comment authors', () => {
  const users = collectIssueUsersFromDetail(baseDetail());
  assert.deepEqual(
    users.map((user) => user.login).sort(),
    ['elena-k', 'kenji-s', 'priya-d'],
  );
});

/* ------------------------------------------------------------------ */
/* List merging, sorting and label options                             */
/* ------------------------------------------------------------------ */

const row = (number: number, createdAt: string, commentsCount: number): IssueRowModel =>
  mapIssueSummary(
    baseSummary({
      id: number,
      number,
      createdAt,
      commentsCount,
      title: `Issue ${number}`,
    }),
  );

test('mergeIssuePages appends only issues that are not loaded yet', () => {
  const first = [row(1, '2026-12-01T00:00:00.000Z', 0), row(2, '2026-12-02T00:00:00.000Z', 1)];
  const second = [row(2, '2026-12-02T00:00:00.000Z', 1), row(3, '2026-12-03T00:00:00.000Z', 2)];
  const merged = mergeIssuePages(first, second);
  assert.deepEqual(merged.map((entry) => entry.number), [1, 2, 3]);
});

test('sortIssueRows orders by newest, oldest and comment count', () => {
  const rows = [
    row(1, '2026-12-01T00:00:00.000Z', 5),
    row(3, '2026-12-03T00:00:00.000Z', 1),
    row(2, '2026-12-02T00:00:00.000Z', 9),
  ];
  assert.deepEqual(sortIssueRows(rows, 'newest').map((entry) => entry.number), [3, 2, 1]);
  assert.deepEqual(sortIssueRows(rows, 'oldest').map((entry) => entry.number), [1, 2, 3]);
  assert.deepEqual(sortIssueRows(rows, 'comments').map((entry) => entry.number), [2, 1, 3]);
  /* The input array is never mutated. */
  assert.deepEqual(rows.map((entry) => entry.number), [1, 3, 2]);
});

test('sortIssueRows tolerates unparsable timestamps', () => {
  const rows = [row(1, 'not-a-date', 0), row(2, '2026-12-02T00:00:00.000Z', 0)];
  assert.deepEqual(sortIssueRows(rows, 'newest').map((entry) => entry.number), [2, 1]);
});

test('collectLabelOptions dedupes labels, sorts them and keeps the active filter', () => {
  const rows = [
    mapIssueSummary(
      baseSummary({
        labels: [
          { name: 'transport', color: '3178c6' },
          { name: 'bug', color: 'ff8800' },
        ],
      }),
    ),
    mapIssueSummary(
      baseSummary({
        id: 103,
        number: 9,
        labels: [{ name: 'bug', color: 'ff8800' }],
      }),
    ),
  ];
  assert.deepEqual(collectLabelOptions(rows), [
    { name: 'bug', color: '#ff8800' },
    { name: 'transport', color: '#3178c6' },
  ]);
  assert.deepEqual(collectLabelOptions(rows, 'needs-design'), [
    { name: 'needs-design', color: '#8b949e' },
    { name: 'bug', color: '#ff8800' },
    { name: 'transport', color: '#3178c6' },
  ]);
});

/* ------------------------------------------------------------------ */
/* Routes and copy                                                     */
/* ------------------------------------------------------------------ */

test('issue route helpers encode owner and repo', () => {
  assert.equal(issuesHref('nimbus labs', 'nimbus/ui'), '/repos/nimbus%20labs/nimbus%2Fui/issues');
  assert.equal(issueHref('nimbus-labs', 'nimbus', 142), '/repos/nimbus-labs/nimbus/issues/142');
});

test('state helpers produce honest labels', () => {
  assert.equal(issueStateLabel('open'), 'Open');
  assert.equal(issueStateLabel('closed'), 'Closed');
  assert.equal(closedEventLabel(null), 'Issue closed');
  assert.equal(closedEventLabel('completed'), 'Issue closed as completed');
  assert.equal(closedEventLabel('not_planned'), 'Issue closed as not planned');
});
