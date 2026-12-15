/**
 * Public surface of the live account-settings slice.
 *
 * Integration (live shell):
 *   import { LiveUserSettingsWorkspace } from './settings';
 *   <LiveUserSettingsWorkspace section={route.settingsSection ?? 'profile'} />
 */

export {
  LiveUserSettingsWorkspace,
  type LiveUserSettingsProps,
} from './live-settings-workspace';
export { LiveProfileSection } from './live-profile-section';
export { LiveTokensSection } from './live-tokens-section';

export {
  SETTINGS_PROFILE_PATH,
  SETTINGS_TOKENS_PATH,
  createPersonalAccessToken,
  deletePersonalAccessToken,
  fetchPersonalAccessTokens,
  fetchUserSettings,
  personalAccessTokenPath,
  updateUserSettings,
} from './settings-api';

export {
  PROFILE_LIMITS,
  TOKEN_SCOPE_GROUPS,
  buildCreateTokenRequest,
  buildProfilePatch,
  draftFromSettings,
  hasProfileErrors,
  hasProfilePatch,
  isProfileDirty,
  isWebsiteInputValid,
  maskTokenValue,
  normalizeCreatedToken,
  normalizePersonalAccessToken,
  normalizeTokenList,
  normalizeUserSettings,
  pickProfileFieldErrors,
  sortTokens,
  tokenScopeLabel,
  tokenStats,
  validateProfileDraft,
  validateTokenDraft,
  visibleTokenScopes,
  type ProfileDraft,
  type ProfileField,
  type ProfileFieldErrors,
  type TokenDraft,
  type TokenDraftErrors,
  type TokenScopeGroup,
  type TokenScopeOption,
} from './settings-format';
