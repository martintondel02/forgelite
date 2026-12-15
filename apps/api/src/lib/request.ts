import type { FastifyRequest } from 'fastify'
import type { z } from 'zod'
import { ApiError } from '../errors.js'
import { readParam } from './validation.js'

/**
 * Shared request helpers for the settings/webhooks/admin slices.
 *
 * Body validation always exits through the shared `ApiError` contract: a
 * failed parse is a 400 `validation_failed` with field-level messages, never a
 * Fastify default or an upstream passthrough.
 */
export function parseJsonBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const result = schema.safeParse(request.body)
  if (result.success) return result.data

  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body'
    if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message
  }
  throw new ApiError(
    400,
    'validation_failed',
    'The request body is not valid.',
    fieldErrors,
  )
}

/**
 * Read a strictly positive integer route parameter (ids only: plain decimal
 * digits, no signs, exponents or leading whitespace).
 */
export function readPositiveIdParam(
  params: unknown,
  key: string,
  code: string,
  message: string,
): number {
  const raw = readParam(params, key)
  if (raw === undefined || !/^\d{1,15}$/.test(raw)) {
    throw new ApiError(400, code, message)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ApiError(400, code, message)
  }
  return value
}

/** Read an optional trimmed string query parameter, bounded to `maxLength`. */
export function readBoundedQueryString(
  query: unknown,
  key: string,
  maxLength: number,
): string | undefined {
  if (typeof query !== 'object' || query === null) return undefined
  const value = (query as Record<string, unknown>)[key]
  const raw = typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : undefined
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length > maxLength) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "${key}" query parameter must be at most ${maxLength} characters.`,
    )
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiError(400, 'invalid_query', `The "${key}" query parameter is not valid.`)
  }
  return trimmed.length > 0 ? trimmed : undefined
}
