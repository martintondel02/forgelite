import type { FastifyInstance } from 'fastify'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import type {
  ForgejoNewNotificationCount,
  ForgejoNotificationThread,
} from '../forgejo/types.js'
import { toNotificationItem } from '../forgejo/mappers.js'
import type { NotificationItem, NotificationsResponse } from '../types.js'

/**
 * Notification inbox. The thread list is a hard dependency (an unavailable
 * inbox should surface the upstream banner, not a fake empty list); the unread
 * counter is best-effort because the list still renders without it.
 */
export function registerNotificationRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/notifications', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })

    const [threadsRaw, newCount] = await Promise.all([
      client.get<ForgejoNotificationThread[]>('/notifications', {
        all: true,
        limit: 50,
        page: 1,
      }),
      client
        .get<ForgejoNewNotificationCount>('/notifications/new')
        .catch(() => null as ForgejoNewNotificationCount | null),
    ])

    const items: NotificationItem[] = []
    for (const thread of Array.isArray(threadsRaw) ? threadsRaw : []) {
      const item = toNotificationItem(thread)
      if (item) items.push(item)
    }
    items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))

    const unreadCount =
      typeof newCount?.new === 'number' && newCount.new >= 0
        ? newCount.new
        : items.filter((item) => item.unread).length

    const body: NotificationsResponse = {
      items,
      unreadCount,
      generatedAt: new Date().toISOString(),
    }
    return body
  })
}
