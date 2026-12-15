import { useEffect, useState } from 'react';
import { KeyRound, Plus, RefreshCw, Save } from 'lucide-react';
import type { RepositoryWebhook } from '@forgelite/shared';
import { Button, CopyButton, Modal, SegmentedControl } from '../../components/ui';
import { ToggleRow } from '../../components/ops/primitives';
import { cn, plural } from '../../lib/utils';
import { ApiError } from '../api';
import { LiveFormError } from '../live-ui';
import { createRepositoryWebhook, updateRepositoryWebhook } from './webhooks-api';
import {
  WEBHOOK_CONTENT_TYPES,
  WEBHOOK_EVENT_CATALOG,
  WEBHOOK_SECRET_MAX_LENGTH,
  WEBHOOK_SECRET_MIN_LENGTH,
  buildCreateWebhookRequest,
  buildUpdateWebhookRequest,
  defaultWebhookDraft,
  generateWebhookSecret,
  hasWebhookDraftErrors,
  pickWebhookFieldErrors,
  secretStateLabel,
  validateWebhookDraft,
  webhookDraftFromWebhook,
  type WebhookContentType,
  type WebhookDraft,
  type WebhookDraftErrors,
} from './webhooks-format';

/**
 * Create/edit dialog for a repository webhook.
 *
 * The secret field is always blank in edit mode: the API never returns stored
 * secrets, so “leave blank” means keep the current one. Anything typed here is
 * sent once and wiped when the dialog closes.
 */

export interface WebhookFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  owner: string;
  repo: string;
  /** Existing webhook when `mode === 'edit'`. */
  webhook: RepositoryWebhook | null;
  onClose: () => void;
  /** Receives the created/updated webhook when the API echoed one. */
  onSaved: (mode: 'create' | 'edit', webhook: RepositoryWebhook | undefined) => void;
}

export function WebhookFormModal({
  open,
  mode,
  owner,
  repo,
  webhook,
  onClose,
  onSaved,
}: WebhookFormModalProps) {
  const [draft, setDraft] = useState<WebhookDraft>(defaultWebhookDraft);
  const [errors, setErrors] = useState<WebhookDraftErrors>({});
  const [urlTouched, setUrlTouched] = useState(false);
  const [serverError, setServerError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      /* SECURITY: wipe any typed secret as soon as the dialog closes. */
      setDraft(defaultWebhookDraft());
      setErrors({});
      setServerError(null);
      setUrlTouched(false);
      setSubmitting(false);
      return;
    }
    setDraft(
      mode === 'edit' && webhook
        ? webhookDraftFromWebhook(webhook)
        : defaultWebhookDraft(),
    );
    setErrors({});
    setServerError(null);
    setUrlTouched(false);
    setSubmitting(false);
    // Reset only when the dialog opens for a specific webhook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, webhook?.id]);

  function updateDraft<K extends keyof WebhookDraft>(key: K, value: WebhookDraft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  function toggleEvent(event: string) {
    setDraft((previous) => {
      const events = previous.events.includes(event)
        ? previous.events.filter((entry) => entry !== event)
        : [...previous.events, event];
      return { ...previous, events };
    });
    setErrors((previous) => ({ ...previous, events: undefined }));
  }

  function generateSecret() {
    updateDraft('secret', generateWebhookSecret());
    setErrors((previous) => ({ ...previous, secret: undefined }));
  }

  async function submit() {
    setUrlTouched(true);
    const nextErrors = validateWebhookDraft(draft);
    setErrors(nextErrors);
    if (hasWebhookDraftErrors(nextErrors)) return;
    if (mode === 'edit' && !webhook) return;

    setSubmitting(true);
    setServerError(null);
    try {
      const saved =
        mode === 'create'
          ? await createRepositoryWebhook(owner, repo, buildCreateWebhookRequest(draft))
          : await updateRepositoryWebhook(
              owner,
              repo,
              (webhook as RepositoryWebhook).id,
              buildUpdateWebhookRequest(draft),
            );
      onSaved(mode, saved);
      onClose();
    } catch (error) {
      if (error instanceof ApiError) {
        setErrors((previous) => ({ ...previous, ...pickWebhookFieldErrors(error.fieldErrors) }));
      }
      setServerError(error);
    } finally {
      setSubmitting(false);
    }
  }

  const urlError = urlTouched ? errors.url : undefined;
  const eventsError = draft.events.length === 0 ? errors.events : undefined;
  const secretError = errors.secret;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={mode === 'create' ? 'Add webhook' : 'Edit webhook'}
      description={
        mode === 'create'
          ? 'ForgeLite POSTs a signed payload to this endpoint for each selected event. Respond with a 2xx to acknowledge a delivery.'
          : 'Update the endpoint, event subscriptions or active state. Forgejo cannot rotate a signing secret in place — delete and recreate the webhook to change it.'
      }
      footer={
        <>
          <span className="modal-footer__hint">
            {draft.events.length} {plural(draft.events.length, 'event')} ·{' '}
            {draft.contentType === 'json' ? 'JSON' : 'form-encoded'} ·{' '}
            {draft.active ? 'active' : 'disabled'}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={submitting} onClick={() => void submit()}>
            {mode === 'create' ? (
              <>
                <Plus /> Add webhook
              </>
            ) : (
              <>
                <Save /> Save changes
              </>
            )}
          </Button>
        </>
      }
    >
      <div className="ops-form">
        <LiveFormError error={serverError} />

        <label className="field">
          <span className="field-label">Payload URL</span>
          <input
            className={cn('input mono', urlError && 'is-invalid')}
            value={draft.url}
            onChange={(event) => {
              updateDraft('url', event.target.value);
              setErrors((previous) => ({ ...previous, url: undefined }));
            }}
            onBlur={() => setUrlTouched(true)}
            placeholder="https://example.com/hooks/forgelite"
            spellCheck={false}
            aria-invalid={Boolean(urlError)}
          />
          <span className={cn('field-hint', urlError && 'text-danger')}>
            {urlError ?? 'Must be an https:// URL by default; http:// only when the operator has opted in. Deliveries include the event type.'}
          </span>
        </label>

        <div className="field">
          <span className="field-label">Content type</span>
          <SegmentedControl<WebhookContentType>
            value={draft.contentType}
            onChange={(value) => updateDraft('contentType', value)}
            ariaLabel="Webhook content type"
            options={[...WEBHOOK_CONTENT_TYPES]}
          />
          <span className="field-hint">How the JSON payload is encoded in the request body.</span>
        </div>

        <div className="field">
          <div className="ops-scope-head">
            <span className="field-label">Events</span>
            <span className={cn('ops-muted', eventsError && 'text-danger')}>
              {eventsError ?? `${draft.events.length} selected`}
            </span>
          </div>
          <div className="ops-event-grid" role="group" aria-label="Webhook events">
            {WEBHOOK_EVENT_CATALOG.map((event) => (
              <label
                className={cn('ops-event-option', draft.events.includes(event.id) && 'is-selected')}
                key={event.id}
                title={event.description}
              >
                <input
                  type="checkbox"
                  checked={draft.events.includes(event.id)}
                  onChange={() => toggleEvent(event.id)}
                />
                <span className="ops-event-option__copy">
                  <span className="mono">{event.label}</span>
                  <span>{event.description}</span>
                </span>
              </label>
            ))}
          </div>
          <span className={cn('field-hint', eventsError && 'text-danger')}>
            {eventsError ?? 'At least one event is required.'}
          </span>
        </div>

        {mode === 'create' && (
          <div className="field">
            <div className="ops-scope-head">
              <span className="field-label">Signing secret (optional)</span>
            </div>
            <div className="ops-inline-field">
              <input
                className={cn('input input--mono', secretError && 'is-invalid')}
                value={draft.secret}
                onChange={(event) => {
                  updateDraft('secret', event.target.value);
                  setErrors((previous) => ({ ...previous, secret: undefined }));
                }}
                placeholder="Optional HMAC secret"
                maxLength={WEBHOOK_SECRET_MAX_LENGTH}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(secretError)}
              />
              <Button size="sm" onClick={generateSecret} title="Generate a random secret">
                <RefreshCw /> Generate
              </Button>
              {draft.secret.trim().length > 0 && (
                <CopyButton value={draft.secret} label="Copy generated secret" />
              )}
            </div>
            <span className={cn('field-hint', secretError && 'text-danger')}>
              {secretError ??
                `At least ${WEBHOOK_SECRET_MIN_LENGTH} characters when set. Used to sign deliveries with HMAC-SHA256.`}
            </span>
          </div>
        )}
        {mode === 'edit' && webhook && (
          <div className="field">
            <span className="field-label">Signing secret</span>
            <span className="field-hint">
              {secretStateLabel(webhook.secretSet)}. Forgejo cannot rotate a webhook secret in
              place — delete and recreate this webhook to change it.
            </span>
          </div>
        )}
        <ToggleRow
          title="Active"
          description="Deliver events immediately. Disabled webhooks keep their configuration but receive nothing."
          checked={draft.active}
          onChange={(active) => updateDraft('active', active)}
        />
      </div>
    </Modal>
  );
}
