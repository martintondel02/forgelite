import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type {
  DeleteRepositoryResponse,
  PullRequestDetail,
  RepoCommitDetailResponse,
  RepoCommitFileStatus,
  RepoCommitListResponse,
  RepoCompareExistingPull,
  RepoCompareFile,
  RepoCompareResponse,
  RepoGeneralSettingsResponse,
  RepoOwner,
  RepoOwnersResponse,
  RepoSummary,
} from '@opengit/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import {
  ForgejoHttpError,
  type ForgejoClient,
  type ForgejoResponse,
} from '../forgejo/client.js'
import { parseJsonBody } from '../lib/request.js'
import {
  assertGitRef,
  assertOwnerName,
  encodePathSegment,
  encodeRepoPath,
  readParam,
  readPositiveIntQuery,
  readQueryString,
  readRepoParams,
  repoApiPath,
} from '../lib/validation.js'
import { parseUnifiedDiff } from '../lib/diff.js'
import { mapWithConcurrency } from '../lib/concurrency.js'
import { fetchAllBranches, fetchAllUserOrgs } from '../lib/forgejo-pagination.js'
import { asArray, nonEmptyString, toRepoSummary } from '../forgejo/mappers.js'
import { normalizeCommitFileStatus } from '../forgejo/repo-mappers.js'
import {
  toRepoBranchSummary,
  toRepoChangedFiles,
  toRepoCommitSummary,
  toRepoGeneralSettings,
  toRepoOwnerFromOrg,
} from '../forgejo/repo-mappers.js'
import type {
  ForgejoBranch,
  ForgejoCommitFile,
  ForgejoCommitListItem,
  ForgejoCompare,
  ForgejoCreatePullRequestOption,
  ForgejoOrganization,
  ForgejoPullRequest,
  ForgejoRepository,
} from '../forgejo/types.js'
import { loadPullDetail } from './pulls.js'

/**
 * Repository management, commit history, branch compare and "open PR" API.
 *
 * Every upstream call authenticates with the session-derived reverse-proxy
 * identity (`services.forgejo({ login })`); no inbound Authorization/cookies are
 * forwarded. Mutations are POST/PATCH/DELETE, so the global CSRF + Origin hooks
 * apply. Forgejo 17 quirks handled here:
 *  - `PATCH /repos/{o}/{r}` silently ignores an unknown `default_branch`, so the
 *    BFF validates the branch exists before patching;
 *  - the compare API has no hunks or per-file stats (only file path/status);
 *  - an absent `Permission` means "not admin": admin-only actions are enforced
 *    in the BFF with a clear 403.
 */

const MAX_REPO_NAME_LENGTH = 100
const MAX_DESCRIPTION_LENGTH = 255
const MAX_WEBSITE_LENGTH = 255
const MAX_BRANCH_LENGTH = 200
const MAX_COMMIT_PAGE = 1_000
const DEFAULT_COMMIT_LIMIT = 30
const MAX_COMMIT_LIMIT = 50
const MAX_COMPARE_COMMITS = 100
const MAX_COMPARE_FILES = 500
const MAX_COMPARE_STATUS_LOOKUPS = 40
const MAX_DIFF_TEXT_BYTES = 2 * 1024 * 1024
const MAX_PULL_TITLE_LENGTH = 256
const MAX_PULL_BODY_LENGTH = 20_000
const MAX_UPSTREAM_MESSAGE_LENGTH = 300

const REPO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const REPO_NAME_MESSAGE = 'Use letters, digits, hyphens, underscores and dots (max 100).'
const BRANCH_CHARACTERS = /^[A-Za-z0-9._/@+-]+$/
const COMMIT_SHA_PATTERN = /^[0-9a-fA-F]{4,64}$/
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

const NAME_FIELD_MESSAGE = 'The repository name is not valid.'
const WEBSITE_FIELD_MESSAGE = 'The website must be empty or an http(s) URL without credentials.'
const DEFAULT_BRANCH_FIELD_MESSAGE = 'The default branch must be an existing branch.'
const CONFIRM_FIELD_MESSAGE = 'Type owner/name exactly to confirm deletion.'

function isSafeBranchName(value: string): boolean {
  if (value.length < 1 || value.length > MAX_BRANCH_LENGTH) return false
  if (!BRANCH_CHARACTERS.test(value)) return false
  if (value.startsWith('-') || value.startsWith('.') || value.startsWith('/')) return false
  if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false
  if (value.includes('..') || value.includes('//') || value.includes('@{')) return false
  return value !== '@'
}

function isSafeWebsiteUrl(value: string): boolean {
  if (value.length === 0) return true
  if (CONTROL_CHARACTERS.test(value)) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  // Credentials in a URL are never needed for a repository homepage; reject
  // them so the value cannot smuggle userinfo into rendered links.
  if (url.username.length > 0 || url.password.length > 0) return false
  return url.hostname.length > 0
}

/**
 * Same-repository PR refs must be safe path segments as well as Git refs:
 * `assertGitRef` plus the revision characters Forgejo's PR API does not accept.
 */
function isSafePullRef(value: string): boolean {
  if (
    value.includes(':') ||
    value.includes('^') ||
    value.includes('~') ||
    value.includes('?') ||
    value.includes('*') ||
    value.includes('[') ||
    value.includes('\\') ||
    value.includes('@{')
  ) {
    return false
  }
  try {
    assertGitRef(value)
    return true
  } catch {
    return false
  }
}

const repoNameSchema = z
  .string()
  .trim()
  .min(1, 'A repository name is required.')
  .max(MAX_REPO_NAME_LENGTH, `The repository name must be at most ${MAX_REPO_NAME_LENGTH} characters.`)
  .regex(REPO_NAME_PATTERN, REPO_NAME_MESSAGE)

const defaultBranchSchema = z
  .string()
  .trim()
  .min(1, 'A default branch is required.')
  .max(MAX_BRANCH_LENGTH, `The branch name must be at most ${MAX_BRANCH_LENGTH} characters.`)
  .refine(isSafeBranchName, 'The default branch is not a valid Git branch name.')

const createRepositorySchema = z
  .object({
    owner: z.string().trim().max(100, 'The owner name is too long.').optional(),
    name: repoNameSchema,
    description: z
      .string()
      .trim()
      .max(MAX_DESCRIPTION_LENGTH, `The description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`)
      .optional(),
    private: z.boolean().optional(),
    autoInit: z.boolean().optional(),
    defaultBranch: defaultBranchSchema.optional(),
  })
  .strict()

const websiteSchema = z
  .string()
  .trim()
  .max(MAX_WEBSITE_LENGTH, `The website must be at most ${MAX_WEBSITE_LENGTH} characters.`)
  .nullable()
  .optional()
  .refine(
    (value) =>
      value === null || value === undefined || value === '' || isSafeWebsiteUrl(value),
    WEBSITE_FIELD_MESSAGE,
  )

const updateRepoSettingsSchema = z
  .object({
    description: z
      .string()
      .trim()
      .max(MAX_DESCRIPTION_LENGTH, `The description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`)
      .nullable()
      .optional(),
    website: websiteSchema,
    private: z.boolean().optional(),
    defaultBranch: defaultBranchSchema.optional(),
    archived: z.boolean().optional(),
    hasIssues: z.boolean().optional(),
    hasPullRequests: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one setting is required.',
  })

const deleteRepositorySchema = z
  .object({
    confirm: z
      .string()
      .max(300, 'The confirmation text is too long.')
      .min(1, CONFIRM_FIELD_MESSAGE),
  })
  .strict()

const pullRefSchema = z
  .string()
  .trim()
  .min(1, 'A branch name is required.')
  .max(255, 'The branch name is too long.')
  .refine(isSafePullRef, 'The branch name is not valid.')

const createPullSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'A pull request title is required.')
      .max(MAX_PULL_TITLE_LENGTH, `The title must be at most ${MAX_PULL_TITLE_LENGTH} characters.`),
    body: z
      .string()
      .max(MAX_PULL_BODY_LENGTH, `The description must be at most ${MAX_PULL_BODY_LENGTH} characters.`)
      .default(''),
    base: pullRefSchema,
    head: pullRefSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.base === value.head) {
      ctx.addIssue({
        code: 'custom',
        path: ['head'],
        message: 'The head branch must be different from the base branch.',
      })
    }
  })

type CreateRepositoryBody = z.infer<typeof createRepositorySchema>
type UpdateRepoSettingsBody = z.infer<typeof updateRepoSettingsSchema>
type DeleteRepositoryBody = z.infer<typeof deleteRepositorySchema>
type CreatePullBody = z.infer<typeof createPullSchema>

export function registerRepoManagementRoutes(app: FastifyInstance, services: Services): void {
  // ── GET /api/repos/owners ─────────────────────────────────────────────────
  app.get('/api/repos/owners', async (request, reply) => {
    const session = requireSession(request)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const rawOrgs = await fetchAllUserOrgs(client)

    const personalLogin = session.record.login
    const items: RepoOwner[] = [
      {
        login: personalLogin,
        type: 'user',
        avatarUrl: session.record.avatarUrl,
      },
    ]
    const seen = new Set<string>([personalLogin.toLowerCase()])

    // Dedupe case-insensitively in upstream order first (keeping the first
    // spelling), then present organizations alphabetically after the personal
    // owner.
    const orgs: RepoOwner[] = []
    for (const org of asArray<ForgejoOrganization>(rawOrgs)
      .map(toRepoOwnerFromOrg)
      .filter((owner): owner is RepoOwner => owner !== null)) {
      const key = org.login.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      orgs.push(org)
    }
    orgs.sort((left, right) => {
      const byLower = left.login.toLowerCase().localeCompare(right.login.toLowerCase())
      return byLower !== 0 ? byLower : left.login.localeCompare(right.login)
    })
    items.push(...orgs)

    const body: RepoOwnersResponse = {
      items,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── POST /api/repos ───────────────────────────────────────────────────────
  app.post('/api/repos', async (request, reply) => {
    const session = requireSession(request)
    const body = parseJsonBody<CreateRepositoryBody>(request, createRepositorySchema)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })

    const requestedOwner =
      body.owner === undefined ? session.record.login : assertOwnerName(body.owner)
    const isPersonal = requestedOwner.toLowerCase() === session.record.login.toLowerCase()

    let ownerLogin = session.record.login
    let ownerType: 'user' | 'organization' = 'user'
    if (!isPersonal) {
      const rawOrgs = await fetchAllUserOrgs(client)
      const match = asArray<ForgejoOrganization>(rawOrgs)
        .map(toRepoOwnerFromOrg)
        .find(
          (owner): owner is RepoOwner =>
            owner !== null && owner.login.toLowerCase() === requestedOwner.toLowerCase(),
        )
      if (match === undefined) {
        throw new ApiError(
          403,
          'owner_not_allowed',
          "You don't have permission to create repositories for that owner.",
        )
      }
      ownerLogin = match.login
      ownerType = 'organization'
    }

    const autoInit = body.autoInit ?? true
    const defaultBranch = body.defaultBranch ?? 'main'
    const payload: Record<string, unknown> = {
      name: body.name,
      private: body.private ?? true,
      auto_init: autoInit,
      default_branch: defaultBranch,
    }
    if (body.description !== undefined && body.description.length > 0) {
      payload.description = body.description
    }
    if (autoInit) payload.readme = 'Default'

    const path = isPersonal
      ? '/user/repos'
      : `/orgs/${encodePathSegment(ownerLogin)}/repos`
    let raw: ForgejoRepository
    try {
      raw = await client.post<ForgejoRepository>(path, payload)
    } catch (error) {
      throw mapCreateRepositoryError(error)
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo did not return the created repository.',
      )
    }

    const created: RepoSummary = toRepoSummary(raw, services.config, ownerType)
    reply.code(201)
    return created
  })

  // ── GET /api/repos/:owner/:repo/settings ──────────────────────────────────
  app.get('/api/repos/:owner/:repo/settings', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    const [rawRepo, rawBranches] = await Promise.all([
      client.get<ForgejoRepository>(base),
      fetchAllBranches(client, base).catch(() => [] as ForgejoBranch[]),
    ])
    if (typeof rawRepo !== 'object' || rawRepo === null) {
      throw upstreamRepositoryError()
    }

    const branches = asArray<ForgejoBranch>(rawBranches)
      .map(toRepoBranchSummary)
      .filter((branch): branch is NonNullable<typeof branch> => branch !== null)
    const response: RepoGeneralSettingsResponse = {
      settings: toRepoGeneralSettings(rawRepo),
      branches,
      generatedAt: new Date().toISOString(),
    }
    return response
  })

  // ── PATCH /api/repos/:owner/:repo/settings ────────────────────────────────
  app.patch('/api/repos/:owner/:repo/settings', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const body = parseJsonBody<UpdateRepoSettingsBody>(request, updateRepoSettingsSchema)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    const rawRepo = await client.get<ForgejoRepository>(base)
    if (typeof rawRepo !== 'object' || rawRepo === null) {
      throw upstreamRepositoryError()
    }
    if (rawRepo.permissions?.admin !== true) {
      throw new ApiError(
        403,
        'forbidden',
        'You need repository admin access to change these settings.',
      )
    }

    const payload: Record<string, unknown> = {}
    if (body.description !== undefined) {
      payload.description = body.description === null || body.description === '' ? '' : body.description
    }
    if (body.website !== undefined) {
      payload.website = body.website === null || body.website === '' ? '' : body.website
    }
    if (body.private !== undefined) payload.private = body.private
    if (body.archived !== undefined) payload.archived = body.archived
    if (body.hasIssues !== undefined) payload.has_issues = body.hasIssues
    if (body.hasPullRequests !== undefined) payload.has_pull_requests = body.hasPullRequests

    if (body.defaultBranch !== undefined) {
      // Forgejo silently ignores an unknown default_branch and returns 200, so
      // validate it against the current branch list before sending the PATCH.
      const rawBranches = await fetchAllBranches(client, base)
      const branches = asArray<ForgejoBranch>(rawBranches)
        .map(toRepoBranchSummary)
        .filter((branch): branch is NonNullable<typeof branch> => branch !== null)
      if (!branches.some((branch) => branch.name === body.defaultBranch)) {
        throw new ApiError(
          400,
          'validation_failed',
          'The default branch must be an existing branch.',
          { defaultBranch: DEFAULT_BRANCH_FIELD_MESSAGE },
        )
      }
      payload.default_branch = body.defaultBranch
    }

    let updatedRaw: ForgejoRepository
    try {
      updatedRaw = await client.patch<ForgejoRepository>(base, payload)
    } catch (error) {
      throw mapRepoSettingsError(error)
    }
    if (typeof updatedRaw !== 'object' || updatedRaw === null) {
      // Forgejo 17 returns the updated Repository; re-read if a proxy/build
      // returns an empty body so the response still reflects real state.
      const reread = await client.get<ForgejoRepository>(base)
      if (typeof reread !== 'object' || reread === null) throw upstreamRepositoryError()
      updatedRaw = reread
    }

    const rawBranchesAfter = await fetchAllBranches(client, base).catch(
      () => [] as ForgejoBranch[],
    )
    const branches = asArray<ForgejoBranch>(rawBranchesAfter)
      .map(toRepoBranchSummary)
      .filter((branch): branch is NonNullable<typeof branch> => branch !== null)
    const response: RepoGeneralSettingsResponse = {
      settings: toRepoGeneralSettings(updatedRaw),
      branches,
      generatedAt: new Date().toISOString(),
    }
    return response
  })

  // ── DELETE /api/repos/:owner/:repo ────────────────────────────────────────
  app.delete('/api/repos/:owner/:repo', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const body = parseJsonBody<DeleteRepositoryBody>(request, deleteRepositorySchema)
    reply.header('cache-control', 'no-store')

    const fullName = `${owner}/${repo}`
    // Repository paths are case-insensitive on Forgejo; the canonical
    // `full_name` shown in settings may differ from the URL casing. Compare
    // case-insensitively so a user typing what the settings page displays is
    // never rejected because of URL casing.
    if (body.confirm.toLowerCase() !== fullName.toLowerCase()) {
      throw new ApiError(
        400,
        'validation_failed',
        'The confirmation does not match the repository name.',
        { confirm: CONFIRM_FIELD_MESSAGE },
      )
    }

    const client = services.forgejo({ login: session.record.login })
    const rawRepo = await client.get<ForgejoRepository>(repoApiPath(owner, repo))
    if (typeof rawRepo !== 'object' || rawRepo === null) {
      throw upstreamRepositoryError()
    }
    if (rawRepo.permissions?.admin !== true) {
      throw new ApiError(
        403,
        'forbidden',
        'You need repository admin access to delete this repository.',
      )
    }

    try {
      await client.delete<unknown>(repoApiPath(owner, repo))
    } catch (error) {
      throw mapDeleteRepositoryError(error)
    }
    const response: DeleteRepositoryResponse = { deleted: true, fullName }
    return response
  })

  // ── GET /api/repos/:owner/:repo/commits ───────────────────────────────────
  app.get('/api/repos/:owner/:repo/commits', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const rawRef = readQueryString(request.query, 'ref')
    const requestedRef = rawRef === undefined ? undefined : assertGitRef(rawRef)
    const page = readPositiveIntQuery(request.query, 'page', {
      fallback: 1,
      max: MAX_COMMIT_PAGE,
    })
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: DEFAULT_COMMIT_LIMIT,
      max: MAX_COMMIT_LIMIT,
    })
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    let ref = requestedRef
    if (ref === undefined) {
      const rawRepo = await client.get<ForgejoRepository>(base)
      if (typeof rawRepo !== 'object' || rawRepo === null) throw upstreamRepositoryError()
      ref = nonEmptyString(rawRepo.default_branch) ?? 'main'
    }
    const resolvedRef = ref

    let result: ForgejoResponse<ForgejoCommitListItem[]>
    try {
      result = await client.getWithMeta<ForgejoCommitListItem[]>(`${base}/commits`, {
        sha: resolvedRef,
        page,
        limit,
        stat: true,
        verification: true,
      })
    } catch (error) {
      throw mapCommitListError(error)
    }

    const rawItems = asArray<ForgejoCommitListItem>(result.data)
    const items = rawItems
      .map((item) => toRepoCommitSummary(item, owner, repo))
      .filter((item): item is NonNullable<typeof item> => item !== null)
    const total = result.totalCount
    const hasMore = total !== null ? page * limit < total : rawItems.length === limit
    const response: RepoCommitListResponse = {
      ref: resolvedRef,
      items,
      page,
      perPage: limit,
      hasMore,
      total,
      generatedAt: new Date().toISOString(),
    }
    return response
  })

  // ── GET /api/repos/:owner/:repo/commits/:sha ──────────────────────────────
  app.get('/api/repos/:owner/:repo/commits/:sha', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const sha = readCommitSha(request.params)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    const [rawCommit, diff] = await Promise.all([
      client
        .get<ForgejoCommitListItem>(`${base}/git/commits/${encodeURIComponent(sha)}`)
        .catch((error: unknown) => {
          throw mapCommitDetailError(error)
        }),
      loadCommitDiff(client, base, sha),
    ])
    if (typeof rawCommit !== 'object' || rawCommit === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo returned an unexpected commit response.',
      )
    }
    const commit = toRepoCommitSummary(rawCommit, owner, repo)
    if (commit === null) {
      throw new ApiError(404, 'commit_not_found', 'The commit was not found.')
    }

    const response: RepoCommitDetailResponse = {
      commit,
      files: diff.files,
      changedFiles: toRepoChangedFiles(rawCommit.files),
      truncated: diff.truncated,
      generatedAt: new Date().toISOString(),
    }
    return response
  })

  // ── GET /api/repos/:owner/:repo/compare ───────────────────────────────────
  app.get('/api/repos/:owner/:repo/compare', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const rawBase = readQueryString(request.query, 'base')
    const rawHead = readQueryString(request.query, 'head')
    const requestedBase = rawBase === undefined ? undefined : assertGitRef(rawBase)
    const requestedHead = rawHead === undefined ? undefined : assertGitRef(rawHead)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const basePath = repoApiPath(owner, repo)

    const [rawRepo, rawBranches] = await Promise.all([
      client.get<ForgejoRepository>(basePath),
      fetchAllBranches(client, basePath),
    ])
    if (typeof rawRepo !== 'object' || rawRepo === null) {
      throw upstreamRepositoryError()
    }
    const branches = asArray<ForgejoBranch>(rawBranches)
      .map(toRepoBranchSummary)
      .filter((branch): branch is NonNullable<typeof branch> => branch !== null)

    const defaultBase = nonEmptyString(rawRepo.default_branch) ?? 'main'
    const baseRef = requestedBase ?? defaultBase
    const headRef =
      requestedHead ??
      branches.find((branch) => branch.name !== baseRef)?.name ??
      baseRef
    const shaFor = (name: string): string | null =>
      branches.find((branch) => branch.name === name)?.sha ?? null
    const baseSha = shaFor(baseRef)
    const headSha = shaFor(headRef)

    if (baseRef === headRef) {
      const response: RepoCompareResponse = {
        base: baseRef,
        head: headRef,
        baseSha,
        headSha,
        totalCommits: 0,
        commits: [],
        files: [],
        filesTruncated: false,
        existingPull: null,
        canOpenPullRequest: false,
        blockedReason: 'Choose two different branches to compare.',
        generatedAt: new Date().toISOString(),
      }
      return response
    }

    // The compare API only accepts `<base>...<head>`; each ref must be
    // percent-encoded so slash branches survive (verified against Forgejo 17).
    const comparePath = `${basePath}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(headRef)}`
    const [rawCompare, rawOpenPulls] = await Promise.all([
      client.get<ForgejoCompare>(comparePath).catch((error: unknown) => {
        throw mapCompareError(error)
      }),
      client
        .get<ForgejoPullRequest[]>(`${basePath}/pulls`, {
          state: 'open',
          base: baseRef,
          head: headRef,
          limit: 50,
        })
        .catch(() => [] as ForgejoPullRequest[]),
    ])
    if (typeof rawCompare !== 'object' || rawCompare === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo returned an unexpected comparison response.',
      )
    }

    const rawCommits = asArray<ForgejoCommitListItem>(rawCompare.commits)
    const commits = rawCommits
      .map((item) => toRepoCommitSummary(item, owner, repo))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, MAX_COMPARE_COMMITS)
    const { files, filesTruncated } = await resolveCompareFiles(
      client,
      basePath,
      baseRef,
      headRef,
      rawCompare.files,
    )
    const totalCommits =
      typeof rawCompare.total_commits === 'number' &&
      Number.isFinite(rawCompare.total_commits) &&
      rawCompare.total_commits >= 0
        ? Math.trunc(rawCompare.total_commits)
        : rawCommits.length
    const existingPull = findExistingPull(rawOpenPulls, owner, repo, baseRef, headRef)

    let blockedReason: string | null = null
    if (rawRepo.archived === true) {
      blockedReason = 'This repository is archived. Unarchive it before opening a pull request.'
    } else if (rawRepo.has_pull_requests === false) {
      blockedReason = 'Pull requests are disabled for this repository.'
    } else if (totalCommits === 0) {
      blockedReason = 'No commits between base and head.'
    } else if (existingPull !== null) {
      blockedReason = 'A pull request already exists for these branches.'
    }
    const canOpenPullRequest =
      baseRef !== headRef &&
      totalCommits > 0 &&
      rawRepo.archived !== true &&
      rawRepo.has_pull_requests !== false &&
      existingPull === null

    const response: RepoCompareResponse = {
      base: baseRef,
      head: headRef,
      baseSha,
      headSha,
      totalCommits,
      commits,
      files,
      filesTruncated,
      existingPull,
      canOpenPullRequest,
      blockedReason,
      generatedAt: new Date().toISOString(),
    }
    return response
  })

  // ── POST /api/repos/:owner/:repo/pulls ────────────────────────────────────
  app.post('/api/repos/:owner/:repo/pulls', async (request, reply) => {
    const session = requireSession(request)
    const { owner, repo } = readRepoParams(request.params)
    const body = parseJsonBody<CreatePullBody>(request, createPullSchema)
    // The zod refinements already enforce the safe shape; assertGitRef is the
    // shared authority for interpolation into the upstream path/body as well.
    assertGitRef(body.base)
    assertGitRef(body.head)
    reply.header('cache-control', 'no-store')
    const client = services.forgejo({ login: session.record.login })
    const base = repoApiPath(owner, repo)

    const payload: ForgejoCreatePullRequestOption = {
      title: body.title,
      body: body.body,
      base: body.base,
      head: body.head,
    }
    let created: ForgejoPullRequest
    try {
      created = await client.post<ForgejoPullRequest>(`${base}/pulls`, payload)
    } catch (error) {
      throw mapCreatePullError(error)
    }
    const number =
      typeof created === 'object' &&
      created !== null &&
      typeof created.number === 'number' &&
      Number.isSafeInteger(created.number) &&
      created.number > 0
        ? created.number
        : null
    if (number === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo did not return the new pull request.',
      )
    }

    const detail: PullRequestDetail = await loadPullDetail(services, client, owner, repo, number)
    reply.code(201)
    return detail
  })
}

// ── Shared helpers ──────────────────────────────────────────────────────────

function upstreamRepositoryError(): ApiError {
  return new ApiError(
    502,
    'upstream_invalid_response',
    'Forgejo returned an unexpected repository response.',
  )
}

function readCommitSha(params: unknown): string {
  const value = readParam(params, 'sha')
  if (value === undefined || !COMMIT_SHA_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_commit', 'The commit SHA is not valid.')
  }
  return value
}

async function loadCommitDiff(
  client: ForgejoClient,
  base: string,
  sha: string,
): Promise<{ files: PullRequestDetail['files']; truncated: boolean }> {
  try {
    const response = await client.getTextCapped(
      `${base}/git/commits/${encodeURIComponent(sha)}.diff`,
      undefined,
      MAX_DIFF_TEXT_BYTES,
    )
    return { files: parseUnifiedDiff(response.text).files, truncated: response.truncated }
  } catch {
    // Diff rendering is a degraded path: commit metadata still renders.
    return { files: [], truncated: false }
  }
}


/**
 * Compare files are reported once per commit; a path changed by several
 * commits appears repeatedly. For duplicated paths, resolve the net change
 * against base/head existence (bounded lookups) instead of guessing from a
 * priority order. Single-entry paths keep Forgejo's status. When the lookup
 * fails or is capped, fall back to a documented priority heuristic.
 */
const COMPARE_STATUS_FALLBACK_PRIORITY: Record<RepoCommitFileStatus, number> = {
  added: 6,
  deleted: 5,
  renamed: 4,
  copied: 3,
  modified: 2,
  changed: 1,
  unknown: 0,
}

function pickCompareStatusFallback(statuses: readonly RepoCommitFileStatus[]): RepoCommitFileStatus {
  let best: RepoCommitFileStatus = statuses[0] ?? 'unknown'
  for (const status of statuses) {
    if (COMPARE_STATUS_FALLBACK_PRIORITY[status] > COMPARE_STATUS_FALLBACK_PRIORITY[best]) best = status
  }
  return best
}

async function resolveCompareFiles(
  client: ForgejoClient,
  basePath: string,
  baseRef: string,
  headRef: string,
  rawFiles: unknown,
): Promise<{ files: RepoCompareFile[]; filesTruncated: boolean }> {
  const groups = new Map<string, RepoCommitFileStatus[]>()
  for (const file of asArray<ForgejoCommitFile>(rawFiles)) {
    const path = nonEmptyString(file?.filename)
    if (path === null) continue
    const status = normalizeCommitFileStatus(file?.status)
    const existing = groups.get(path)
    if (existing === undefined) groups.set(path, [status])
    else existing.push(status)
  }

  const duplicatePaths = [...groups.entries()]
    .filter(([, statuses]) => statuses.length > 1)
    .map(([path]) => path)
    .slice(0, MAX_COMPARE_STATUS_LOOKUPS)
  const existence = new Map<string, { base: boolean; head: boolean }>()
  await mapWithConcurrency(duplicatePaths, 4, async (path) => {
    const encoded = encodeRepoPath(path)
    const check = async (ref: string): Promise<boolean | null> => {
      try {
        await client.get<unknown>(`${basePath}/contents/${encoded}`, { ref })
        return true
      } catch (error) {
        // 404 = absent at that ref; any other failure leaves the status
        // unresolved and falls back to the priority heuristic.
        return error instanceof ForgejoHttpError && error.status === 404 ? false : null
      }
    }
    const [baseExists, headExists] = await Promise.all([check(baseRef), check(headRef)])
    if (baseExists !== null && headExists !== null) {
      existence.set(path, { base: baseExists, head: headExists })
    }
  })

  const mapped: RepoCompareFile[] = []
  for (const [path, statuses] of groups) {
    let status = statuses[0] ?? 'unknown'
    if (statuses.length > 1) {
      const exists = existence.get(path)
      if (exists !== undefined) {
        if (!exists.base && !exists.head) continue // added then removed: net no file
        if (!exists.base && exists.head) {
          status = statuses.includes('renamed')
            ? 'renamed'
            : statuses.includes('copied')
              ? 'copied'
              : 'added'
        } else if (exists.base && !exists.head) {
          status = 'deleted'
        } else {
          status = statuses.includes('renamed')
            ? 'renamed'
            : statuses.includes('copied')
              ? 'copied'
              : 'modified'
        }
      } else {
        status = pickCompareStatusFallback(statuses)
      }
    }
    mapped.push({ path, status })
  }
  return {
    files: mapped.slice(0, MAX_COMPARE_FILES),
    filesTruncated: mapped.length > MAX_COMPARE_FILES,
  }
}

function findExistingPull(
  rawPulls: unknown,
  owner: string,
  repo: string,
  baseRef: string,
  headRef: string,
): RepoCompareExistingPull | null {
  const targetFullName = `${owner}/${repo}`.toLowerCase()
  for (const pull of asArray<ForgejoPullRequest>(rawPulls)) {
    if (nonEmptyString(pull.head?.ref) !== headRef) continue
    if (nonEmptyString(pull.base?.ref) !== baseRef) continue
    // Forgejo's `head` filter matches branch names across repositories, so a
    // fork PR (`other/feature` -> `main`) must not be mistaken for this
    // repository's own `feature` -> `main` PR. Prefer the canonical head repo
    // identity when the upstream payload includes it.
    const headOwner = nonEmptyString(pull.head?.repo?.owner?.login)
    const headRepoName = nonEmptyString(pull.head?.repo?.name)
    const headFullName =
      nonEmptyString(pull.head?.repo?.full_name) ??
      (headOwner !== null && headRepoName !== null ? `${headOwner}/${headRepoName}` : null)
    if (headFullName !== null && headFullName.toLowerCase() !== targetFullName) continue
    const number =
      typeof pull.number === 'number' && Number.isSafeInteger(pull.number) && pull.number > 0
        ? pull.number
        : null
    if (number === null) continue
    return {
      number,
      title: nonEmptyString(pull.title) ?? 'Untitled pull request',
      state: 'open',
      href: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${number}`,
    }
  }
  return null
}

/** Trim, collapse control characters and bound an upstream error message. */
function safeUpstreamMessage(error: ForgejoHttpError, fallback: string): string {
  const cleaned = error.upstreamMessage
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length === 0) return fallback
  return cleaned.length > MAX_UPSTREAM_MESSAGE_LENGTH
    ? `${cleaned.slice(0, MAX_UPSTREAM_MESSAGE_LENGTH)}...`
    : cleaned
}

function mapCreateRepositoryError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    if (error.status === 409) {
      return new ApiError(
        409,
        'repo_exists',
        'A repository with this name already exists for that owner.',
        undefined,
        error.status,
      )
    }
    if (error.status === 422 || error.status === 400) {
      const upstream = error.upstreamMessage.trim()
      if (/\bname\b/i.test(upstream)) {
        return new ApiError(
          422,
          'validation_failed',
          `${NAME_FIELD_MESSAGE} ${REPO_NAME_MESSAGE}`,
          { name: REPO_NAME_MESSAGE },
          error.status,
        )
      }
      return new ApiError(
        422,
        'validation_failed',
        safeUpstreamMessage(
          error,
          'The repository could not be created. Check the name and settings.',
        ),
        undefined,
        error.status,
      )
    }
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        "You don't have permission to create repositories for that owner.",
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(404, 'not_found', 'The repository owner was not found.', undefined, error.status)
    }
  }
  return toApiError(error)
}

function mapRepoSettingsError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        'You do not have permission to change these settings.',
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(404, 'not_found', 'The repository was not found.', undefined, error.status)
    }
    if (error.status === 422 || error.status === 400) {
      return new ApiError(
        422,
        'validation_failed',
        safeUpstreamMessage(error, 'Some settings were rejected by Forgejo.'),
        undefined,
        error.status,
      )
    }
  }
  return toApiError(error)
}

function mapDeleteRepositoryError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        'You need repository admin access to delete this repository.',
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(404, 'not_found', 'The repository was not found.', undefined, error.status)
    }
  }
  return toApiError(error)
}

function mapCommitListError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError && (error.status === 404 || error.status === 422)) {
    return new ApiError(
      404,
      'not_found',
      'The selected branch or ref was not found.',
      undefined,
      error.status,
    )
  }
  return toApiError(error)
}

function mapCommitDetailError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    if (error.status === 404) {
      return new ApiError(404, 'commit_not_found', 'The commit was not found.', undefined, error.status)
    }
    if (error.status === 400 || error.status === 422) {
      return new ApiError(400, 'invalid_commit', 'The commit SHA is not valid.', undefined, error.status)
    }
  }
  return toApiError(error)
}

function mapCompareError(error: unknown): ApiError {
  if (
    error instanceof ForgejoHttpError &&
    (error.status === 400 || error.status === 404 || error.status === 422)
  ) {
    return new ApiError(
      404,
      'not_found',
      'The selected branch or ref was not found.',
      undefined,
      error.status,
    )
  }
  return toApiError(error)
}

function mapCreatePullError(error: unknown): ApiError {
  if (error instanceof ForgejoHttpError) {
    if (error.status === 409) {
      return new ApiError(
        409,
        'pull_request_exists',
        'A pull request already exists for these branches.',
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(
        404,
        'not_found',
        'The base or head branch was not found.',
        undefined,
        error.status,
      )
    }
    if (error.status === 422 || error.status === 400) {
      return new ApiError(
        422,
        'validation_failed',
        safeUpstreamMessage(error, 'Forgejo rejected the pull request.'),
        undefined,
        error.status,
      )
    }
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        'You do not have permission to open a pull request in this repository.',
        undefined,
        error.status,
      )
    }
  }
  return toApiError(error)
}
