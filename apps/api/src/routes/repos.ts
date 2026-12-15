import type { FastifyInstance } from 'fastify'
import type { FileResponse, TreeResponse } from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import {
  RAW_DOWNLOAD_CSP,
  attachmentDisposition,
  sanitizeRawContentType,
} from '../lib/content.js'
import {
  assertGitRef,
  assertOwnerName,
  assertRepoName,
  encodePathSegment,
  encodeRepoPath,
  normalizeRepoPath,
  readParam,
  readQueryString,
  safeFilename,
} from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient } from '../forgejo/client.js'
import type {
  ForgejoBranch,
  ForgejoCommitListItem,
  ForgejoContentEntry,
  ForgejoFileContent,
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
const OWNER_TYPE_CACHE_TTL_MS = 120_000

/**
 * Repository read routes. Every upstream call runs as the session's Forgejo
 * login through the reverse-proxy identity header; no OAuth token participates.
 */
export function registerRepoRoutes(app: FastifyInstance, services: Services): void {
  const ownerTypeCache = new TimedCache<'user' | 'organization'>(
    OWNER_TYPE_CACHE_TTL_MS,
    2_000,
  )

  app.get('/api/repos/:owner/:repo/overview', async (request) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const rawRepo = await fetchRepo(client, owner, repo)
    const defaultBranch = nonEmptyString(rawRepo.default_branch) ?? 'main'
    const ownerType = await resolveOwnerType(client, ownerTypeCache, owner)
    const base = repoPath(owner, repo)

    const [branchesRaw, tagsRaw, commitsRaw] = await Promise.all([
      client
        .get<ForgejoBranch[]>(`${base}/branches`, { limit: 50 })
        .catch(() => [] as ForgejoBranch[]),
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
      `${repoPath(owner, repo)}/contents/${encodeRepoPath(path)}`,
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
      `${repoPath(owner, repo)}/contents/${encodeRepoPath(path)}`,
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

  app.get('/api/repos/:owner/:repo/raw', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const client = services.forgejo({ login: session.record.login })

    const path = requireRepoPath(readQueryString(request.query, 'path'))
    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const resolved = await resolveRef(client, owner, repo, requestedRef)

    const raw = await client.getRaw(
      `${repoPath(owner, repo)}/raw/${encodeRepoPath(path)}`,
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

function readRepoParams(params: unknown): { owner: string; repo: string } {
  return {
    owner: assertOwnerName(readParam(params, 'owner')),
    repo: assertRepoName(readParam(params, 'repo')),
  }
}

function repoPath(owner: string, repo: string): string {
  return `/repos/${encodePathSegment(owner)}/${encodePathSegment(repo)}`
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
  const raw = await client.get<ForgejoRepository>(repoPath(owner, repo))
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
  const base = repoPath(owner, repo)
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

/**
 * Forgejo does not expose an owner-type flag in the repository DTO, so probe
 * `/orgs/{owner}` once per owner and cache the answer. 404 means a user.
 */
async function resolveOwnerType(
  client: ForgejoClient,
  cache: TimedCache<'user' | 'organization'>,
  owner: string,
): Promise<'user' | 'organization'> {
  const cached = cache.get(owner)
  if (cached) return cached

  let ownerType: 'user' | 'organization' = 'user'
  try {
    await client.get<unknown>(`/orgs/${encodePathSegment(owner)}`)
    ownerType = 'organization'
  } catch (error) {
    if (error instanceof ForgejoHttpError && error.status !== 404) {
      // Reachable but not an org (or ACL hides it): treat as a user. Repo access
      // itself is still enforced by Forgejo on every request.
      ownerType = 'user'
    }
  }
  cache.set(owner, ownerType)
  return ownerType
}
