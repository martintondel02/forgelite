import type {
  CreateRepositoryWebhookRequest,
  RepositoryWebhook,
  UpdateRepositoryWebhookRequest,
} from '@forgelite/shared';

/**
 * Pure mapping and validation for the live repository-webhook slice.
 *
 * The shared contract deliberately never exposes the signing secret: payloads
 * carry only `secretSet`, which is all this module ever renders. Everything
 * here is React-free so Node's native test runner can import it.
 */

export const WEBHOOK_CONTENT_TYPES = [
  { value: 'json', label: 'JSON' },
  { value: 'form', label: 'form-encoded' },
] as const;

export type WebhookContentType = (typeof WEBHOOK_CONTENT_TYPES)[number]['value'];

export interface WebhookEventOption {
  id: string;
  label: string;
  description: string;
}

/**
 * Forgejo 17.0.x repository webhook event vocabulary (matches the BFF
 * allowlist). Unsupported umbrella names such as `status`, `milestone`,
 * `workflow_run` or `workflow_job` must not be offered.
 */
export const WEBHOOK_EVENT_CATALOG: readonly WebhookEventOption[] = [
  { id: 'create', label: 'create', description: 'Forgejo event: create.' },
  { id: 'delete', label: 'delete', description: 'Forgejo event: delete.' },
  { id: 'fork', label: 'fork', description: 'Forgejo event: fork.' },
  { id: 'push', label: 'push', description: 'Forgejo event: push.' },
  { id: 'issues', label: 'issues', description: 'Forgejo event: issues.' },
  { id: 'issue_assign', label: 'issue_assign', description: 'Forgejo event: issue_assign.' },
  { id: 'issue_label', label: 'issue_label', description: 'Forgejo event: issue_label.' },
  { id: 'issue_milestone', label: 'issue_milestone', description: 'Forgejo event: issue_milestone.' },
  { id: 'issue_comment', label: 'issue_comment', description: 'Forgejo event: issue_comment.' },
  { id: 'pull_request', label: 'pull_request', description: 'Forgejo event: pull_request.' },
  { id: 'pull_request_assign', label: 'pull_request_assign', description: 'Forgejo event: pull_request_assign.' },
  { id: 'pull_request_label', label: 'pull_request_label', description: 'Forgejo event: pull_request_label.' },
  { id: 'pull_request_milestone', label: 'pull_request_milestone', description: 'Forgejo event: pull_request_milestone.' },
  { id: 'pull_request_comment', label: 'pull_request_comment', description: 'Forgejo event: pull_request_comment.' },
  { id: 'pull_request_review_approved', label: 'pull_request_review_approved', description: 'Forgejo event: pull_request_review_approved.' },
  { id: 'pull_request_review_rejected', label: 'pull_request_review_rejected', description: 'Forgejo event: pull_request_review_rejected.' },
  { id: 'pull_request_review_comment', label: 'pull_request_review_comment', description: 'Forgejo event: pull_request_review_comment.' },
  { id: 'pull_request_sync', label: 'pull_request_sync', description: 'Forgejo event: pull_request_sync.' },
  { id: 'pull_request_review_request', label: 'pull_request_review_request', description: 'Forgejo event: pull_request_review_request.' },
  { id: 'wiki', label: 'wiki', description: 'Forgejo event: wiki.' },
  { id: 'repository', label: 'repository', description: 'Forgejo event: repository.' },
  { id: 'release', label: 'release', description: 'Forgejo event: release.' },
  { id: 'package', label: 'package', description: 'Forgejo event: package.' },
  { id: 'schedule', label: 'schedule', description: 'Forgejo event: schedule.' },
  { id: 'workflow_dispatch', label: 'workflow_dispatch', description: 'Forgejo event: workflow_dispatch.' },
  { id: 'action_run_failure', label: 'action_run_failure', description: 'Forgejo event: action_run_failure.' },
  { id: 'action_run_success', label: 'action_run_success', description: 'Forgejo event: action_run_success.' },
  { id: 'workflow_run_blocked', label: 'workflow_run_blocked', description: 'Forgejo event: workflow_run_blocked.' },
  { id: 'workflow_run_cancelled', label: 'workflow_run_cancelled', description: 'Forgejo event: workflow_run_cancelled.' },
  { id: 'workflow_run_failure', label: 'workflow_run_failure', description: 'Forgejo event: workflow_run_failure.' },
  { id: 'workflow_run_running', label: 'workflow_run_running', description: 'Forgejo event: workflow_run_running.' },
  { id: 'workflow_run_skipped', label: 'workflow_run_skipped', description: 'Forgejo event: workflow_run_skipped.' },
  { id: 'workflow_run_success', label: 'workflow_run_success', description: 'Forgejo event: workflow_run_success.' },
  { id: 'workflow_run_waiting', label: 'workflow_run_waiting', description: 'Forgejo event: workflow_run_waiting.' },
  { id: 'workflow_job_blocked', label: 'workflow_job_blocked', description: 'Forgejo event: workflow_job_blocked.' },
  { id: 'workflow_job_cancelled', label: 'workflow_job_cancelled', description: 'Forgejo event: workflow_job_cancelled.' },
  { id: 'workflow_job_failure', label: 'workflow_job_failure', description: 'Forgejo event: workflow_job_failure.' },
  { id: 'workflow_job_running', label: 'workflow_job_running', description: 'Forgejo event: workflow_job_running.' },
  { id: 'workflow_job_skipped', label: 'workflow_job_skipped', description: 'Forgejo event: workflow_job_skipped.' },
  { id: 'workflow_job_success', label: 'workflow_job_success', description: 'Forgejo event: workflow_job_success.' },
  { id: 'workflow_job_waiting', label: 'workflow_job_waiting', description: 'Forgejo event: workflow_job_waiting.' },
];

const EVENT_LABELS: ReadonlyMap<string, string> = new Map(
  WEBHOOK_EVENT_CATALOG.map((event) => [event.id, event.label]),
);

export function webhookEventLabel(id: string): string {
  return EVENT_LABELS.get(id) ?? id;
}

export function webhookEventLabels(events: ReadonlyArray<string>): string[] {
  return events.map((event) => webhookEventLabel(event));
}

/* ------------------------------------------------------------------ */
/* Normalisation                                                       */
/* ------------------------------------------------------------------ */

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function normalizeRepositoryWebhook(raw: unknown): RepositoryWebhook | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = finiteNumber(record.id);
  const url = trimmedString(record.url).trim();
  if (id === null || id < 0 || url.length === 0) return null;
  const contentType = record.contentType === 'form' ? 'form' : 'json';
  const events = Array.isArray(record.events)
    ? record.events.filter((event): event is string => typeof event === 'string')
    : [];
  const createdAt = trimmedString(record.createdAt);
  return {
    id,
    url,
    contentType,
    events,
    active: record.active === true,
    secretSet: record.secretSet === true,
    lastStatus: finiteNumber(record.lastStatus),
    lastDeliveryAt: stringOrNull(record.lastDeliveryAt),
    createdAt,
    updatedAt: trimmedString(record.updatedAt) || createdAt,
  };
}

/**
 * The shared contract does not define a webhook-list envelope, so both a bare
 * array (Forgejo style) and `{ items: [...] }` are accepted. `null` means the
 * payload was not a list at all.
 */
export function normalizeWebhookList(raw: unknown): RepositoryWebhook[] | null {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : null;
  if (!rows) return null;
  return sortWebhooks(
    rows
      .map((row) => normalizeRepositoryWebhook(row))
      .filter((row): row is RepositoryWebhook => row !== null),
  );
}

export function sortWebhooks(
  webhooks: ReadonlyArray<RepositoryWebhook>,
): RepositoryWebhook[] {
  return [...webhooks].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    return right.id - left.id;
  });
}

/* ------------------------------------------------------------------ */
/* Draft + validation                                                  */
/* ------------------------------------------------------------------ */

export interface WebhookDraft {
  url: string;
  contentType: WebhookContentType;
  events: string[];
  active: boolean;
  /** Empty means “no secret typed”; the stored secret is never returned. */
  secret: string;
}

export interface WebhookDraftErrors {
  url?: string;
  events?: string;
  secret?: string;
}

export const WEBHOOK_SECRET_MIN_LENGTH = 8;
export const WEBHOOK_SECRET_MAX_LENGTH = 128;

export function defaultWebhookDraft(): WebhookDraft {
  return {
    url: '',
    contentType: 'json',
    events: ['push', 'pull_request'],
    active: true,
    secret: '',
  };
}

export function webhookDraftFromWebhook(webhook: RepositoryWebhook): WebhookDraft {
  return {
    url: webhook.url,
    contentType: webhook.contentType,
    events: [...webhook.events],
    active: webhook.active,
    secret: '',
  };
}

export function validateWebhookUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'Enter the payload URL.';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Enter a full URL, for example https://example.com/hooks/forgelite.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'The payload URL must use http:// or https://.';
  }
  if (parsed.hostname.length === 0) return 'The payload URL needs a host.';
  return null;
}

export function validateWebhookDraft(draft: WebhookDraft): WebhookDraftErrors {
  const errors: WebhookDraftErrors = {};
  const urlError = validateWebhookUrl(draft.url);
  if (urlError) errors.url = urlError;
  if (draft.events.length === 0) {
    errors.events = 'Select at least one event to deliver.';
  }
  const secret = draft.secret.trim();
  if (secret.length > 0) {
    if (secret.length < WEBHOOK_SECRET_MIN_LENGTH) {
      errors.secret = `Use at least ${WEBHOOK_SECRET_MIN_LENGTH} characters for the signing secret.`;
    } else if (secret.length > WEBHOOK_SECRET_MAX_LENGTH) {
      errors.secret = `Keep the signing secret under ${WEBHOOK_SECRET_MAX_LENGTH} characters.`;
    }
  }
  return errors;
}

export function hasWebhookDraftErrors(errors: WebhookDraftErrors): boolean {
  return Object.keys(errors).length > 0;
}

function uniqueEvents(events: ReadonlyArray<string>): string[] {
  return Array.from(
    new Set(events.map((event) => event.trim()).filter((event) => event.length > 0)),
  );
}

export function buildCreateWebhookRequest(draft: WebhookDraft): CreateRepositoryWebhookRequest {
  const request: CreateRepositoryWebhookRequest = {
    url: draft.url.trim(),
    contentType: draft.contentType,
    events: uniqueEvents(draft.events),
    active: draft.active,
  };
  const secret = draft.secret.trim();
  if (secret.length > 0) request.secret = secret;
  return request;
}

/**
 * The edit form always sends the full configuration (the shared update type is
 * partial, but a full replace is simpler to reason about). The secret is only
 * included when the operator typed a new one — an empty field means “keep the
 * existing secret”, which the API can express by omitting it.
 */
export function buildUpdateWebhookRequest(draft: WebhookDraft): UpdateRepositoryWebhookRequest {
  const request: UpdateRepositoryWebhookRequest = {
    url: draft.url.trim(),
    contentType: draft.contentType,
    events: uniqueEvents(draft.events),
    active: draft.active,
  };
  // Forgejo 17 cannot rotate a webhook secret in place. Rotate by deleting and
  // recreating the webhook; never send a secret on PATCH.
  return request;
}

export function pickWebhookFieldErrors(
  fieldErrors: Record<string, string> | undefined,
): WebhookDraftErrors {
  const picked: WebhookDraftErrors = {};
  if (!fieldErrors) return picked;
  for (const field of ['url', 'events', 'secret'] as const) {
    const message = fieldErrors[field];
    if (typeof message === 'string' && message.trim().length > 0) picked[field] = message;
  }
  return picked;
}

/* ------------------------------------------------------------------ */
/* Delivery / secret display                                           */
/* ------------------------------------------------------------------ */

export type DeliveryTone = 'success' | 'warning' | 'danger' | 'muted';

export function deliveryTone(status: number | null): DeliveryTone {
  if (status === null || !Number.isFinite(status)) return 'muted';
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'warning';
  return 'danger';
}

export function deliveryStatusLabel(status: number | null): string {
  return status === null ? 'No deliveries' : `Last ${status}`;
}

/** Human indicator for `secretSet`; the secret value is never available. */
export function secretStateLabel(secretSet: boolean): string {
  return secretSet ? 'Signing secret configured' : 'No signing secret';
}

/** Random hex secret for the create/edit form (generated locally, never read back). */
export function generateWebhookSecret(
  randomBytes?: (length: number) => Uint8Array,
): string {
  const length = 24;
  const bytes = new Uint8Array(new ArrayBuffer(length));
  if (randomBytes) {
    bytes.set(randomBytes(length));
  } else {
    globalThis.crypto.getRandomValues(bytes);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
