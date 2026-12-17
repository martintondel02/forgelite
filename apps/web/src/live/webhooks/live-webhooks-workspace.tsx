import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  KeyRound,
  Lock,
  Pencil,
  Plug,
  Plus,
  Settings,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import type { RepositoryWebhook } from '@opengit/shared';
import {
  Badge,
  Button,
  EmptyState,
  Modal,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { Switch } from '../../components/ops/primitives';
import { cn } from '../../lib/utils';
import { hueFor } from '../names';
import {
  LiveErrorCard,
  LiveFormError,
  LiveToastStack,
  LiveUnavailableCard,
  useLiveToasts,
  type LivePushToast,
} from '../live-ui';
import { GeneralSettingsSection } from '../repos';
import { deleteRepositoryWebhook, fetchRepositoryWebhooks, updateRepositoryWebhook } from './webhooks-api';
import { WebhookFormModal } from './live-webhook-modal';
import {
  deliveryStatusLabel,
  deliveryTone,
  secretStateLabel,
  sortWebhooks,
} from './webhooks-format';
import '../../styles/ops.css';
import './live-webhooks.css';

/**
 * Live repository settings at `/repos/:owner/:repo/settings`.
 *
 * `general` renders the General settings editor, and `webhooks` keeps the
 * repository webhook manager. Access and integration settings are not wired
 * and get an honest unavailable card.
 *
 * The webhook API never returns a signing secret, so the UI can only show
 * whether one is configured. Delivery history is not part of the shared
 * contract either; only the last status code and timestamp reported by the
 * BFF are rendered.
 */

export interface LiveWebhooksWorkspaceProps {
  owner: string;
  repo: string;
  /** Route section (`general` or `webhooks`; anything else stays honest). */
  section: string;
}

type WebhooksState =
  | { status: 'loading' }
  | { status: 'ready'; items: RepositoryWebhook[] }
  | { status: 'error'; error: unknown };

const SETTINGS_SECTIONS = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'access', label: 'Access', icon: Lock },
  { id: 'webhooks', label: 'Webhooks', icon: Webhook },
  { id: 'integrations', label: 'Integrations', icon: Plug },
] as const;

function repoSettingsHref(owner: string, repo: string, section?: string): string {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/settings`;
  return section ? `${base}/${section}` : base;
}

function WebhooksSkeleton() {
  return (
    <div className="ops-settings-content" aria-busy="true" aria-label="Loading webhooks">
      <header className="ops-settings-head">
        <div>
          <Skeleton width={170} height={18} />
          <Skeleton width="56%" height={10} style={{ marginTop: 10 }} />
        </div>
        <Skeleton width={126} height={32} />
      </header>
      {[0, 1].map((index) => (
        <div className="card ops-hook live-hook-skeleton" key={index}>
          <div className="ops-hook__head">
            <Skeleton width={10} height={10} circle />
            <div className="grow stack gap-6">
              <Skeleton width={`${48 + index * 10}%`} height={12} />
              <Skeleton width={`${32 + index * 6}%`} height={9} />
            </div>
            <Skeleton width={38} height={20} />
          </div>
          <div className="ops-hook__body">
            <Skeleton width="64%" height={10} />
            <Skeleton width="42%" height={10} style={{ marginTop: 10 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function WebhooksSection({
  owner,
  repo,
  pushToast,
}: {
  owner: string;
  repo: string;
  pushToast: LivePushToast;
}) {
  const [state, setState] = useState<WebhooksState>({ status: 'loading' });
  const [reloadId, setReloadId] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [editTarget, setEditTarget] = useState<RepositoryWebhook | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RepositoryWebhook | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    fetchRepositoryWebhooks(owner, repo, controller.signal)
      .then((items) => {
        if (!active) return;
        setState({ status: 'ready', items: sortWebhooks(items) });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [owner, repo, reloadId]);

  const items = state.status === 'ready' ? state.items : [];
  const summary = useMemo(
    () => ({
      total: items.length,
      enabled: items.filter((item) => item.active).length,
      secrets: items.filter((item) => item.secretSet).length,
    }),
    [items],
  );

  async function refresh(fallbackItems?: RepositoryWebhook[]) {
    if (fallbackItems) {
      setState({ status: 'ready', items: sortWebhooks(fallbackItems) });
      return;
    }
    try {
      const next = await fetchRepositoryWebhooks(owner, repo);
      setState({ status: 'ready', items: sortWebhooks(next) });
    } catch {
      setReloadId((value) => value + 1);
    }
  }

  function openCreate() {
    setEditTarget(null);
    setFormMode('create');
    setFormOpen(true);
  }

  function openEdit(webhook: RepositoryWebhook) {
    setEditTarget(webhook);
    setFormMode('edit');
    setFormOpen(true);
  }

  async function handleSaved(mode: 'create' | 'edit', saved: RepositoryWebhook | undefined) {
    if (mode === 'create') {
      pushToast({
        title: 'Webhook created',
        description: saved
          ? `${saved.events.length} event subscriptions · ${saved.url}`
          : 'The endpoint is now listed below.',
        variant: 'success',
      });
      if (saved) await refresh([saved, ...items.filter((item) => item.id !== saved.id)]);
      else await refresh();
      return;
    }
    pushToast({
      title: 'Webhook updated',
      description: 'The new configuration applies to the next matching event.',
      variant: 'success',
    });
    if (saved) await refresh(items.map((item) => (item.id === saved.id ? saved : item)));
    else await refresh();
  }

  async function toggleActive(webhook: RepositoryWebhook) {
    if (togglingId !== null) return;
    setTogglingId(webhook.id);
    try {
      const updated = await updateRepositoryWebhook(owner, repo, webhook.id, {
        active: !webhook.active,
      });
      const nextActive = updated ? updated.active : !webhook.active;
      const next = updated ?? { ...webhook, active: nextActive };
      setState((current) =>
        current.status === 'ready'
          ? {
              status: 'ready',
              items: current.items.map((item) => (item.id === webhook.id ? next : item)),
            }
          : current,
      );
      pushToast({
        title: nextActive ? 'Webhook enabled' : 'Webhook disabled',
        description: nextActive
          ? 'Matching events will be delivered again.'
          : 'This endpoint no longer receives deliveries.',
        variant: 'info',
      });
    } catch (error) {
      pushToast({
        title: 'Couldn’t change the webhook state',
        description: error instanceof Error ? error.message : 'Try again in a moment.',
        variant: 'danger',
      });
    } finally {
      setTogglingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteRepositoryWebhook(owner, repo, deleteTarget.id);
      const removed = deleteTarget;
      setState((current) =>
        current.status === 'ready'
          ? { status: 'ready', items: current.items.filter((item) => item.id !== removed.id) }
          : current,
      );
      pushToast({
        title: 'Webhook deleted',
        description: `${removed.url} will no longer receive events.`,
        variant: 'danger',
      });
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(error);
    } finally {
      setDeleting(false);
    }
  }

  if (state.status === 'loading') return <WebhooksSkeleton />;
  if (state.status === 'error') {
    return (
      <LiveErrorCard
        title="Couldn’t load the webhooks"
        error={state.error}
        onRetry={() => setReloadId((value) => value + 1)}
        hint={
          <span>
            Loaded from <span className="mono">GET /api/repos/{owner}/{repo}/webhooks</span>.
          </span>
        }
      />
    );
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Webhooks</h1>
          <p className="ops-settings-head__desc">
            OpenGit POSTs a signed payload to your endpoint for each selected event. Respond
            with a 2xx within the timeout to acknowledge a delivery.
          </p>
        </div>
        <Button variant="primary" onClick={openCreate}>
          <Plus /> Add webhook
        </Button>
      </header>

      <div className="ops-hook-summary">
        <span>
          <Webhook /> {summary.total} {summary.total === 1 ? 'endpoint' : 'endpoints'} configured
        </span>
        <span>
          <ShieldCheck /> {summary.enabled} enabled
        </span>
        <span>
          <KeyRound /> {summary.secrets} with a signing secret
        </span>
        <span className="ops-muted">
          Last-delivery status comes from Forgejo; delivery history is not exposed by this API yet.
        </span>
      </div>

      {items.length === 0 ? (
        <div className="card ops-empty-card">
          <EmptyState
            icon={Webhook}
            title="No webhooks on this repository"
            body={`Send a signed payload to Slack, CI or your own service whenever something happens in ${owner}/${repo}.`}
            actions={
              <Button variant="primary" onClick={openCreate}>
                <Plus /> Add webhook
              </Button>
            }
          />
        </div>
      ) : (
        <div className="ops-hook-list">
          {items.map((webhook) => {
            const tone = deliveryTone(webhook.lastStatus);
            return (
              <section
                className={cn('card ops-hook', !webhook.active && 'is-disabled')}
                key={webhook.id}
              >
                <div className="ops-hook__head">
                  <span
                    className={cn(
                      'ops-hook__pulse',
                      webhook.active ? 'is-active' : 'is-paused',
                    )}
                    aria-hidden="true"
                  />
                  <div className="grow">
                    <div className="ops-hook__url mono" title={webhook.url}>
                      {webhook.url}
                    </div>
                    <div className="ops-hook__sub">
                      <Badge variant={webhook.active ? 'success' : 'muted'}>
                        {webhook.active ? 'Active' : 'Disabled'}
                      </Badge>
                      <Badge variant="muted">
                        {webhook.contentType === 'json' ? 'JSON' : 'form-encoded'}
                      </Badge>
                      <Badge variant={tone}>{deliveryStatusLabel(webhook.lastStatus)}</Badge>
                      {webhook.lastDeliveryAt && (
                        <span className="ops-muted">
                          <RelativeTime
                            value={webhook.lastDeliveryAt}
                            prefix="last delivery "
                          />
                        </span>
                      )}
                    </div>
                  </div>
                  <Switch
                    checked={webhook.active}
                    onChange={() => void toggleActive(webhook)}
                    disabled={togglingId === webhook.id}
                    label={`Enable webhook ${webhook.url}`}
                  />
                </div>

                <div className="ops-hook__body">
                  <div className="ops-event-chips" aria-label="Subscribed events">
                    {webhook.events.length === 0 ? (
                      <span className="ops-muted">No events subscribed</span>
                    ) : (
                      webhook.events.map((event) => (
                        <span className="ops-event-chip mono" key={event}>
                          {event}
                        </span>
                      ))
                    )}
                  </div>

                  <div className="ops-hook__secret">
                    <KeyRound />
                    <span className="ops-hook__secret-label">Signing secret</span>
                    <code className="mono">
                      {webhook.secretSet ? '••••••••••••••••' : 'not set'}
                    </code>
                    <Badge variant={webhook.secretSet ? 'success' : 'muted'}>
                      {secretStateLabel(webhook.secretSet)}
                    </Badge>
                    <span className="ops-muted live-hook-secret-note">
                      Write-only — the API never returns the value.
                    </span>
                  </div>

                  <div className="live-hook-meta">
                    <span>
                      Created <RelativeTime value={webhook.createdAt} />
                    </span>
                    <span>
                      Updated <RelativeTime value={webhook.updatedAt || webhook.createdAt} />
                    </span>
                    <span className="mono">id {webhook.id}</span>
                  </div>
                </div>

                <div className="ops-hook__actions">
                  <Button size="sm" onClick={() => openEdit(webhook)}>
                    <Pencil /> Edit
                  </Button>
                  <div className="spacer" />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ops-danger-ghost"
                    onClick={() => {
                      setDeleteError(null);
                      setDeleteTarget(webhook);
                    }}
                  >
                    <Trash2 /> Delete
                  </Button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className="ops-callout ops-callout--info">
        <ShieldCheck />
        <div>
          <strong>Verify every delivery</strong>
          <span>
            When a secret is configured, receivers should verify the HMAC signature header
            before trusting a payload. Secrets are write-only: OpenGit can report that one is
            set, never what it is.
          </span>
        </div>
      </div>

      <WebhookFormModal
        open={formOpen}
        mode={formMode}
        owner={owner}
        repo={repo}
        webhook={editTarget}
        onClose={() => setFormOpen(false)}
        onSaved={(mode, saved) => void handleSaved(mode, saved)}
      />

      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        title="Delete webhook?"
        description={
          deleteTarget
            ? `Deliveries to ${deleteTarget.url} stop immediately. The signing secret is invalidated.`
            : undefined
        }
        footer={
          <>
            <Button
              onClick={() => {
                setDeleteTarget(null);
                setDeleteError(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={() => void confirmDelete()}>
              <Trash2 /> Delete webhook
            </Button>
          </>
        }
      >
        <LiveFormError error={deleteError} />
        <div className="ops-callout ops-callout--danger">
          <AlertTriangle />
          <div>
            <strong>This cannot be undone.</strong>
            <span>
              The endpoint stops receiving events and its signing secret can no longer be used.
            </span>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export function LiveWebhooksWorkspace({ owner, repo, section }: LiveWebhooksWorkspaceProps) {
  const { toasts, pushToast, dismissToast } = useLiveToasts();
  const repoHue = hueFor(`${owner}/${repo}`);
  const activeSection = section === 'webhooks' || section === 'general' ? section : null;
  const generalHref = repoSettingsHref(owner, repo);
  const webhooksHref = repoSettingsHref(owner, repo, 'webhooks');

  return (
    <div className="page-wrap ops-page live-webhooks-page route-enter">
      <div className="ops-settings-layout">
        <aside className="ops-settings-side">
          <div className="ops-repo-id">
            <span
              className="avatar avatar--square avatar--lg"
              style={{ '--avatar-hue': repoHue } as CSSProperties}
              aria-hidden="true"
            >
              {repo.slice(0, 2).toUpperCase()}
            </span>
            <div className="grow">
              <div className="ops-repo-id__name">{repo}</div>
              <div className="ops-repo-id__owner">{owner}</div>
            </div>
          </div>

          <div className="ops-settings-side__label">Repository settings</div>
          <nav className="ops-settings-nav" aria-label="Repository settings sections">
            {SETTINGS_SECTIONS.map((item) => {
              const Icon = item.icon;
              if (item.id === 'general' || item.id === 'webhooks') {
                const active = activeSection === item.id;
                return (
                  <a
                    key={item.id}
                    className={cn('ops-settings-nav__item', active && 'is-active')}
                    href={item.id === 'general' ? generalHref : webhooksHref}
                    aria-current={active ? 'page' : undefined}
                  >
                    <Icon />
                    <span>{item.label}</span>
                    <Badge variant="accent" square>
                      Live
                    </Badge>
                  </a>
                );
              }
              return (
                <span
                  key={item.id}
                  className="ops-settings-nav__item live-nav-disabled"
                  aria-disabled="true"
                  title="Not wired in the live slice yet"
                >
                  <Icon />
                  <span>{item.label}</span>
                </span>
              );
            })}
          </nav>

          {section === 'general' ? (
            <>
              <div className="ops-settings-side__note">
                <ShieldCheck />
                <span>
                  General settings are written to Forgejo. Saving, archiving and deleting all
                  require repository admin access.
                </span>
              </div>
              <div className="ops-settings-side__note">
                <AlertTriangle />
                <span>
                  Archiving keeps the repository read-only; deleting permanently removes it.
                  Deletion asks you to type the full owner/name.
                </span>
              </div>
            </>
          ) : section === 'webhooks' ? (
            <>
              <div className="ops-settings-side__note">
                <ShieldCheck />
                <span>
                  Webhook changes are written to Forgejo and take effect on the next matching
                  event.
                </span>
              </div>
              <div className="ops-settings-side__note">
                <KeyRound />
                <span>
                  Signing secrets are write-only. Store a copy before saving; the API never
                  returns the value again.
                </span>
              </div>
            </>
          ) : null}

          <a
            className="ops-settings-nav__item"
            href={`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`}
          >
            <ArrowLeft />
            <span>Back to repository</span>
          </a>
        </aside>

        <main className="ops-settings-main">
          {section === 'general' ? (
            <GeneralSettingsSection owner={owner} repo={repo} pushToast={pushToast} />
          ) : section === 'webhooks' ? (
            <WebhooksSection owner={owner} repo={repo} pushToast={pushToast} />
          ) : (
            <LiveUnavailableCard
              title="This repository settings section isn’t available yet"
              body={
                <span>
                  The live slice currently serves{' '}
                  <span className="mono">/repos/{owner}/{repo}/settings</span> (General) and{' '}
                  <span className="mono">/repos/{owner}/{repo}/settings/webhooks</span>.
                  Access and integration settings are not wired yet.
                </span>
              }
              actions={
                <>
                  <a className="btn btn-primary" href={generalHref}>
                    Open General settings
                  </a>
                  <a className="btn" href={webhooksHref}>
                    Open webhooks
                  </a>
                </>
              }
            />
          )}
        </main>
      </div>

      <LiveToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
