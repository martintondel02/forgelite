/** Product identity surfaced by `/api/health`, `/api/config` and the README. */
export const APP_NAME = 'OpenGit'
export const API_SERVICE_NAME = 'opengit-api'
/**
 * Keep in sync with `apps/api/package.json` (`version`). Kept as a literal so
 * the compiled build never needs to resolve package.json at runtime.
 */
export const APP_VERSION = '0.9.0'
