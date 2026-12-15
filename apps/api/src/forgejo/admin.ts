/**
 * Forgejo admin DTOs/mappers for the read-only admin slice.
 *
 * Emails are deliberately not mapped: `AdminUserSummary` keeps the field for
 * contract compatibility but the BFF returns an empty string. Admin APIs expose
 * contact data upstream, but the ForgeLite admin UI does not need it and it
 * should not become a bulk PII export surface.
 */

import type { AdminRunnerSummary, AdminUserSummary } from '@forgelite/shared'
import { nonEmptyString } from './mappers.js'

/** Raw `ActionRunner` from `GET /admin/actions/runners`. */
export interface ForgejoAdminRunnerDto {
  id?: number
  name?: string
  status?: string
  labels?: string[]
  version?: string
  // Not exposed by Forgejo 17; accepted defensively for future versions.
  last_online_at?: string
}

/** Map one admin user row. Returns null when the row has no usable id/login. */
export function toAdminUserSummary(raw: unknown): AdminUserSummary | null {
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  const login = nonEmptyString(raw.login)
  if (id === null || login === null) return null

  return {
    id,
    login,
    fullName: nonEmptyString(raw.full_name) ?? login,
    isAdmin: raw.is_admin === true,
    active: raw.active === true,
    createdAt: nonEmptyString(raw.created) ?? '',
  }
}

/**
 * Map one admin runner row. Forgejo runner status is one of
 * `offline|idle|active`; the contract collapses `idle`/`active` into `online`.
 */
export function toAdminRunnerSummary(raw: unknown): AdminRunnerSummary | null {
  if (!isRecord(raw)) return null
  const id = toPositiveInteger(raw.id)
  if (id === null) return null

  const statusValue = nonEmptyString(raw.status)?.toLowerCase() ?? ''
  const status: AdminRunnerSummary['status'] =
    statusValue === 'active' || statusValue === 'idle'
      ? 'online'
      : statusValue === 'offline'
        ? 'offline'
        : 'unknown'

  return {
    id,
    name: nonEmptyString(raw.name) ?? `Runner ${id}`,
    status,
    labels: toStringArray(raw.labels),
    // Forgejo's runner DTO has no last-online timestamp.
    lastOnlineAt: nonEmptyString(raw.last_online_at) ?? null,
    version: nonEmptyString(raw.version) ?? null,
  }
}

/** True when an upstream runner status means the runner is online. */
export function isOnlineRunnerStatus(value: unknown): boolean {
  const status = typeof value === 'string' ? value.toLowerCase() : ''
  return status === 'active' || status === 'idle'
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const strings: string[] = []
  for (const entry of value) {
    const text = nonEmptyString(entry)
    if (text !== null) strings.push(text)
  }
  return strings
}

function toPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
