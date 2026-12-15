/**
 * Pure identity helpers shared by the live adapters and components.
 * Kept dependency-free so Node's native test runner can import it.
 */

export function initialsFor(name: string | null | undefined, login: string): string {
  const source = (name ?? '').trim() || login.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]!.slice(0, 1)}${parts[1]!.slice(0, 1)}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/** Deterministic fallback hue, mirroring the prototype's generated avatars. */
export function hueFor(login: string): number {
  let hash = 0;
  for (let index = 0; index < login.length; index += 1) {
    hash = (hash * 31 + login.charCodeAt(index)) % 360;
  }
  return hash;
}
