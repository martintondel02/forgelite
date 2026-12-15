import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  CheckCircle2,
  Minus,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { CopyButton } from '../ui';

/* ------------------------------------------------------------------ *
 * Stored preferences are applied as soon as the ops module loads, so a
 * reload keeps the reader's density and reduced-motion choices even when
 * they land on a different page. Theme itself is owned by the shell.
 * ------------------------------------------------------------------ */

function applyStoredPreferences() {
  try {
    const reduceMotion = window.localStorage.getItem('forgelite.reduceMotion');
    if (reduceMotion !== null) {
      document.documentElement.dataset.reduceMotion = JSON.parse(reduceMotion) === true ? 'true' : 'false';
    }
    const density = window.localStorage.getItem('forgelite.density');
    if (density !== null) {
      const parsed = JSON.parse(density);
      document.documentElement.dataset.density = parsed === 'compact' ? 'compact' : 'comfortable';
    }
  } catch {
    /* localStorage unavailable — keep browser defaults */
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  applyStoredPreferences();
}

/* ------------------------------------------------------------------ *
 * Hooks
 * ------------------------------------------------------------------ */

/** Simulates a short local data fetch so pages can show honest skeletons. */
export function useSimulatedLoading(delay = 280): boolean {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => setLoading(false), delay);
    return () => window.clearTimeout(timer);
  }, [delay]);
  return loading;
}

/** Re-arms a short "fetch" every time the key changes (log panes, filters). */
export function useDelayedReady(key: string | number, delay = 340): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    const timer = window.setTimeout(() => setReady(true), delay);
    return () => window.clearTimeout(timer);
  }, [key, delay]);
  return ready;
}

/**
 * Small localStorage-backed state helper. Preferences survive navigation and
 * reloads, while failures (private mode, quota) silently fall back to memory.
 */
export function useStoredState<T>(
  key: string,
  initial: T,
): [T, (next: T | ((previous: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });

  const update = useCallback(
    (next: T | ((previous: T) => T)) => {
      setValue((previous) => {
        const resolved =
          typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
        try {
          window.localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* memory-only fallback */
        }
        return resolved;
      });
    },
    [key],
  );

  return [value, update];
}

/* ------------------------------------------------------------------ *
 * Switches + setting rows
 * ------------------------------------------------------------------ */

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  disabledReason,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-tip={disabled ? disabledReason ?? 'Unavailable' : undefined}
      title={disabled ? disabledReason : undefined}
      disabled={disabled}
      className={cn('ops-switch', checked && 'ops-switch--on', disabled && 'is-disabled', className)}
      onClick={() => onChange(!checked)}
    >
      <span className="ops-switch__thumb" />
    </button>
  );
}

export function ToggleRow({
  title,
  description,
  checked,
  onChange,
  disabled,
  disabledReason,
  badge,
}: {
  title: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
  badge?: ReactNode;
}) {
  return (
    <div className={cn('ops-toggle-row', disabled && 'is-disabled')}>
      <div className="ops-toggle-row__copy">
        <div className="ops-toggle-row__title">
          {title}
          {badge}
        </div>
        {description && <div className="ops-toggle-row__desc">{description}</div>}
        {disabled && disabledReason && (
          <div className="ops-toggle-row__reason">{disabledReason}</div>
        )}
      </div>
      <Switch
        checked={checked}
        onChange={onChange}
        label={title}
        disabled={disabled}
        disabledReason={disabledReason}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Cards and page headers
 * ------------------------------------------------------------------ */

export function SettingsCard({
  title,
  description,
  children,
  footer,
  className,
  aside,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  aside?: ReactNode;
  id?: string;
}) {
  return (
    <section className={cn('card ops-card', className)} id={id}>
      <div className="ops-card__head">
        <div className="grow">
          <h2 className="ops-card__title">{title}</h2>
          {description && <p className="ops-card__desc">{description}</p>}
        </div>
        {aside}
      </div>
      <div className="ops-card__body">{children}</div>
      {footer && <div className="ops-card__foot">{footer}</div>}
    </section>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  meta,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="ops-pagehead">
      <div className="ops-pagehead__copy">
        {eyebrow && <div className="ops-pagehead__eyebrow">{eyebrow}</div>}
        <h1 className="ops-pagehead__title">{title}</h1>
        {description && <p className="ops-pagehead__desc">{description}</p>}
        {meta && <div className="ops-pagehead__meta">{meta}</div>}
      </div>
      {actions && <div className="ops-pagehead__actions">{actions}</div>}
    </header>
  );
}

/* ------------------------------------------------------------------ *
 * Data display helpers
 * ------------------------------------------------------------------ */

export function StatTile({
  label,
  value,
  suffix,
  hint,
  icon: Icon,
  trend,
  tone,
}: {
  label: string;
  value: ReactNode;
  suffix?: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  trend?: { direction: 'up' | 'down'; label: string; good?: boolean };
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'accent';
}) {
  const TrendIcon = trend?.direction === 'up' ? TrendingUp : TrendingDown;
  return (
    <div className={cn('admin-stat', tone && `admin-stat--${tone}`)}>
      <div className="admin-stat__top">
        <span className="admin-stat__label">{label}</span>
        {Icon && (
          <span className="admin-stat__icon">
            <Icon />
          </span>
        )}
      </div>
      <div className="admin-stat__value">
        {value}
        {suffix && <span className="admin-stat__suffix">{suffix}</span>}
      </div>
      <div className="admin-stat__hint">
        {trend && (
          <span className={cn('admin-stat__trend', trend.good && 'is-good')}>
            <TrendIcon />
            {trend.label}
          </span>
        )}
        {hint}
      </div>
    </div>
  );
}

export function GaugeBar({
  segments,
  ariaLabel,
}: {
  segments: Array<{ id: string; value: number; tone: string; label: string }>;
  ariaLabel: string;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0) || 1;
  return (
    <div className="admin-gauge" role="img" aria-label={ariaLabel}>
      {segments.map((segment) => (
        <span
          key={segment.id}
          className={`admin-gauge__seg admin-gauge__seg--${segment.tone}`}
          style={{ width: `${(segment.value / total) * 100}%` }}
          title={`${segment.label}: ${segment.value}`}
        />
      ))}
    </div>
  );
}

export function CopyableMono({
  value,
  display,
  className,
  label = 'Copy',
}: {
  value: string;
  display?: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <span className={cn('ops-copyable', className)}>
      <code className="mono">{display ?? value}</code>
      <CopyButton value={value} label={label} />
    </span>
  );
}

export function HealthDot({
  status,
  className,
}: {
  status: 'operational' | 'degraded' | 'down' | 'online' | 'busy' | 'offline';
  className?: string;
}) {
  const tone =
    status === 'operational' || status === 'online'
      ? 'success'
      : status === 'degraded' || status === 'busy'
        ? 'warning'
        : 'danger';
  return (
    <span
      className={cn(
        'status-dot',
        `status-dot--${tone}`,
        (status === 'degraded' || status === 'busy') && 'status-dot--pulse',
        className,
      )}
      aria-hidden="true"
    />
  );
}

export function CheckLine({ tone = 'success', children }: { tone?: 'success' | 'muted'; children: ReactNode }) {
  return (
    <span className={cn('ops-checkline', tone === 'muted' && 'is-muted')}>
      {tone === 'success' ? <CheckCircle2 /> : <Minus />}
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * Small formatting helpers
 * ------------------------------------------------------------------ */

export function daysUntil(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export function ExpiryLabel({ expiresAt }: { expiresAt?: string }) {
  if (!expiresAt) return <span className="text-tertiary">No expiry</span>;
  const days = daysUntil(expiresAt);
  if (days < 0) return <span className="text-danger">Expired</span>;
  if (days === 0) return <span className="text-warning">Expires today</span>;
  if (days <= 14) return <span className="text-warning">Expires in {days}d</span>;
  const months = Math.round(days / 30);
  return <span className="text-tertiary">{months >= 2 ? `Expires in ${months} mo` : `Expires in ${days}d`}</span>;
}

export function relativeSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest.toString().padStart(2, '0')}s`;
}

export function meterStyle(percent: number): CSSProperties {
  return { width: `${Math.max(0, Math.min(100, percent))}%` };
}

/** Plain-language label for a status dot used in audit / runner lists. */
export function statusLabel(status: string): string {
  return status
    .split(/[._]/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}
