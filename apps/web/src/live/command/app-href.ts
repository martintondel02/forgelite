/**
 * App-relative link guard for data that originates upstream (Forgejo) and is
 * rendered as a navigation target by live components.
 *
 * The BFF is expected to hand us app-relative deep links. Anything absolute,
 * protocol-relative or containing whitespace/control characters is treated as
 * untrusted and rejected so a compromised or buggy upstream cannot turn an
 * inbox/search row into an open redirect or a `javascript:` target.
 */
export function appRelativeHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!trimmed.startsWith('/')) return null;
  /* `//host` is protocol-relative and would leave the SPA origin. */
  if (trimmed.startsWith('//')) return null;
  /* Backslashes are normalised to slashes by some URL parsers. */
  if (trimmed.includes('\\')) return null;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return null;
  return trimmed;
}
