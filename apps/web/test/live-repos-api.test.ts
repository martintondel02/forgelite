import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  REPO_OWNERS_PATH,
  createRepository,
  deleteRepository,
  fetchRepoGeneralSettings,
  fetchRepoOwners,
  repoPath,
  repoSettingsPath,
  updateRepoGeneralSettings,
} from '../src/live/repos/repos-api.ts';

/**
 * Repository management API client tests: route encoding, methods/bodies,
 * CSRF, defensive parsing, errors and abort forwarding through the shared
 * live API client. Node 24 native runner; no DOM or server.
 */

interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

type QueuedResponse =
  | Response
  | Error
  | ((init: RequestInit) => Response | Promise<Response>);

const calls: FetchCall[] = [];
let queued: QueuedResponse[] = [];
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
    if (typeof response === 'function') return response(init);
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

const PERSONAL_OWNER = {
  login: 'elena-k',
  type: 'user',
  avatarUrl: 'https://example.test/avatars/elena.png',
};
const ORG_OWNER = {
  login: 'nimbus-labs',
  type: 'organization',
  avatarUrl: 'https://example.test/avatars/nimbus.png',
};

const REPO_SUMMARY = {
  id: 42,
  owner: ORG_OWNER,
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: 'Nimbus control plane',
  private: true,
  empty: false,
  defaultBranch: 'main',
  htmlUrl: 'https://git.example.test/nimbus-labs/nimbus',
  cloneUrl: 'https://git.example.test/nimbus-labs/nimbus.git',
  sshUrl: 'git@git.example.test:nimbus-labs/nimbus.git',
  updatedAt: '2026-12-15T10:00:00.000Z',
};

const SETTINGS = {
  owner: 'nimbus-labs',
  name: 'nimbus',
  fullName: 'nimbus-labs/nimbus',
  description: 'Nimbus control plane',
  website: 'https://nimbus.example.test',
  private: true,
  archived: false,
  defaultBranch: 'main',
  hasIssues: true,
  hasPullRequests: true,
  canAdmin: true,
  updatedAt: '2026-12-15T10:00:00.000Z',
};

const SETTINGS_RESPONSE = {
  settings: SETTINGS,
  branches: [
    {
      name: 'main',
      sha: '0123456789abcdef0123456789abcdef01234567',
      isProtected: true,
      updatedAt: '2026-12-15T10:00:00.000Z',
    },
    {
      name: 'trunk',
      sha: 'fedcba9876543210fedcba9876543210fedcba98',
      isProtected: false,
      updatedAt: null,
    },
  ],
  generatedAt: '2026-12-15T10:01:00.000Z',
};

test('repo path helpers encode owner and repository segments', () => {
  assert.equal(REPO_OWNERS_PATH, '/api/repos/owners');
  assert.equal(
    repoPath('nimbus labs', 'nimbus/ui#1'),
    '/api/repos/nimbus%20labs/nimbus%2Fui%231',
  );
  assert.equal(
    repoSettingsPath('nimbus labs', 'nimbus/ui#1'),
    '/api/repos/nimbus%20labs/nimbus%2Fui%231/settings',
  );
  assert.equal(repoPath('nimbus-labs', 'nimbus'), '/api/repos/nimbus-labs/nimbus');
});

test('fetchRepoOwners GETs the owners envelope', async () => {
  queued.push(
    jsonResponse(200, {
      items: [PERSONAL_OWNER, ORG_OWNER],
      generatedAt: '2026-12-15T10:00:00.000Z',
    }),
  );

  const owners = await fetchRepoOwners();

  assert.deepEqual(calls[0], {
    url: '/api/repos/owners',
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
  assert.equal(owners.items.length, 2);
  assert.equal(owners.items[0]?.login, 'elena-k');
  assert.equal(owners.items[0]?.type, 'user');
  assert.equal(owners.items[1]?.type, 'organization');
  assert.equal(owners.generatedAt, '2026-12-15T10:00:00.000Z');
});

test('fetchRepoOwners accepts a bare list and drops unreadable entries', async () => {
  queued.push(jsonResponse(200, [ORG_OWNER, { login: '' }, null, 'nope']));

  const owners = await fetchRepoOwners();

  assert.equal(owners.items.length, 1);
  assert.equal(owners.items[0]?.login, 'nimbus-labs');
});

test('fetchRepoOwners rejects an unreadable payload', async () => {
  queued.push(jsonResponse(200, { owners: [] }));

  await assert.rejects(fetchRepoOwners(), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'invalid_response');
    assert.equal(error.status, 502);
    assert.equal(error.url, '/api/repos/owners');
    return true;
  });
});

test('fetchRepoOwners forwards abort and rejects with the abort cause', async () => {
  queued.push(
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true },
        );
      }),
  );
  const controller = new AbortController();

  const request = fetchRepoOwners(controller.signal);
  controller.abort();

  await assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof DOMException);
    assert.equal(error.name, 'AbortError');
    return true;
  });
});

test('createRepository POSTs the request with CSRF and returns the created summary', async () => {
  setCsrfToken('csrf-repos');
  queued.push(jsonResponse(201, REPO_SUMMARY));

  const created = await createRepository({
    owner: 'nimbus-labs',
    name: 'nimbus',
    description: 'Nimbus control plane',
    private: true,
    autoInit: true,
    defaultBranch: 'main',
  });

  assert.equal(calls[0]?.url, '/api/repos');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-repos');
  assert.equal(calls[0]?.headers['Content-Type'], 'application/json');
  assert.deepEqual(calls[0]?.body, {
    owner: 'nimbus-labs',
    name: 'nimbus',
    description: 'Nimbus control plane',
    private: true,
    autoInit: true,
    defaultBranch: 'main',
  });
  assert.equal(created.id, 42);
  assert.equal(created.fullName, 'nimbus-labs/nimbus');
  assert.equal(created.owner.type, 'organization');
});

test('createRepository rejects a success without a readable repository', async () => {
  setCsrfToken('csrf-repos');
  queued.push(jsonResponse(200, { ok: true }));

  await assert.rejects(
    createRepository({ name: 'nimbus' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'invalid_response');
      assert.equal(error.url, '/api/repos');
      return true;
    },
  );
});

test('fetchRepoGeneralSettings GETs the encoded settings route', async () => {
  queued.push(jsonResponse(200, SETTINGS_RESPONSE));

  const response = await fetchRepoGeneralSettings('nimbus labs', 'nimbus/ui#1');

  assert.equal(
    calls[0]?.url,
    '/api/repos/nimbus%20labs/nimbus%2Fui%231/settings',
  );
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[0]?.body, undefined);
  assert.equal(response.settings.fullName, 'nimbus-labs/nimbus');
  assert.equal(response.settings.canAdmin, true);
  assert.equal(response.branches.length, 2);
});

test('fetchRepoGeneralSettings rejects settings it cannot read', async () => {
  queued.push(jsonResponse(200, { settings: { name: 'nimbus' } }));

  await assert.rejects(
    fetchRepoGeneralSettings('nimbus-labs', 'nimbus'),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'invalid_response');
      return true;
    },
  );
});

test('updateRepoGeneralSettings PATCHes only the given fields with CSRF', async () => {
  setCsrfToken('csrf-repos');
  queued.push(
    jsonResponse(200, {
      ...SETTINGS_RESPONSE,
      settings: {
        ...SETTINGS,
        description: null,
        website: null,
        hasIssues: false,
        archived: true,
      },
    }),
  );

  const updated = await updateRepoGeneralSettings('nimbus-labs', 'nimbus', {
    description: null,
    website: null,
    hasIssues: false,
    archived: true,
  });

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/settings');
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-repos');
  assert.deepEqual(calls[0]?.body, {
    description: null,
    website: null,
    hasIssues: false,
    archived: true,
  });
  assert.equal(updated.settings.description, null);
  assert.equal(updated.settings.archived, true);
  assert.equal(updated.settings.hasIssues, false);
  assert.equal(updated.branches.length, 2);
});

test('updateRepoGeneralSettings refetches when the PATCH has no body', async () => {
  setCsrfToken('csrf-repos');
  queued.push(new Response(null, { status: 204 }));
  queued.push(jsonResponse(200, SETTINGS_RESPONSE));

  const updated = await updateRepoGeneralSettings('nimbus-labs', 'nimbus', {
    archived: true,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[1]?.method, 'GET');
  assert.equal(calls[1]?.url, '/api/repos/nimbus-labs/nimbus/settings');
  assert.equal(updated.settings.fullName, 'nimbus-labs/nimbus');
});

test('deleteRepository DELETEs with the typed confirmation and CSRF', async () => {
  setCsrfToken('csrf-repos');
  queued.push(
    jsonResponse(200, { deleted: true, fullName: 'nimbus-labs/nimbus' }),
  );

  const result = await deleteRepository('nimbus-labs', 'nimbus', {
    confirm: 'nimbus-labs/nimbus',
  });

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus');
  assert.equal(calls[0]?.method, 'DELETE');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-repos');
  assert.deepEqual(calls[0]?.body, { confirm: 'nimbus-labs/nimbus' });
  assert.deepEqual(result, { deleted: true, fullName: 'nimbus-labs/nimbus' });
});

test('deleteRepository treats a body-less 2xx as success', async () => {
  setCsrfToken('csrf-repos');
  queued.push(new Response(null, { status: 204 }));

  const result = await deleteRepository('nimbus-labs', 'nimbus', {
    confirm: 'nimbus-labs/nimbus',
  });

  assert.deepEqual(result, { deleted: true, fullName: 'nimbus-labs/nimbus' });
});

test('deleteRepository rejects an explicit deleted:false response', async () => {
  setCsrfToken('csrf-repos');
  queued.push(
    jsonResponse(200, { deleted: false, fullName: 'nimbus-labs/nimbus' }),
  );

  await assert.rejects(
    deleteRepository('nimbus-labs', 'nimbus', { confirm: 'nimbus-labs/nimbus' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'delete_failed');
      assert.equal(error.url, '/api/repos/nimbus-labs/nimbus');
      return true;
    },
  );
});

test('mutations surface normalised API errors with their field errors', async () => {
  setCsrfToken('csrf-repos');
  queued.push(
    jsonResponse(409, {
      error: {
        code: 'repository_exists',
        message: 'A repository with that name already exists for this owner.',
        fieldErrors: { name: 'That name is already taken under nimbus-labs.' },
        upstreamStatus: 409,
      },
    }),
  );

  await assert.rejects(
    createRepository({ owner: 'nimbus-labs', name: 'nimbus' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'repository_exists');
      assert.equal(
        error.message,
        'A repository with that name already exists for this owner.',
      );
      assert.deepEqual(error.fieldErrors, {
        name: 'That name is already taken under nimbus-labs.',
      });
      assert.equal(error.upstreamStatus, 409);
      return true;
    },
  );
});
