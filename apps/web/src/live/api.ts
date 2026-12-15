import type {
  ApiErrorBody,
  DashboardResponse,
  SessionResponse,
} from '@forgelite/shared';

/**
 * Typed, same-origin client for the ForgeLite BFF.
 *
 * Security rules this file is responsible for:
 * - `credentials: 'include'` is the only browser credential: the HttpOnly
 *   session cookie. No token is ever written to localStorage/sessionStorage.
 * - The CSRF token lives in this module's memory only. It arrives with
 *   `GET /api/session` and is attached as `X-CSRF-Token` to mutations.
 * - Every failure is normalised to `ApiError` so views never have to reason
 *   about fetch/DOM exceptions or raw upstream payloads.
 */

export const API_ROUTES = {
  session: '/api/session',
  dashboard: '/api/dashboard',
  login: '/auth/login',
  /** Canonical logout route on the BFF. */
  logout: '/auth/logout',
  /** Contract-table spelling kept as a fallback for older BFF builds. */
  logoutFallback: '/api/auth/logout',
} as const;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const REQUEST_TIMEOUT_MS = 20_000;
const CSRF_HEADER = 'X-CSRF-Token';
const MUTATING_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  url: string;
  fieldErrors?: Record<string, string>;
  upstreamStatus?: number;
}

/** A normalised failure from the BFF — network, HTTP or malformed payload. */
export class ApiError extends Error {
  /** HTTP status, or 0 when the request never reached the server. */
  readonly status: number;
  /** Stable machine-readable code (`csrf_invalid`, `upstream_unavailable`, …). */
  readonly code: string;
  readonly url: string;
  readonly fieldErrors?: Record<string, string>;
  readonly upstreamStatus?: number;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.url = init.url;
    this.fieldErrors = init.fieldErrors;
    this.upstreamStatus = init.upstreamStatus;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

/* ------------------------------------------------------------------ */
/* CSRF                                                                */
/* ------------------------------------------------------------------ */

let csrfToken: string | null = null;

export function getCsrfToken(): string | null {
  return csrfToken;
}

export function setCsrfToken(token: string | null | undefined): void {
  csrfToken = token ?? null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function defaultMessage(status: number): string {
  if (status === 400) return 'The request was rejected. Check the values and try again.';
  if (status === 401) return 'Your session has ended. Sign in again to continue.';
  if (status === 403) return 'You do not have permission to do that on this instance.';
  if (status === 404) return 'The requested resource was not found.';
  if (status === 409) return 'That change conflicts with the current state.';
  if (status === 429) return 'Too many requests. Wait a moment and try again.';
  if (status >= 500) return 'The ForgeLite API ran into a problem. Try again in a moment.';
  return 'The request failed. Try again.';
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).every(
    (entry) => typeof entry === 'string',
  );
}

function readErrorBody(value: unknown): Partial<ApiErrorBody['error']> | null {
  if (!value || typeof value !== 'object') return null;
  const raw = (value as { error?: unknown }).error;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
    fieldErrors: isStringRecord(record.fieldErrors) ? record.fieldErrors : undefined,
    upstreamStatus:
      typeof record.upstreamStatus === 'number' ? record.upstreamStatus : undefined,
  };
}

async function toApiError(response: Response, url: string): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* The BFF should always send JSON errors; tolerate plain-text gateways. */
  }
  const payload = readErrorBody(body);
  return new ApiError({
    status: response.status,
    code: payload?.code ?? `http_${response.status}`,
    message: payload?.message ?? defaultMessage(response.status),
    fieldErrors: payload?.fieldErrors,
    upstreamStatus: payload?.upstreamStatus,
    url,
  });
}

function isCsrfFailure(error: ApiError): boolean {
  return error.isForbidden && /csrf/i.test(error.code);
}

interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
  /** Internal: a CSRF retry may only happen once. */
  retryOnCsrfFailure?: boolean;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    if (timedOut) {
      throw new ApiError({
        status: 0,
        code: 'timeout',
        message: 'The request timed out. The API may be busy or unreachable.',
        url,
      });
    }
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: 'Could not reach the ForgeLite API. Check your connection and try again.',
      url,
    });
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (MUTATING_METHODS.has(method) && csrfToken) headers[CSRF_HEADER] = csrfToken;

  const response = await fetchWithTimeout(
    url,
    {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    options.signal,
  );

  if (response.ok) {
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError({
        status: response.status,
        code: 'invalid_response',
        message: 'The API returned a response ForgeLite could not read.',
        url,
      });
    }
  }

  const error = await toApiError(response, url);

  /*
   * Sessions can be rotated (e.g. a cookie refreshed in another tab), which
   * invalidates the in-memory CSRF token. Re-read the session once and retry
   * the mutation — but never loop.
   */
  if (
    MUTATING_METHODS.has(method) &&
    options.retryOnCsrfFailure !== false &&
    isCsrfFailure(error)
  ) {
    try {
      const session = await fetchSession({ signal: options.signal });
      if (session.authenticated && session.csrfToken) {
        return request<T>(url, { ...options, retryOnCsrfFailure: false });
      }
    } catch {
      /* Fall through and surface the original CSRF error. */
    }
  }

  throw error;
}

/* ------------------------------------------------------------------ */
/* Endpoints                                                           */
/* ------------------------------------------------------------------ */

/**
 * Reads the current session, caching the CSRF token. A 401 is a valid
 * "signed out" answer from some BFF builds, so it is normalised instead of
 * thrown; every other failure is surfaced to the boot screen.
 */
export async function fetchSession(
  options: { signal?: AbortSignal } = {},
): Promise<SessionResponse> {
  try {
    const session = await request<SessionResponse>(API_ROUTES.session, {
      signal: options.signal,
      retryOnCsrfFailure: false,
    });
    setCsrfToken(session.csrfToken);
    return session;
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthorized) {
      setCsrfToken(null);
      return { authenticated: false };
    }
    throw error;
  }
}

export function fetchDashboard(signal?: AbortSignal): Promise<DashboardResponse> {
  return request<DashboardResponse>(API_ROUTES.dashboard, { signal });
}

/**
 * Destroys the server-side session. Never touches browser storage.
 * Canonical route is `POST /auth/logout` (204); the GET fallback only exists so
 * an older BFF that only exposes the redirect variant still signs the user out.
 */
export async function logout(): Promise<void> {
  try {
    await request<unknown>(API_ROUTES.logout, { method: 'POST' });
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthorized) {
      /* The session is already gone — signing out is effectively done. */
      setCsrfToken(null);
      return;
    }
    if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 405)) {
      throw error;
    }
    await request<unknown>(API_ROUTES.logout, { method: 'GET' });
  }
  setCsrfToken(null);
}

/** Human-readable copy for any normalised or unexpected failure. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Try again.';
}
