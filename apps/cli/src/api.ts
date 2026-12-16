/**
 * Minimal OpenGit API client. Uses global fetch and AbortSignal.timeout; no
 * runtime dependencies. The token is sent only in the Authorization header and
 * is never placed in a URL, error message or log.
 */

import { ApiError } from './errors.ts'
import type {
  AgentTask,
  AgentTaskListResponse,
  AgentWhoAmIResponse,
  CreateAgentTaskRequest,
  CreateCliCommandRequest,
  UpdateAgentTaskRequest,
} from './types.ts'

export interface ApiClientOptions {
  baseUrl: string
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function networkReason(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error && cause.message.length > 0) return cause.message
    if (error.message.length > 0) return error.message
  }
  return 'network error'
}

export class ApiClient {
  readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch | undefined
  private readonly timeoutMs: number

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl
    this.token = options.token
    this.fetchImpl = options.fetchImpl
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { timeoutMs?: number; emptyResponse?: boolean } = {},
  ): Promise<T> {
    const fetchFn = this.fetchImpl ?? globalThis.fetch
    if (typeof fetchFn !== 'function') {
      throw new ApiError('No fetch implementation is available in this Node runtime.', {
        code: 'network_error',
      })
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
    }
    const init: RequestInit = {
      method,
      headers,
      // Never follow redirects: a PAT must not be replayed to another origin
      // or an unexpected URL. The BFF never redirects API requests.
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(body)
    }

    let response: Response
    try {
      response = await fetchFn(`${this.baseUrl}${path}`, init)
    } catch (error) {
      throw new ApiError(
        `Could not reach OpenGit at ${this.baseUrl}: ${networkReason(error)}`,
        { code: 'network_error' },
      )
    }

    let text = ''
    try {
      text = await response.text()
    } catch {
      throw new ApiError('Could not read the response from OpenGit.', {
        status: response.status,
        code: 'network_error',
      })
    }

    let parsed: unknown
    let parseFailed = false
    if (text.trim() !== '') {
      try {
        parsed = JSON.parse(text) as unknown
      } catch {
        parseFailed = true
      }
    }

    if (!response.ok) {
      const envelope =
        isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
      const message =
        envelope !== undefined && typeof envelope.message === 'string' && envelope.message.length > 0
          ? envelope.message
          : `OpenGit request failed with HTTP ${response.status}.`
      const code =
        envelope !== undefined && typeof envelope.code === 'string' && envelope.code.length > 0
          ? envelope.code
          : undefined
      throw new ApiError(message, {
        status: response.status,
        code,
        fieldErrors: envelope?.fieldErrors,
      })
    }

    if (options.emptyResponse === true || response.status === 204) return undefined as T
    if (parseFailed) {
      throw new ApiError('OpenGit returned a response that was not valid JSON.', {
        status: response.status,
        code: 'invalid_response',
      })
    }
    if (parsed === undefined) return undefined as T
    return parsed as T
  }

  async whoami(): Promise<AgentWhoAmIResponse> {
    const data = await this.request<unknown>('GET', '/api/agent/whoami')
    if (!isRecord(data) || typeof data.login !== 'string' || data.login.length === 0) {
      throw new ApiError('OpenGit returned an unexpected whoami response.', {
        code: 'invalid_response',
      })
    }
    return { login: data.login }
  }

  async listTasks(limit: number): Promise<AgentTaskListResponse> {
    const data = await this.request<unknown>(
      'GET',
      `/api/agent/tasks?limit=${encodeURIComponent(String(limit))}`,
    )
    if (!isRecord(data) || !Array.isArray(data.items)) {
      throw new ApiError('OpenGit returned an unexpected task list response.', {
        code: 'invalid_response',
      })
    }
    return data as unknown as AgentTaskListResponse
  }

  private static validateTask(data: unknown): AgentTask {
    if (!isRecord(data) || typeof data.id !== 'string' || data.id.length === 0) {
      throw new ApiError('OpenGit returned an unexpected task response.', {
        code: 'invalid_response',
      })
    }
    return data as unknown as AgentTask
  }

  async getTask(id: string): Promise<AgentTask> {
    const data = await this.request<unknown>('GET', `/api/agent/tasks/${encodeURIComponent(id)}`)
    return ApiClient.validateTask(data)
  }

  async createTask(body: CreateAgentTaskRequest): Promise<AgentTask> {
    const data = await this.request<unknown>('POST', '/api/agent/tasks', body)
    return ApiClient.validateTask(data)
  }

  async updateTask(id: string, body: UpdateAgentTaskRequest): Promise<AgentTask> {
    const data = await this.request<unknown>(
      'PATCH',
      `/api/agent/tasks/${encodeURIComponent(id)}`,
      body,
    )
    return ApiClient.validateTask(data)
  }

  /**
   * Best-effort usage reporting with a short timeout. Callers still catch
   * errors: reporting must never change the command's outcome.
   */
  async reportCommand(
    body: CreateCliCommandRequest,
    options: { timeoutMs?: number } = {},
  ): Promise<void> {
    await this.request<unknown>('POST', '/api/agent/commands', body, {
      timeoutMs: options.timeoutMs ?? 1500,
      emptyResponse: true,
    })
  }
}
