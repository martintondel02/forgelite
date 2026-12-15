import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_ROUTES,
  LOGOUT_ATTEMPTS,
  SESSION_EXPIRED_EVENT,
  fetchDashboard,
  fetchSession,
  logout,
} from '../src/live/api.ts';

/**
 * Node 24 runs this file natively (`node --test`), so the live API client gets
 * regression coverage without adding a test framework dependency to @forgelite/web.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
}

const calls: FetchCall[] = [];
const dispatched: Array<{ type: string; detail: unknown }> = [];
let queuedResponses: Response[] = [];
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
  queuedResponses = [];
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({ url: String(input), method: init.method ?? 'GET' });
    const response = queuedResponses.shift();
    if (!response) throw new Error(`No mocked response queued for ${String(input)}`);
    return response;
  };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = originalFetch;
  delete (globalThis as Record<string, unknown>).window;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function apiError(status: number, code: string, message: string): Response {
  return jsonResponse(status, { error: { code, message } });
}

test('logout uses the canonical POST /auth/logout first and stops on 204', async () => {
  queuedResponses.push(new Response(null, { status: 204 }));

  await logout();

  assert.deepEqual(calls, [{ url: API_ROUTES.logout, method: 'POST' }]);
});

test('logout falls back to API_ROUTES.logoutFallback (NOT the canonical route) on 404', async () => {
  queuedResponses.push(apiError(404, 'not_found', 'No such route'));
  queuedResponses.push(new Response(null, { status: 204 }));

  await logout();

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { url: API_ROUTES.logout, method: 'POST' });
  assert.deepEqual(calls[1], { url: API_ROUTES.logoutFallback, method: 'POST' });
  /* Regression guard for the audit finding: the retry must be a different URL. */
  assert.notEqual(calls[1]?.url, calls[0]?.url);
  assert.equal(calls[1]?.url, '/api/auth/logout');
});

test('logout walks all attempts when the BFF only exposes the redirect route', async () => {
  queuedResponses.push(apiError(404, 'not_found', 'No such route'));
  queuedResponses.push(apiError(405, 'method_not_allowed', 'Only GET'));
  queuedResponses.push(new Response(null, { status: 204 }));

  await logout();

  assert.equal(LOGOUT_ATTEMPTS.length, 3);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['POST /auth/logout', 'POST /api/auth/logout', 'GET /auth/logout'],
  );
});

test('logout treats an already-expired session (401) as success', async () => {
  queuedResponses.push(apiError(401, 'unauthenticated', 'Session expired'));

  await logout();

  assert.deepEqual(calls, [{ url: API_ROUTES.logout, method: 'POST' }]);
});

test('a 401 session probe is normalised to signed-out and emits no expiry event', async () => {
  queuedResponses.push(apiError(401, 'unauthenticated', 'Session expired'));

  const session = await fetchSession();

  assert.deepEqual(session, { authenticated: false });
  assert.equal(dispatched.length, 0, 'the boot session check must not re-trigger itself');
});

test('a 401 dashboard call emits SESSION_EXPIRED_EVENT for the session provider', async () => {
  queuedResponses.push(apiError(401, 'unauthenticated', 'Session expired'));

  await assert.rejects(
    () => fetchDashboard(),
    (error: unknown) => {
      const apiError = error as { status?: number; code?: string };
      assert.equal(apiError.status, 401);
      assert.equal(apiError.code, 'unauthenticated');
      return true;
    },
  );

  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0]?.type, SESSION_EXPIRED_EVENT);
  assert.deepEqual(dispatched[0]?.detail, {
    code: 'unauthenticated',
    url: '/api/dashboard',
  });
});
