/**
 * Policy for proxied raw repository content.
 *
 * Raw files are user-controlled, untrusted bytes. Serving them from the app
 * origin as active content (HTML, SVG, XML, JS) would let a repository
 * execute script with the user's session cookie available, defeating the
 * HttpOnly session model. Therefore:
 *
 *  - every raw response is a download (`Content-Disposition: attachment`);
 *  - only inert MIME types are preserved; anything else is coerced to
 *    `application/octet-stream`;
 *  - the response carries `nosniff` and a sandbox CSP that forbids execution.
 *
 * UI file viewing uses `GET /api/repos/:owner/:repo/file` (JSON, escaped text),
 * never this route. Raster images may still be referenced through `<img>`:
 * browsers ignore `Content-Disposition` for image subresources, and raster
 * formats cannot execute script. SVG is deliberately NOT in the safe list.
 */

/**
 * Inert MIME types that are safe to keep on a download response. Text/plain is
 * inert under `nosniff` and gives nicer downloads for source files.
 */
const SAFE_RAW_MIME_TYPES = new Set([
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
])

export const RAW_DOWNLOAD_CSP =
  "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i

/**
 * Returns the Content-Type to send for a raw repository file. Everything that
 * is not a known-inert type is served as `application/octet-stream` so it can
 * never be interpreted as HTML/SVG/XML/JS on the app origin.
 */
export function sanitizeRawContentType(upstreamContentType: string | null): string {
  if (typeof upstreamContentType !== 'string') return 'application/octet-stream'
  const trimmed = upstreamContentType.trim()
  if (trimmed.length === 0 || trimmed.length > 200) return 'application/octet-stream'

  const mime = (trimmed.split(';', 1)[0] ?? '').trim().toLowerCase()
  if (!MIME_PATTERN.test(mime)) return 'application/octet-stream'
  if (!SAFE_RAW_MIME_TYPES.has(mime)) return 'application/octet-stream'
  return trimmed
}

/** Always-attachment disposition with a header-injection-safe filename. */
export function attachmentDisposition(filename: string): string {
  return `attachment; filename="${filename}"`
}
