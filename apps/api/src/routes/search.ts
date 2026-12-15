import type { FastifyInstance } from 'fastify'
import type { SearchResponse, SearchResult } from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import { readPositiveIntQuery, readQueryString } from '../lib/validation.js'
import type { ForgejoClient, ForgejoQueryValue } from '../forgejo/client.js'
import type { ForgejoIssueSearchItem, ForgejoRepository, ForgejoUser } from '../forgejo/types.js'
import {
  readSearchData,
  toIssueSearchResult,
  toRepositorySearchResult,
  toUserSearchResult,
} from '../forgejo/search-mappers.js'

/**
 * `GET /api/search` — command-palette aggregation across the surfaces Forgejo
 * can search natively.
 *
 * Groups (fetched in parallel, each with a bounded limit):
 *   1. repositories   — `GET /repos/search`
 *   2. pull requests  — `GET /repos/issues/search?type=pulls&state=all`
 *   3. issues         — `GET /repos/issues/search?type=issues&state=all`
 *   4. people         — `GET /users/search`
 *
 * File search is intentionally omitted (spec Gap E): Forgejo exposes no
 * code/file search API, so a truthful palette cannot include files until the
 * BFF owns a search index. The command palette currently searches repositories,
 * pull requests, issues and users; adding files later only needs one more
 * group here plus a mapper.
 *
 * Failure policy: one failing group is logged and degrades gracefully (the
 * remaining real results are returned and `truncated` is set, since the result
 * set is provably incomplete). If every group fails the upstream error is
 * surfaced through the shared error contract instead of faking an empty
 * response. Results are deduplicated by their stable id and capped at `limit`;
 * nothing is invented.
 */

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20
const MIN_QUERY_LENGTH = 2
const MAX_QUERY_LENGTH = 200
/** Forgejo caps response items at 50 by default; 21 (limit + 1) is always safe. */
const MAX_GROUP_FETCH = MAX_LIMIT + 1

export function registerSearchRoutes(app: FastifyInstance, services: Services): void {
  app.get('/api/search', async (request) => {
    const session = requireSession(request)
    const query = readSearchQuery(request.query)
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: DEFAULT_LIMIT,
      max: MAX_LIMIT,
    })
    const client = services.forgejo({ login: session.record.login })

    // Ask for one extra item per group so we can tell whether the result set is
    // larger than the requested page without a second round trip.
    const groupLimit = Math.min(limit + 1, MAX_GROUP_FETCH)

    const errors: unknown[] = []
    let failedGroups = 0

    async function runGroup(
      label: string,
      load: () => Promise<SearchResult[]>,
    ): Promise<SearchResult[]> {
      try {
        return await load()
      } catch (error) {
        failedGroups += 1
        if (errors.length === 0) errors.push(error)
        request.log.warn({ err: error, group: label }, 'command-palette search group failed')
        return []
      }
    }

    const [repositories, pulls, issues, users] = await Promise.all([
      runGroup('repositories', () => searchRepositories(client, query, groupLimit)),
      runGroup('pulls', () => searchIssues(client, query, groupLimit, 'pull')),
      runGroup('issues', () => searchIssues(client, query, groupLimit, 'issue')),
      runGroup('users', () => searchUsers(client, query, groupLimit)),
    ])

    if (failedGroups === 4) {
      // Every source failed: surface the upstream failure (the shared error
      // handler logs 5xx and never leaks upstream payloads/tokens).
      throw toApiError(errors[0])
    }

    const { items, capped } = mergeSearchResults(
      [repositories, pulls, issues, users],
      limit,
    )
    const body: SearchResponse = {
      query,
      items,
      truncated: capped || failedGroups > 0,
      generatedAt: new Date().toISOString(),
    }
    return body
  })
}

async function searchRepositories(
  client: ForgejoClient,
  query: string,
  limit: number,
): Promise<SearchResult[]> {
  const raw = await client.get<unknown>('/repos/search', { q: query, limit })
  const results: SearchResult[] = []
  for (const item of readSearchData(raw)) {
    if (typeof item !== 'object' || item === null) continue
    const mapped = toRepositorySearchResult(item as ForgejoRepository)
    if (mapped !== null) results.push(mapped)
  }
  return results
}

async function searchIssues(
  client: ForgejoClient,
  query: string,
  limit: number,
  kind: 'issue' | 'pull',
): Promise<SearchResult[]> {
  const upstreamQuery: Record<string, ForgejoQueryValue> = {
    q: query,
    state: 'all',
    type: kind === 'pull' ? 'pulls' : 'issues',
    limit,
  }
  const raw = await client.get<unknown>('/repos/issues/search', upstreamQuery)
  const results: SearchResult[] = []
  for (const item of readSearchData(raw)) {
    if (typeof item !== 'object' || item === null) continue
    const hit = item as ForgejoIssueSearchItem
    // `type` already filters upstream; guard against a build that ignores it so
    // issue and pull result ids stay disjoint and dedupe is meaningful.
    const isPull = hit.pull_request !== undefined && hit.pull_request !== null
    if (isPull !== (kind === 'pull')) continue
    const mapped = toIssueSearchResult(hit, kind)
    if (mapped !== null) results.push(mapped)
  }
  return results
}

async function searchUsers(
  client: ForgejoClient,
  query: string,
  limit: number,
): Promise<SearchResult[]> {
  const raw = await client.get<unknown>('/users/search', { q: query, limit })
  const results: SearchResult[] = []
  for (const item of readSearchData(raw)) {
    if (typeof item !== 'object' || item === null) continue
    const mapped = toUserSearchResult(item as ForgejoUser)
    if (mapped !== null) results.push(mapped)
  }
  return results
}

/**
 * Deduplicate by stable id, then interleave groups round-robin so one chatty
 * category cannot starve the others, capping the merged list at `limit`.
 */
function mergeSearchResults(
  groups: readonly SearchResult[][],
  limit: number,
): { items: SearchResult[]; capped: boolean } {
  const seen = new Set<string>()
  const unique: SearchResult[][] = []
  for (const group of groups) {
    const kept: SearchResult[] = []
    for (const item of group) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      kept.push(item)
    }
    unique.push(kept)
  }

  let totalAvailable = 0
  for (const group of unique) totalAvailable += group.length

  const merged: SearchResult[] = []
  let index = 0
  while (merged.length < limit) {
    let added = false
    for (const group of unique) {
      const item = group[index]
      if (item === undefined) continue
      merged.push(item)
      added = true
      if (merged.length >= limit) break
    }
    if (!added) break
    index += 1
  }

  return { items: merged, capped: totalAvailable > merged.length }
}

function readSearchQuery(query: unknown): string {
  const raw = readQueryString(query, 'q')
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value.length < MIN_QUERY_LENGTH) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "q" search query must be at least ${MIN_QUERY_LENGTH} characters.`,
      { q: `Enter at least ${MIN_QUERY_LENGTH} characters.` },
    )
  }
  if (value.length > MAX_QUERY_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "q" search query must be at most ${MAX_QUERY_LENGTH} characters.`,
      { q: `Use at most ${MAX_QUERY_LENGTH} characters.` },
    )
  }
  return value
}
