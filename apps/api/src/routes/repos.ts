import type { FastifyInstance } from 'fastify'
import type { FileResponse, SearchResponse, SearchResult, TreeResponse } from '@opengit/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { TimedCache } from '../lib/cache.js'
import { fetchAllBranches } from '../lib/forgejo-pagination.js'
import { ApiError } from '../errors.js'
import {
  RAW_DOWNLOAD_CSP,
  attachmentDisposition,
  sanitizeRawContentType,
} from '../lib/content.js'
import {
  assertGitRef,
  encodePathSegment,
  encodeRepoPath,
  normalizeRepoPath,
  readPositiveIntQuery,
  readQueryString,
  readRepoParams,
  repoApiPath,
  safeFilename,
} from '../lib/validation.js'
import type { ForgejoClient } from '../forgejo/client.js'
import type {
  ForgejoBranch,
  ForgejoCommitListItem,
  ForgejoContentEntry,
  ForgejoFileContent,
  ForgejoGitTree,
  ForgejoRepository,
  ForgejoTag,
} from '../forgejo/types.js'
import {
  asArray,
  nonEmptyString,
  toBranchInfo,
  toCommitInfo,
  toFileResponse,
  toRepoSummary,
  toTagInfo,
  toTreeEntries,
} from '../forgejo/mappers.js'
import type { BranchInfo, RepoOverviewResponse, TagInfo } from '../types.js'

const MAX_FILE_CONTENT_BYTES = 512 * 1024
const MAX_RAW_BYTES = 4 * 1024 * 1024
/** Immutable-per-commit tree snapshots are cached briefly to absorb repeated search. */
const TREE_SEARCH_CACHE_TTL_MS = 30_000
/** Repository file search bounds (spec Gap E: bounded recursive tree scan). */
const FILE_SEARCH_MIN_QUERY = 2
const FILE_SEARCH_MAX_QUERY = 200
const FILE_SEARCH_DEFAULT_LIMIT = 10
const FILE_SEARCH_MAX_LIMIT = 50
const FILE_SEARCH_MAX_TREE_ENTRIES = 10_000
const FILE_SEARCH_MAX_MATCHES = 5_000
const FILE_SEARCH_TREE_PAGE_SIZE = 1_000
const FILE_SEARCH_MAX_TREE_PAGES = Math.ceil(
  FILE_SEARCH_MAX_TREE_ENTRIES / FILE_SEARCH_TREE_PAGE_SIZE,
)

/**
 * Repository read routes. Every upstream call runs as the session's Forgejo
 * login through the reverse-proxy identity header; no OAuth token participates.
 */
export function registerRepoRoutes(app: FastifyInstance, services: Services): void {
  const treeSearchCache = new TimedCache<TreeScan>(TREE_SEARCH_CACHE_TTL_MS, 100)
  app.get('/api/repos/:owner/:repo/overview', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const rawRepo = await fetchRepo(client, owner, repo)
    const defaultBranch = nonEmptyString(rawRepo.default_branch) ?? 'main'
    const ownerType = await services.ownerTypes.resolve(client, owner)
    const base = repoApiPath(owner, repo)

    const [branchesRaw, tagsRaw, commitsRaw] = await Promise.all([
      fetchAllBranches(client, base).catch(() => [] as ForgejoBranch[]),
      client.get<ForgejoTag[]>(`${base}/tags`, { limit: 50 }).catch(() => [] as ForgejoTag[]),
      client
        .get<ForgejoCommitListItem[]>(`${base}/commits`, { sha: defaultBranch, limit: 1 })
        .then((value) => (Array.isArray(value) ? value : []))
        .catch(() => [] as ForgejoCommitListItem[]),
    ])

    const branches = asArray<ForgejoBranch>(branchesRaw)
      .map(toBranchInfo)
      .filter((value): value is BranchInfo => value !== null)
    const tags = asArray<ForgejoTag>(tagsRaw)
      .map(toTagInfo)
      .filter((value): value is TagInfo => value !== null)
    const latestRaw = asArray<ForgejoCommitListItem>(commitsRaw)[0]
    const latestCommit = latestRaw ? toCommitInfo(latestRaw, owner, repo) : null

    const body: RepoOverviewResponse = {
      repo: toRepoSummary(rawRepo, services.config, ownerType),
      defaultBranch,
      branches,
      tags,
      latestCommit,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  app.get('/api/repos/:owner/:repo/tree', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const path = normalizeRepoPath(readQueryString(request.query, 'path'))
    const resolved = await resolveRef(client, owner, repo, requestedRef)

    const contents = await client.get<ForgejoContentEntry[] | ForgejoFileContent>(
      `${repoApiPath(owner, repo)}/contents/${encodeRepoPath(path)}`,
      { ref: resolved.ref },
    )
    if (!Array.isArray(contents)) {
      throw new ApiError(
        400,
        'not_a_directory',
        'The requested path is a file. Use the file endpoint instead.',
      )
    }

    const body: TreeResponse = {
      ref: resolved.ref,
      commitSha: resolved.commitSha,
      path,
      entries: toTreeEntries(contents),
    }
    return body
  })

  app.get('/api/repos/:owner/:repo/file', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const path = requireRepoPath(readQueryString(request.query, 'path'))
    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const resolved = await resolveRef(client, owner, repo, requestedRef)

    const raw = await client.get<ForgejoFileContent | ForgejoContentEntry[]>(
      `${repoApiPath(owner, repo)}/contents/${encodeRepoPath(path)}`,
      { ref: resolved.ref },
    )
    if (Array.isArray(raw)) {
      throw new ApiError(400, 'not_a_file', 'The requested path is a directory.')
    }
    const rawType = nonEmptyString(raw.type)
    if (rawType !== null && rawType !== 'file' && rawType !== 'symlink') {
      throw new ApiError(400, 'not_a_file', `The requested path is a ${rawType}, not a file.`)
    }

    const rawUrl = `/api/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}/raw?ref=${encodeURIComponent(resolved.ref)}&path=${encodeURIComponent(path)}`
    const body: FileResponse = toFileResponse({
      ref: resolved.ref,
      commitSha: resolved.commitSha,
      path,
      raw,
      rawUrl,
      maxContentBytes: MAX_FILE_CONTENT_BYTES,
    })
    return body
  })

  /**
   * Repository file search: Forgejo has no code/file search API (spec Gap E),
   * so the BFF performs a bounded recursive tree scan and filters paths by
   * basename/path substring. No content search and no synthetic results.
   */
  app.get('/api/repos/:owner/:repo/search/files', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const query = readFileSearchQuery(request.query)
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: FILE_SEARCH_DEFAULT_LIMIT,
      max: FILE_SEARCH_MAX_LIMIT,
    })
    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const client = services.forgejo({ login: session.record.login })
    const resolved = await resolveRef(client, owner, repo, requestedRef)
    const base = repoApiPath(owner, repo)

    const scan = await scanTreeEntries(client, base, resolved.commitSha, treeSearchCache)
    const needle = query.toLowerCase()
    const matches: FileMatch[] = []
    let truncated = scan.truncated

    for (const path of scan.paths) {
      const name = path.split('/').pop() ?? path
      if (!path.toLowerCase().includes(needle) && !name.toLowerCase().includes(needle)) continue
      matches.push({ path, name })
      if (matches.length >= FILE_SEARCH_MAX_MATCHES) {
        truncated = true
        break
      }
    }

    matches.sort((left, right) => rankFileMatch(left, right, needle))
    if (matches.length > limit) truncated = true
    const items = matches
      .slice(0, limit)
      .map((match) => toFileSearchResult(owner, repo, resolved.ref, match))

    const body: SearchResponse = {
      query,
      items,
      truncated,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  app.get('/api/repos/:owner/:repo/raw', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const path = requireRepoPath(readQueryString(request.query, 'path'))
    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const resolved = await resolveRef(client, owner, repo, requestedRef)

    const raw = await client.getRaw(
      `${repoApiPath(owner, repo)}/raw/${encodeRepoPath(path)}`,
      { ref: resolved.ref },
      { maxBytes: MAX_RAW_BYTES },
    )
    // SECURITY: repository content is untrusted bytes. It must never be
    // rendered as active content on the app origin (a repo-supplied
    // evil.html/evil.svg would otherwise execute with the session cookie
    // available). Always force a download, coerce non-inert MIME types to
    // octet-stream, and sandbox any accidental interpretation.
    reply.header('content-type', sanitizeRawContentType(raw.contentType))
    reply.header('content-disposition', attachmentDisposition(safeFilename(path)))
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-download-options', 'noopen')
    reply.header('cross-origin-resource-policy', 'same-origin')
    reply.header('content-security-policy', RAW_DOWNLOAD_CSP)
    reply.header('cache-control', 'private, max-age=60')
    return reply.send(raw.body)
  })
}

interface FileMatch {
  path: string
  name: string
}

interface TreeScan {
  paths: string[]
  truncated: boolean
}

async function scanTreeEntries(
  client: ForgejoClient,
  base: string,
  commitSha: string,
  cache: TimedCache<TreeScan>,
): Promise<TreeScan> {
  const cacheKey = `${base}@${commitSha}`
  const cached = cache.get(cacheKey)
  if (cached) return cached
  const paths: string[] = []
  let truncated = false

  for (let page = 1; page <= FILE_SEARCH_MAX_TREE_PAGES; page += 1) {
    const tree = await client.get<ForgejoGitTree>(
      `${base}/git/trees/${encodeURIComponent(commitSha)}`,
      { recursive: true, page, per_page: FILE_SEARCH_TREE_PAGE_SIZE },
    )
    const entries = asArray<ForgejoContentEntry>(tree?.entries)
    for (const entry of entries) {
      const path = nonEmptyString(entry.path)
      const type = nonEmptyString(entry.type)
      if (!path || (type !== 'blob' && type !== 'file')) continue
      // Upstream git trees are untrusted: never carry dot segments, backslashes
      // or control characters into a link. normalizeRepoPath must be a no-op.
      if (path.includes('\\') || /[\u0000-\u001f]/.test(path)) continue
      if (path.split('/').some((segment) => segment === '.' || segment === '..' || segment.length === 0)) continue
      if (normalizeRepoPath(path) !== path) continue
      paths.push(path)
      if (paths.length >= FILE_SEARCH_MAX_TREE_ENTRIES) {
        truncated = true
        break
      }
    }
    if (truncated) break
    if (tree?.truncated === true) {
      truncated = true
      break
    }
    if (entries.length < FILE_SEARCH_TREE_PAGE_SIZE) break
  }

  const result = { paths, truncated }
  cache.set(cacheKey, result)
  return result
}

/** Rank basename matches above mid-path matches, then prefer shorter paths. */
function rankFileMatch(left: FileMatch, right: FileMatch, needle: string): number {
  const score = (match: FileMatch): number => {
    const lowerName = match.name.toLowerCase()
    if (lowerName === needle) return 0
    if (lowerName.startsWith(needle)) return 1
    if (lowerName.includes(needle)) return 2
    return 3
  }
  const byScore = score(left) - score(right)
  if (byScore !== 0) return byScore
  if (left.path.length !== right.path.length) return left.path.length - right.path.length
  return left.path.localeCompare(right.path)
}

function toFileSearchResult(
  owner: string,
  repo: string,
  ref: string,
  match: FileMatch,
): SearchResult {
  const encodedPath = match.path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const href = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(ref)}/${encodedPath}`
  const result: SearchResult = {
    id: `file:${owner}/${repo}:${match.path}`,
    kind: 'file',
    title: match.name,
    href,
  }
  const lastSlash = match.path.lastIndexOf('/')
  if (lastSlash > 0) result.subtitle = match.path.slice(0, lastSlash)
  return result
}

function readFileSearchQuery(query: unknown): string {
  const raw = readQueryString(query, 'q')
  const value = raw?.trim() ?? ''
  if (value.length < FILE_SEARCH_MIN_QUERY || value.length > FILE_SEARCH_MAX_QUERY) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "q" query parameter must be between ${FILE_SEARCH_MIN_QUERY} and ${FILE_SEARCH_MAX_QUERY} characters.`,
      { q: 'Enter a search term between 2 and 200 characters.' },
    )
  }
  return value
}

function requireRepoPath(value: string | undefined): string {
  const path = normalizeRepoPath(value)
  if (path.length === 0) {
    throw new ApiError(400, 'missing_path', 'A file path is required.')
  }
  return path
}

async function fetchRepo(
  client: ForgejoClient,
  owner: string,
  repo: string,
): Promise<ForgejoRepository> {
  const raw = await client.get<ForgejoRepository>(repoApiPath(owner, repo))
  if (typeof raw !== 'object' || raw === null) {
    throw new ApiError(404, 'not_found', 'The requested resource was not found.')
  }
  return raw
}

async function resolveRef(
  client: ForgejoClient,
  owner: string,
  repo: string,
  requestedRef: string | undefined,
): Promise<{ ref: string; commitSha: string }> {
  const base = repoApiPath(owner, repo)
  let ref = requestedRef
  if (ref === undefined) {
    const repoInfo = await fetchRepo(client, owner, repo)
    ref = nonEmptyString(repoInfo.default_branch) ?? 'main'
  }

  const commits = await client.get<ForgejoCommitListItem[]>(`${base}/commits`, {
    sha: ref,
    limit: 1,
  })
  const first = Array.isArray(commits) ? commits[0] : undefined
  const commitSha = nonEmptyString(first?.sha)
  if (!commitSha) {
    throw new ApiError(404, 'ref_not_found', `The ref "${ref}" could not be resolved.`)
  }
  return { ref, commitSha }
}
