import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowJob, WorkflowRunSummary, WorkflowStep } from '@forgelite/shared';
import {
  actionsHref,
  defaultJobId,
  describeEvent,
  describeJobStatus,
  describeRunStatus,
  describeStepStatus,
  emptyJobListGuide,
  emptyRunListGuide,
  formatDurationMs,
  formatJobDuration,
  formatRunDuration,
  formatStepDuration,
  isActiveRunStatus,
  logFileName,
  logTruncationNotice,
  pageCount,
  runDisplayTitle,
  runDurationMs,
  runHref,
  sanitizeFilePart,
} from '../src/live/actions/format.ts';

/**
 * Pure Actions mappers: status/conclusion presentation, duration math, empty
 * guidance and SPA URL building. Fixed `now` values keep duration assertions
 * deterministic.
 */

const NOW = Date.parse('2026-01-02T12:00:00.000Z');

function runSummary(overrides: Partial<WorkflowRunSummary> = {}): WorkflowRunSummary {
  return {
    id: 1849,
    number: 1849,
    workflow: 'ci.yml',
    title: 'fix(raft): avoid stepping down during partition heal',
    branch: 'fix/raft-partition-heal',
    sha: '0123456789abcdef0123456789abcdef01234567',
    shortSha: '0123456',
    event: 'push',
    actor: { login: 'bob', name: 'Bob Example', avatarUrl: '' },
    status: 'completed',
    conclusion: 'success',
    createdAt: '2026-01-02T03:04:05.000Z',
    durationMs: 134_000,
    attempt: 1,
    htmlUrl: 'https://git.example.test/acme/proj/actions/runs/1849',
    ...overrides,
  };
}

function step(number: number, overrides: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    number,
    name: `step ${number}`,
    status: 'completed',
    conclusion: 'success',
    startedAt: '2026-01-02T11:59:00.000Z',
    stoppedAt: '2026-01-02T11:59:14.000Z',
    ...overrides,
  };
}

function job(overrides: Partial<WorkflowJob> = {}): WorkflowJob {
  return {
    id: 1,
    runId: 1849,
    name: 'build',
    status: 'completed',
    conclusion: 'success',
    attempt: 1,
    runner: 'ubuntu-latest',
    needs: [],
    startedAt: '2026-01-02T11:59:00.000Z',
    stoppedAt: '2026-01-02T11:59:14.000Z',
    htmlUrl: 'https://git.example.test/acme/proj/actions/runs/1849/jobs/1',
    steps: [step(1)],
    ...overrides,
  };
}

/* --------------------------- Status mapping -------------------------- */

test('active lifecycle statuses map to muted/info badges and stay pollable', () => {
  assert.deepEqual(describeRunStatus('queued', null), {
    label: 'Queued',
    tone: 'muted',
    icon: 'queued',
    busy: false,
    active: true,
  });
  assert.deepEqual(describeRunStatus('waiting', null), {
    label: 'Waiting',
    tone: 'muted',
    icon: 'waiting',
    busy: false,
    active: true,
  });
  assert.deepEqual(describeRunStatus('in_progress', null), {
    label: 'In progress',
    tone: 'info',
    icon: 'in-progress',
    busy: true,
    active: true,
  });
  assert.deepEqual(describeRunStatus('running', null), {
    label: 'Running',
    tone: 'info',
    icon: 'in-progress',
    busy: true,
    active: true,
  });
  for (const status of ['queued', 'waiting', 'in_progress', 'running'] as const) {
    assert.equal(isActiveRunStatus(status), true);
  }
  for (const status of ['completed', 'cancelled', 'blocked', 'unknown'] as const) {
    assert.equal(isActiveRunStatus(status), false);
  }
});

test('terminal conclusions map to the right badge tone and label', () => {
  const cases = [
    ['success', 'Success', 'success', 'success'],
    ['failure', 'Failure', 'danger', 'failure'],
    ['cancelled', 'Cancelled', 'warning', 'cancelled'],
    ['skipped', 'Skipped', 'muted', 'skipped'],
    ['timed_out', 'Timed out', 'danger', 'failure'],
    ['action_required', 'Action required', 'warning', 'action-required'],
  ] as const;
  for (const [conclusion, label, tone, icon] of cases) {
    const view = describeRunStatus('completed', conclusion);
    assert.equal(view.label, label);
    assert.equal(view.tone, tone);
    assert.equal(view.icon, icon);
    assert.equal(view.active, false);
  }
  assert.equal(describeRunStatus('completed', null).label, 'Completed');
  assert.equal(describeRunStatus('completed', null).tone, 'muted');
  assert.equal(describeRunStatus('cancelled', 'cancelled').label, 'Cancelled');
  assert.equal(describeRunStatus('blocked', null).label, 'Blocked');
  assert.equal(describeRunStatus('blocked', null).active, false);
  assert.equal(describeRunStatus('unknown', null).label, 'Unknown');
});

test('job and step status use the same mapping as runs', () => {
  assert.deepEqual(describeJobStatus(job({ status: 'in_progress', conclusion: null })), {
    label: 'In progress',
    tone: 'info',
    icon: 'in-progress',
    busy: true,
    active: true,
  });
  assert.deepEqual(describeStepStatus(step(2, { conclusion: 'failure' })), {
    label: 'Failure',
    tone: 'danger',
    icon: 'failure',
    busy: false,
    active: false,
  });
});

test('event mapping labels raw Forgejo events and never invents a name', () => {
  assert.deepEqual(describeEvent('pull_request'), { label: 'pull_request', icon: 'pull-request' });
  assert.deepEqual(describeEvent('workflow_dispatch'), {
    label: 'workflow_dispatch',
    icon: 'dispatch',
  });
  assert.deepEqual(describeEvent(''), { label: 'unknown', icon: 'activity' });
  assert.deepEqual(describeEvent('deployment_status'), {
    label: 'deployment_status',
    icon: 'activity',
  });
});

/* ----------------------------- Durations ----------------------------- */

test('formatDurationMs renders compact, human durations', () => {
  assert.equal(formatDurationMs(null), '—');
  assert.equal(formatDurationMs(undefined), '—');
  assert.equal(formatDurationMs(-1), '—');
  assert.equal(formatDurationMs(Number.NaN), '—');
  assert.equal(formatDurationMs(0), '0ms');
  assert.equal(formatDurationMs(950), '950ms');
  assert.equal(formatDurationMs(14_000), '14s');
  assert.equal(formatDurationMs(134_000), '2m 14s');
  assert.equal(formatDurationMs(3_754_000), '1h 02m');
});

test('active runs count up from their start while completed runs use durationMs', () => {
  const active = runSummary({
    status: 'in_progress',
    conclusion: null,
    durationMs: null,
    startedAt: new Date(NOW - 60_000).toISOString(),
  });
  assert.equal(runDurationMs(active, NOW), 60_000);
  assert.equal(formatRunDuration(active, NOW), '1m 00s');

  const completed = runSummary({ durationMs: 134_000 });
  assert.equal(formatRunDuration(completed, NOW), '2m 14s');

  const queued = runSummary({
    status: 'queued',
    conclusion: null,
    durationMs: null,
    startedAt: undefined,
  });
  assert.equal(formatRunDuration(queued, NOW), 'waiting');

  const withoutDuration = runSummary({
    durationMs: null,
    startedAt: '2026-01-02T11:00:00.000Z',
    stoppedAt: '2026-01-02T11:02:14.000Z',
  });
  assert.equal(runDurationMs(withoutDuration, NOW), 134_000);
});

test('jobs and steps derive durations from their timestamps', () => {
  assert.equal(formatJobDuration(job(), NOW), '14s');
  assert.equal(
    formatJobDuration(
      job({ status: 'in_progress', conclusion: null, stoppedAt: undefined, startedAt: new Date(NOW - 90_000).toISOString() }),
      NOW,
    ),
    '1m 30s',
  );
  assert.equal(
    formatJobDuration(job({ status: 'queued', conclusion: null, startedAt: undefined, stoppedAt: undefined }), NOW),
    'waiting',
  );
  assert.equal(formatStepDuration(step(1), NOW), '14s');
  assert.equal(
    formatStepDuration(step(1, { startedAt: undefined, stoppedAt: undefined }), NOW),
    '—',
  );
});

/* ------------------------- Selection, paging ------------------------- */

test('defaultJobId prefers the first failed job, then the first job', () => {
  const jobs = [
    job({ id: 10, name: 'build', conclusion: 'success' }),
    job({ id: 11, name: 'test', conclusion: 'failure' }),
    job({ id: 12, name: 'deploy', conclusion: 'skipped' }),
  ];
  assert.equal(defaultJobId(jobs), 11);
  assert.equal(defaultJobId([job({ id: 10, conclusion: 'success' })]), 10);
  assert.equal(
    defaultJobId([job({ id: 10, conclusion: 'timed_out' }), job({ id: 11, conclusion: 'success' })]),
    10,
  );
  assert.equal(defaultJobId([]), null);
});

test('pageCount never drops below one page', () => {
  assert.equal(pageCount(0, 20), 1);
  assert.equal(pageCount(20, 20), 1);
  assert.equal(pageCount(21, 20), 2);
  assert.equal(pageCount(1849, 20), 93);
  assert.equal(pageCount(1849, 0), 1);
});

/* -------------------------- Empty guidance --------------------------- */

test('empty run list guidance names the three likely causes without inventing state', () => {
  const guidance = emptyRunListGuide();
  assert.match(guidance.title, /No workflow runs yet/);
  assert.match(guidance.body, /push, pull request, schedule or manual dispatch/);
  const labels = guidance.checks.map((check) => check.label).join(' | ');
  assert.match(labels, /Actions is enabled/);
  assert.match(labels, /defines a workflow/);
  assert.match(labels, /runner is registered/);
});

test('empty job list guidance explains queued runs waiting for a runner', () => {
  const guidance = emptyJobListGuide();
  assert.match(guidance.title, /No jobs/);
  assert.match(guidance.body, /runner picks the workflow up/);
  assert.ok(guidance.checks.some((check) => /runner/i.test(check.label + check.detail)));
});

/* --------------------------- Truncation ------------------------------ */

test('truncated logs get an explicit notice; complete logs do not', () => {
  assert.equal(logTruncationNotice(false), null);
  const notice = logTruncationNotice(true);
  assert.ok(notice);
  assert.match(notice, /truncated/i);
  assert.match(notice, /beginning of the output/i);
  assert.match(notice, /later lines were dropped/i);
});

/* ------------------------- URLs + file names ------------------------- */

test('SPA hrefs encode owner, repo and run id', () => {
  assert.equal(actionsHref('acme corp', 'proj#1'), '/repos/acme%20corp/proj%231/actions');
  assert.equal(
    runHref('acme corp', 'proj#1', 'run/1849'),
    '/repos/acme%20corp/proj%231/actions/runs/run%2F1849',
  );
});

test('runDisplayTitle falls back to workflow and number, never to empty text', () => {
  assert.equal(runDisplayTitle(runSummary()), 'fix(raft): avoid stepping down during partition heal');
  assert.equal(runDisplayTitle(runSummary({ title: '   ' })), 'ci.yml #1849');
});

test('sanitizeFilePart and logFileName produce safe download names', () => {
  assert.equal(sanitizeFilePart('Build & Test / linux (x64)'), 'build-test-linux-x64');
  assert.equal(sanitizeFilePart('...'), 'log');
  assert.equal(
    logFileName({ repo: 'acme/proj', runNumber: 1849, jobName: 'build & test' }),
    'acme-proj-run-1849-build-test.log',
  );
  assert.equal(
    logFileName({ repo: 'proj', runNumber: 1849, jobName: 'build', step: 0 }),
    'proj-run-1849-build-step-0.log',
  );
});
