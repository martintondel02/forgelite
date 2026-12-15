import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CircleDot,
  FolderGit2,
  GitCommitHorizontal,
  GitPullRequest,
  LoaderCircle,
  RefreshCw,
  Tag,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Button,
  Drawer,
  EmptyState,
  IconButton,
  RelativeTime,
  SegmentedControl,
  Skeleton,
} from '../../components/ui';
import { cn } from '../../lib/utils';
import { errorMessage } from '../api';
import {
  NOTIFICATIONS_CHANGED_EVENT,
  fetchNotifications,
  markAllNotificationsRead,
  notifyNotificationsChanged,
  setNotificationRead,
  type NotificationItem,
  type NotificationsChangedDetail,
  type NotificationsResponse,
} from './notifications-api.ts';
import {
  filterNotifications,
  formatUnreadBadge,
  groupNotifications,
  notificationRepoLabel,
  subjectLabel,
  unreadLabel,
  type NotificationFilter,
} from './notifications-format.ts';

/**
 * Live notification inbox + header bell.
 *
 * The drawer is only mounted by the shell (`open` is controlled); opening it
 * loads `GET /api/notifications`, closing aborts any in-flight request. Every
 * mutation is optimistic, then reconciled with a PATCH/POST; failures roll the
 * row back and expose a retry banner instead of leaving the UI lying.
 */

export interface LiveNotificationInboxProps {
  open: boolean;
  onClose: () => void;
  /** In-app navigation for a notification's app-relative deep link. */
  onNavigate: (href: string) => void;
}

interface FeedState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: NotificationsResponse | null;
  error: unknown;
  refreshing: boolean;
}

interface ActionError {
  message: string;
  retry?: () => void;
}

interface SubjectVisual {
  icon: LucideIcon;
  tone: string;
}

function subjectVisual(subjectType: string): SubjectVisual {
  switch (subjectType.trim().toLowerCase()) {
    case 'pull':
    case 'pullrequest':
    case 'pull_request':
    case 'mergerequest':
    case 'merge_request':
      return { icon: GitPullRequest, tone: 'inbox-icon--success' };
    case 'issue':
      return { icon: CircleDot, tone: 'inbox-icon--success' };
    case 'release':
      return { icon: Tag, tone: 'inbox-icon--accent' };
    case 'commit':
      return { icon: GitCommitHorizontal, tone: 'inbox-icon--info' };
    case 'repository':
    case 'repo':
      return { icon: FolderGit2, tone: 'inbox-icon--purple' };
    default:
      return { icon: Bell, tone: '' };
  }
}

function InboxSkeleton() {
  return (
    <div className="inbox-list" aria-hidden="true">
      {Array.from({ length: 6 }, (_, index) => (
        <div className="inbox-item" key={index}>
          <span className="inbox-icon">
            <Skeleton width={14} height={14} />
          </span>
          <div className="inbox-item__main">
            <Skeleton width={`${58 + (index % 3) * 10}%`} height={12} />
            <Skeleton
              width={`${38 + (index % 4) * 9}%`}
              height={10}
              style={{ marginTop: 6 }}
            />
            <Skeleton width="28%" height={9} style={{ marginTop: 6 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function LiveNotificationInbox({
  open,
  onClose,
  onNavigate,
}: LiveNotificationInboxProps) {
  const [feed, setFeed] = useState<FeedState>({
    status: 'idle',
    data: null,
    error: null,
    refreshing: false,
  });
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState<ActionError | null>(null);

  const mountedRef = useRef(true);
  const feedRef = useRef(feed);
  feedRef.current = feed;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setActionError(null);
    setFeed((previous) =>
      previous.data
        ? { ...previous, refreshing: true, error: null }
        : { status: 'loading', data: null, error: null, refreshing: false },
    );

    fetchNotifications({ signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setFeed({ status: 'ready', data, error: null, refreshing: false });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setFeed((previous) =>
          previous.data
            ? { ...previous, refreshing: false, error }
            : { status: 'error', data: null, error, refreshing: false },
        );
      });

    return () => controller.abort();
  }, [open, reloadToken]);

  const data = feed.data;
  const items = data?.items ?? [];
  const unread = data?.unreadCount ?? 0;
  const loading = feed.status === 'loading' && data === null;
  const initialError = feed.status === 'error' && data === null;
  const refreshError = data !== null ? feed.error : null;

  const visibleItems = useMemo(() => filterNotifications(items, filter), [items, filter]);
  const groups = useMemo(() => groupNotifications(visibleItems), [visibleItems]);

  function applyItemUnread(itemId: string, unreadState: boolean): void {
    setFeed((previous) => {
      if (!previous.data) return previous;
      const existing = previous.data.items.find((entry) => entry.id === itemId);
      if (!existing || existing.unread === unreadState) return previous;
      return {
        ...previous,
        data: {
          ...previous.data,
          items: previous.data.items.map((entry) =>
            entry.id === itemId ? { ...entry, unread: unreadState } : entry,
          ),
          unreadCount: Math.max(
            0,
            previous.data.unreadCount + (unreadState ? 1 : -1),
          ),
        },
      };
    });
  }

  function toggleRead(item: NotificationItem): void {
    if (pendingIds.has(item.id)) return;
    const nextUnread = !item.unread;
    const delta = nextUnread ? 1 : -1;
    const previousCount = feedRef.current.data?.unreadCount ?? unread;
    const nextCount = Math.max(0, previousCount + delta);
    applyItemUnread(item.id, nextUnread);

    setPendingIds((current) => new Set(current).add(item.id));
    setNotificationRead(item.id, nextUnread)
      .then(() => {
        notifyNotificationsChanged({ unreadCount: nextCount });
      })
      .catch((error: unknown) => {
        applyItemUnread(item.id, item.unread);
        notifyNotificationsChanged({ unreadCount: previousCount });
        setActionError({ message: errorMessage(error), retry: () => toggleRead(item) });
      })
      .finally(() => {
        setPendingIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      });
  }

  function markAllRead(): void {
    const snapshot = feedRef.current.data;
    if (!snapshot || markingAll || snapshot.unreadCount === 0) return;

    setMarkingAll(true);
    setActionError(null);
    setFeed((previous) =>
      previous.data
        ? {
            ...previous,
            data: {
              ...previous.data,
              items: previous.data.items.map((item) => ({ ...item, unread: false })),
              unreadCount: 0,
            },
          }
        : previous,
    );

    markAllNotificationsRead()
      .then(() => {
        notifyNotificationsChanged({ unreadCount: 0 });
      })
      .catch((error: unknown) => {
        setFeed((previous) => (previous.data ? { ...previous, data: snapshot } : previous));
        notifyNotificationsChanged({ unreadCount: snapshot.unreadCount });
        setActionError({ message: errorMessage(error), retry: markAllRead });
      })
      .finally(() => {
        if (mountedRef.current) setMarkingAll(false);
      });
  }

  function openItem(item: NotificationItem): void {
    const current = feedRef.current.data;
    const nextCount = current ? Math.max(0, current.unreadCount - (item.unread ? 1 : 0)) : 0;
    if (item.unread) {
      applyItemUnread(item.id, false);
      void setNotificationRead(item.id, false)
        .then(() => notifyNotificationsChanged({ unreadCount: nextCount }))
        .catch(() => {
          /* Navigation wins; the next inbox load reconciles the flag. */
        });
    }
    onNavigate(item.href);
    onClose();
  }

  function refresh(): void {
    setReloadToken((value) => value + 1);
  }

  const title = (
    <span className="inbox-title">
      <Bell />
      Inbox
      {unread > 0 && <span className="inbox-title__count">{unread}</span>}
    </span>
  );

  const headerExtra = (
    <div className="row gap-2">
      <IconButton
        icon={RefreshCw}
        size="sm"
        label="Refresh inbox"
        tip="Refresh inbox"
        disabled={loading || feed.refreshing}
        onClick={refresh}
      />
      <IconButton
        icon={CheckCheck}
        size="sm"
        label="Mark all notifications as read"
        tip="Mark all as read"
        disabled={unread === 0 || loading || markingAll}
        onClick={markAllRead}
      />
    </div>
  );

  const footer = (
    <div className="inbox-footer">
      <span>
        <span className={unread > 0 ? 'text-accent' : undefined}>
          {unread > 0 ? `${unread} unread` : 'All caught up'}
        </span>
        <span className="inbox-footer__sep">·</span>
        {feed.refreshing ? (
          'syncing…'
        ) : data ? (
          <>
            updated <RelativeTime value={data.generatedAt} />
          </>
        ) : (
          'live inbox'
        )}
      </span>
      <Button size="sm" onClick={onClose}>
        Done
      </Button>
    </div>
  );

  function renderItem(item: NotificationItem) {
    const visual = subjectVisual(item.subjectType);
    const Icon = visual.icon;
    const pending = pendingIds.has(item.id);
    return (
      <div
        className={cn('inbox-item', item.unread && 'inbox-item--unread')}
        key={item.id}
      >
        <span className={cn('inbox-icon', visual.tone)}>
          <Icon />
        </span>
        <button
          type="button"
          className="inbox-item__main"
          onClick={() => openItem(item)}
          aria-label={`Open notification: ${item.title}`}
        >
          <span className="inbox-item__topline">
            <span className="inbox-item__title">{item.title}</span>
            {item.unread && <span className="inbox-item__dot" />}
          </span>
          <span className="inbox-item__subtitle">{notificationRepoLabel(item)}</span>
          <span className="inbox-item__meta">
            <span>{subjectLabel(item.subjectType)}</span>
            <span className="inbox-item__meta-sep">·</span>
            <RelativeTime value={item.updatedAt} />
            {item.pinned && (
              <>
                <span className="inbox-item__meta-sep">·</span>
                <span>Pinned</span>
              </>
            )}
          </span>
        </button>
        <button
          type="button"
          className="inbox-item__read-toggle tip"
          data-tip={item.unread ? 'Mark as read' : 'Mark as unread'}
          aria-label={
            item.unread ? 'Mark notification as read' : 'Mark notification as unread'
          }
          disabled={pending}
          onClick={() => toggleRead(item)}
        >
          {pending ? <LoaderCircle className="spin" /> : item.unread ? <Check /> : <span />}
        </button>
      </div>
    );
  }

  let content: ReactNode;
  if (loading) {
    content = <InboxSkeleton />;
  } else if (initialError) {
    content = (
      <EmptyState
        icon={AlertTriangle}
        title="Couldn’t load your inbox"
        body={errorMessage(feed.error)}
        actions={
          <Button size="sm" onClick={refresh}>
            <RefreshCw />
            Retry
          </Button>
        }
      />
    );
  } else if (items.length === 0) {
    content = (
      <EmptyState
        icon={BellOff}
        title="Inbox zero"
        body="When someone requests your review, mentions you, or a workflow needs attention, it lands here."
        actions={
          <Button size="sm" onClick={refresh}>
            <RefreshCw />
            Check again
          </Button>
        }
      />
    );
  } else if (visibleItems.length === 0) {
    content = (
      <EmptyState
        icon={BellOff}
        title="You’re all caught up"
        body="No unread notifications right now. Older activity is still available in the All filter."
        actions={
          <Button size="sm" onClick={() => setFilter('all')}>
            View all notifications
          </Button>
        }
      />
    );
  } else {
    content = (
      <div className="inbox-list">
        {groups.map((group) => (
          <section className="inbox-group" key={group.key}>
            <div className="inbox-group__label">
              {group.label}
              <span>{group.items.length}</span>
            </div>
            {group.items.map(renderItem)}
          </section>
        ))}
      </div>
    );
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={title}
      headerExtra={headerExtra}
      footer={footer}
    >
      <div className="inbox-toolbar">
        <SegmentedControl
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All ${items.length}` },
            { value: 'unread', label: `Unread ${unread}` },
          ]}
          ariaLabel="Filter notifications"
        />
        <span className="inbox-toolbar__hint">
          {feed.refreshing ? 'Syncing…' : 'Reviews, mentions, and checks'}
        </span>
      </div>

      {(actionError !== null || refreshError !== null) && (
        <div style={{ padding: '10px 16px 0' }}>
          <div className="live-banner live-banner--danger" role="alert">
            <AlertTriangle />
            <span>{actionError?.message ?? errorMessage(refreshError)}</span>
            {actionError?.retry && (
              <button
                type="button"
                className="live-banner__action"
                onClick={() => {
                  const retry = actionError.retry;
                  if (!retry) return;
                  setActionError(null);
                  retry();
                }}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="live-banner__action"
              onClick={() => {
                setActionError(null);
                setFeed((previous) => ({ ...previous, error: null }));
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {content}
    </Drawer>
  );
}

/* ------------------------------------------------------------------ */
/* Header bell                                                         */
/* ------------------------------------------------------------------ */

export interface NotificationBellProps {
  onOpen: () => void;
  /** Optional server-rendered seed; the bell self-fetches on mount regardless. */
  initialUnread?: number;
}

/**
 * Header bell. Self-fetches the unread count on mount, when the tab regains
 * focus and whenever the inbox emits a change event, so the header badge stays
 * in sync without polling. Failures are silent: the last known count remains.
 */
export function NotificationBell({ onOpen, initialUnread = 0 }: NotificationBellProps) {
  const [unread, setUnread] = useState(initialUnread);

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;

    async function refresh(): Promise<void> {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      try {
        const data = await fetchNotifications({ signal: next.signal });
        if (!active || next.signal.aborted) return;
        setUnread(data.unreadCount);
      } catch {
        /* The bell is advisory; keep the last known count. */
      }
    }

    function onFocus(): void {
      void refresh();
    }

    function onVisibilityChange(): void {
      if (document.visibilityState === 'visible') void refresh();
    }

    function onNotificationsChanged(event: Event): void {
      const detail = (event as CustomEvent<NotificationsChangedDetail>).detail;
      if (detail && typeof detail.unreadCount === 'number') {
        setUnread(Math.max(0, Math.trunc(detail.unreadCount)));
        return;
      }
      void refresh();
    }

    void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotificationsChanged);

    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotificationsChanged);
    };
  }, []);

  const label = unreadLabel(unread);

  return (
    <button
      type="button"
      className="header-bell icon-btn tip"
      data-tip={label}
      aria-label={label}
      onClick={onOpen}
    >
      <Bell />
      {unread > 0 && <span className="header-bell__badge">{formatUnreadBadge(unread)}</span>}
    </button>
  );
}
