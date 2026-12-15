/**
 * Build-time switches for the opt-in live production path.
 *
 * The prototype stays byte-for-byte the default experience: the live slice is
 * only rendered when the app is built (or served) with
 * `VITE_LIVE_API=true`. Keep every capability check in one place so the demo
 * branch never has to think about production concerns.
 */
export const LIVE_API_ENABLED: boolean = import.meta.env.VITE_LIVE_API === 'true';

/**
 * True for routes the live build actually serves. The live slice only wires
 * the dashboard, so sign-in `returnTo` and deep links are clamped to it.
 */
export function isLiveDashboardPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  return path === '' || path === '/dashboard' || path === '/index.html';
}
