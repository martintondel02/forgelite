import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  fetchLabels,
  fetchMilestones,
  issueMetadataPath,
  repoLabelsPath,
  repoMilestonesPath,
  updateIssueMetadata,
} from '../src/live/issues/issues-api.ts';

/**
 * Issue-metadata client contract tests: repository label/milestone URLs,
 * normalisation of upstream catalogues, and the PATCH body/CSRF rules for the
 * metadata mutation. Mirrors the existing live issue API tests.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

const calls: FetchCall[] = [];
let queued: Array<Response | (() => Promise<Response>)> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: () => true,
};

beforeEach(() => {
  calls.length = 0;
  queued = [];
  setCsrfToken(null);
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({
      url: String(input),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      signal: init.signal,
    });
    const next = queued.shift();
    if (!next) throw new Error(`No mocked response queued for ${String(input)}`);
    return typeof next === 'function' ? next() : next;
  };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = originalFetch;
  delete (globalThis as Record<string, unknown>).window;
  setCsrfToken(null);
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const detailPayload = {
  id: 7,
  number: 7,
  title: 'QUIC handshake drops on resume',
  body: 'Resuming a session drops the stream after one RTT.',
  state: 'open',
  stateReason: null,
  author: { login: 'kenji-s', name: 'Kenji Sato', avatarUrl: '' },
  assignees: ['priya-d'],
  labels: [],
  commentsCount: 0,
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-15T10:00:00.000Z',
  milestone: null,
  comments: [],
};

/* ------------------------------------------------------------------ */
/* URLs                                                                */
/* ------------------------------------------------------------------ */

test('metadata paths encode untrusted owner/repo segments', () => {
  assert.equal(
    repoLabelsPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/labels',
  );
  assert.equal(
    repoMilestonesPath('nimbus labs', 'nimbus/ui'),
    '/api/repos/nimbus%20labs/nimbus%2Fui/milestones?state=all',
  );
  assert.equal(
    repoMilestonesPath('nimbus-labs', 'nimbus', 'open'),
    '/api/repos/nimbus-labs/nimbus/milestones?state=open',
  );
  assert.equal(
    issueMetadataPath('nimbus-labs', 'nimbus', 7),
    '/api/repos/nimbus-labs/nimbus/issues/7/metadata',
  );
});

/* ------------------------------------------------------------------ */
/* Catalogues                                                          */
/* ------------------------------------------------------------------ */

test('fetchLabels GETs the catalogue and normalises the rows', async () => {
  queued.push(
    jsonResponse(200, [
      { id: 3, name: 'transport', color: '58a6ff', description: 'Networking' },
      { id: 1, name: 'bug', color: '#f85149', description: null },
      { id: 4, name: 'Broken', color: 'not-a-colour', description: '' },
      { id: 3, name: 'transport duplicate', color: 'ffffff', description: null },
      { name: 'no-id', color: 'ffffff' },
      null,
    ]),
  );

  const labels = await fetchLabels('nimbus-labs', 'nimbus');

  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/labels');
  assert.deepEqual(
    labels.map((label) => [label.id, label.name, label.color]),
    [
      [4, 'Broken', '#8b949e'],
      [1, 'bug', '#f85149'],
      [3, 'transport', '#58a6ff'],
    ],
  );
  assert.equal(labels[2]?.description, 'Networking');
});

test('fetchLabels tolerates an items envelope and forwards the AbortSignal', async () => {
  queued.push(jsonResponse(200, { items: [{ id: 2, name: 'infra', color: 'abc' }] }));
  const controller = new AbortController();

  const labels = await fetchLabels('nimbus-labs', 'atlas', controller.signal);

  assert.deepEqual(
    labels.map((label) => label.name),
    ['infra'],
  );
  assert.ok(calls[0]?.signal);
});

test('fetchMilestones requests state=all by default and sorts open first', async () => {
  queued.push(
    jsonResponse(200, [
      { id: 12, title: 'v0.4.3', state: 'closed', dueOn: '2026-12-01' },
      { id: 14, title: 'Release 2026.12', state: 'open', dueOn: '2026-12-20' },
      { id: 13, title: 'v0.5.0', state: 'open' },
      { id: 13, title: 'v0.5.0 duplicate' },
      { id: 'bad', title: 'broken' },
    ]),
  );

  const milestones = await fetchMilestones('nimbus-labs', 'nimbus');

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/milestones?state=all');
  assert.deepEqual(
    milestones.map((milestone) => milestone.id),
    [14, 13, 12],
  );
  assert.equal(milestones[0]?.dueOn, '2026-12-20');
  assert.equal(milestones[1]?.dueOn, undefined);
});

test('fetchMilestones forwards the state filter', async () => {
  queued.push(jsonResponse(200, []));
  await fetchMilestones('nimbus-labs', 'nimbus', { state: 'open' });
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/milestones?state=open');
});

/* ------------------------------------------------------------------ */
/* Metadata mutation                                                   */
/* ------------------------------------------------------------------ */

test('updateIssueMetadata PATCHes the metadata endpoint with CSRF and diff body', async () => {
  setCsrfToken('csrf-metadata');
  queued.push(jsonResponse(200, detailPayload));

  const detail = await updateIssueMetadata('nimbus-labs', 'nimbus', 7, {
    labels: ['bug', 'transport'],
    assignees: ['elena-k'],
    milestone: null,
  });

  assert.equal(detail.number, 7);
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/issues/7/metadata');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-metadata');
  assert.deepEqual(calls[0]?.body, {
    labels: ['bug', 'transport'],
    assignees: ['elena-k'],
    milestone: null,
  });
});

test('updateIssueMetadata sends only the fields the caller supplies', async () => {
  queued.push(jsonResponse(200, detailPayload));
  await updateIssueMetadata('nimbus-labs', 'nimbus', 7, { milestone: 14 });
  assert.deepEqual(calls[0]?.body, { milestone: 14 });
});

test('a 422 metadata error rejects with field errors intact', async () => {
  queued.push(
    jsonResponse(422, {
      error: {
        code: 'validation_failed',
        message: 'The metadata is not valid.',
        fieldErrors: { labels: 'Unknown label “nope”.', milestone: 'Milestone not found.' },
      },
    }),
  );

  await assert.rejects(
    updateIssueMetadata('nimbus-labs', 'nimbus', 7, { labels: ['nope'] }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'validation_failed');
      assert.deepEqual(error.fieldErrors, {
        labels: 'Unknown label “nope”.',
        milestone: 'Milestone not found.',
      });
      return true;
    },
  );
});
