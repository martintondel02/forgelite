import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, ListChecks, RefreshCw, WifiOff, Workflow } from 'lucide-react';
import { Button, EmptyState } from '../../components/ui';
import { ApiError, errorMessage } from '../api';
import type { Guidance } from './format';

/**
 * Shared error/empty surfaces for the live Actions screens. Both states are
 * honest about what the API returned: the error card keeps the normalised
 * `ApiError` message and code, and the guidance card only offers generic
 * checks when a list is genuinely empty.
 */

export function RouteErrorCard({
  title,
  error,
  onRetry,
  retrying,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const code =
    error instanceof ApiError
      ? `${error.status > 0 ? `HTTP ${error.status} · ` : ''}${error.code}`
      : null;
  return (
    <div className="card live-state live-state--compact la-state-card">
      <span className="live-state__icon live-state__icon--danger">
        <WifiOff />
      </span>
      <h2 className="live-state__title">{title}</h2>
      <p className="live-state__body">{errorMessage(error)}</p>
      {code && <p className="live-state__meta mono">{code}</p>}
      <div className="live-state__actions">
        <Button variant="primary" loading={retrying} onClick={onRetry}>
          <RefreshCw />
          Try again
        </Button>
      </div>
    </div>
  );
}

export function GuidanceCard({
  guidance,
  icon = Workflow,
  actions,
}: {
  guidance: Guidance;
  icon?: LucideIcon;
  actions?: ReactNode;
}) {
  return (
    <div className="card la-guidance">
      <EmptyState icon={icon} title={guidance.title} body={guidance.body} actions={actions} />
      <ul className="la-guidance__checks" aria-label="Possible reasons">
        {guidance.checks.map((check) => (
          <li className="la-guidance__check" key={check.label}>
            <span className="la-guidance__check-icon" aria-hidden="true">
              <ListChecks />
            </span>
            <div>
              <strong>{check.label}</strong>
              <span>{check.detail}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="la-guidance__foot">
        <AlertTriangle aria-hidden="true" />
        These are common reasons — the API did not report which one applies.
      </p>
    </div>
  );
}
