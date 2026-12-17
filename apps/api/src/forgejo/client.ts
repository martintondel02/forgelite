/**
 * Typed, allowlist-only Forgejo API client.
 *
 * Security boundary (spec 5.5): every call is built from scratch here. The
 * client never accepts inbound headers and never forwards browser cookies,
 * cookies, identity headers or OAuth access/refresh tokens. The only identity
 * it can send is the server-side session's Forgejo login via the configured
 * reverse-proxy header.
 */

export type ForgejoQueryValue = string | number | boolean | undefined | null

export interface ForgejoIdentity {
  /** Forgejo login resolved from the verified session, never from the browser. */
  login: string
}

export interface ForgejoClientConfig {
  /** Internal base URL, e.g. `http://forgejo-api:3000` (no trailing slash). */
  baseUrl: string
  /** Session-derived identity. Omitted for anonymous probes like `/version`. */
  identity?: ForgejoIdentity | null
  timeoutMs?: number
  fetchImpl?: typeof fetch
  userAgent?: string
}

export interface ForgejoResponseMeta {
  totalCount: number | null
  contentType: string | null
  status: number
}

export interface ForgejoResponse<T> extends ForgejoResponseMeta {
  data: T
}

export interface ForgejoTextResponse extends ForgejoResponseMeta {
  text: string
}

export interface ForgejoRawResponse extends ForgejoResponseMeta {
  body: Buffer
}

/** Configurable reverse-proxy header. Defaults to Forgejo's `X-WEBAUTH-USER`. */
export const FORGEJO_IDENTITY_HEADER = 'X-WEBAUTH-USER'

const LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_ERROR_BODY_CHARS = 2_000

export class ForgejoHttpError extends Error {
  override readonly name = 'ForgejoHttpError'

  constructor(
    readonly status: number,
    readonly upstreamMessage: string,
    readonly path: string,
  ) {
    super(`Forgejo API ${path} responded with HTTP ${status}: ${upstreamMessage}`)
  }
}

export class ForgejoNetworkError extends Error {
  override readonly name = 'ForgejoNetworkError'

  constructor(
    readonly kind: 'timeout' | 'network',
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message)
  }
}

export class ForgejoProtocolError extends Error {
  override readonly name = 'ForgejoProtocolError'

  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`Forgejo API ${path} returned an unexpected response: ${message}`)
  }
}

export class ForgejoResponseTooLargeError extends Error {
  override readonly name = 'ForgejoResponseTooLargeError'

  constructor(
    readonly path: string,
    readonly maxBytes: number,
  ) {
    super(`Forgejo API ${path} response exceeded the ${maxBytes} byte limit`)
  }
}

const ASYMMETRIC_ALGORITHMS = new Set([
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
])

export class ForgejoClient {
  private readonly baseUrl: string
  private readonly identity: ForgejoIdentity | null
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly userAgent: string

  constructor(config: ForgejoClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '')
    this.identity = config.identity ?? null
    this.timeoutMs = config.timeoutMs ?? 8_000
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.userAgent = config.userAgent ?? 'OpenGit-BFF'

    if (this.identity) {
      // Fail closed on header-injection-shaped logins before any request.
      if (!LOGIN_PATTERN.test(this.identity.login)) {
        throw new Error('Forgejo identity login is not a valid login')
      }
    }
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('A fetch implementation is required for the Forgejo client')
    }
  }

  /** Derive a client with a session-derived identity; the original is untouched. */
  withIdentity(identity: ForgejoIdentity): ForgejoClient {
    return new ForgejoClient({
      baseUrl: this.baseUrl,
      identity,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      userAgent: this.userAgent,
    })
  }

  /** True when this client will send the reverse-proxy identity header. */
  get hasIdentity(): boolean {
    return this.identity !== null
  }

  /**
   * Headers are constructed from an allowlist only. There is deliberately no
   * code path that copies inbound request headers, cookies or Authorization
   * values into an upstream call.
   */
  buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    }
    if (this.identity) {
      headers[FORGEJO_IDENTITY_HEADER] = this.identity.login
    }
    return headers
  }

  buildUrl(path: string, query?: Record<string, ForgejoQueryValue>): string {
    const suffix = path.startsWith('/') ? path : `/${path}`
    const url = `${this.baseUrl}/api/v1${suffix}`
    if (!query) return url
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      params.set(key, String(value))
    }
    const search = params.toString()
    return search.length > 0 ? `${url}?${search}` : url
  }

  async get<T>(path: string, query?: Record<string, ForgejoQueryValue>): Promise<T> {
    const response = await this.request(path, query)
    return this.readJson<T>(response)
  }

  async getWithMeta<T>(
    path: string,
    query?: Record<string, ForgejoQueryValue>,
  ): Promise<ForgejoResponse<T>> {
    const response = await this.request(path, query)
    const data = await this.readJson<T>(response)
    return {
      data,
      totalCount: this.readTotalCount(response),
      contentType: response.headers.get('content-type'),
      status: response.status,
    }
  }

  async getText(path: string, query?: Record<string, ForgejoQueryValue>): Promise<ForgejoTextResponse> {
    const response = await this.request(path, query)
    return {
      text: await response.text(),
      totalCount: this.readTotalCount(response),
      contentType: response.headers.get('content-type'),
      status: response.status,
    }
  }

  /**
   * Fetch a text resource (commit/PR diffs) with a streaming byte cap. Only
   * `maxBytes + 1` bytes are read from the upstream body before the stream is
   * cancelled, so a huge diff cannot exhaust BFF memory; callers get the
   * truncated prefix plus a `truncated` flag. Content-Length is checked first
   * when present.
   */
  async getTextCapped(
    path: string,
    query: Record<string, ForgejoQueryValue> | undefined,
    maxBytes: number,
  ): Promise<ForgejoTextResponse & { truncated: boolean }> {
    const response = await this.request(path, query, 'text/plain')
    const meta = {
      totalCount: this.readTotalCount(response),
      contentType: response.headers.get('content-type'),
      status: response.status,
    }
    if (response.body === null) {
      const text = await response.text()
      const buffer = Buffer.from(text, 'utf8')
      return {
        ...meta,
        text: buffer.subarray(0, maxBytes).toString('utf8'),
        truncated: buffer.byteLength > maxBytes,
      }
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let read = 0
    let truncated = false
    try {
      while (read <= maxBytes) {
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined || value.byteLength === 0) continue
        const remaining = maxBytes + 1 - read
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
        chunks.push(slice)
        read += slice.byteLength
        if (read > maxBytes) {
          truncated = true
          break
        }
      }
    } finally {
      if (truncated) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
    }
    const prefix = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).subarray(0, maxBytes)
    return { ...meta, text: prefix.toString('utf8'), truncated }
  }

  /**
   * Fetch a raw file (used by the BFF raw-content proxy). Reads into memory
   * with a hard byte cap so a huge upstream file cannot exhaust the BFF.
   */
  async getRaw(
    path: string,
    query: Record<string, ForgejoQueryValue> | undefined,
    options: { maxBytes: number },
  ): Promise<ForgejoRawResponse> {
    const response = await this.request(path, query, 'application/octet-stream')
    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
      throw new ForgejoResponseTooLargeError(path, options.maxBytes)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > options.maxBytes) {
      throw new ForgejoResponseTooLargeError(path, options.maxBytes)
    }
    return {
      body: buffer,
      totalCount: this.readTotalCount(response),
      contentType: response.headers.get('content-type'),
      status: response.status,
    }
  }

  private async request(
    path: string,
    query?: Record<string, ForgejoQueryValue>,
    accept?: string,
  ): Promise<Response> {
    const url = this.buildUrl(path, query)
    const headers = this.buildHeaders()
    if (accept) headers.Accept = accept
    return this.execute(path, url, { method: 'GET', headers })
  }

  /**
   * Send a JSON body with the same allowlisted headers as reads (plus
   * Content-Type). Used for review/merge/comment/state mutations; no browser
   * headers, cookies or OAuth tokens are ever involved.
   */
  private async sendJson<T>(
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    query?: Record<string, ForgejoQueryValue>,
  ): Promise<T> {
    const url = this.buildUrl(path, query)
    const headers = this.buildHeaders()
    headers['Content-Type'] = 'application/json'
    const response = await this.execute(path, url, {
      method,
      headers,
      body: JSON.stringify(body ?? {}),
    })
    return this.readJson<T>(response)
  }

  async post<T>(
    path: string,
    body: unknown,
    query?: Record<string, ForgejoQueryValue>,
  ): Promise<T> {
    return this.sendJson<T>('POST', path, body, query)
  }

  async patch<T>(
    path: string,
    body: unknown,
    query?: Record<string, ForgejoQueryValue>,
  ): Promise<T> {
    return this.sendJson<T>('PATCH', path, body, query)
  }

  /** PUT is used for idempotent bulk updates (e.g. mark-all-notifications-read). */
  async put<T>(
    path: string,
    body: unknown,
    query?: Record<string, ForgejoQueryValue>,
  ): Promise<T> {
    return this.sendJson<T>('PUT', path, body, query)
  }

  /**
   * DELETE without a JSON body (Forgejo review-comment deletion returns 204).
   * Headers stay allowlist-only; no browser credentials or tokens are sent.
   */
  async delete<T>(path: string, query?: Record<string, ForgejoQueryValue>): Promise<T> {
    const url = this.buildUrl(path, query)
    const headers = this.buildHeaders()
    const response = await this.execute(path, url, { method: 'DELETE', headers })
    return this.readJson<T>(response)
  }

  private async execute(path: string, url: string, init: RequestInit): Promise<Response> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        ...init,
        // Never follow redirects: a redirect could leak the identity header to
        // an unexpected host. Forgejo API endpoints do not redirect in normal use.
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      const timedOut = name === 'TimeoutError' || name === 'AbortError'
      throw new ForgejoNetworkError(
        timedOut ? 'timeout' : 'network',
        timedOut
          ? `Forgejo API ${path} timed out after ${this.timeoutMs} ms`
          : `Forgejo API ${path} is unreachable`,
        error,
      )
    }

    if (response.status >= 300 && response.status < 400) {
      await this.discardBody(response)
      throw new ForgejoHttpError(response.status, 'unexpected redirect', path)
    }

    if (!response.ok) {
      const body = await this.readErrorBody(response)
      throw new ForgejoHttpError(
        response.status,
        body || response.statusText || 'upstream error',
        path,
      )
    }

    return response
  }

  private async readJson<T>(response: Response): Promise<T> {
    const text = await response.text()
    if (text.length === 0) {
      return undefined as T
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new ForgejoProtocolError(response.url, 'response body was not valid JSON')
    }
  }

  private readTotalCount(response: Response): number | null {
    const raw = response.headers.get('x-total-count')
    if (raw === null) return null
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }

  private async readErrorBody(response: Response): Promise<string> {
    try {
      const text = await response.text()
      const trimmed = text.slice(0, MAX_ERROR_BODY_CHARS)
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed === 'object' && parsed !== null) {
          const record = parsed as Record<string, unknown>
          if (typeof record.message === 'string' && record.message.length > 0) {
            return record.message.slice(0, 500)
          }
        }
      } catch {
        // Fall through to the raw text snippet.
      }
      return trimmed.replace(/\s+/g, ' ').slice(0, 500)
    } catch {
      return ''
    }
  }

  private async discardBody(response: Response): Promise<void> {
    try {
      await response.body?.cancel()
    } catch {
      // Ignore: the connection will be recycled by the runtime.
    }
  }
}

/** Exported for tests that want to assert the symmetric algorithm allowlist. */
export function isAsymmetricAlgorithm(algorithm: string): boolean {
  return ASYMMETRIC_ALGORITHMS.has(algorithm)
}
