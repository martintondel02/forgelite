import type { NotificationItem } from './notifications-api.ts';

/**
 * Presentation helpers for the notification inbox. Kept free of React and
 * network calls so Node's native test runner can cover the grouping rules.
 */

export type NotificationFilter = 'all' | 'unread';

export interface NotificationGroup {
  key: 'pinned' | 'today' | 'earlier';
  label: string;
  items: NotificationItem[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function timestampOf(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function filterNotifications(
  items: NotificationItem[],
  filter: NotificationFilter,
): NotificationItem[] {
  return filter === 'unread' ? items.filter((item) => item.unread) : [...items];
}

/**
 * Pinned threads always lead, then recent threads, then older history.
 * Within each group the newest update wins; invalid timestamps sort last.
 */
export function groupNotifications(
  items: NotificationItem[],
  now: number = Date.now(),
): NotificationGroup[] {
  const sorted = [...items].sort((left, right) => timestampOf(right.updatedAt) - timestampOf(left.updatedAt));
  const pinned: NotificationItem[] = [];
  const today: NotificationItem[] = [];
  const earlier: NotificationItem[] = [];

  for (const item of sorted) {
    if (item.pinned) {
      pinned.push(item);
      continue;
    }
    const age = now - timestampOf(item.updatedAt);
    if (age >= 0 && age < DAY_MS) today.push(item);
    else earlier.push(item);
  }

  return [
    { key: 'pinned', label: 'Pinned', items: pinned },
    { key: 'today', label: 'Today', items: today },
    { key: 'earlier', label: 'Earlier', items: earlier },
  ].filter((group) => group.items.length > 0) as NotificationGroup[];
}

export function unreadCountOf(items: NotificationItem[]): number {
  return items.reduce((count, item) => count + (item.unread ? 1 : 0), 0);
}

const SUBJECT_LABELS: Record<string, string> = {
  pull: 'Pull request',
  pullrequest: 'Pull request',
  pull_request: 'Pull request',
  mergerequest: 'Merge request',
  issue: 'Issue',
  release: 'Release',
  commit: 'Commit',
  repository: 'Repository',
  repo: 'Repository',
};

/** Human label for Forgejo's subject types (`Pull`, `Issue`, `Release`, …). */
export function subjectLabel(subjectType: string): string {
  const normalized = subjectType.trim().toLowerCase();
  const known = SUBJECT_LABELS[normalized];
  if (known) return known;
  if (!normalized || normalized === 'unknown') return 'Notification';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

export function notificationRepoLabel(item: NotificationItem): string {
  if (item.repoFullName) return item.repoFullName;
  if (item.repoOwner && item.repoName) return `${item.repoOwner}/${item.repoName}`;
  return 'Forgejo';
}

/** Bell badge copy; `9+` keeps the header dot from growing with the count. */
export function formatUnreadBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  return count > 9 ? '9+' : String(Math.trunc(count));
}

/** Bell / drawer aria label; singular/plural aware. */
export function unreadLabel(count: number): string {
  if (count <= 0) return 'Notifications';
  return `${count} unread ${count === 1 ? 'notification' : 'notifications'}`;
}
