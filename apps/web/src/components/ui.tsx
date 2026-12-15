import { safeMarkdownHref } from '../lib/markdown';
import {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  Clock3,
  Copy,
  Info,
  LoaderCircle,
  ShieldAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import type {
  CheckConclusion,
  CheckStatus,
  RunConclusion,
  RunStatus,
  Toast,
  User,
} from '../types';
import { user as getUser } from '../data/users';
import {
  cn,
  copyToClipboard,
  formatDateTime,
  timeAgo,
} from '../lib/utils';
import { highlightLine } from '../lib/highlight';

/* ------------------------------------------------------------------ */
/* Avatars                                                             */
/* ------------------------------------------------------------------ */

type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface AvatarProps {
  login: string;
  name?: string;
  initials?: string;
  hue?: number;
  isBot?: boolean;
  size?: AvatarSize;
  square?: boolean;
  presence?: boolean;
  className?: string;
  title?: string;
}

export function Avatar({
  login,
  name,
  initials,
  hue,
  isBot,
  size = 'md',
  square,
  presence,
  className,
  title,
}: AvatarProps) {
  const known = getUser(login);
  const [imageFailed, setImageFailed] = useState(false);
  const label = name ?? known.name ?? login;
  const shown = initials ?? known.initials ?? login.slice(0, 2).toUpperCase();
  const actualHue = hue ?? known.hue ?? 210;
  const bot = isBot ?? known.isBot ?? false;
  const avatarUrl = known.avatarUrl;
  return (
    <span
      className={cn(
        'avatar',
        size !== 'md' && `avatar--${size}`,
        square && 'avatar--square',
        bot && 'avatar--bot',
        className,
      )}
      style={{ '--avatar-hue': actualHue } as CSSProperties}
      title={title ?? label}
      aria-hidden="true"
    >
      {avatarUrl && !bot && !imageFailed ? (
        <img
          className="avatar__image"
          src={avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      ) : bot ? (
        <BotGlyph />
      ) : (
        shown
      )}
      {presence && <span className="avatar-status" />}
    </span>
  );
}

function BotGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="55%" height="55%" aria-hidden="true">
      <rect x="4" y="7" width="16" height="12" rx="4" stroke="currentColor" strokeWidth="1.7" fill="none" />
      <circle cx="9.5" cy="13" r="1.2" fill="currentColor" />
      <circle cx="14.5" cy="13" r="1.2" fill="currentColor" />
      <path d="M12 4v3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function AvatarStack({
  logins,
  max = 4,
  size = 'sm',
}: {
  logins: string[];
  max?: number;
  size?: AvatarSize;
}) {
  const visible = logins.slice(0, max);
  const rest = logins.length - visible.length;
  return (
    <span className="avatar-stack">
      {visible.map((login) => (
        <Avatar key={login} login={login} size={size} />
      ))}
      {rest > 0 && (
        <span
          className={cn('avatar', size !== 'md' && `avatar--${size}`)}
          style={{ '--avatar-hue': 40, background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 9 } as CSSProperties}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'default' | 'primary' | 'success' | 'danger' | 'ghost' | 'subtle';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  block?: boolean;
}

export function Button({
  variant = 'default',
  size = 'md',
  loading,
  block,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'btn',
        variant !== 'default' && `btn-${variant}`,
        size !== 'md' && `btn-${size}`,
        block && 'btn-block',
        loading && 'btn-loading',
        className,
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  tip?: string;
  icon: LucideIcon;
  size?: 'sm' | 'md';
  bordered?: boolean;
  danger?: boolean;
  pressed?: boolean;
}

export function IconButton({
  label,
  tip,
  icon: Icon,
  size = 'md',
  bordered,
  danger,
  pressed,
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={tip ?? label}
      aria-pressed={pressed}
      className={cn(
        'icon-btn',
        'tip',
        size === 'sm' && 'icon-btn--sm',
        bordered && 'icon-btn--bordered',
        danger && 'icon-btn--danger',
        className,
      )}
      {...rest}
    >
      <Icon />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Badges, labels, keyboard hints                                      */
/* ------------------------------------------------------------------ */

type BadgeVariant = 'default' | 'success' | 'danger' | 'warning' | 'info' | 'accent' | 'purple' | 'muted';

export function Badge({
  children,
  variant = 'default',
  outline,
  square,
  className,
  title,
}: {
  children: ReactNode;
  variant?: BadgeVariant;
  outline?: boolean;
  square?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <span
      className={cn(
        'badge',
        variant !== 'default' && `badge--${variant}`,
        outline && 'badge--outline',
        square && 'badge--square',
        className,
      )}
      title={title}
    >
      {children}
    </span>
  );
}

export function LabelPill({
  name,
  color,
  interactive,
  onClick,
  className,
  dot,
}: {
  name: string;
  color: string;
  interactive?: boolean;
  onClick?: () => void;
  className?: string;
  dot?: boolean;
}) {
  const style = { '--label-color': color } as CSSProperties;
  if (interactive) {
    return (
      <button
        type="button"
        className={cn('label-pill', 'label-pill--interactive', className)}
        style={style}
        onClick={onClick}
      >
        {dot && <span className="label-pill__dot" />}
        {name}
      </button>
    );
  }
  return (
    <span className={cn('label-pill', className)} style={style}>
      {dot && <span className="label-pill__dot" />}
      {name}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Tip({
  label,
  children,
  className,
  side = 'top',
}: {
  label: string;
  children: ReactNode;
  className?: string;
  side?: 'top' | 'left';
}) {
  return (
    <span className={cn('tip', side === 'left' && 'tip--left', className)} data-tip={label}>
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Dropdown                                                            */
/* ------------------------------------------------------------------ */

interface DropdownTriggerState {
  open: boolean;
  toggle: () => void;
}

interface DropdownProps {
  trigger: (state: DropdownTriggerState) => ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: 'start' | 'end';
  side?: 'down' | 'up';
  width?: number | string;
  className?: string;
  menuClassName?: string;
  autoClose?: boolean;
}

export function Dropdown({
  trigger,
  children,
  align = 'start',
  side = 'down',
  width,
  className,
  menuClassName,
  autoClose = true,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!anchorRef.current?.contains(event.target as Node)) close();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  return (
    <div className={cn('menu-anchor', className)} ref={anchorRef}>
      {trigger({ open, toggle: () => setOpen((value) => !value) })}
      {open && (
        <div
          className={cn('menu', align === 'end' ? 'menu--end' : 'menu--start', side === 'up' && 'menu--up', menuClassName)}
          style={width ? { width } : undefined}
          role="menu"
          onClick={(event) => {
            if (!autoClose) return;
            const target = event.target as HTMLElement;
            if (target.closest('.menu-item:not(:disabled)')) close();
          }}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Tabs + segmented control                                            */
/* ------------------------------------------------------------------ */

export interface TabItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  count?: number;
  disabled?: boolean;
}

export function Tabs({
  items,
  value,
  onChange,
  className,
  ariaLabel,
}: {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div className={cn('tabs', className)} role="tablist" aria-label={ariaLabel}>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={value === item.id}
            className="tab"
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
          >
            {Icon && <Icon />}
            {item.icon && item.label ? <span>{item.label}</span> : item.label}
            {item.count !== undefined && <span className="tab-count">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'sm',
  className,
  ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: ReactNode; icon?: LucideIcon; title?: string }>;
  size?: 'sm' | 'lg';
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div
      className={cn('segmented', size === 'lg' && 'segmented--lg', className)}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            className="segmented__item"
            aria-pressed={value === option.value}
            title={option.title}
            onClick={() => onChange(option.value)}
          >
            {Icon && <Icon />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal + drawer                                                      */
/* ------------------------------------------------------------------ */

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  dismissable?: boolean;
  hideClose?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  initialFocusRef,
  className,
  dismissable = true,
  hideClose,
}: ModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previousActive = document.activeElement as HTMLElement | null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      const target =
        initialFocusRef?.current ??
        (modalRef.current?.querySelector<HTMLElement>(FOCUSABLE) as HTMLElement | null) ??
        modalRef.current;
      target?.focus();
    }, 30);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && dismissable) {
        event.stopPropagation();
        onCloseRef.current();
      }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const nodes = Array.from(modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (node) => node.offsetParent !== null,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = originalOverflow;
      previousActive?.focus?.();
    };
  }, [open, dismissable, initialFocusRef]);

  if (!open) return null;

  return createPortal(
    <>
      <div className="overlay" onClick={dismissable ? onClose : undefined} />
      <div className="modal-shell" onMouseDown={(event) => event.target === event.currentTarget && dismissable && onClose()}>
        <div
          className={cn('modal', size !== 'md' && `modal--${size}`, className)}
          role="dialog"
          aria-modal="true"
          aria-label={typeof title === 'string' ? title : 'Dialog'}
          ref={modalRef}
          tabIndex={-1}
        >
          {(title || !hideClose) && (
            <div className="modal-head">
              <div className="grow">
                {title && <div className="modal-title">{title}</div>}
                {description && <div className="modal-description">{description}</div>}
              </div>
              {!hideClose && (
                <IconButton
                  label="Close dialog"
                  icon={X}
                  className="modal-close"
                  onClick={onClose}
                />
              )}
            </div>
          )}
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-footer">{footer}</div>}
        </div>
      </div>
    </>,
    document.body,
  );
}

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  headerExtra?: ReactNode;
  className?: string;
}

export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  headerExtra,
  className,
}: DrawerProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      const first = drawerRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? drawerRef.current)?.focus();
    }, 30);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !drawerRef.current) return;
      const nodes = Array.from(drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (node) => node.offsetParent !== null,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = original;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <>
      <div className="overlay" onClick={onClose} />
      <div className="drawer-shell">
        <div
          className={cn('drawer', wide && 'drawer--wide', className)}
          role="dialog"
          aria-modal="true"
          aria-label={typeof title === 'string' ? title : 'Panel'}
          tabIndex={-1}
          ref={drawerRef}
        >
          <div className="drawer-head">
            <div className="drawer-title grow">{title}</div>
            {headerExtra}
            <IconButton label="Close panel" icon={X} onClick={onClose} />
          </div>
          <div className="drawer-body">{children}</div>
          {footer && <div className="drawer-footer">{footer}</div>}
        </div>
      </div>
    </>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* Feedback: copy, status, toasts, skeleton, empty state               */
/* ------------------------------------------------------------------ */

export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  showLabel = false,
  className,
  onCopied,
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  showLabel?: boolean;
  className?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  async function handleCopy() {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    setCopied(true);
    onCopied?.();
    window.clearTimeout(timeoutRef.current);
    timeoutRef.current = window.setTimeout(() => setCopied(false), 1600);
  }

  if (showLabel) {
    return (
      <Button
        size="sm"
        className={className}
        onClick={handleCopy}
        aria-label={label}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? copiedLabel : label}
      </Button>
    );
  }

  return (
    <IconButton
      label={copied ? copiedLabel : label}
      tip={copied ? copiedLabel : label}
      icon={copied ? Check : Copy}
      className={className}
      onClick={handleCopy}
    />
  );
}

type AnyStatus = CheckStatus | RunStatus;
type AnyConclusion = CheckConclusion | RunConclusion | undefined;

export function statusMeta(status: AnyStatus, conclusion?: AnyConclusion): {
  icon: LucideIcon;
  className: string;
  label: string;
  spin?: boolean;
} {
  if (status === 'in_progress') {
    return { icon: LoaderCircle, className: 'text-info', label: 'In progress', spin: true };
  }
  if (status === 'queued' || status === 'waiting') {
    return { icon: CircleDashed, className: 'text-tertiary', label: status === 'waiting' ? 'Waiting' : 'Queued' };
  }
  if (status === 'cancelled') {
    return { icon: CircleSlash, className: 'text-warning', label: 'Cancelled' };
  }
  switch (conclusion) {
    case 'success':
      return { icon: CircleCheck, className: 'text-success', label: 'Successful' };
    case 'failure':
      return { icon: CircleX, className: 'text-danger', label: 'Failed' };
    case 'cancelled':
      return { icon: CircleSlash, className: 'text-warning', label: 'Cancelled' };
    case 'skipped':
      return { icon: CircleMinus, className: 'text-tertiary', label: 'Skipped' };
    case 'neutral':
      return { icon: Circle, className: 'text-tertiary', label: 'Neutral' };
    case 'action_required':
      return { icon: ShieldAlert, className: 'text-warning', label: 'Action required' };
    default:
      return { icon: Circle, className: 'text-tertiary', label: 'Pending' };
  }
}

export function CheckStatusIcon({
  status,
  conclusion,
  size = 15,
  className,
}: {
  status: AnyStatus;
  conclusion?: AnyConclusion;
  size?: number;
  className?: string;
}) {
  const meta = statusMeta(status, conclusion);
  const Icon = meta.icon;
  return (
    <Icon
      size={size}
      className={cn(meta.className, meta.spin && 'spin', className)}
      aria-label={meta.label}
      style={{ width: size, height: size, flex: 'none' }}
    />
  );
}

export function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="toast-viewport" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => {
        const Icon =
          toast.variant === 'success'
            ? CircleCheck
            : toast.variant === 'danger'
              ? AlertTriangle
              : toast.variant === 'info'
                ? Info
                : CheckCircle2;
        return (
          <div className={cn('toast', toast.variant && `toast--${toast.variant}`)} key={toast.id}>
            <span className="toast__icon">
              <Icon />
            </span>
            <div className="grow">
              <div className="toast__title">{toast.title}</div>
              {toast.description && <div className="toast__description">{toast.description}</div>}
              {toast.action?.href && (
                <a className="toast__action" href={toast.action.href} data-internal>
                  {toast.action.label}
                </a>
              )}
            </div>
            <IconButton
              label="Dismiss notification"
              icon={X}
              size="sm"
              className="toast__close"
              onClick={() => onDismiss(toast.id)}
            />
          </div>
        );
      })}
    </div>
  );
}

export function Skeleton({
  width,
  height,
  circle,
  className,
  style,
}: {
  width?: number | string;
  height?: number | string;
  circle?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      className={cn('skeleton', circle && 'skeleton--circle', className)}
      style={{ width, height, ...style }}
    />
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn('spinner', className)} aria-label="Loading" role="status" />;
}

export function EmptyState({
  icon: Icon,
  title,
  body,
  actions,
  className,
}: {
  icon: LucideIcon;
  title: string;
  body?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('empty-state', className)}>
      <span className="empty-state__icon">
        <Icon />
      </span>
      <h3 className="empty-state__title">{title}</h3>
      {body && <p className="empty-state__body">{body}</p>}
      {actions && <div className="empty-state__actions">{actions}</div>}
    </div>
  );
}

export function RelativeTime({
  value,
  className,
  prefix,
}: {
  value: string;
  className?: string;
  prefix?: string;
}) {
  return (
    <time
      dateTime={value}
      title={formatDateTime(value)}
      className={cn('nowrap', className)}
    >
      {prefix}
      {timeAgo(value)}
    </time>
  );
}

export function LanguageDot({
  color,
  name,
  className,
}: {
  color: string;
  name?: string;
  className?: string;
}) {
  return (
    <span className={cn('row gap-4 nowrap', className)}>
      <span
        style={{ width: 8, height: 8, borderRadius: '50%', background: color, flex: 'none' }}
      />
      {name && <span>{name}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

type InlineNode = ReactNode;

function renderInline(text: string, keyBase: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  const pattern =
    /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*|_[^_]+_|@[a-zA-Z0-9][a-zA-Z0-9-]*|https?:\/\/[^\s<]+)/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    const value = match[0];
    const key = `${keyBase}-i${index++}`;
    if (value.startsWith('`')) {
      nodes.push(
        <code key={key}>{value.slice(1, -1)}</code>,
      );
    } else if (value.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(value);
      if (link) {
        const href = safeMarkdownHref(link[2]);
        if (href === null) {
          nodes.push(value);
        } else {
          const internal = href.startsWith('/') || href.startsWith('#');
          nodes.push(
            <a
              key={key}
              href={href}
              data-internal={internal ? '' : undefined}
              target={internal ? undefined : '_blank'}
              rel={internal ? undefined : 'noreferrer noopener'}
            >
              {link[1]}
            </a>,
          );
        }
      } else {
        nodes.push(value);
      }
    } else if (value.startsWith('**') || value.startsWith('__')) {
      nodes.push(<strong key={key}>{value.slice(2, -2)}</strong>);
    } else if (value.startsWith('~~')) {
      nodes.push(<del key={key}>{value.slice(2, -2)}</del>);
    } else if (value.startsWith('*') || value.startsWith('_')) {
      nodes.push(<em key={key}>{value.slice(1, -1)}</em>);
    } else if (value.startsWith('@')) {
      nodes.push(
        <span key={key} className="md-mention">
          {value}
        </span>,
      );
    } else if (/^https?:/.test(value)) {
      nodes.push(
        <a key={key} href={value} target="_blank" rel="noreferrer noopener">
          {value.replace(/^https?:\/\//, '')}
        </a>,
      );
    } else {
      nodes.push(value);
    }
    last = start + value.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function codeFence(language: string, code: string, key: string) {
  const lines = code.replace(/\n$/, '').split('\n');
  return (
    <pre key={key} className="md-code-pre">
      <code>
        {lines.map((line, lineIndex) => (
          <span className="md-code-line" key={`${key}-${lineIndex}`}>
            {highlightLine(line, language)}
            {lineIndex < lines.length - 1 ? '\n' : ''}
          </span>
        ))}
      </code>
    </pre>
  );
}

export function Markdown({
  content,
  className,
  compact,
}: {
  content: string;
  className?: string;
  compact?: boolean;
}) {
  const rendered = useMemo(() => {
    const source = content.replace(/\r\n/g, '\n');
    const lines = source.split('\n');
    const blocks: ReactNode[] = [];
    let i = 0;
    let blockKey = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      const header = /^(#{1,6})\s+(.*)$/.exec(line);
      if (header) {
        const level = header[1].length;
        const Tag = (`h${level}` as unknown) as 'h1';
        blocks.push(
          <Tag key={`b${blockKey++}`}>{renderInline(header[2], `b${blockKey}`)}</Tag>,
        );
        i += 1;
        continue;
      }

      if (/^\s*```/.test(line)) {
        const language = line.replace(/^\s*```/, '').trim();
        i += 1;
        const codeLines: string[] = [];
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        blocks.push(codeFence(language, codeLines.join('\n'), `b${blockKey++}`));
        continue;
      }

      if (/^\s*([-*_])\s*\1\s*\1[\s\S]*$/.test(line) || /^---+$/.test(line.trim())) {
        blocks.push(<hr key={`b${blockKey++}`} />);
        i += 1;
        continue;
      }

      if (/^\s*>/.test(line)) {
        const quote: string[] = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(
          quote[0] ?? '',
        );
        if (alertMatch) {
          const label = alertMatch[1].toUpperCase();
          const body = quote.slice(1).join(' ').trim();
          const variant =
            label === 'WARNING' || label === 'CAUTION'
              ? 'warning'
              : label === 'TIP'
                ? 'tip'
                : 'info';
          blocks.push(
            <div className={`md-alert md-alert--${variant}`} key={`b${blockKey++}`}>
              <div className="md-alert__label">
                <Info size={13} /> {label.charAt(0) + label.slice(1).toLowerCase()}
              </div>
              <div>{renderInline(body, `b${blockKey}`)}</div>
            </div>,
          );
        } else {
          blocks.push(
            <blockquote key={`b${blockKey++}`}>
              {quote.map((entry, quoteIndex) => (
                <p key={quoteIndex}>{renderInline(entry, `b${blockKey}-q${quoteIndex}`)}</p>
              ))}
            </blockquote>,
          );
        }
        continue;
      }

      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\./.test(line);
        const items: string[] = [];
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''));
          i += 1;
          // consume indented continuation lines
          while (
            i < lines.length &&
            lines[i].startsWith('  ') &&
            !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
          ) {
            items[items.length - 1] += ` ${lines[i].trim()}`;
            i += 1;
          }
        }
        const isTask = items.every((item) => /^\[[ xX]\]\s/.test(item));
        if (isTask) {
          blocks.push(
            <ul className="task-list" key={`b${blockKey++}`}>
              {items.map((item, itemIndex) => {
                const checked = /^\[[xX]\]/.test(item);
                return (
                  <li className="task-item" key={itemIndex}>
                    <span className="task-box">{checked ? '☑' : '☐'}</span>
                    <span className={checked ? 'task-done' : undefined}>
                      {renderInline(item.replace(/^\[[ xX]\]\s*/, ''), `b${blockKey}-t${itemIndex}`)}
                    </span>
                  </li>
                );
              })}
            </ul>,
          );
        } else if (ordered) {
          blocks.push(
            <ol key={`b${blockKey++}`}>
              {items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item, `b${blockKey}-l${itemIndex}`)}</li>
              ))}
            </ol>,
          );
        } else {
          blocks.push(
            <ul key={`b${blockKey++}`}>
              {items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item, `b${blockKey}-l${itemIndex}`)}</li>
              ))}
            </ul>,
          );
        }
        continue;
      }

      if (/^\|.*\|/.test(line.trim()) && /^\|?[\s:-]+\|/.test(lines[i + 1] ?? '')) {
        const columns = line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim());
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && /^\|.*\|/.test(lines[i].trim())) {
          rows.push(
            lines[i]
              .trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((cell) => cell.trim()),
          );
          i += 1;
        }
        blocks.push(
          <table key={`b${blockKey++}`}>
            <thead>
              <tr>
                {columns.map((column, columnIndex) => (
                  <th key={columnIndex}>{renderInline(column, `b${blockKey}-h${columnIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{renderInline(cell, `b${blockKey}-r${rowIndex}-${cellIndex}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>,
        );
        continue;
      }

      // paragraph
      const paragraph: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^\s*```/.test(lines[i]) &&
        !/^\s*>/.test(lines[i]) &&
        !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
      ) {
        paragraph.push(lines[i]);
        i += 1;
      }
      blocks.push(
        <p key={`b${blockKey++}`}>
          {paragraph.map((entry, lineIndex) => (
            <span key={lineIndex}>
              {renderInline(entry, `b${blockKey}-p${lineIndex}`)}
              {lineIndex < paragraph.length - 1 && <br />}
            </span>
          ))}
        </p>,
      );
    }
    return blocks;
  }, [content]);

  return (
    <div className={cn('markdown', compact && 'markdown--compact', className)}>{rendered}</div>
  );
}

/* ------------------------------------------------------------------ */
/* Logo                                                                */
/* ------------------------------------------------------------------ */

export function LogoMark({ size = 26 }: { size?: number }) {
  const gradientId = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="logo-mark"
    >
      <defs>
        <linearGradient id={`forge-${gradientId}`} x1="4" y1="2" x2="28" y2="31" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ff9a64" />
          <stop offset="0.52" stopColor="#f97844" />
          <stop offset="1" stopColor="#d9541e" />
        </linearGradient>
        <linearGradient id={`forge-shine-${gradientId}`} x1="16" y1="3" x2="16" y2="29" gradientUnits="userSpaceOnUse">
          <stop stopColor="#fff" stopOpacity="0.28" />
          <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.5" fill={`url(#forge-${gradientId})`} />
      <rect width="32" height="32" rx="8.5" fill={`url(#forge-shine-${gradientId})`} />
      <path
        d="M9.4 9.25h13.55a.75.75 0 0 1 .72.96l-.3 1.12a1.75 1.75 0 0 1-1.69 1.3h-6.2a.6.6 0 0 0-.58.45l-.48 1.85a.6.6 0 0 0 .58.75h5.44a.75.75 0 0 1 .72.96l-.3 1.1a1.75 1.75 0 0 1-1.69 1.3h-4.7l-1.06 4.04a1.1 1.1 0 0 1-1.06.8H9.3a.75.75 0 0 1-.72-.96L9.4 9.25Z"
        fill="#25110a"
        fillOpacity="0.92"
      />
      <path
        d="M22.9 7.1c.25 1.72 1.1 2.57 2.8 2.8-1.7.24-2.55 1.1-2.8 2.82-.24-1.73-1.1-2.58-2.8-2.82 1.7-.23 2.56-1.08 2.8-2.8Z"
        fill="#fff3e8"
        fillOpacity="0.92"
      />
      <rect x="0.6" y="0.6" width="30.8" height="30.8" rx="8" stroke="#fff" strokeOpacity="0.14" strokeWidth="1.2" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

export function UserLink({
  login,
  name,
  className,
  showAvatar,
  avatarSize = 'sm',
}: {
  login: string;
  name?: string;
  className?: string;
  showAvatar?: boolean;
  avatarSize?: AvatarSize;
}) {
  const info = getUser(login);
  return (
    <a
      href={`/users/${login}`}
      className={cn('user-link', className)}
      data-internal
      title={info.name}
    >
      {showAvatar && <Avatar login={login} size={avatarSize} />}
      <span>{name ?? info.login}</span>
    </a>
  );
}

/* Re-export a few primitives that feature modules use constantly. */
export { CircleCheck, CircleX, Clock3 };

/* Generic click-outside hook, available to feature modules. */
export function useClickOutside(
  ref: RefObject<HTMLElement | null>,
  handler: () => void,
  active = true,
) {
  useEffect(() => {
    if (!active) return;
    function onPointerDown(event: MouseEvent) {
      if (!ref.current?.contains(event.target as Node)) handler();
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [ref, handler, active]);
}

/* Convenience clone helper used by a couple of interactive menus. */
export function withHandler(
  node: ReactNode,
  handler: (event: React.MouseEvent) => void,
): ReactNode {
  if (!isValidElement(node)) return node;
  return cloneElement(node as React.ReactElement<{ onClick?: (event: React.MouseEvent) => void }>, {
    onClick: handler,
  });
}

export type { User };
export type { CheckStatus, CheckConclusion };
