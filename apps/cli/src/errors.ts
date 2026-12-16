/**
 * Error types and secret-safe formatting.
 *
 * Exit-code convention: 0 success, 1 configuration/API/git failure, 2 command
 * line usage error. Git failures may propagate git's own non-zero exit code.
 */

export class CliError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.name = 'CliError'
    this.exitCode = exitCode
  }
}

export class UsageError extends CliError {
  constructor(message: string) {
    super(message, 2)
    this.name = 'UsageError'
  }
}

export class ConfigError extends CliError {
  constructor(message: string) {
    super(message, 1)
    this.name = 'ConfigError'
  }
}

export interface ApiErrorOptions {
  status?: number
  code?: string
  fieldErrors?: unknown
  exitCode?: number
}

export class ApiError extends CliError {
  readonly status: number
  readonly code: string | undefined
  readonly fieldErrors: unknown

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message, options.exitCode ?? 1)
    this.name = 'ApiError'
    this.status = options.status ?? 0
    this.code = options.code
    this.fieldErrors = options.fieldErrors
  }
}

/** Flatten the `fieldErrors` object of the OpenGit error envelope to lines. */
export function formatFieldErrors(fieldErrors: unknown): string[] {
  if (fieldErrors === null || typeof fieldErrors !== 'object' || Array.isArray(fieldErrors)) {
    return []
  }
  const lines: string[] = []
  for (const [field, value] of Object.entries(fieldErrors as Record<string, unknown>)) {
    if (typeof value === 'string' && value.length > 0) {
      lines.push(`  ${field}: ${value}`)
      continue
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && entry.length > 0) lines.push(`  ${field}: ${entry}`)
      }
      continue
    }
    if (value !== null && typeof value === 'object') {
      for (const [nested, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof nestedValue === 'string' && nestedValue.length > 0) {
          lines.push(`  ${field}.${nested}: ${nestedValue}`)
        }
      }
    }
  }
  return lines
}

/** Format an error for stderr; never prints stacks or the token. */
export function formatError(error: unknown): string {
  if (error instanceof ApiError) {
    let text = `error: ${error.message}`
    if (error.code !== undefined && error.code.length > 0) {
      text += ` (code: ${error.code})`
    }
    const fields = formatFieldErrors(error.fieldErrors)
    if (fields.length > 0) text += `\n${fields.join('\n')}`
    return text
  }
  if (error instanceof CliError) return `error: ${error.message}`
  if (error instanceof Error) return `error: ${error.message}`
  return `error: ${String(error)}`
}

/**
 * Defense-in-depth redaction for any text that leaves the process. The CLI
 * never knowingly puts the token in argv, URLs, logs or state, but git and
 * upstream servers are external and may echo things back.
 */
export function redactSecrets(text: string, secrets: ReadonlyArray<string | undefined>): string {
  let output = text
  for (const secret of secrets) {
    if (secret === undefined || secret.length < 3) continue
    output = output.split(secret).join('***')
  }
  // Strip any userinfo embedded in URLs: https://user:pass@host/repo and the
  // token-as-username form https://<token>@host/repo.
  return output.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi,
    '$1***@',
  )
}
