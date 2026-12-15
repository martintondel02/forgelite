import test from 'node:test';
import assert from 'node:assert/strict';
import type { IssueDetailModel } from '../src/live/issues/issue-adapter.ts';
import {
  addMetadataAssignee,
  applyMetadataDraft,
  buildMetadataPatch,
  collectAssigneeOptions,
  createMetadataBaseline,
  createMetadataDraft,
  formatMilestoneOption,
  isMetadataDirty,
  normalizeAssigneeInput,
  normalizeLabelOptions,
  normalizeMilestoneOptions,
  pickMetadataFieldErrors,
  removeMetadataAssignee,
  setMetadataMilestone,
  summarizeMetadataPatch,
  toggleMetadataAssignee,
  toggleMetadataLabel,
  type MetadataDraft,
} from '../src/live/issues/issue-metadata.ts';

/**
 * Pure issue-metadata editing rules: catalogue normalisation, draft/baseline
 * diffing (minimal PATCH bodies), selection helpers, assignee-derived options
 * and error/summary formatting. No DOM or network involved.
 */

const user = (login: string, name = ''): IssueDetailModel['author'] => ({
  login,
  name: name || login,
  initials: login.slice(0, 2).toUpperCase(),
  hue: 20,
});

function issueModel(overrides: Partial<IssueDetailModel> = {}): IssueDetailModel {
  return {
    id: 7,
    number: 7,
    title: 'QUIC handshake drops on resume',
    body: 'Resuming a session drops the stream after one RTT.',
    state: 'open',
    stateReason: null,
    author: user('kenji-s', 'Kenji Sato'),
    assignees: [user('priya-d', 'Priya Deshmukh')],
    labels: [
      { name: 'bug', color: '#f85149' },
      { name: 'transport', color: '#58a6ff' },
    ],
    commentsCount: 1,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-14T08:00:00.000Z',
    milestone: 'v0.5.0',
    comments: [
      {
        id: 55,
        author: user('elena-k', 'Elena Kovacs'),
        body: 'Reproduced with the loopback harness.',
        createdAt: '2026-12-11T09:30:00.000Z',
      },
    ],
    ...overrides,
  };
}

const milestones = [
  { id: 13, title: 'v0.5.0', state: 'open' as const },
  { id: 12, title: 'v0.4.3', state: 'closed' as const, dueOn: '2026-12-01' },
];

/* ------------------------------------------------------------------ */
/* Option normalisation                                                */
/* ------------------------------------------------------------------ */

test('normalizeLabelOptions drops malformed rows, de-duplicates and sorts', () => {
  const labels = normalizeLabelOptions([
    { id: 2, name: 'transport', color: '58a6ff', description: 'Networking' },
    { id: 2, name: 'transport duplicate', color: 'ffffff' },
    { id: 1, name: 'bug', color: 'abc' },
    { id: 3, name: 'broken-colour', color: '#zzzzzz' },
    { id: 0, name: 'bad-id', color: 'fff' },
    { id: 4, name: '   ' },
    { name: 'missing-id', color: 'fff' },
    null,
    'nope',
  ]);
  assert.deepEqual(
    labels.map((label) => [label.id, label.name, label.color]),
    [
      [3, 'broken-colour', '#8b949e'],
      [1, 'bug', '#abc'],
      [2, 'transport', '#58a6ff'],
    ],
  );
  assert.equal(labels[2]?.description, 'Networking');
});

test('normalizeLabelOptions accepts an items envelope', () => {
  const labels = normalizeLabelOptions({ items: [{ id: 9, name: 'infra', color: '56d4dd' }] });
  assert.deepEqual(
    labels.map((label) => label.name),
    ['infra'],
  );
});

test('normalizeMilestoneOptions sorts open first, then due date/title and dedupes', () => {
  const options = normalizeMilestoneOptions([
    { id: 12, title: 'v0.4.3', state: 'closed', dueOn: '2026-12-01' },
    { id: 14, title: 'Release 2026.12', state: 'open', dueOn: '2026-12-20' },
    { id: 13, title: 'v0.5.0', state: 'open' },
    { id: 13, title: 'v0.5.0 duplicate' },
    { id: 15, title: 'v0.5.0-rc', state: 'weird' },
    { id: 'nope', title: 'broken' },
  ]);
  assert.deepEqual(
    options.map((option) => [option.id, option.state]),
    [
      [14, 'open'],
      [13, 'open'],
      [15, 'open'],
      [12, 'closed'],
    ],
  );
  assert.equal(options[3]?.dueOn, '2026-12-01');
});

/* ------------------------------------------------------------------ */
/* Draft + diff                                                        */
/* ------------------------------------------------------------------ */

test('createMetadataDraft maps labels, assignees and the milestone id', () => {
  const draft = createMetadataDraft(issueModel(), milestones);
  assert.deepEqual(draft, {
    labels: ['bug', 'transport'],
    assignees: ['priya-d'],
    milestone: 13,
  });
});

test('baseline keeps the current milestone title when the catalogue lacks it', () => {
  const baseline = createMetadataBaseline(
    issueModel({ milestone: 'Mystery milestone' }),
    milestones,
  );
  assert.equal(baseline.milestone, null);
  assert.equal(baseline.milestoneTitle, 'Mystery milestone');
});

test('isMetadataDirty compares sets and the milestone id', () => {
  const baseline: MetadataDraft = {
    labels: ['bug', 'transport'],
    assignees: ['priya-d'],
    milestone: 13,
  };
  assert.equal(isMetadataDirty(baseline, { ...baseline, labels: ['transport', 'bug'] }), false);
  assert.equal(isMetadataDirty(baseline, { ...baseline, labels: ['bug'] }), true);
  assert.equal(isMetadataDirty(baseline, { ...baseline, milestone: null }), true);
  assert.equal(isMetadataDirty(baseline, { ...baseline, assignees: ['priya-d', 'elena-k'] }), true);
});

test('buildMetadataPatch returns null when nothing changed', () => {
  const baseline = createMetadataBaseline(issueModel(), milestones);
  const draft = createMetadataDraft(issueModel(), milestones);
  assert.equal(buildMetadataPatch(baseline, draft), null);
});

test('buildMetadataPatch sends only changed fields with sorted arrays', () => {
  const baseline = createMetadataBaseline(issueModel(), milestones);

  const labelsOnly = buildMetadataPatch(baseline, {
    ...baseline,
    labels: ['transport', 'bug', 'infra'],
  });
  assert.deepEqual(labelsOnly, { labels: ['bug', 'infra', 'transport'] });

  const assigneesOnly = buildMetadataPatch(baseline, {
    ...baseline,
    assignees: ['priya-d', 'elena-k'],
  });
  assert.deepEqual(assigneesOnly, { assignees: ['elena-k', 'priya-d'] });

  const milestoneCleared = buildMetadataPatch(baseline, { ...baseline, milestone: null });
  assert.deepEqual(milestoneCleared, { milestone: null });

  const combined = buildMetadataPatch(baseline, {
    labels: ['bug'],
    assignees: [],
    milestone: 12,
  });
  assert.deepEqual(combined, { labels: ['bug'], assignees: [], milestone: 12 });
});

test('editing back to the baseline collapses to an empty patch', () => {
  const baseline = createMetadataBaseline(issueModel(), milestones);
  let draft = toggleMetadataLabel(baseline, 'infra');
  draft = toggleMetadataAssignee(draft, 'elena-k');
  draft = setMetadataMilestone(draft, null);
  assert.notEqual(buildMetadataPatch(baseline, draft), null);

  draft = toggleMetadataLabel(draft, 'infra');
  draft = toggleMetadataAssignee(draft, 'elena-k');
  draft = setMetadataMilestone(draft, baseline.milestone);
  assert.equal(buildMetadataPatch(baseline, draft), null);
});

/* ------------------------------------------------------------------ */
/* Selection helpers                                                   */
/* ------------------------------------------------------------------ */

test('label/assignee toggles add and remove without mutating the input', () => {
  const draft: MetadataDraft = { labels: ['bug'], assignees: ['priya-d'], milestone: null };

  const withLabel = toggleMetadataLabel(draft, 'transport');
  assert.deepEqual(withLabel.labels, ['bug', 'transport']);
  assert.deepEqual(toggleMetadataLabel(withLabel, 'bug').labels, ['transport']);
  assert.deepEqual(draft.labels, ['bug']);

  const withAssignee = toggleMetadataAssignee(draft, 'elena-k');
  assert.deepEqual(withAssignee.assignees, ['priya-d', 'elena-k']);
  assert.deepEqual(addMetadataAssignee(withAssignee, 'elena-k'), withAssignee);
  assert.deepEqual(removeMetadataAssignee(withAssignee, 'priya-d').assignees, ['elena-k']);
  assert.deepEqual(setMetadataMilestone(draft, 13).milestone, 13);
  assert.deepEqual(setMetadataMilestone(draft, null).milestone, null);
});

test('normalizeAssigneeInput accepts Forgejo logins and strips a leading @', () => {
  assert.equal(normalizeAssigneeInput('elena-k'), 'elena-k');
  assert.equal(normalizeAssigneeInput('  @kenji.sato  '), 'kenji.sato');
  assert.equal(normalizeAssigneeInput('a'), 'a');
  assert.equal(normalizeAssigneeInput('a'.repeat(100)), 'a'.repeat(100));
  assert.equal(normalizeAssigneeInput(''), null);
  assert.equal(normalizeAssigneeInput('@'), null);
  assert.equal(normalizeAssigneeInput('two words'), null);
  assert.equal(normalizeAssigneeInput('-leading'), null);
  assert.equal(normalizeAssigneeInput('a'.repeat(101)), null);
  /* The client mirrors the BFF regex, which allows a trailing separator. */
  assert.equal(normalizeAssigneeInput('trailing-'), 'trailing-');
});

test('collectAssigneeOptions derives unique, sorted people from the issue', () => {
  const options = collectAssigneeOptions(issueModel(), {
    viewer: { login: 'martin-tondel', name: 'Martin Tondel' },
    selected: ['rafael-m', 'priya-d'],
  });
  assert.deepEqual(
    options.map((option) => option.login),
    ['elena-k', 'kenji-s', 'martin-tondel', 'priya-d', 'rafael-m'],
  );
  assert.equal(options.find((option) => option.login === 'rafael-m')?.name, 'rafael m');
});

/* ------------------------------------------------------------------ */
/* Presentation / errors                                               */
/* ------------------------------------------------------------------ */

test('formatMilestoneOption appends closed/due context', () => {
  assert.equal(formatMilestoneOption({ id: 13, title: 'v0.5.0', state: 'open' }), 'v0.5.0');
  assert.equal(
    formatMilestoneOption({ id: 14, title: 'Release 2026.12', state: 'open', dueOn: '2026-12-20' }),
    'Release 2026.12 · due 2026-12-20',
  );
  assert.equal(
    formatMilestoneOption({ id: 12, title: 'v0.4.3', state: 'closed', dueOn: '2026-12-01' }),
    'v0.4.3 (closed)',
  );
});

test('pickMetadataFieldErrors keeps only known metadata fields', () => {
  const errors = pickMetadataFieldErrors({
    labels: '  Unknown label “nope”. ',
    milestone: 'Milestone not found.',
    assignees: '   ',
    title: 'Not metadata',
  });
  assert.deepEqual(errors, {
    labels: 'Unknown label “nope”.',
    milestone: 'Milestone not found.',
  });
  assert.deepEqual(pickMetadataFieldErrors(undefined), {});
});

test('pickMetadataFieldErrors maps zod array-item paths back to their field', () => {
  const errors = pickMetadataFieldErrors({
    'assignees.0': 'The assignee login is not valid.',
    'labels.2': 'An issue can have at most 50 labels.',
    title: 'Not metadata',
  });
  assert.deepEqual(errors, {
    labels: 'An issue can have at most 50 labels.',
    assignees: 'The assignee login is not valid.',
  });
});

test('summarizeMetadataPatch phrases the saved fields for the toast', () => {
  assert.equal(
    summarizeMetadataPatch({ labels: ['bug'], assignees: ['elena-k'], milestone: null }),
    '1 label selected · 1 assignee selected · milestone cleared',
  );
  assert.equal(
    summarizeMetadataPatch({ labels: ['bug', 'transport'], milestone: 13 }),
    '2 labels selected · milestone updated',
  );
  assert.equal(summarizeMetadataPatch({}), 'Issue metadata saved');
});

test('applyMetadataDraft updates the issue model for the optimistic sidebar', () => {
  const updated = applyMetadataDraft(
    issueModel(),
    { labels: ['bug', 'infra'], assignees: ['kenji-s', 'new-person'], milestone: 12 },
    milestones,
  );
  assert.deepEqual(
    updated.labels.map((label) => label.name),
    ['bug', 'infra'],
  );
  assert.equal(updated.labels[1]?.color, '#8b949e');
  assert.deepEqual(
    updated.assignees.map((assignee) => assignee.login),
    ['kenji-s', 'new-person'],
  );
  assert.equal(updated.milestone, 'v0.4.3');
  assert.equal(applyMetadataDraft(issueModel(), { ...createMetadataDraft(issueModel(), milestones), milestone: null }, milestones).milestone, null);
});
