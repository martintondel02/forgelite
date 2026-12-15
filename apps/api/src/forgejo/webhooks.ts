/**
 * Forgejo repository-webhook DTOs/mappers.
 *
 * The upstream `Hook` DTO's `config` map can carry the signing secret on some
 * versions; the BFF therefore never forwards `config`, `metadata` or
 * `authorization_header` and only derives a boolean `secretSet`. The secret
 * value never enters a response and is never logged.
 */

import type { RepositoryWebhook } from '@forgelite/shared'
import { nonEmptyString } from './mappers.js'

/** Raw `Hook` from `GET/POST/PATCH /repos/{owner}/{repo}/hooks`. */
export interface ForgejoHookDto {
  id?: number
  type?: string
  branch_filter?: string
  url?: string
  /** Deprecated upstream field; may include `url`, `content_type`, `secret`. */
  config?: Record<string, unknown> | null
  events?: string[]
  authorization_header?: string
  content_type?: string
  metadata?: unknown
  active?: boolean
  created_at?: string
  updated_at?: string
  // Not exposed by Forgejo 17; accepted defensively for future versions.
  last_status?: number | null
  last_delivery_at?: string | null
}

/**
 * Forgejo webhook event names (modules/webhook/type.go, Forgejo 17.0.x). The
 * BFF allow-lists these at the API boundary; upstream would reject unknown
 * names or silently ignore them.
 */
export const WEBHOOK_EVENTS = [
  'create',
  'delete',
  'fork',
  'push',
  'issues',
  'issue_assign',
  'issue_label',
  'issue_milestone',
  'issue_comment',
  'pull_request',
  'pull_request_assign',
  'pull_request_label',
  'pull_request_milestone',
  'pull_request_comment',
  'pull_request_review_approved',
  'pull_request_review_rejected',
  'pull_request_review_comment',
  'pull_request_sync',
  'pull_request_review_request',
  'wiki',
  'repository',
  'release',
  'package',
  'schedule',
  'workflow_dispatch',
  'action_run_failure',
  'action_run_success',
  'workflow_run_blocked',
  'workflow_run_cancelled',
  'workflow_run_failure',
  'workflow_run_running',
  'workflow_run_skipped',
  'workflow_run_success',
  'workflow_run_waiting',
  'workflow_job_blocked',
  'workflow_job_cancelled',
  'workflow_job_failure',
  'workflow_job_running',
  'workflow_job_skipped',
  'workflow_job_success',
  'workflow_job_waiting',
] as const

const WEBHOOK_EVENT_SET: ReadonlySet<string> = new Set(WEBHOOK_EVENTS)

export function isKnownWebhookEvent(value: string): boolean {
  return WEBHOOK_EVENT_SET.has(value)
}

export interface WebhookMappingOptions {
  /**
   * Caller-known secret state. Forgejo deliberately hides both the secret and
   * any "is configured" flag, so the create response is the only place the BFF
   * can truthfully report `secretSet: true`.
   */
  secretConfigured?: boolean
}

/**
 * Map a Forgejo hook to the transport contract. Only allow-listed fields are
 * copied: `config`, `metadata` and `authorization_header` are dropped so a
 * secret can never leak, even if an upstream version includes one.
 */
export function toRepositoryWebhook(
  raw: unknown,
  options: WebhookMappingOptions = {},
): RepositoryWebhook | null {
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  if (id === null) return null

  const config = isRecord(raw.config) ? raw.config : {}
  const url = nonEmptyString(raw.url) ?? nonEmptyString(config.url) ?? ''
  const contentType = normalizeContentType(
    nonEmptyString(raw.content_type) ?? nonEmptyString(config.content_type),
  )
  const secretInConfig = nonEmptyString(config.secret) !== null
  const secretConfigured = options.secretConfigured === true || secretInConfig

  return {
    id,
    url,
    contentType,
    events: toEventNames(raw.events),
    active: raw.active === true,
    secretSet: secretConfigured,
    // Forgejo 17 does not expose delivery status/history through the API.
    lastStatus: typeof raw.last_status === 'number' && Number.isFinite(raw.last_status) ? raw.last_status : null,
    lastDeliveryAt: nonEmptyString(raw.last_delivery_at),
    createdAt: nonEmptyString(raw.created_at) ?? '',
    updatedAt: nonEmptyString(raw.updated_at) ?? '',
  }
}

/** Current hook values the BFF must preserve on a partial PATCH. */
export interface WebhookUpdateBase {
  url: string
  contentType: 'json' | 'form'
  events: string[]
  active: boolean
  branchFilter: string
  authorizationHeader: string
}

/**
 * Extract the values needed to build a non-destructive `EditHookOption`. The
 * Forgejo edit endpoint resets events to `["push"]` when `events` is omitted,
 * clears `branch_filter`/`authorization_header` when they are omitted, so the
 * BFF must echo the current values for anything the client did not change.
 */
export function toWebhookUpdateBase(raw: unknown): WebhookUpdateBase | null {
  if (!isRecord(raw)) return null
  const config = isRecord(raw.config) ? raw.config : {}
  return {
    url: nonEmptyString(raw.url) ?? nonEmptyString(config.url) ?? '',
    contentType: normalizeContentType(
      nonEmptyString(raw.content_type) ?? nonEmptyString(config.content_type),
    ),
    events: toEventNames(raw.events),
    active: raw.active === true,
    branchFilter: nonEmptyString(raw.branch_filter) ?? '',
    authorizationHeader: nonEmptyString(raw.authorization_header) ?? '',
  }
}

/** Keep only known, de-duplicated event names (upstream order preserved). */
export function toEventNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const events: string[] = []
  for (const entry of value) {
    const name = nonEmptyString(entry)
    if (name !== null && WEBHOOK_EVENT_SET.has(name) && !events.includes(name)) events.push(name)
  }
  return events
}

function normalizeContentType(value: string | null): 'json' | 'form' {
  return value === 'form' ? 'form' : 'json'
}

function toPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
