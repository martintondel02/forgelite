/** Shared, transport-safe ForgeLite API contracts. */
export type ForgeLiteUser = {
  login: string
  name: string
  email: string | null
  avatarUrl: string
  isAdmin: boolean
}

export type SessionResponse = {
  authenticated: boolean
  user?: ForgeLiteUser
  csrfToken?: string
  instance?: {
    forgejoVersion: string
    publicGitUrl: string
    publicSshPort: number
  }
}
