import test from 'node:test';
import assert from 'node:assert/strict';
import type { SearchResponse, SearchResult } from '@forgelite/shared';
import {
  MIN_SEARCH_LENGTH,
  SEARCH_DEBOUNCE_MS,
  createSearchController,
  initialSearchSnapshot,
  type SearchSnapshot,
} from '../src/live/command/search-controller.ts';

/**
 * Command-palette search controller tests: debounce timing, AbortSignal
 * forwarding, stale-response protection, min query length, error and retry.
 * The controller is framework-free, so these run under Node's native runner.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 800): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function response(items: SearchResult[], truncated = false): SearchResponse {
  return {
    query: '',
    items,
    truncated,
    generatedAt: new Date().toISOString(),
  };
}

function searchResult(id: string): SearchResult {
  return {
    id,
    kind: 'repository',
    title: id,
    href: `/repos/nimbus-labs/${id}`,
  };
}

interface Call {
  query: string;
  signal: AbortSignal;
}

function makeController(options: {
  debounceMs?: number;
  fetch?: (query: string, signal: AbortSignal) => Promise<SearchResponse>;
}) {
  const calls: Call[] = [];
  const snapshots: SearchSnapshot[] = [];
  const controller = createSearchController({
    debounceMs: options.debounceMs ?? 10,
    fetchResults:
      options.fetch ??
      (async (query, signal) => {
        calls.push({ query, signal });
        return response([searchResult(query)]);
      }),
    onChange: (snapshot) => snapshots.push(snapshot),
  });
  return { controller, calls, snapshots };
}

test('controller exposes the documented defaults and initial snapshot', () => {
  assert.equal(SEARCH_DEBOUNCE_MS, 220);
  assert.equal(MIN_SEARCH_LENGTH, 2);
  assert.deepEqual(initialSearchSnapshot(), {
    phase: 'idle',
    query: '',
    results: [],
    truncated: false,
    generatedAt: null,
    error: null,
  });
});

test('update debounces the request and reports loading immediately', async () => {
  const { controller, calls, snapshots } = makeController({ debounceMs: 20 });

  controller.update('nim');

  assert.equal(calls.length, 0, 'must not fire before the debounce elapses');
  assert.equal(snapshots.at(-1)?.phase, 'loading');
  assert.equal(snapshots.at(-1)?.query, 'nim');

  await waitFor(() => calls.length === 1, 'debounced fetch');
  assert.equal(calls[0]?.query, 'nim');

  await waitFor(() => controller.getSnapshot().phase === 'ready', 'ready snapshot');
  assert.deepEqual(
    controller.getSnapshot().results.map((entry) => entry.id),
    ['nim'],
  );
  controller.dispose();
});

test('rapid updates abort the superseded request and only the latest resolves', async () => {
  const signals: AbortSignal[] = [];
  let resolveSecond: ((value: SearchResponse) => void) | null = null;
  const { controller, snapshots } = makeController({
    debounceMs: 5,
    fetch: (query, signal) => {
      signals.push(signal);
      if (signals.length === 1) {
        return new Promise<SearchResponse>(() => {
          /* First request never resolves; it must be aborted. */
        });
      }
      return new Promise<SearchResponse>((resolve) => {
        resolveSecond = resolve;
      });
    },
  });

  controller.update('nimbus');
  await waitFor(() => signals.length === 1, 'first fetch');

  controller.update('nimbus-ui');
  assert.equal(signals[0]?.aborted, true, 'superseded request must be aborted');

  await waitFor(() => signals.length === 2, 'second fetch');
  resolveSecond?.(response([searchResult('nimbus-ui')]));
  await waitFor(() => controller.getSnapshot().phase === 'ready', 'ready snapshot');

  assert.equal(snapshots.filter((snapshot) => snapshot.phase === 'ready').length, 1);
  assert.deepEqual(
    controller.getSnapshot().results.map((entry) => entry.id),
    ['nimbus-ui'],
  );
  controller.dispose();
});

test('queries shorter than the minimum stay idle and never request', async () => {
  const { controller, calls, snapshots } = makeController({ debounceMs: 5 });

  controller.update('n');
  assert.equal(controller.getSnapshot().phase, 'idle');
  assert.equal(controller.getSnapshot().query, 'n');
  controller.update('  ');
  assert.equal(controller.getSnapshot().query, '');
  await sleep(30);
  assert.equal(calls.length, 0);
  assert.ok(snapshots.every((snapshot) => snapshot.phase === 'idle'));
  controller.dispose();
});

test('typing back to the current ready query does not refire the request', async () => {
  const { controller, calls } = makeController({ debounceMs: 5 });
  controller.update('nimbus');
  await waitFor(() => controller.getSnapshot().phase === 'ready', 'first ready');
  controller.update('nimbus ');
  await sleep(25);
  assert.equal(calls.length, 1);
  controller.dispose();
});

test('failed requests become an error snapshot and retry recovers immediately', async () => {
  let attempts = 0;
  const { controller, calls, snapshots } = makeController({
    debounceMs: 5,
    fetch: async (query) => {
      calls.push({ query, signal: new AbortController().signal });
      attempts += 1;
      if (attempts === 1) throw new Error('search backend unavailable');
      return response([searchResult('retry-ok')]);
    },
  });

  controller.update('nimbus');
  await waitFor(() => controller.getSnapshot().phase === 'error', 'error snapshot');
  assert.ok(controller.getSnapshot().error instanceof Error);
  assert.equal((controller.getSnapshot().error as Error).message, 'search backend unavailable');
  assert.ok(snapshots.some((snapshot) => snapshot.phase === 'error'));

  controller.retry();
  assert.equal(controller.getSnapshot().phase, 'loading');
  await waitFor(() => controller.getSnapshot().phase === 'ready', 'retry ready');
  assert.equal(calls.length, 2);
  assert.deepEqual(
    controller.getSnapshot().results.map((entry) => entry.id),
    ['retry-ok'],
  );
  controller.dispose();
});

test('cancel aborts in-flight work and resets to idle', async () => {
  const { controller } = makeController({
    debounceMs: 5,
    fetch: (_query, signal) =>
      new Promise<SearchResponse>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      }),
  });

  controller.update('nimbus');
  await sleep(12);
  controller.cancel();
  assert.equal(controller.getSnapshot().phase, 'idle');
  assert.equal(controller.getSnapshot().query, '');
  await sleep(20);
  assert.notEqual(controller.getSnapshot().phase, 'error');
  controller.dispose();
});

test('dispose prevents debounced work and further callbacks', async () => {
  const { controller, calls } = makeController({ debounceMs: 10 });
  controller.update('nimbus');
  const before = calls.length;
  controller.dispose();
  await sleep(40);
  assert.equal(calls.length, before);
  assert.equal(controller.getSnapshot().phase, 'loading');
});

test('truncated responses are surfaced for the footer hint', async () => {
  const { controller } = makeController({
    debounceMs: 5,
    fetch: async () => response([searchResult('one')], true),
  });

  controller.update('nimbus');
  await waitFor(() => controller.getSnapshot().phase === 'ready', 'ready snapshot');
  assert.equal(controller.getSnapshot().truncated, true);
  controller.dispose();
});
