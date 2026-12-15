import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, setCsrfToken } from '../src/live/api.ts';
import {
  createRepositoryWebhook,
  deleteRepositoryWebhook,
  fetchRepositoryWebhooks,
  repoWebhooksPath,
  repositoryWebhookPath,
  updateRepositoryWebhook,
} from '../src/live/webhooks/webhooks-api.ts';

/**
 * Repository-webhook action client tests: URL encoding, methods/bodies and
 * CSRF handling through the shared live API client.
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

const WEBHOOK = {
  id: 12,
  url: 'https://ci.example.test/hooks/forgelite',
  contentType: 'json',
  events: ['push', 'pull_request'],
  active: true,
  secretSet: true,
  lastStatus: 200,
  lastDeliveryAt: '2026-12-01T10:00:00.000Z',
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-02T09:00:00.000Z',
};

test('repoWebhooksPath encodes owner and repo segments', () => {
  assert.equal(
    repoWebhooksPath('nimbus labs', 'nimbus/ui#1'),
    '/api/repos/nimbus%20labs/nimbus%2Fui%231/webhooks',
  );
  assert.equal(
    repositoryWebhookPath('nimbus-labs', 'nimbus', 12),
    '/api/repos/nimbus-labs/nimbus/webhooks/12',
  );
});

test('fetchRepositoryWebhooks GETs the list and normalises a bare array', async () => {
  queued.push(jsonResponse(200, [WEBHOOK]));
  const webhooks = await fetchRepositoryWebhooks('nimbus-labs', 'nimbus');
  assert.equal(webhooks.length, 1);
  assert.equal(webhooks[0]?.url, WEBHOOK.url);
  assert.deepEqual(calls[0], {
    url: '/api/repos/nimbus-labs/nimbus/webhooks',
    method: 'GET',
    headers: { Accept: 'application/json' },
    body: undefined,
  });
});

test('fetchRepositoryWebhooks accepts an { items } envelope and rejects junk', async () => {
  queued.push(jsonResponse(200, { items: [WEBHOOK] }));
  assert.equal((await fetchRepositoryWebhooks('a', 'b')).length, 1);

  queued.push(jsonResponse(200, { webhooks: [] }));
  await assert.rejects(fetchRepositoryWebhooks('a', 'b'), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('createRepositoryWebhook POSTs the request with the CSRF header', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(jsonResponse(201, WEBHOOK));

  const created = await createRepositoryWebhook('nimbus-labs', 'nimbus', {
    url: 'https://ci.example.test/hooks/forgelite',
    contentType: 'json',
    events: ['push'],
    active: true,
    secret: 'super-secret-value',
  });

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/webhooks');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-hooks');
  assert.deepEqual(calls[0]?.body, {
    url: 'https://ci.example.test/hooks/forgelite',
    contentType: 'json',
    events: ['push'],
    active: true,
    secret: 'super-secret-value',
  });
  assert.equal(created?.id, 12);
});

test('createRepositoryWebhook tolerates a 204/bodyless response', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(new Response(null, { status: 204 }));
  assert.equal(
    await createRepositoryWebhook('a', 'b', {
      url: 'https://x.test/h',
      contentType: 'form',
      events: ['push'],
      active: false,
    }),
    undefined,
  );
});

test('createRepositoryWebhook treats a non-echoing success as created', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(jsonResponse(200, { ok: true }));
  assert.equal(
    await createRepositoryWebhook('a', 'b', {
      url: 'https://x.test/h',
      contentType: 'json',
      events: ['push'],
      active: true,
    }),
    undefined,
  );
});

test('updateRepositoryWebhook PATCHes the encoded id with a partial body', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(jsonResponse(200, { ...WEBHOOK, active: false }));

  const updated = await updateRepositoryWebhook('nimbus-labs', 'nimbus', 12, {
    active: false,
  });

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/webhooks/12');
  assert.equal(calls[0]?.method, 'PATCH');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-hooks');
  assert.deepEqual(calls[0]?.body, { active: false });
  assert.equal(updated?.active, false);
});

test('deleteRepositoryWebhook DELETEs the encoded id with CSRF', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(new Response(null, { status: 204 }));

  await deleteRepositoryWebhook('nimbus-labs', 'nimbus', 12);

  assert.equal(calls[0]?.url, '/api/repos/nimbus-labs/nimbus/webhooks/12');
  assert.equal(calls[0]?.method, 'DELETE');
  assert.equal(calls[0]?.headers['X-CSRF-Token'], 'csrf-hooks');
});

test('webhook mutations surface normalised API errors', async () => {
  setCsrfToken('csrf-hooks');
  queued.push(
    jsonResponse(422, {
      error: {
        code: 'validation_error',
        message: 'The payload URL is invalid.',
        fieldErrors: { url: 'Must be https.' },
      },
    }),
  );

  await assert.rejects(
    createRepositoryWebhook('a', 'b', {
      url: 'ftp://x.test',
      contentType: 'json',
      events: ['push'],
      active: true,
    }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 422);
      assert.deepEqual(error.fieldErrors, { url: 'Must be https.' });
      return true;
    },
  );
});
