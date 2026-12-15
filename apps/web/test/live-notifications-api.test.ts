import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setCsrfToken } from '../src/live/api.ts';
import {
  NOTIFICATIONS_CHANGED_EVENT,
  NOTIFICATIONS_PATH,
  NOTIFICATIONS_READ_ALL_PATH,
  fetchNotifications,
  markAllNotificationsRead,
  normalizeNotifications,
  notificationThreadPath,
  notifyNotificationsChanged,
  setNotificationRead,
} from '../src/live/command/notifications-api.ts';

/**
 * Notification inbox contract tests. Node 24 runs the TypeScript directly and
 * the fetch/window doubles mirror `live-api.test.ts`, so the real `apiRequest`
 * client is exercised end to end (URL, method, body, CSRF, AbortSignal).
 */

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

const calls: FetchCall[] = [];
const dispatched: Array<{ type: string; detail: unknown }> = [];
let queued: Array<Response | (() => Promise<Response>)> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: (event: Event) => {
    dispatched.push({ type: event.type, detail: (event as CustomEvent).detail });
    return true;
  },
};

beforeEach(() => {
  calls.length = 0;
  dispatched.length = 0;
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

function sampleItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '101',
    unread: true,
    pinned: false,
    subjectType: 'Pull',
    title: 'transport: QUIC migration',
    repoFullName: 'nimbus-labs/nimbus',
    repoOwner: 'nimbus-labs',
    repoName: 'nimbus',
    href: '/repos/nimbus-labs/nimbus/pulls/142',
    updatedAt: '2026-12-15T02:00:00.000Z',
    ...overrides,
  };
}

test('fetchNotifications GETs the inbox endpoint and normalises the payload', async () => {
  queued.push(
    jsonResponse(200, {
      items: [sampleItem()],
      unreadCount: 1,
      generatedAt: '2026-12-15T03:00:00.000Z',
    }),
  );

  const result = await fetchNotifications();

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, NOTIFICATIONS_PATH);
  assert.equal(calls[0]?.method, 'GET');
  assert.deepEqual(calls[0]?.headers, { Accept: 'application/json' });
  assert.deepEqual(result, {
    items: [
      {
        id: '101',
        unread: true,
        pinned: false,
        subjectType: 'Pull',
        title: 'transport: QUIC migration',
        repoFullName: 'nimbus-labs/nimbus',
        repoOwner: 'nimbus-labs',
        repoName: 'nimbus',
        href: '/repos/nimbus-labs/nimbus/pulls/142',
        updatedAt: '2026-12-15T02:00:00.000Z',
      },
    ],
    unreadCount: 1,
    generatedAt: '2026-12-15T03:00:00.000Z',
  });
});

test('normalizeNotifications drops malformed rows and keeps repo identity consistent', () => {
  const normalized = normalizeNotifications({
    items: [
      sampleItem({ repoFullName: null, repoOwner: 'nimbus-labs', repoName: 'atlas' }),
      sampleItem({ id: 202, repoFullName: undefined }),
      { title: 'missing id' },
      null,
      'nope',
      sampleItem({ id: '303', href: '//evil.example/path', updatedAt: '' }),
    ],
    generatedAt: '2026-12-15T03:00:00.000Z',
  });

  assert.equal(normalized.items.length, 3);
  assert.equal(normalized.items[0]?.repoFullName, 'nimbus-labs/atlas');
  assert.equal(normalized.items[1]?.id, '202');
  assert.equal(normalized.items[1]?.repoFullName, 'nimbus-labs/nimbus');
  /* Untrusted hrefs fall back to the inbox root instead of an open redirect. */
  assert.equal(normalized.items[2]?.href, '/');
  assert.equal(typeof normalized.items[2]?.updatedAt, 'string');
  assert.ok((normalized.items[2]?.updatedAt.length ?? 0) > 0);
});

test('normalizeNotifications never reports fewer unread items than it renders', () => {
  const normalized = normalizeNotifications({
    items: [
      sampleItem({ id: '1', unread: true }),
      sampleItem({ id: '2', unread: true }),
      sampleItem({ id: '3', unread: false }),
    ],
    /* A stale /notifications/new counter must not hide visible unread rows. */
    unreadCount: 0,
  });
  assert.equal(normalized.unreadCount, 2);
});

test('normalizeNotifications tolerates a missing body', () => {
  const normalized = normalizeNotifications(undefined);
  assert.deepEqual(normalized.items, []);
  assert.equal(normalized.unreadCount, 0);
  assert.equal(typeof normalized.generatedAt, 'string');
  assert.ok(normalized.generatedAt.length > 0);
});

test('setNotificationRead PATCHes the encoded thread id with the unread flag', async () => {
  setCsrfToken('csrf-notif');
  queued.push(new Response(null, { status: 204 }));

  await setNotificationRead('thread/42 & more', false);

  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(notificationThreadPath('thread/42 & more'), '/api/notifications/threads/thread%2F42%20%26%20more');
  assert.equal(calls[0]?.url, '/api/notifications/threads/thread%2F42%20%26%20more');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-notif');
  assert.deepEqual(calls[0]?.body, { unread: false });
});

test('markAllNotificationsRead POSTs the read-all endpoint', async () => {
  queued.push(new Response(null, { status: 204 }));

  await markAllNotificationsRead();

  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.url, NOTIFICATIONS_READ_ALL_PATH);
  assert.equal(calls[0]?.headers['Content-Type'], undefined);
});

test('notifyNotificationsChanged emits the unread count for the header bell', () => {
  notifyNotificationsChanged({ unreadCount: 3 });
  assert.deepEqual(dispatched, [
    { type: NOTIFICATIONS_CHANGED_EVENT, detail: { unreadCount: 3 } },
  ]);
});

test('fetchNotifications forwards an AbortSignal to the request', async () => {
  const controller = new AbortController();
  queued.push(
    () =>
      new Promise<Response>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }),
  );

  const pending = fetchNotifications({ signal: controller.signal });
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.signal);

  controller.abort();
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error).name, 'AbortError');
    return true;
  });
});
