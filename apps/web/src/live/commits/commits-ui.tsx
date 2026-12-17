import type { MouseEvent, ReactNode } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '../../components/ui';
import { ApiError, errorMessage } from '../api';
import { cn } from '../../lib/utils';

/** Navigation callback shared by the commit views (matches the live shell). */
export type LiveNavigation = (
  href: string,
  options?: { replace?: boolean; keepScroll?: boolean },
) => void;

/**
 * Let modified clicks (new tab, download, etc.) fall through to the browser,
 * and turn a plain left click into an SPA navigation.
 */
export function handleAppLink(
  event: MouseEvent<HTMLAnchorElement>,
  href: string,
  onNavigate: LiveNavigation,
): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  onNavigate(href);
}

/** Page-level error card with an optional retry action. */
export function CommitErrorState({
  title,
  error,
  onRetry,
  retrying,
  actions,
  className,
}: {
  title: string;
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  actions?: ReactNode;
  className?: string;
}) {
  const apiError = error instanceof ApiError ? error : null;
  return (
    <div className={cn('panel live-state lcm-state', className)}>
      <span className="live-state__icon live-state__icon--danger">
        <WifiOff aria-hidden="true" />
      </span>
      <h1 className="live-state__title">{title}</h1>
      <p className="live-state__body">{errorMessage(error)}</p>
      {apiError && (
        <p className="live-state__meta mono">
          {apiError.status > 0 ? `HTTP ${apiError.status} · ` : ''}
          {apiError.code}
        </p>
      )}
      {actions ? (
        <div className="live-state__actions">{actions}</div>
      ) : onRetry ? (
        <div className="live-state__actions">
          <Button variant="primary" loading={retrying} onClick={onRetry}>
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
