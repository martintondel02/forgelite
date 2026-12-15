import { TimedCache } from '../lib/cache.js'
import { encodePathSegment } from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient } from './client.js'

export type OwnerKind = 'user' | 'organization'

/** How long a resolved owner type is trusted before re-probing Forgejo. */
const OWNER_TYPE_TTL_MS = 120_000

/**
 * Forgejo's repository DTO has no owner-type flag, so resolve it by probing
 * `GET /orgs/{owner}` (404 means a user) and cache the answer per owner.
 * Repository access itself is always enforced by Forgejo on the real request.
 */
export class OwnerTypeResolver {
  private readonly cache = new TimedCache<OwnerKind>(OWNER_TYPE_TTL_MS, 2_000)

  async resolve(client: ForgejoClient, owner: string): Promise<OwnerKind> {
    const cached = this.cache.get(owner)
    if (cached) return cached

    let kind: OwnerKind = 'user'
    try {
      await client.get<unknown>(`/orgs/${encodePathSegment(owner)}`)
      kind = 'organization'
    } catch (error) {
      if (error instanceof ForgejoHttpError && error.status !== 404) {
        // Reachable but not an org (or ACL hides it): treat as a user.
        kind = 'user'
      }
    }
    this.cache.set(owner, kind)
    return kind
  }
}
