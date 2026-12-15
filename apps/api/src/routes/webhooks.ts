import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { RepositoryWebhook } from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { asArray } from '../forgejo/mappers.js'
import {
  WEBHOOK_EVENTS,
  isKnownWebhookEvent,
  toEventNames,
  toRepositoryWebhook,
  toWebhookUpdateBase,
} from '../forgejo/webhooks.js'
import { parseJsonBody, readPositiveIdParam } from '../lib/request.js'
import { assertSafeWebhookTarget } from '../lib/webhook-url.js'
import { readRepoParams, repoApiPath } from '../lib/validation.js'

/**
 * Repository webhook management (BFF name: webhooks; upstream: hooks).
 *
 * Security model:
 *  - Every response is rebuilt from an allow-list (`id`, `url`, `contentType`,
 *    `events`, `active`, `secretSet`, timestamps). The secret value, `config`,
 *    `metadata` and `authorization_header` are dropped even if upstream exposes
 *    them; the secret is never logged.
 *  - URLs are validated by the BFF before they reach Forgejo
 *    (`lib/webhook-url.ts`: http(s) only, no userinfo/fragment/control chars,
 *    default-deny loopback/private/link-local/metadata hosts and container
 *    names). Forgejo performs the actual delivery, so its egress policy and
 *    network isolation are the final SSRF control — the BFF check is defence in
 *    depth, not the only layer.
 *  - Forgejo requires repository **admin** permission for hook writes; the BFF
 *    does not pre-check permissions and surfaces upstream 403s through the
 *    shared error contract.
 *
 * Not exposed: delivery history and test-delivery. Forgejo 17's public API has
 * no reliable delivery-list endpoint and no test-delivery endpoint outside the
 * web UI; the ForgeLite UI copy must not imply they exist.
 */

const MAX_HOOKS = 50
const MAX_URL_LENGTH = 2048
const MAX_SECRET_LENGTH = 250

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

const eventListSchema = z
  .array(z.string().trim().min(1).max(60))
  .min(1, 'At least one event is required.')
  .max(WEBHOOK_EVENTS.length)

const urlSchema = z
  .string()
  .trim()
  .min(1, 'A webhook URL is required.')
  .max(MAX_URL_LENGTH, `The webhook URL must be at most ${MAX_URL_LENGTH} characters.`)

const secretSchema = z
  .string()
  .max(MAX_SECRET_LENGTH, `The secret must be at most ${MAX_SECRET_LENGTH} characters.`)
  .refine((value) => !CONTROL_CHARS.test(value), 'The secret contains invalid characters.')

const createWebhookSchema = z
  .object({
    url: urlSchema,
    contentType: z.enum(['json', 'form']),
    events: eventListSchema,
    active: z.boolean(),
    secret: secretSchema.optional(),
  })
  .strict()

const updateWebhookSchema = z
  .object({
    url: urlSchema.optional(),
    contentType: z.enum(['json', 'form']).optional(),
    events: eventListSchema.optional(),
    active: z.boolean().optional(),
    secret: secretSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  })

type CreateWebhookBody = z.infer<typeof createWebhookSchema>
type UpdateWebhookBody = z.infer<typeof updateWebhookSchema>

export function registerWebhookRoutes(app: FastifyInstance, services: Services): void {
  // ── GET /api/repos/:owner/:repo/webhooks ─────────────────────────────────
  app.get('/api/repos/:owner/:repo/webhooks', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })

    const raw = await client.get<unknown>(`${repoApiPath(owner, repo)}/hooks`, {
      limit: MAX_HOOKS,
      page: 1,
    })
    const items: RepositoryWebhook[] = []
    for (const entry of asArray<unknown>(raw)) {
      const hook = toRepositoryWebhook(entry)
      if (hook !== null) items.push(hook)
    }
    return items
  })

  // ── POST /api/repos/:owner/:repo/webhooks ────────────────────────────────
  app.post('/api/repos/:owner/:repo/webhooks', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const body = parseJsonBody<CreateWebhookBody>(request, createWebhookSchema)

    const url = await assertSafeWebhookTarget(body.url, {
      allowPrivateTargets: services.config.webhookAllowPrivateTargets,
      allowInsecureHttp: services.config.webhookAllowInsecureHttp,
      dnsCheck: services.config.webhookDnsCheck,
    })
    const events = resolveEvents(body.events)
    const secret = body.secret !== undefined && body.secret.length > 0 ? body.secret : undefined

    const payload = {
      type: 'forgejo',
      config: {
        url,
        content_type: body.contentType,
        ...(secret === undefined ? {} : { secret }),
      },
      events,
      active: body.active,
    }
    // SECURITY: `secret` is forwarded to Forgejo only; it is not logged and
    // never appears in the mapped response except as `secretSet: true`.
    const raw = await client.post<unknown>(`${repoApiPath(owner, repo)}/hooks`, payload)
    const created = toRepositoryWebhook(raw, { secretConfigured: secret !== undefined })
    if (created === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo returned an unexpected webhook response.',
      )
    }
    reply.code(201)
    return created
  })

  // ── PATCH /api/repos/:owner/:repo/webhooks/:id ───────────────────────────
  app.patch('/api/repos/:owner/:repo/webhooks/:id', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const hookId = readPositiveIdParam(
      request.params,
      'id',
      'invalid_webhook_id',
      'The webhook id must be a positive integer.',
    )
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const body = parseJsonBody<UpdateWebhookBody>(request, updateWebhookSchema)
    const base = repoApiPath(owner, repo)

    if (body.url !== undefined) {
      await assertSafeWebhookTarget(body.url, {
        allowPrivateTargets: services.config.webhookAllowPrivateTargets,
        allowInsecureHttp: services.config.webhookAllowInsecureHttp,
        dnsCheck: services.config.webhookDnsCheck,
      })
    }
    if (body.secret !== undefined && body.secret.length > 0) {
      // Forgejo's EditHookOption has no secret field; the hook edit endpoint
      // silently ignores it. Fail loudly instead of pretending it was changed.
      throw new ApiError(
        422,
        'validation_failed',
        'Forgejo cannot update an existing webhook secret in place. Delete and recreate the webhook to change its secret.',
        { secret: 'Webhook secrets cannot be changed in place; recreate the webhook.' },
      )
    }

    // The Forgejo edit endpoint resets omitted events to ["push"] and clears
    // omitted branch_filter/authorization_header, so read the current hook and
    // echo every field the client did not change.
    const currentRaw = await client.get<unknown>(`${base}/hooks/${hookId}`)
    const current = toWebhookUpdateBase(currentRaw)
    const currentMapped = toRepositoryWebhook(currentRaw)
    if (current === null || currentMapped === null) {
      throw new ApiError(502, 'upstream_invalid_response', 'Forgejo returned an unexpected webhook response.')
    }

    const events = body.events === undefined ? current.events : resolveEvents(body.events)
    const payload = {
      config: {
        url: body.url === undefined ? current.url : body.url,
        content_type: body.contentType === undefined ? current.contentType : body.contentType,
      },
      events,
      branch_filter: current.branchFilter,
      authorization_header: current.authorizationHeader,
      active: body.active === undefined ? current.active : body.active,
    }
    const raw = await client.patch<unknown>(`${base}/hooks/${hookId}`, payload)
    const updated = toRepositoryWebhook(raw, { secretConfigured: currentMapped.secretSet })
    if (updated === null) {
      throw new ApiError(502, 'upstream_invalid_response', 'Forgejo returned an unexpected webhook response.')
    }
    return updated
  })

  // ── DELETE /api/repos/:owner/:repo/webhooks/:id ──────────────────────────
  app.delete('/api/repos/:owner/:repo/webhooks/:id', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const hookId = readPositiveIdParam(
      request.params,
      'id',
      'invalid_webhook_id',
      'The webhook id must be a positive integer.',
    )
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    await client.delete<unknown>(`${repoApiPath(owner, repo)}/hooks/${hookId}`)
    reply.code(204)
    return reply.send()
  })
}

/** Validate + de-duplicate event names against Forgejo's event vocabulary. */
function resolveEvents(requested: string[]): string[] {
  const normalized = toEventNames(requested)
  const unknown = requested.filter((event) => !isKnownWebhookEvent(event))
  if (unknown.length > 0 || normalized.length === 0) {
    throw new ApiError(400, 'validation_failed', 'The request body is not valid.', {
      events:
        unknown.length > 0
          ? `Unknown webhook event(s): ${unknown.join(', ')}. Allowed events: ${WEBHOOK_EVENTS.join(', ')}.`
          : 'At least one known webhook event is required.',
    })
  }
  return normalized
}
