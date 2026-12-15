/** Self-service account settings and personal access tokens. */

export interface UserSettings {
  login: string
  fullName: string
  email: string | null
  bio: string
  location: string
  website: string
  avatarUrl: string
}

export interface UpdateUserSettingsRequest {
  fullName?: string
  bio?: string
  location?: string
  website?: string
}

export interface PersonalAccessToken {
  id: number
  name: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
}

export interface CreatePersonalAccessTokenRequest {
  name: string
  /** At least one scope; least privilege is required. */
  scopes: string[]
}

export interface CreatePersonalAccessTokenResponse {
  token: string
  accessToken: PersonalAccessToken
}
