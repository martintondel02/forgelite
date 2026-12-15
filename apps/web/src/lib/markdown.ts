/**
 * Markdown safety helpers.
 *
 * The prototype Markdown renderer builds React elements rather than HTML, so
 * it cannot inject markup, but a user-supplied link target still reaches an
 * `<a href>`. Only absolute HTTP(S)/mailto links, safe in-page fragments and
 * single-slash app paths are allowed. `javascript:`, `data:`, protocol-relative
 * `//host` and malformed URLs are dropped so an issue/PR comment cannot turn a
 * link into script execution or an external-origin navigation.
 */

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Return a safe href, or null when the value must be rendered as plain text. */
export function safeMarkdownHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const href = value.trim();
  if (href.length === 0 || href.length > 4096) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(href)) return null;
  // App-relative paths only. `//host` is protocol-relative and must not pass.
  if (href.startsWith('/')) {
    if (href.startsWith('//') || href.startsWith('/\\')) return null;

    // Decode and collapse dot segments before the security check: Fastify
    // normalizes `/%61uth/logout` and `/x/../auth/logout` to the real route, so
    // a literal prefix check would be bypassable.
    let decoded = href;
    for (let pass = 0; pass < 3; pass += 1) {
      let next: string;
      try {
        next = decodeURIComponent(decoded);
      } catch {
        return null;
      }
      if (next === decoded) break;
      decoded = next;
    }
    if (/[\u0000-\u001f\u007f\\]/.test(decoded)) return null;
    let normalized: string;
    try {
      const parsed = new URL(decoded, 'https://forgelite.invalid');
      if (parsed.origin !== 'https://forgelite.invalid') return null;
      normalized = parsed.pathname;
    } catch {
      return null;
    }
    // Reject protocol-relative output and BFF auth/API endpoints after the
    // normalization, including encoded/traversal spellings.
    if (normalized.startsWith('//')) return null;
    if (normalized === '/api' || normalized.startsWith('/api/')) return null;
    if (normalized === '/auth' || normalized.startsWith('/auth/')) return null;
    return href;
  }
  if (href.startsWith('#')) return href;
  try {
    const parsed = new URL(href);
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol) ? href : null;
  } catch {
    return null;
  }
}
