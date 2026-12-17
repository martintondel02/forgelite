/**
 * Build-time switches for the opt-in live production path.
 *
 * The prototype stays byte-for-byte the default experience: the live slice is
 * only rendered when the app is built (or served) with
 * `VITE_LIVE_API=true`. Keep every capability check in one place so the demo
 * branch never has to think about production concerns.
 */
export const LIVE_API_ENABLED: boolean =
  typeof import.meta.env !== 'undefined' && import.meta.env.VITE_LIVE_API === 'true';

/**
 * True for the dashboard routes (the live default surface).
 */
export function isLiveDashboardPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  return path === '' || path === '/dashboard' || path === '/index.html';
}

/**
 * True for routes this live slice actually serves: dashboard, pull requests,
 * issues, Actions runs, code, user profiles, account settings, repository
 * webhooks, the admin overview and the Agents workspace. Used to clamp OAuth
 * `returnTo` and deep links to real surfaces.
 */
export function isLiveServedPath(pathname: string): boolean {
  if (isLiveDashboardPath(pathname)) return true;
  const path = pathname.replace(/\/+$/, '');
  /* The Agents workspace is a single exact route. */
  if (path === '/agents') return true;
  /* New-repository creation is a single exact route. */
  if (path === '/new') return true;
  /* People profiles are live too (`/users/:login`). */
  if (/^\/users\/[^/]+$/.test(path)) return true;
  /* Account settings: only the two sections backed by the BFF. */
  if (/^\/settings\/(?:profile|tokens)$/.test(path)) return true;
  /* Instance administration: only the read-only overview in this slice. */
  if (/^\/admin\/overview$/.test(path)) return true;
  return /^\/repos\/[^/]+\/[^/]+(?:\/(?:pulls|pull\/\d+(?:\/(?:conversation|commits|checks|files))?|issues(?:\/\d+)?|actions|actions\/runs\/[^/]+|commits|commit\/[^/]+|compare|settings(?:\/(?:general|webhooks))?|tree\/[^/]+(?:\/.*)?|blob\/[^/]+(?:\/.*)?))?$/.test(
    path,
  );
}
