import test from 'node:test';
import assert from 'node:assert/strict';
import type { RepositoryWebhook } from '@forgelite/shared';
import {
  WEBHOOK_CONTENT_TYPES,
  WEBHOOK_EVENT_CATALOG,
  buildCreateWebhookRequest,
  buildUpdateWebhookRequest,
  defaultWebhookDraft,
  deliveryStatusLabel,
  deliveryTone,
  generateWebhookSecret,
  hasWebhookDraftErrors,
  normalizeRepositoryWebhook,
  normalizeWebhookList,
  pickWebhookFieldErrors,
  secretStateLabel,
  sortWebhooks,
  validateWebhookDraft,
  validateWebhookUrl,
  webhookDraftFromWebhook,
  webhookEventLabel,
  webhookEventLabels,
} from '../src/live/webhooks/webhooks-format.ts';

/**
 * Pure repository-webhook mappers and validation: never invents a secret,
 * never sends a blank secret, and normalises unreadable rows out of the list.
 */

const WEBHOOK: RepositoryWebhook = {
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

test('event catalog and content types are unique and non-empty', () => {
  const ids = WEBHOOK_EVENT_CATALOG.map((event) => event.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('push'));
  assert.ok(ids.includes('pull_request'));
  assert.ok(ids.includes('workflow_run_success'));
  assert.equal(ids.includes('workflow_run'), false);
  assert.equal(ids.includes('status'), false);
  assert.equal(ids.includes('milestone'), false);
  assert.deepEqual(
    WEBHOOK_CONTENT_TYPES.map((type) => type.value),
    ['json', 'form'],
  );
  assert.equal(webhookEventLabel('push'), 'push');
  assert.equal(webhookEventLabel('custom_event'), 'custom_event');
  assert.deepEqual(webhookEventLabels(['push', 'issues']), ['push', 'issues']);
});

test('normalizeRepositoryWebhook defaults defensively and keeps secretSet only', () => {
  assert.equal(normalizeRepositoryWebhook(null), null);
  assert.equal(normalizeRepositoryWebhook({ url: 'https://x.test' }), null);

  const webhook = normalizeRepositoryWebhook({
    id: 3,
    url: ' https://example.test/hook ',
    contentType: 'form',
    events: ['push', 7],
    active: 1,
    secretSet: true,
    lastStatus: '500',
    lastDeliveryAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(webhook, {
    id: 3,
    url: 'https://example.test/hook',
    contentType: 'form',
    events: ['push'],
    active: false,
    secretSet: true,
    lastStatus: null,
    lastDeliveryAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal('secret' in (webhook as object), false);
});

test('normalizeWebhookList accepts bare arrays and envelopes, sorts newest first', () => {
  const older = { ...WEBHOOK, id: 1, createdAt: '2026-01-01T00:00:00.000Z' };
  const newer = { ...WEBHOOK, id: 2, createdAt: '2026-02-01T00:00:00.000Z' };
  assert.deepEqual(
    normalizeWebhookList([older, newer])?.map((webhook) => webhook.id),
    [2, 1],
  );
  assert.deepEqual(
    normalizeWebhookList({ items: [older, newer] })?.map((webhook) => webhook.id),
    [2, 1],
  );
  assert.equal(normalizeWebhookList({ hooks: [] }), null);
  assert.equal(normalizeWebhookList(null), null);
  assert.deepEqual(sortWebhooks([older]).map((webhook) => webhook.id), [1]);
});

test('default draft targets push/pull_request and starts without a secret', () => {
  const draft = defaultWebhookDraft();
  assert.deepEqual(draft.events, ['push', 'pull_request']);
  assert.equal(draft.active, true);
  assert.equal(draft.contentType, 'json');
  assert.equal(draft.secret, '');
  assert.equal(draft.url, '');
});

test('edit drafts never prefill the stored secret', () => {
  const draft = webhookDraftFromWebhook(WEBHOOK);
  assert.deepEqual(draft.events, ['push', 'pull_request']);
  assert.equal(draft.secret, '');
  assert.equal(draft.url, WEBHOOK.url);
});

test('URL validation only accepts http(s) URLs with a host', () => {
  assert.equal(validateWebhookUrl(''), 'Enter the payload URL.');
  assert.equal(validateWebhookUrl('https://example.test/hooks'), null);
  assert.equal(validateWebhookUrl('http://10.0.0.5:8080/hook'), null);
  assert.match(validateWebhookUrl('ftp://example.test') ?? '', /http/);
  assert.match(validateWebhookUrl('not a url') ?? '', /full URL/);
  assert.match(validateWebhookUrl('https://') ?? '', /full URL|host/);
});

test('draft validation requires events and length-checks typed secrets', () => {
  const base = { ...defaultWebhookDraft(), url: 'https://example.test/hook' };
  assert.deepEqual(validateWebhookDraft(base), {});
  assert.match(
    validateWebhookDraft({ ...base, events: [] }).events ?? '',
    /at least one event/,
  );
  assert.match(
    validateWebhookDraft({ ...base, url: 'mailto:ops@example.test' }).url ?? '',
    /http/,
  );
  assert.match(
    validateWebhookDraft({ ...base, secret: 'short' }).secret ?? '',
    /at least 8/,
  );
  assert.equal(hasWebhookDraftErrors(validateWebhookDraft(base)), false);
  assert.equal(hasWebhookDraftErrors(validateWebhookDraft({ ...base, events: [] })), true);
});

test('create request dedupes events and only includes a non-empty secret', () => {
  const base = {
    url: '  https://example.test/hook  ',
    contentType: 'form' as const,
    events: ['push', ' push ', 'issues', ''],
    active: false,
    secret: '',
  };
  assert.deepEqual(buildCreateWebhookRequest(base), {
    url: 'https://example.test/hook',
    contentType: 'form',
    events: ['push', 'issues'],
    active: false,
  });
  assert.deepEqual(buildCreateWebhookRequest({ ...base, secret: '  secret-value  ' }), {
    url: 'https://example.test/hook',
    contentType: 'form',
    events: ['push', 'issues'],
    active: false,
    secret: 'secret-value',
  });
});

test('update request keeps the stored secret when the field is blank', () => {
  const draft = webhookDraftFromWebhook(WEBHOOK);
  const withoutSecret = buildUpdateWebhookRequest(draft);
  assert.equal('secret' in (withoutSecret as object), false);
  assert.equal(withoutSecret.url, WEBHOOK.url);

  // Forgejo cannot rotate a webhook secret in place; PATCH never carries one.
  const withTypedSecret = buildUpdateWebhookRequest({ ...draft, secret: 'new-secret' });
  assert.equal('secret' in (withTypedSecret as object), false);
});

test('pickWebhookFieldErrors keeps only url/events/secret', () => {
  assert.deepEqual(
    pickWebhookFieldErrors({ url: 'Invalid.', events: 'Empty.', active: 'Nope.' }),
    { url: 'Invalid.', events: 'Empty.' },
  );
  assert.deepEqual(pickWebhookFieldErrors(undefined), {});
});

test('delivery tone/status labels map HTTP codes to badge tones', () => {
  assert.equal(deliveryTone(null), 'muted');
  assert.equal(deliveryTone(200), 'success');
  assert.equal(deliveryTone(204), 'success');
  assert.equal(deliveryTone(302), 'warning');
  assert.equal(deliveryTone(500), 'danger');
  assert.equal(deliveryStatusLabel(null), 'No deliveries');
  assert.equal(deliveryStatusLabel(200), 'Last 200');
  assert.equal(secretStateLabel(true), 'Signing secret configured');
  assert.equal(secretStateLabel(false), 'No signing secret');
});

test('generateWebhookSecret produces a hex secret and supports injected bytes', () => {
  const injected = generateWebhookSecret((length) => {
    const bytes = new Uint8Array(length);
    bytes.fill(0xab);
    return bytes;
  });
  assert.equal(injected.length, 48);
  assert.match(injected, /^(ab){24}$/);

  const random = generateWebhookSecret();
  assert.equal(random.length, 48);
  assert.match(random, /^[0-9a-f]{48}$/);
});
