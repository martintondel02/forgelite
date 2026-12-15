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
 * True for routes this live slice actually serves: the dashboard, the PR list
 * and detail tabs, and the Actions run list/detail. Used to clamp OAuth
 * `returnTo` and deep links to real surfaces.
 */
export function isLiveServedPath(pathname: string): boolean {
  if (isLiveDashboardPath(pathname)) return true;
  const path = pathname.replace(/\/+$/, '');
  return /^\/repos\/[^/]+\/[^/]+\/(?:pulls|pull\/\d+(?:\/(?:conversation|commits|checks|files))?|issues(?:\/\d+)?|actions|actions\/runs\/[^/]+)$/.test(
    path,
  );
}
