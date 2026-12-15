/**
 * App-relative link guard for data that originates upstream (Forgejo) and is
 * rendered as a navigation target by live components.
 *
 * The BFF is expected to hand us app-relative deep links. Anything absolute,
 * protocol-relative or containing whitespace/control characters is treated as
 * untrusted and rejected so a compromised or buggy upstream cannot turn an
 * inbox/search row into an open redirect or a `javascript:` target.
 */
import { safeMarkdownHref } from '../../lib/markdown.ts';

export function appRelativeHref(value: unknown): string | null {
  // Reuse the hardened Markdown guard: it percent-decodes, collapses dot
  // segments, rejects protocol-relative URLs and blocks /api|/auth. Only an
  // app path is allowed here (no external HTTP/mailto links).
  const safe = safeMarkdownHref(value);
  return safe !== null && safe.startsWith('/') ? safe : null;
}
