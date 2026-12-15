import { useMemo, useState } from 'react';
import {
  AtSign,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CircleDot,
  GitPullRequest,
  MessageSquare,
  PlayCircle,
  Tag,
} from 'lucide-react';
import { useApp } from '../app-context';
import type { Notification } from '../types';
import { repos } from '../data/repos';
import { Avatar, Badge, Button, Drawer, EmptyState, SegmentedControl } from './ui';
import { cn } from '../lib/utils';

const typeVisual = {
  pull_request: { icon: GitPullRequest, className: 'inbox-icon--success', label: 'Pull request' },
  review: { icon: MessageSquare, className: 'inbox-icon--purple', label: 'Review' },
  check: { icon: PlayCircle, className: 'inbox-icon--warning', label: 'Checks' },
  mention: { icon: AtSign, className: 'inbox-icon--info', label: 'Mention' },
  issue: { icon: CircleDot, className: 'inbox-icon--success', label: 'Issue' },
  release: { icon: Tag, className: 'inbox-icon--accent', label: 'Release' },
} satisfies Record<Notification['type'], { icon: typeof Bell; className: string; label: string }>;

export function NotificationDrawer() {
  const { notificationsOpen, setNotificationsOpen, notifications, setNotifications, navigate } = useApp();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const unread = notifications.filter((item) => item.unread).length;
  const visible = useMemo(
    () => (filter === 'unread' ? notifications.filter((item) => item.unread) : notifications),
    [filter, notifications],
  );

  const groups = useMemo(() => {
    const today: Notification[] = [];
    const earlier: Notification[] = [];
    visible.forEach((item) => {
      const age = Date.now() - new Date(item.createdAt).getTime();
      if (age < 24 * 60 * 60 * 1000) today.push(item);
      else earlier.push(item);
    });
    return [
      { label: 'Today', items: today },
      { label: 'Earlier', items: earlier },
    ].filter((group) => group.items.length > 0);
  }, [visible]);

  function toggleRead(id: string) {
    setNotifications((current) =>
      current.map((item) => (item.id === id ? { ...item, unread: !item.unread } : item)),
    );
  }

  function markAllRead() {
    setNotifications((current) => current.map((item) => ({ ...item, unread: false })));
  }

  function openItem(item: Notification) {
    setNotifications((current) =>
      current.map((entry) => (entry.id === item.id ? { ...entry, unread: false } : entry)),
    );
    setNotificationsOpen(false);
    navigate(item.href);
  }

  return (
    <Drawer
      open={notificationsOpen}
      onClose={() => setNotificationsOpen(false)}
      title={
        <span className="inbox-title">
          <Bell />
          Inbox
          {unread > 0 && <span className="inbox-title__count">{unread}</span>}
        </span>
      }
      headerExtra={
        <button
          type="button"
          className="icon-btn icon-btn--sm tip"
          data-tip="Mark all as read"
          aria-label="Mark all notifications as read"
          disabled={unread === 0}
          onClick={markAllRead}
        >
          <CheckCheck />
        </button>
      }
      footer={
        <div className="inbox-footer">
          <span>
            {unread > 0 ? `${unread} unread` : 'All caught up'}
            <span className="inbox-footer__sep">·</span>
            synced just now
          </span>
          <Button size="sm" onClick={() => setNotificationsOpen(false)}>
            Done
          </Button>
        </div>
      }
    >
      <div className="inbox-toolbar">
        <SegmentedControl
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All ${notifications.length}` },
            { value: 'unread', label: `Unread ${unread}` },
          ]}
          ariaLabel="Filter notifications"
        />
        <span className="inbox-toolbar__hint">Mentions, reviews, and checks</span>
      </div>

      {groups.length === 0 ? (
        <EmptyState
          icon={BellOff}
          title={filter === 'unread' ? 'Inbox zero' : 'Nothing here yet'}
          body={
            filter === 'unread'
              ? 'You have read every notification. New review requests and mentions will land here.'
              : 'When someone mentions you, requests a review, or a check fails, it will show up in your inbox.'
          }
          actions={
            filter === 'unread' ? (
              <Button size="sm" onClick={() => setFilter('all')}>
                View all activity
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="inbox-list">
          {groups.map((group) => (
            <section key={group.label} className="inbox-group">
              <div className="inbox-group__label">
                {group.label}
                <span>{group.items.length}</span>
              </div>
              {group.items.map((item) => {
                const visual = typeVisual[item.type];
                const Icon = visual.icon;
                const repo = repos.find((entry) => entry.id === item.repoId);
                return (
                  <div
                    key={item.id}
                    className={cn('inbox-item', item.unread && 'inbox-item--unread')}
                  >
                    <span className={cn('inbox-icon', visual.className)}>
                      <Icon />
                    </span>
                    <button type="button" className="inbox-item__main" onClick={() => openItem(item)}>
                      <span className="inbox-item__topline">
                        <Avatar login={item.actor} size="xs" />
                        <span className="inbox-item__title">{item.title}</span>
                        {item.unread && <span className="inbox-item__dot" />}
                      </span>
                      <span className="inbox-item__subtitle">{item.subtitle}</span>
                      <span className="inbox-item__meta">
                        <span>
                          {repo?.owner ?? 'nimbus-labs'}/{repo?.name ?? item.repoId}
                        </span>
                        <span className="inbox-item__meta-sep">·</span>
                        <span>{visual.label}</span>
                        <span className="inbox-item__meta-sep">·</span>
                        <span>{relative(item.createdAt)}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="inbox-item__read-toggle tip"
                      data-tip={item.unread ? 'Mark as read' : 'Mark as unread'}
                      aria-label={item.unread ? 'Mark notification as read' : 'Mark notification as unread'}
                      onClick={() => toggleRead(item.id)}
                    >
                      {item.unread ? <Check /> : <span />}
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </Drawer>
  );
}

function relative(value: string): string {
  const diff = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.round(days / 7)}w`;
}
