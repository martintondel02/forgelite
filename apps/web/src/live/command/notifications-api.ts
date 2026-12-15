import { apiRequest } from '../api.ts';
import { appRelativeHref } from './app-href.ts';

/**
 * Typed client for the live notification inbox.
 *
 * Contract (BFF, implemented in parallel):
 *   GET   /api/notifications              → { items, unreadCount, generatedAt }
 *   PATCH /api/notifications/threads/:id  ← { unread: boolean }
 *   POST  /api/notifications/read-all
 *
 * Every request goes through the shared `apiRequest` client, so it uses the
 * same-origin session cookie and the in-memory CSRF token, and failures are
 * normalised to `ApiError` before they reach the inbox UI.
 *
 * The BFF types live in the API workspace, not in `@forgelite/shared`, so the
 * transport shape is mirrored here (as instructed) instead of importing
 * server-internal modules into the browser bundle.
 */

export interface NotificationItem {
  id: string;
  unread: boolean;
  pinned: boolean;
  subjectType: string;
  title: string;
  repoFullName: string | null;
  repoOwner: string | null;
  repoName: string | null;
  /** App-relative deep link. */
  href: string;
  updatedAt: string;
}

export interface NotificationsResponse {
  items: NotificationItem[];
  unreadCount: number;
  generatedAt: string;
}

export const NOTIFICATIONS_PATH = '/api/notifications';
export const NOTIFICATIONS_READ_ALL_PATH = '/api/notifications/read-all';
const NOTIFICATION_THREADS_PATH = '/api/notifications/threads';

/**
 * Fired on `window` after a notification mutation so the header bell can
 * update without polling. The inbox optimistically computes the new unread
 * count and includes it when it is known.
 */
export const NOTIFICATIONS_CHANGED_EVENT = 'forgelite:live-notifications-changed';

export interface NotificationsChangedDetail {
  unreadCount?: number;
}

export interface FetchNotificationsOptions {
  signal?: AbortSignal;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function normalizeItem(raw: unknown): NotificationItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const rawId = record.id;
  const id =
    typeof rawId === 'string'
      ? rawId.trim()
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : '';
  if (!id) return null;

  const title = asTrimmedString(record.title) ?? 'Notification';
  const repoOwner = asNullableString(record.repoOwner);
  const repoName = asNullableString(record.repoName);
  const repoFullName =
    asTrimmedString(record.repoFullName) ??
    (repoOwner && repoName ? `${repoOwner}/${repoName}` : null);
  const updatedAt = asTrimmedString(record.updatedAt) ?? new Date().toISOString();

  return {
    id,
    unread: record.unread !== false,
    pinned: record.pinned === true,
    subjectType: asTrimmedString(record.subjectType) ?? 'unknown',
    title,
    repoFullName,
    repoOwner,
    repoName,
    href: appRelativeHref(record.href) ?? '/',
    updatedAt,
  };
}

/**
 * Normalises any payload into the inbox contract. Malformed rows are dropped
 * rather than rendered half-built; the unread total is never allowed to be
 * smaller than the unread rows we actually show (the BFF counter can lag a
 * page of threads behind).
 */
export function normalizeNotifications(payload: unknown): NotificationsResponse {
  const record =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const items: NotificationItem[] = [];
  for (const raw of rawItems) {
    const item = normalizeItem(raw);
    if (item) items.push(item);
  }

  const rawCount = record.unreadCount;
  const serverCount =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
      ? Math.trunc(rawCount)
      : 0;
  const visibleUnread = items.reduce((count, item) => count + (item.unread ? 1 : 0), 0);

  return {
    items,
    unreadCount: Math.max(serverCount, visibleUnread),
    generatedAt: asTrimmedString(record.generatedAt) ?? new Date().toISOString(),
  };
}

export async function fetchNotifications(
  options: FetchNotificationsOptions = {},
): Promise<NotificationsResponse> {
  const payload = await apiRequest<unknown>(NOTIFICATIONS_PATH, { signal: options.signal });
  return normalizeNotifications(payload);
}

/** Path for marking a single notification thread read/unread. */
export function notificationThreadPath(id: string): string {
  return `${NOTIFICATION_THREADS_PATH}/${encodeURIComponent(id)}`;
}

export async function setNotificationRead(id: string, unread: boolean): Promise<void> {
  await apiRequest<unknown>(notificationThreadPath(id), {
    method: 'PATCH',
    body: { unread },
  });
}

export async function markAllNotificationsRead(): Promise<void> {
  await apiRequest<unknown>(NOTIFICATIONS_READ_ALL_PATH, { method: 'POST' });
}

/** Lets the header bell react to an inbox mutation without polling. */
export function notifyNotificationsChanged(detail: NotificationsChangedDetail = {}): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<NotificationsChangedDetail>(NOTIFICATIONS_CHANGED_EVENT, { detail }),
    );
  } catch {
    /* Notification state is advisory; never break a mutation over an event. */
  }
}
