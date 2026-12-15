import type { FastifyInstance } from 'fastify'
import type { ApiErrorBody } from '@forgelite/shared'
import {
  ForgejoHttpError,
  ForgejoNetworkError,
  ForgejoProtocolError,
  ForgejoResponseTooLargeError,
} from './forgejo/client.js'

/** Error carrying the HTTP status and ForgeLite error code for one failure. */
export class ApiError extends Error {
  override readonly name = 'ApiError'

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly fieldErrors?: Record<string, string>,
    readonly upstreamStatus?: number,
  ) {
    super(message)
  }
}

export function toErrorBody(error: ApiError): ApiErrorBody {
  const body: ApiErrorBody['error'] = {
    code: error.code,
    message: error.message,
  }
  if (error.fieldErrors) body.fieldErrors = error.fieldErrors
  if (error.upstreamStatus !== undefined) body.upstreamStatus = error.upstreamStatus
  return { error: body }
}

/**
 * Normalize any thrown value into the ForgeLite error contract (spec 5.8/7.4).
 * Messages are user-actionable and never include upstream payloads, tokens or
 * stack traces.
 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error

  if (error instanceof ForgejoHttpError) {
    return fromUpstreamStatus(error)
  }

  if (error instanceof ForgejoNetworkError) {
    if (error.kind === 'timeout') {
      return new ApiError(
        504,
        'upstream_timeout',
        'Forgejo took too long to respond. Try again in a moment.',
      )
    }
    return new ApiError(
      502,
      'upstream_unavailable',
      'Forgejo is currently unreachable. Try again in a moment.',
    )
  }

  if (error instanceof ForgejoProtocolError) {
    return new ApiError(
      502,
      'upstream_invalid_response',
      'Forgejo returned a response this app could not understand.',
    )
  }

  if (error instanceof ForgejoResponseTooLargeError) {
    return new ApiError(
      413,
      'payload_too_large',
      'The requested file is too large to load in the browser. Use git or the raw download instead.',
    )
  }

  // Fastify errors (body parse, validation, etc.) expose a 4xx statusCode.
  if (typeof error === 'object' && error !== null) {
    const record = error as { statusCode?: unknown; validation?: unknown }
    const statusCode = typeof record.statusCode === 'number' ? record.statusCode : undefined
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      return new ApiError(
        statusCode,
        statusCode === 413 ? 'payload_too_large' : 'bad_request',
        statusCode === 413
          ? 'The request body is too large.'
          : 'The request could not be processed.',
      )
    }
  }

  return new ApiError(500, 'internal_error', 'An unexpected error occurred.')
}

function fromUpstreamStatus(error: ForgejoHttpError): ApiError {  const status = error.status
  const withStatus = (statusCode: number, code: string, message: string): ApiError =>
    new ApiError(statusCode, code, message, undefined, status)

  if (status === 401) {
    return withStatus(
      401,
      'upstream_unauthorized',
      'Forgejo could not verify this session. Sign out and sign in again.',
    )
  }
  if (status === 403) {
    return withStatus(
      403,
      'forbidden',
      'You do not have access to this resource. Request access from the repository owner.',
    )
  }
  if (status === 404) {
    // Never reveal whether a private repository exists.
    return withStatus(404, 'not_found', 'The requested resource was not found.')
  }
  if (status === 409) {
    return withStatus(
      409,
      'conflict',
      'Forgejo rejected the request because of a conflicting change. Reload and try again.',
    )
  }
  if (status === 422) {
    return withStatus(422, 'validation_failed', 'Forgejo rejected the request as invalid.')
  }
  if (status === 429) {
    return withStatus(429, 'rate_limited', 'Forgejo is rate limiting requests. Retry shortly.')
  }
  if (status === 408 || status === 504) {
    return withStatus(504, 'upstream_timeout', 'Forgejo took too long to respond. Try again.')
  }
  return withStatus(
    502,
    'upstream_unavailable',
    'Forgejo returned an error. Try again in a moment.',
  )
}

/**
 * Fastify error handler: every failure leaves the process as the shared
 * `{ error: { code, message, fieldErrors?, upstreamStatus? } }` contract.
 * Internal (5xx) details are logged server-side but never returned.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const apiError = toApiError(error)
    if (apiError.statusCode >= 500) {
      request.log.error({ err: error }, 'request failed')
    } else if (apiError.statusCode !== 401 && apiError.statusCode !== 403) {
      request.log.debug({ code: apiError.code, status: apiError.statusCode }, 'request rejected')
    }
    reply
      .code(apiError.statusCode)
      .type('application/json; charset=utf-8')
      .send(toErrorBody(apiError))
  })
}
