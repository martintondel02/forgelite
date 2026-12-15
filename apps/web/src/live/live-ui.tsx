import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Construction,
  RefreshCw,
  ShieldAlert,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { Toast } from '../types';
import { Button, ToastViewport } from '../components/ui';
import { uid } from '../lib/utils';
import { ApiError, errorMessage } from './api';
import './live-ui.css';

/**
 * Small, shared presentation helpers for the live settings / webhooks / admin
 * slices. They keep error, empty and toast surfaces consistent with the rest
 * of the live app without depending on any prototype view.
 */

export function LiveErrorCard({
  title,
  error,
  onRetry,
  retrying,
  hint,
  actions,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  hint?: ReactNode;
  actions?: ReactNode;
}) {
  const apiError = error instanceof ApiError ? error : null;
  return (
    <div className="card live-state live-state--compact live-error-card">
      <span className="live-state__icon live-state__icon--danger">
        <WifiOff />
      </span>
      <h2 className="live-state__title">{title}</h2>
      <p className="live-state__body">{errorMessage(error)}</p>
      {apiError && (
        <p className="live-state__meta mono">
          {apiError.status > 0 ? `HTTP ${apiError.status} · ` : ''}
          {apiError.code}
        </p>
      )}
      <div className="live-state__actions">
        <Button variant="primary" loading={retrying} onClick={onRetry}>
          <RefreshCw />
          Try again
        </Button>
        {actions}
      </div>
      {hint && <p className="live-state__hint">{hint}</p>}
    </div>
  );
}

export function LiveUnavailableCard({
  title,
  body,
  actions,
  icon,
}: {
  title: string;
  body?: ReactNode;
  actions?: ReactNode;
  icon?: LucideIcon;
}) {
  const Icon = icon ?? Construction;
  return (
    <div className="card live-state live-state--compact live-error-card">
      <span className="live-state__icon">
        <Icon />
      </span>
      <h2 className="live-state__title">{title}</h2>
      {body && <p className="live-state__body">{body}</p>}
      {actions && <div className="live-state__actions">{actions}</div>}
    </div>
  );
}

/**
 * Honest gate for admin-only surfaces. The caller must not mount the admin
 * data views at all when this renders, so a non-admin session performs zero
 * admin API requests.
 */
export function LiveForbiddenCard({
  title = 'Administrator access required',
  body = 'Your ForgeLite account is not a site administrator on this instance. Ask an administrator if you need access to instance settings.',
  actions,
}: {
  title?: string;
  body?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-wrap ops-page route-enter">
      <div className="card live-state live-forbidden-card">
        <span className="live-state__icon live-state__icon--danger">
          <ShieldAlert />
        </span>
        <h1 className="live-state__title">{title}</h1>
        <p className="live-state__body">{body}</p>
        <div className="live-state__actions">
          {actions ?? (
            <Button variant="primary" onClick={() => window.location.assign('/')}>
              Back to the live dashboard
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Warning banner for write failures; keeps the normalised API message. */
export function LiveFormError({ error }: { error: unknown }) {
  if (error == null) return null;
  return (
    <div className="live-banner live-banner--danger" role="alert">
      <AlertTriangle />
      <span>{errorMessage(error)}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

export type LiveToastInput = Omit<Toast, 'id'> & { id?: string };

export type LivePushToast = (input: LiveToastInput) => string;

const MAX_TOASTS = 3;
const TOAST_TTL_MS = 4_600;

export function useLiveToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<string, number>());

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback<LivePushToast>(
    (input) => {
      const toast: Toast = {
        ...input,
        id: input.id ?? uid('toast'),
      };
      setToasts((current) => [...current.slice(-(MAX_TOASTS - 1)), toast]);
      const timer = window.setTimeout(() => dismissToast(toast.id), TOAST_TTL_MS);
      timers.current.set(toast.id, timer);
      return toast.id;
    },
    [dismissToast],
  );

  useEffect(() => {
    const activeTimers = timers.current;
    return () => {
      activeTimers.forEach((timer) => window.clearTimeout(timer));
      activeTimers.clear();
    };
  }, []);

  return { toasts, pushToast, dismissToast };
}

export function LiveToastStack({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}) {
  return <ToastViewport toasts={toasts} onDismiss={onDismiss} />;
}
