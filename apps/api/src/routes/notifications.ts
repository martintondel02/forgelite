import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { readParam } from '../lib/validation.js'
import type {
  ForgejoNewNotificationCount,
  ForgejoNotificationThread,
} from '../forgejo/types.js'
import { toNotificationItem } from '../forgejo/mappers.js'
import type { NotificationItem, NotificationsResponse } from '../types.js'

/**
 * Notification inbox and read-state mutations.
 *
 * The thread list is a hard dependency (an unavailable inbox should surface the
 * upstream banner, not a fake empty list); the unread counter is best-effort
 * because the list still renders without it.
 *
 * Mutations are thin translations of Forgejo's own read-state endpoints:
 *   - `PATCH /api/notifications/threads/:id` -> Forgejo `PATCH
 *     /notifications/threads/{id}?to-status=read|unread`
 *   - `POST /api/notifications/read-all` -> Forgejo `PUT
 *     /notifications?all=true&to-status=read`
 * Both require a session and the global CSRF hook; Forgejo's 403/404 flow
 * through the shared error contract (the BFF never guesses permissions).
 */

/** Forgejo thread ids are positive integers; reject anything else before URL building. */
const MAX_THREAD_ID = Number.MAX_SAFE_INTEGER

const threadStateSchema = z.object({
  unread: z.boolean(),
})

type ThreadStateBody = z.infer<typeof threadStateSchema>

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

  // ── PATCH /api/notifications/threads/:id ───────────────────────────────────
  app.patch('/api/notifications/threads/:id', async (request, reply) => {
    const session = requireSession(request)
    const threadId = readThreadId(request.params)
    const body = parseJsonBody<ThreadStateBody>(request, threadStateSchema)
    const client = services.forgejo({ login: session.record.login })

    await client.patch<unknown>(
      `/notifications/threads/${threadId}`,
      {},
      { 'to-status': body.unread ? 'unread' : 'read' },
    )
    return reply.code(204).send()
  })

  // ── POST /api/notifications/read-all ───────────────────────────────────────
  app.post('/api/notifications/read-all', async (request, reply) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })

    await client.put<unknown>('/notifications', {}, { all: true, 'to-status': 'read' })
    return reply.code(204).send()
  })
}

function readThreadId(params: unknown): number {
  const raw = readParam(params, 'id')
  if (raw === undefined || !/^\d{1,16}$/.test(raw)) {
    throw new ApiError(
      400,
      'invalid_thread_id',
      'The notification thread id is not valid.',
    )
  }
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_THREAD_ID) {
    throw new ApiError(
      400,
      'invalid_thread_id',
      'The notification thread id is not valid.',
    )
  }
  return id
}

function parseJsonBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const result = schema.safeParse(request.body)
  if (result.success) return result.data

  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body'
    if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message
  }
  throw new ApiError(400, 'validation_failed', 'The request body is not valid.', fieldErrors)
}
