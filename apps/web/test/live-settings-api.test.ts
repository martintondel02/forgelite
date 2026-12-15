import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  SETTINGS_PROFILE_PATH,
  SETTINGS_TOKENS_PATH,
  createPersonalAccessToken,
  deletePersonalAccessToken,
  fetchPersonalAccessTokens,
  fetchUserSettings,
  personalAccessTokenPath,
  updateUserSettings,
} from '../src/live/settings/settings-api.ts';

/**
 * Account-settings action client tests: URLs, methods, bodies, CSRF headers
 * and the defensive normalisation used by the live settings screens.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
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

const PROFILE = {
  login: 'elena-k',
  fullName: 'Elena Kovács',
  email: 'elena@example.test',
  bio: 'Distributed systems.',
  company: 'Nimbus Labs',
  location: 'Berlin',
  website: 'https://elena.example.test',
  avatarUrl: '',
};

const TOKEN = {
  id: 7,
  name: 'CI deploy key',
  scopes: ['read:repository', 'write:repository'],
  createdAt: '2026-12-01T09:00:00.000Z',
  lastUsedAt: null,
};

/* ------------------------------- Profile ------------------------------ */

test('fetchUserSettings GETs the profile path and normalises the payload', async () => {
  queued.push(jsonResponse(200, { ...PROFILE, unknownField: 'dropped' }));
  const settings = await fetchUserSettings();
  assert.equal(settings.fullName, 'Elena Kovács');
  assert.equal(settings.website, 'https://elena.example.test');
  assert.deepEqual(calls[0], {
    url: SETTINGS_PROFILE_PATH,
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
});

test('fetchUserSettings rejects an unreadable payload with invalid_response', async () => {
  queued.push(jsonResponse(200, { fullName: 'missing login' }));
  await assert.rejects(fetchUserSettings(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 502);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('updateUserSettings PATCHes only the request fields with the CSRF header', async () => {
  setCsrfToken('csrf-settings');
  queued.push(jsonResponse(200, { ...PROFILE, fullName: 'Elena K.' }));

  const updated = await updateUserSettings({ fullName: 'Elena K.' });

  assert.equal(calls[0]?.url, SETTINGS_PROFILE_PATH);
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-settings');
  assert.deepEqual(calls[0]?.body, { fullName: 'Elena K.' });
  assert.equal(updated?.fullName, 'Elena K.');
});

test('updateUserSettings tolerates a 204 bodyless response', async () => {
  setCsrfToken('csrf-settings');
  queued.push(new Response(null, { status: 204 }));
  assert.equal(await updateUserSettings({ bio: 'Updated' }), undefined);
});

test('updateUserSettings treats a non-echoing 200 as a successful save', async () => {
  setCsrfToken('csrf-settings');
  queued.push(jsonResponse(200, { ok: true }));
  assert.equal(await updateUserSettings({ bio: 'Updated' }), undefined);
});

test('profile validation errors keep the normalised fieldErrors', async () => {
  setCsrfToken('csrf-settings');
  queued.push(
    jsonResponse(422, {
      error: {
        code: 'validation_error',
        message: 'Some fields are invalid.',
        fieldErrors: { fullName: 'Full name is reserved.', website: 'Invalid URL.' },
      },
    }),
  );

  await assert.rejects(updateUserSettings({ fullName: 'admin' }), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 422);
    assert.deepEqual(error.fieldErrors, {
      fullName: 'Full name is reserved.',
      website: 'Invalid URL.',
    });
    return true;
  });
});

/* -------------------------------- Tokens ------------------------------ */

test('fetchPersonalAccessTokens accepts a bare array and sorts newest first', async () => {
  queued.push(
    jsonResponse(200, [
      { ...TOKEN, id: 1, name: 'old', createdAt: '2026-01-01T00:00:00.000Z' },
      { ...TOKEN, id: 2, name: 'new', createdAt: '2026-02-01T00:00:00.000Z' },
    ]),
  );
  const tokens = await fetchPersonalAccessTokens();
  assert.deepEqual(tokens.map((token) => token.name), ['new', 'old']);
  assert.equal(calls[0]?.url, SETTINGS_TOKENS_PATH);
  assert.equal(calls[0]?.method, 'GET');
});

test('fetchPersonalAccessTokens accepts an { items } envelope', async () => {
  queued.push(jsonResponse(200, { items: [TOKEN], total: 1 }));
  const tokens = await fetchPersonalAccessTokens();
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0]?.name, 'CI deploy key');
  assert.equal(tokens[0]?.lastUsedAt, null);
});

test('fetchPersonalAccessTokens rejects a non-list payload', async () => {
  queued.push(jsonResponse(200, { tokens: [] }));
  await assert.rejects(fetchPersonalAccessTokens(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('createPersonalAccessToken POSTs name+scopes and returns the one-time response', async () => {
  setCsrfToken('csrf-tokens');
  const response = {
    token: 'flt_pat_1234567890abcdef',
    accessToken: TOKEN,
  };
  queued.push(jsonResponse(201, response));

  const created = await createPersonalAccessToken({
    name: 'CI deploy key',
    scopes: ['read:repository', 'write:repository'],
  });

  assert.equal(calls[0]?.url, SETTINGS_TOKENS_PATH);
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-tokens');
  assert.deepEqual(calls[0]?.body, {
    name: 'CI deploy key',
    scopes: ['read:repository', 'write:repository'],
  });
  assert.equal(created.token, 'flt_pat_1234567890abcdef');
  assert.equal(created.accessToken.id, 7);
});

test('createPersonalAccessToken rejects a response without a token value', async () => {
  setCsrfToken('csrf-tokens');
  queued.push(jsonResponse(201, { accessToken: TOKEN }));
  await assert.rejects(createPersonalAccessToken({ name: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 502);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('deletePersonalAccessToken DELETEs the encoded token id with CSRF', async () => {
  setCsrfToken('csrf-tokens');
  queued.push(new Response(null, { status: 204 }));

  await deletePersonalAccessToken(7);

  assert.equal(calls[0]?.url, personalAccessTokenPath(7));
  assert.equal(calls[0]?.url, '/api/settings/tokens/7');
  assert.equal(calls[0]?.method, 'DELETE');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-tokens');
  assert.equal(calls[0]?.body, undefined);
});
