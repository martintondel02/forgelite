import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchUserProfile,
  normalizeUserProfile,
  userProfilePath,
} from '../src/live/users-api.ts';
import { ApiError } from '../src/live/api.ts';

/**
 * Live user-profile contract tests: URL encoding, defensive payload
 * normalisation (profile header, stats, public repositories) and error
 * surfacing. Node 24 native runner with a mocked fetch.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  signal: AbortSignal | null | undefined;
}

const calls: FetchCall[] = [];
let queued: Array<Response> = [];
const originalFetch = globalThis.fetch;

const fakeWindow = {
  setTimeout: (handler: () => void, ms?: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  dispatchEvent: () => true,
};

beforeEach(() => {
  calls.length = 0;
  queued = [];
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({ url: String(input), method: init.method, signal: init.signal });
    const response = queued.shift();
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

function profilePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user: {
      login: 'elena-k',
      name: 'Elena Kovacs',
      email: 'elena@nimbus.dev',
      avatarUrl: '/avatars/elena-k',
      isAdmin: true,
    },
    bio: 'Principal engineer.',
    company: 'Nimbus Labs',
    location: 'Berlin, Germany',
    website: 'https://elena.dev',
    followers: 12,
    following: 3,
    publicRepos: 1,
    repositories: [
      {
        id: 7,
        owner: { login: 'elena-k', type: 'user', avatarUrl: '/avatars/elena-k' },
        name: 'nimbus',
        fullName: 'elena-k/nimbus',
        description: 'Transport experiments',
        private: false,
        empty: false,
        defaultBranch: 'main',
        htmlUrl: 'https://git.example.com/elena-k/nimbus',
        cloneUrl: 'https://git.example.com/elena-k/nimbus.git',
        sshUrl: 'ssh://git@git.example.com:2222/elena-k/nimbus.git',
        updatedAt: '2026-12-14T09:30:00.000Z',
      },
    ],
    ...overrides,
  };
}

test('userProfilePath encodes the login and rejects path injection', () => {
  assert.equal(userProfilePath('elena-k'), '/api/users/elena-k');
  assert.equal(userProfilePath('  elena-k  '), '/api/users/elena-k');
  assert.equal(
    userProfilePath('../admin?x=1'),
    '/api/users/..%2Fadmin%3Fx%3D1',
  );
});

test('normalizeUserProfile maps the header, stats and public repositories', () => {
  const profile = normalizeUserProfile(profilePayload());
  assert.ok(profile);
  assert.deepEqual(profile.user, {
    login: 'elena-k',
    name: 'Elena Kovacs',
    email: 'elena@nimbus.dev',
    avatarUrl: '/avatars/elena-k',
    isAdmin: true,
  });
  assert.equal(profile.bio, 'Principal engineer.');
  assert.equal(profile.company, 'Nimbus Labs');
  assert.equal(profile.location, 'Berlin, Germany');
  assert.equal(profile.website, 'https://elena.dev');
  assert.equal(profile.followers, 12);
  assert.equal(profile.following, 3);
  assert.equal(profile.publicRepos, 1);
  assert.equal(profile.repositories.length, 1);
  assert.deepEqual(profile.repositories[0], {
    id: 7,
    owner: { login: 'elena-k', type: 'user', avatarUrl: '/avatars/elena-k' },
    name: 'nimbus',
    fullName: 'elena-k/nimbus',
    description: 'Transport experiments',
    private: false,
    empty: false,
    defaultBranch: 'main',
    htmlUrl: 'https://git.example.com/elena-k/nimbus',
    cloneUrl: 'https://git.example.com/elena-k/nimbus.git',
    sshUrl: 'ssh://git@git.example.com:2222/elena-k/nimbus.git',
    updatedAt: '2026-12-14T09:30:00.000Z',
  });
});

test('normalizeUserProfile applies safe defaults for partial payloads', () => {
  const profile = normalizeUserProfile({
    user: { login: 'kenji-s' },
    followers: -2,
    following: 'many',
    repositories: [
      { owner: { login: 'kenji-s' }, name: 'quic' },
      { name: '' },
      null,
    ],
  });
  assert.ok(profile);
  assert.equal(profile.user.name, 'kenji-s');
  assert.equal(profile.user.email, null);
  assert.equal(profile.user.avatarUrl, '');
  assert.equal(profile.user.isAdmin, false);
  assert.equal(profile.bio, null);
  assert.equal(profile.followers, 0);
  assert.equal(profile.following, 0);
  /* Falls back to the normalised repository count when omitted. */
  assert.equal(profile.publicRepos, 1);
  assert.deepEqual(profile.repositories[0], {
    id: 0,
    owner: { login: 'kenji-s', type: 'user', avatarUrl: '' },
    name: 'quic',
    fullName: 'kenji-s/quic',
    description: null,
    private: false,
    empty: false,
    defaultBranch: 'main',
    htmlUrl: '',
    cloneUrl: '',
    sshUrl: '',
    updatedAt: '',
  });
});

test('normalizeUserProfile returns null for unusable payloads', () => {
  assert.equal(normalizeUserProfile(null), null);
  assert.equal(normalizeUserProfile({}), null);
  assert.equal(normalizeUserProfile({ user: { name: 'No login' } }), null);
  assert.equal(normalizeUserProfile({ user: 'elena-k' }), null);
});

test('fetchUserProfile requests the encoded profile URL and normalises the response', async () => {
  queued.push(jsonResponse(200, profilePayload()));
  const profile = await fetchUserProfile('elena/k');
  assert.equal(profile.user.login, 'elena-k');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, '/api/users/elena%2Fk');
  assert.equal(calls[0]?.method, 'GET');
});

test('fetchUserProfile propagates a 404 ApiError', async () => {
  queued.push(
    jsonResponse(404, { error: { code: 'not_found', message: 'No such user' } }),
  );
  await assert.rejects(
    () => fetchUserProfile('ghost'),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'not_found');
      return true;
    },
  );
});

test('fetchUserProfile converts an unreadable payload into a normalised ApiError', async () => {
  queued.push(jsonResponse(200, { hello: 'world' }));
  await assert.rejects(
    () => fetchUserProfile('broken'),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 502);
      assert.equal(error.code, 'invalid_response');
      assert.equal(error.url, '/api/users/broken');
      return true;
    },
  );
});
