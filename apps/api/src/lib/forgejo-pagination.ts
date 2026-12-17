import type { ForgejoClient } from '../forgejo/client.js'
import type { ForgejoBranch, ForgejoOrganization } from '../forgejo/types.js'
import { asArray } from '../forgejo/mappers.js'

/**
 * Bounded pagination for Forgejo list endpoints whose default page size would
 * otherwise silently hide entries (branches drive validation and selectors;
 * organizations drive the repository-owner picker).
 */
const PAGE_SIZE = 50
const MAX_PAGES = 20

async function collectPages<T>(
  fetchPage: (page: number) => Promise<T[]>,
): Promise<T[]> {
  const output: T[] = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const items = await fetchPage(page)
    output.push(...items)
    if (items.length < PAGE_SIZE) break
  }
  return output
}

/** All branches (up to 1,000), 50 per upstream page. */
export async function fetchAllBranches(
  client: ForgejoClient,
  basePath: string,
): Promise<ForgejoBranch[]> {
  return collectPages(async (page) =>
    asArray<ForgejoBranch>(
      await client.get<ForgejoBranch[]>(`${basePath}/branches`, {
        limit: PAGE_SIZE,
        page,
      }),
    ),
  )
}

/** All organizations the signed-in user belongs to (up to 1,000). */
export async function fetchAllUserOrgs(client: ForgejoClient): Promise<ForgejoOrganization[]> {
  return collectPages(async (page) =>
    asArray<ForgejoOrganization>(
      await client.get<ForgejoOrganization[]>('/user/orgs', {
        limit: PAGE_SIZE,
        page,
      }),
    ),
  )
}
