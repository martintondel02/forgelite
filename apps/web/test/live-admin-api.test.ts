import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  ADMIN_OVERVIEW_PATH,
  ADMIN_RUNNERS_PATH,
  ADMIN_USERS_DEFAULT_LIMIT,
  ADMIN_USERS_PATH,
  buildAdminUsersUrl,
  fetchAdminOverview,
  fetchAdminRunners,
  fetchAdminUsers,
} from '../src/live/admin/admin-api.ts';

/**
 * Admin read-client tests: exact URLs/query parameters, normalisation and the
 * guarantee that the read-only admin calls never attach a CSRF header.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
}

const calls: FetchCall[] = [];
let queued: Array<Response | Error> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: () => true,
};

beforeEach(() => {
  calls.length = 0;
  queued = [];
  /* A token may exist from a live session; GETs must still not send it. */
  setCsrfToken('csrf-should-not-leak');
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({
      url: String(input),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const response = queued.shift();
    if (!response) throw new Error(`No mocked response queued for ${String(input)}`);
    if (response instanceof Error) throw response;
    return response;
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

/* ------------------------------ URL builder --------------------------- */

test('buildAdminUsersUrl omits empty values and keeps stable parameter order', () => {
  assert.equal(buildAdminUsersUrl(), ADMIN_USERS_PATH);
  assert.equal(
    buildAdminUsersUrl({ query: '  elena kovács  ', page: 2, limit: 25 }),
    '/api/admin/users?query=elena+kov%C3%A1cs&page=2&limit=25',
  );
  assert.equal(buildAdminUsersUrl({ query: '   ' }), ADMIN_USERS_PATH);
  assert.equal(buildAdminUsersUrl({ page: 1 }), '/api/admin/users?page=1');
});

/* ------------------------------- Overview ----------------------------- */

test('fetchAdminOverview GETs the contract path and normalises counts', async () => {
  queued.push(
    jsonResponse(200, {
      users: 12,
      repositories: 34,
      issues: 56,
      pullRequests: 7,
      activeRunners: 2,
      queuedJobs: 0,
      generatedAt: '2026-12-15T10:00:00.000Z',
    }),
  );

  const overview = await fetchAdminOverview();

  assert.deepEqual(overview, {
    users: 12,
    repositories: 34,
    issues: 56,
    pullRequests: 7,
    activeRunners: 2,
    queuedJobs: 0,
    generatedAt: '2026-12-15T10:00:00.000Z',
  });
  assert.deepEqual(calls[0], {
    url: ADMIN_OVERVIEW_PATH,
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

test('fetchAdminOverview rejects an unreadable payload', async () => {
  queued.push(jsonResponse(200, 'nope'));
  await assert.rejects(fetchAdminOverview(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 502);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

/* -------------------------------- Users ------------------------------- */

test('fetchAdminUsers passes query/page/limit and returns the contract envelope', async () => {
  const payload = {
    items: [
      {
        id: 3,
        login: 'elena-k',
        fullName: 'Elena Kovács',
        email: 'elena@example.test',
        isAdmin: true,
        active: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    total: 1,
    generatedAt: '2026-12-15T10:00:00.000Z',
  };
  queued.push(jsonResponse(200, payload));

  const users = await fetchAdminUsers({ query: 'elena', page: 2, limit: 20 });

  assert.equal(
    calls[0]?.url,
    '/api/admin/users?query=elena&page=2&limit=20',
  );
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
  assert.equal(users.total, 1);
  assert.equal(users.items[0]?.login, 'elena-k');
});

test('fetchAdminUsers is the paginated list with the default limit available', async () => {
  queued.push(jsonResponse(200, { items: [], total: 0, generatedAt: 'now' }));
  await fetchAdminUsers({ page: 3, limit: ADMIN_USERS_DEFAULT_LIMIT });
  assert.equal(calls[0]?.url, '/api/admin/users?page=3&limit=20');
});

test('fetchAdminUsers rejects a payload without an items array', async () => {
  queued.push(jsonResponse(200, { total: 2 }));
  await assert.rejects(fetchAdminUsers(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

/* ------------------------------- Runners ------------------------------ */

test('fetchAdminRunners GETs the fleet and normalises rows', async () => {
  queued.push(
    jsonResponse(200, {
      items: [
        {
          id: 1,
          name: 'runner-a',
          status: 'online',
          labels: ['self-hosted', 'linux'],
          lastOnlineAt: '2026-12-15T09:59:00.000Z',
          version: '7.0.1',
        },
        {
          id: 2,
          name: 'runner-b',
          status: 'paused',
          labels: null,
          lastOnlineAt: null,
          version: null,
        },
      ],
      generatedAt: '2026-12-15T10:00:00.000Z',
    }),
  );

  const runners = await fetchAdminRunners();

  assert.equal(runners.items.length, 2);
  assert.equal(runners.items[0]?.status, 'online');
  assert.deepEqual(runners.items[0]?.labels, ['self-hosted', 'linux']);
  assert.equal(runners.items[1]?.status, 'unknown');
  assert.deepEqual(runners.items[1]?.labels, []);
  assert.equal(calls[0]?.url, ADMIN_RUNNERS_PATH);
  assert.equal(calls[0]?.headers['X-CSRF-Token'], undefined);
});

test('fetchAdminRunners rejects a payload without an items array', async () => {
  queued.push(jsonResponse(200, { runners: [] }));
  await assert.rejects(fetchAdminRunners(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});
