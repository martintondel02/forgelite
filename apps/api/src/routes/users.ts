import type { FastifyInstance } from 'fastify'
import type { ForgeLiteUserProfile, RepoSummary } from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { assertUserLogin, readParam } from '../lib/validation.js'
import type { ForgejoRepository, ForgejoUser } from '../forgejo/types.js'
import { asArray, nonEmptyString, toForgeLiteUser, toRepoSummary } from '../forgejo/mappers.js'

/**
 * Public user profile.
 *
 * Only public Forgejo data is exposed: `GET /users/{login}` (upstream already
 * enforces profile-field visibility) plus `GET /users/{login}/repos` for public
 * repositories. Private repositories are filtered out defensively and the
 * email address is only included for the signed-in user's own profile, so a
 * profile response can never leak another account's private contact data.
 */

const MAX_PROFILE_REPOS = 50

export function registerUserRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/users/:login', async (request) => {
    const session = requireSession(request)
    const login = assertUserLogin(readParam(request.params, 'login'))
    const client = services.forgejo({ login: session.record.login })
    const userPath = `/users/${encodeURIComponent(login)}`

    const [rawUser, reposResult] = await Promise.all([
      client.get<ForgejoUser>(userPath),
      client
        .getWithMeta<ForgejoRepository[]>(`${userPath}/repos`, {
          limit: MAX_PROFILE_REPOS,
          page: 1,
        })
        .catch(() => null),
    ])
    if (typeof rawUser !== 'object' || rawUser === null) {
      throw new ApiError(404, 'not_found', 'The requested user was not found.')
    }

    const ownerType = await services.ownerTypes.resolve(client, login)
    const isSelf = login.toLowerCase() === session.record.login.toLowerCase()
    const user = toForgeLiteUser(rawUser, { login })
    if (!isSelf) user.email = null

    const rawRepositories = asArray<ForgejoRepository>(reposResult?.data)
    const repositories: RepoSummary[] = rawRepositories
      .filter((repo) => repo.private !== true)
      .map((repo) => toRepoSummary(repo, services.config, ownerType))

    const profile: ForgeLiteUserProfile = {
      user,
      bio: nonEmptyString(rawUser.description) ?? null,
      company: nonEmptyString(rawUser.company) ?? null,
      location: nonEmptyString(rawUser.location) ?? null,
      website: nonEmptyString(rawUser.website) ?? null,
      followers: typeof rawUser.followers_count === 'number' ? rawUser.followers_count : 0,
      following: typeof rawUser.following_count === 'number' ? rawUser.following_count : 0,
      // Count only the public repositories we actually return (the endpoint is
      // capped at 50) so a private-repository count can never leak.
      publicRepos: repositories.length,
      repositories,
    }
    return profile
  })
}
