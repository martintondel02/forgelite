import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { CreatePersonalAccessTokenResponse, PersonalAccessToken } from '@forgelite/shared';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  Modal,
  RelativeTime,
  Skeleton,
} from '../../components/ui';
import { SettingsCard } from '../../components/ops/primitives';
import { cn, plural } from '../../lib/utils';
import { ApiError } from '../api';
import { LiveErrorCard, LiveFormError, type LivePushToast } from '../live-ui';
import {
  createPersonalAccessToken,
  deletePersonalAccessToken,
  fetchPersonalAccessTokens,
} from './settings-api';
import {
  TOKEN_SCOPE_GROUPS,
  buildCreateTokenRequest,
  maskTokenValue,
  tokenScopeLabel,
  tokenStats,
  validateTokenDraft,
  visibleTokenScopes,
  type TokenDraftErrors,
  type TokenScopeGroup,
} from './settings-format';

/**
 * Personal access token management backed by `/api/settings/tokens`.
 *
 * Security notes:
 * - the plaintext token exists only in this component's memory, inside the
 *   reveal dialog, and is wiped on close (and therefore on route change);
 * - nothing is written to localStorage/sessionStorage;
 * - the list never shows a token value because the API never returns one.
 */

type TokensState =
  | { status: 'loading' }
  | { status: 'ready'; tokens: PersonalAccessToken[] }
  | { status: 'error'; error: unknown };

function TokensSkeleton() {
  return (
    <div className="ops-settings-content" aria-busy="true" aria-label="Loading access tokens">
      <header className="ops-settings-head">
        <div>
          <Skeleton width={220} height={18} />
          <Skeleton width="58%" height={10} style={{ marginTop: 10 }} />
        </div>
        <Skeleton width={128} height={32} />
      </header>
      <div className="card ops-card">
        <div className="ops-card__body">
          {[0, 1, 2].map((index) => (
            <div className="live-token-skeleton" key={index}>
              <Skeleton width={24} height={24} circle />
              <div className="grow stack gap-6">
                <Skeleton width={`${36 + index * 8}%`} height={12} />
                <Skeleton width={`${52 + index * 5}%`} height={9} />
              </div>
              <Skeleton width={74} height={26} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ScopePicker({
  selected,
  onToggle,
  onToggleGroup,
}: {
  selected: string[];
  onToggle: (scope: string) => void;
  onToggleGroup: (group: TokenScopeGroup) => void;
}) {
  return (
    <div className="ops-scope-groups">
      {TOKEN_SCOPE_GROUPS.map((group) => {
        const groupIds = group.scopes.map((scope) => scope.id);
        const selectedCount = groupIds.filter((id) => selected.includes(id)).length;
        return (
          <div className="ops-scope-group" key={group.id}>
            <div className="ops-scope-group__head">
              <div>
                <div className="ops-scope-group__title">{group.label}</div>
                <div className="ops-scope-group__desc">{group.description}</div>
              </div>
              <button
                type="button"
                className="ops-link-button"
                onClick={() => onToggleGroup(group)}
              >
                {selectedCount === groupIds.length ? 'Clear group' : 'Select all'}
              </button>
            </div>
            {group.scopes.map((scope) => (
              <label
                className={cn('ops-scope', selected.includes(scope.id) && 'is-selected')}
                key={scope.id}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(scope.id)}
                  onChange={() => onToggle(scope.id)}
                />
                <span className="ops-scope__copy">
                  <code className="mono">{scope.label}</code>
                  <span>{scope.description}</span>
                </span>
              </label>
            ))}
          </div>
        );
      })}
    </div>
  );
}

export function LiveTokensSection({ pushToast }: { pushToast: LivePushToast }) {
  const [state, setState] = useState<TokensState>({ status: 'loading' });
  const [reloadId, setReloadId] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [createStep, setCreateStep] = useState<'form' | 'reveal'>('form');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['read:repository']);
  const [nameTouched, setNameTouched] = useState(false);
  const [draftErrors, setDraftErrors] = useState<TokenDraftErrors>({});
  const [created, setCreated] = useState<CreatePersonalAccessTokenResponse | null>(null);
  const [revealed, setRevealed] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);

  const [revokeTarget, setRevokeTarget] = useState<PersonalAccessToken | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    fetchPersonalAccessTokens(controller.signal)
      .then((tokens) => {
        if (!active) return;
        setState({ status: 'ready', tokens });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({ status: 'error', error });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadId]);

  const tokens = state.status === 'ready' ? state.tokens : [];
  const stats = useMemo(() => tokenStats(tokens), [tokens]);
  const nameError = nameTouched
    ? (draftErrors.name ?? (validateTokenDraft({ name, scopes }).name))
    : undefined;

  function resetCreate() {
    setCreateStep('form');
    setName('');
    setScopes([]);
    setNameTouched(false);
    setDraftErrors({});
    setCreated(null);
    setRevealed(true);
    setAcknowledged(false);
    setCreating(false);
    setCreateError(null);
  }

  function openCreate() {
    resetCreate();
    setCreateOpen(true);
  }

  function closeCreate() {
    setCreateOpen(false);
    /* SECURITY: wipe the one-time token as soon as the dialog closes. */
    resetCreate();
  }

  function toggleScope(scope: string) {
    setScopes((previous) =>
      previous.includes(scope)
        ? previous.filter((entry) => entry !== scope)
        : [...previous, scope],
    );
  }

  function toggleGroup(group: TokenScopeGroup) {
    const ids = group.scopes.map((scope) => scope.id);
    const allSelected = ids.every((id) => scopes.includes(id));
    setScopes((previous) =>
      allSelected
        ? previous.filter((scope) => !ids.includes(scope))
        : Array.from(new Set([...previous, ...ids])),
    );
  }

  async function submitCreate() {
    setNameTouched(true);
    const errors = validateTokenDraft({ name, scopes });
    setDraftErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setCreating(true);
    setCreateError(null);
    try {
      const response = await createPersonalAccessToken(
        buildCreateTokenRequest({ name, scopes }),
      );
      setCreated(response);
      setCreateStep('reveal');
      setState((current) =>
        current.status === 'ready'
          ? { status: 'ready', tokens: [response.accessToken, ...current.tokens] }
          : current,
      );
      pushToast({
        title: 'Token created',
        description: `${response.accessToken.name} · copy the value now, it is shown once.`,
        variant: 'success',
      });
    } catch (error) {
      setCreateError(error);
    } finally {
      setCreating(false);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await deletePersonalAccessToken(revokeTarget.id);
      const removed = revokeTarget;
      setState((current) =>
        current.status === 'ready'
          ? { status: 'ready', tokens: current.tokens.filter((token) => token.id !== removed.id) }
          : current,
      );
      pushToast({
        title: `Token revoked: ${removed.name}`,
        description: 'Any Git client, editor or script using it will fail to authenticate.',
        variant: 'danger',
      });
      setRevokeTarget(null);
    } catch (error) {
      setRevokeError(error);
    } finally {
      setRevoking(false);
    }
  }

  if (state.status === 'loading') return <TokensSkeleton />;
  if (state.status === 'error') {
    return (
      <LiveErrorCard
        title="Couldn’t load your access tokens"
        error={state.error}
        onRetry={() => setReloadId((value) => value + 1)}
        hint={
          <span>
            Loaded from <span className="mono">GET /api/settings/tokens</span>.
          </span>
        }
      />
    );
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Personal access tokens</h1>
          <p className="ops-settings-head__desc">
            Tokens authenticate Git clients, editors and scripts against this instance. Scope
            them narrowly and revoke anything you no longer use.
          </p>
        </div>
        <Button variant="primary" onClick={openCreate}>
          <Plus /> Create token
        </Button>
      </header>

      <div className="ops-token-summary">
        <div>
          <span className="ops-token-summary__value">{stats.total}</span>
          <span className="ops-muted">{plural(stats.total, 'token')} on this account</span>
        </div>
        <div>
          <span className="ops-token-summary__value">{stats.scopes}</span>
          <span className="ops-muted">granted {plural(stats.scopes, 'scope')}</span>
        </div>
        <div>
          <span className="ops-token-summary__value">{stats.used}</span>
          <span className="ops-muted">have a last-used timestamp</span>
        </div>
        <div className="spacer" />
        <span className="ops-muted">
          <ShieldCheck /> Token values are shown once — ForgeLite cannot reveal them again.
        </span>
      </div>

      <SettingsCard
        title="Tokens"
        description={
          tokens.length === 0
            ? 'No tokens have been created for this account.'
            : `${tokens.length} ${plural(tokens.length, 'token')} · last-used timestamps are reported by Forgejo.`
        }
      >
        {tokens.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No personal access tokens"
            body="Create a token to authenticate the ForgeLite API, Git over HTTPS or a CI script. The value is displayed once, immediately after creation."
            actions={
              <Button variant="primary" onClick={openCreate}>
                <Plus /> Create token
              </Button>
            }
          />
        ) : (
          <div className="ops-tokens">
            {tokens.map((token) => {
              const { visible, hidden } = visibleTokenScopes(token.scopes);
              return (
                <div className="ops-token" key={token.id}>
                  <div className="ops-token__main">
                    <div className="ops-token__title">
                      <KeyRound />
                      <span>{token.name}</span>
                      <Badge variant="muted">id {token.id}</Badge>
                    </div>
                    <div className="ops-token__scopes">
                      {visible.map((scope) => (
                        <span
                          className="ops-event-chip mono"
                          key={scope}
                          title={tokenScopeLabel(scope)}
                        >
                          {scope}
                        </span>
                      ))}
                      {hidden > 0 && (
                        <span
                          className="ops-event-chip mono"
                          title={token.scopes.slice(visible.length).join(', ')}
                        >
                          +{hidden}
                        </span>
                      )}
                      {token.scopes.length === 0 && (
                        <Badge variant="muted">default scopes</Badge>
                      )}
                    </div>
                    <div className="ops-token__meta">
                      <span>
                        Created <RelativeTime value={token.createdAt} />
                      </span>
                      <span>
                        {token.lastUsedAt ? (
                          <>
                            Last used <RelativeTime value={token.lastUsedAt} />
                          </>
                        ) : (
                          'Never used'
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="ops-token__actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ops-danger-ghost"
                      onClick={() => {
                        setRevokeError(null);
                        setRevokeTarget(token);
                      }}
                    >
                      <X /> Revoke
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsCard>

      <div className="ops-callout ops-callout--warning">
        <ShieldCheck />
        <div>
          <strong>Treat tokens like passwords.</strong>
          <span>
            A token acts as your account within its scopes. Revoke a token immediately if it leaks
            — revocation is applied to the next request.
          </span>
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={closeCreate}
        size="lg"
        title={createStep === 'form' ? 'Create personal access token' : 'Copy your new token'}
        description={
          createStep === 'form'
            ? 'Name the token so future-you knows where it is used. Scope selection is optional; leaving it empty asks Forgejo for its default scope set.'
            : 'This is the only time ForgeLite will display the token value. Store it in a password manager or your CI secret store.'
        }
        footer={
          createStep === 'form' ? (
            <>
              <span className="modal-footer__hint">
                {scopes.length > 0
                  ? `${scopes.length} ${plural(scopes.length, 'scope')} selected`
                  : 'Select at least one scope'}
              </span>
              <Button onClick={closeCreate}>Cancel</Button>
              <Button variant="primary" onClick={() => void submitCreate()} loading={creating}>
                <KeyRound /> Generate token
              </Button>
            </>
          ) : (
            <>
              <span className="modal-footer__hint">{created?.accessToken.name}</span>
              <Button
                variant="primary"
                disabled={!acknowledged}
                title={
                  acknowledged
                    ? undefined
                    : 'Confirm that you stored the token somewhere safe first.'
                }
                onClick={closeCreate}
              >
                Done
              </Button>
            </>
          )
        }
      >
        {createStep === 'form' ? (
          <div className="ops-form">
            <LiveFormError error={createError} />
            <label className="field">
              <span className="field-label">Token name</span>
              <input
                className={cn('input', nameError && 'is-invalid')}
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => setNameTouched(true)}
                placeholder="CI deploy key · nimbus"
                maxLength={64}
                aria-invalid={Boolean(nameError)}
              />
              <span className={cn('field-hint', nameError && 'text-danger')}>
                {nameError ?? 'Between 3 and 64 characters.'}
              </span>
            </label>

            <div className="field">
              <div className="ops-scope-head">
                <span className="field-label">Scopes</span>
                <span className="ops-muted">
                  {scopes.length > 0 ? `${scopes.length} selected` : 'required'}
                </span>
              </div>
              <ScopePicker
                selected={scopes}
                onToggle={toggleScope}
                onToggleGroup={toggleGroup}
              />
              <span className="field-hint">
                At least one scope is required. Write scopes grant the
                token the same rights your account has.
              </span>
            </div>
          </div>
        ) : created ? (
          <div className="ops-token-reveal">
            <div className="ops-callout ops-callout--warning">
              <AlertTriangle />
              <div>
                <strong>Copy this token now — it will not be shown again.</strong>
                <span>
                  ForgeLite does not keep the plaintext value. If you lose it, revoke this token
                  and create a new one.
                </span>
              </div>
            </div>
            <div className={cn('ops-token-value', !revealed && 'is-masked')}>
              <code className="mono">
                {revealed ? created.token : maskTokenValue(created.token)}
              </code>
              <div className="ops-token-value__actions">
                <button
                  type="button"
                  className="ops-link-button"
                  onClick={() => setRevealed((previous) => !previous)}
                >
                  {revealed ? <EyeOff /> : <Eye />}
                  {revealed ? 'Hide' : 'Reveal'}
                </button>
                <CopyButton
                  value={created.token}
                  label="Copy token"
                  copiedLabel="Token copied"
                  showLabel
                />
              </div>
            </div>
            <div className="ops-token-example">
              <span className="ops-muted">Use it with the instance API</span>
              <pre className="mono">{`curl -H "Authorization: Bearer ${
                revealed ? created.token : '<token>'
              }" ${window.location.origin}/api/session`}</pre>
            </div>
            <div className="ops-callout ops-callout--info">
              <KeyRound />
              <div>
                <strong>{created.accessToken.name}</strong>
                <span>
                  {created.accessToken.scopes.length > 0
                    ? `${created.accessToken.scopes.length} ${plural(
                        created.accessToken.scopes.length,
                        'scope',
                      )}: ${created.accessToken.scopes.join(', ')}`
                    : 'Forgejo default scopes were applied.'}
                </span>
              </div>
            </div>
            <label className="checkbox ops-token-ack">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              I have stored this token somewhere safe
            </label>
            <span className="field-hint">
              The token is already active. Closing this dialog without copying means you must
              revoke it and create a replacement.
            </span>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={revokeTarget !== null}
        onClose={() => {
          setRevokeTarget(null);
          setRevokeError(null);
        }}
        title={revokeTarget ? `Revoke “${revokeTarget.name}”?` : 'Revoke token'}
        description="Any Git client, editor or script using this token fails to authenticate immediately. This cannot be undone."
        footer={
          <>
            <Button
              onClick={() => {
                setRevokeTarget(null);
                setRevokeError(null);
              }}
            >
              Keep token
            </Button>
            <Button variant="danger" loading={revoking} onClick={() => void confirmRevoke()}>
              <Trash2 /> Revoke token
            </Button>
          </>
        }
      >
        <LiveFormError error={revokeError} />
        <div className="ops-callout ops-callout--danger">
          <AlertTriangle />
          <div>
            <strong>{revokeTarget?.name}</strong>
            <span>
              Created <RelativeTime value={revokeTarget?.createdAt ?? new Date().toISOString()} /> ·{' '}
              {revokeTarget && revokeTarget.scopes.length > 0
                ? `${revokeTarget.scopes.length} granted ${plural(
                    revokeTarget.scopes.length,
                    'scope',
                  )}`
                : 'default scopes'}
              . You can create a replacement token immediately after revoking.
            </span>
          </div>
        </div>
      </Modal>
    </div>
  );
}
