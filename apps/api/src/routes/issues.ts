import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type {
  IssueComment,
  IssueDetail,
  IssueLabelOption,
  IssueListResponse,
  IssueMilestoneOption,
  IssueSummary,
} from '@forgelite/shared'
import type { Services } from '../context.js'
import { requireSession } from '../plugins/session.js'
import { ApiError, toApiError } from '../errors.js'
import { TimedCache } from '../lib/cache.js'
import {
  readParam,
  readPositiveIntQuery,
  readQueryString,
  readRepoParams,
  repoApiPath,
} from '../lib/validation.js'
import { ForgejoHttpError, type ForgejoClient, type ForgejoQueryValue } from '../forgejo/client.js'
import {
  asIssueArray,
  asUnknownArray,
  isPullRequestIssue,
  toIssueComment,
  toIssueDetail,
  toIssueLabelOption,
  toIssueMilestoneOption,
  toIssueSummary,
  type ForgejoIssue,
  type ForgejoIssueMilestone,
} from '../forgejo/issue-mappers.js'
import type { ForgejoIssueComment, ForgejoLabel } from '../forgejo/types.js'

/**
 * Issue routes (phase 3).
 *
 * Everything runs as the signed-in user's Forgejo identity through the BFF's
 * reverse-proxy client; no browser cookie, inbound header or OAuth token is
 * ever forwarded. Forgejo stays the permission authority: its 401/403/404 are
 * normalized by the shared error contract instead of being second-guessed.
 *
 * List counts are the exact `X-Total-Count` values for the (optionally filtered)
 * open/closed issue sets and are cached per repository + filter for a few
 * seconds to absorb tab switching. Issue-list responses may include pull
 * requests (Forgejo's endpoint is shared); those are filtered out so the shared
 * `IssueSummary` contract stays truthful.
 *
 * Metadata editing (`PATCH .../issues/:number/metadata`) exposes the repository
 * label/milestone catalogues through bounded, paginated reads. Every requested
 * label (name or numeric id) and non-null milestone id is checked against this
 * repository's catalogue before any write, so foreign/unknown ids are a 400
 * instead of a silent upstream no-op or a cross-repository assignment. Omitted
 * fields are never touched, and when labels plus issue fields are both updated
 * the labels are snapshotted and restored best-effort if the second write fails.
 */

const DEFAULT_LIST_LIMIT = 30
const MAX_LIST_LIMIT = 100
const MAX_LIST_PAGE = 1_000
const DETAIL_COMMENTS_LIMIT = 100
const COUNTS_CACHE_TTL_MS = 20_000
const COUNTS_CACHE_MAX_REPOS = 500

const MAX_TITLE_LENGTH = 255
const MAX_BODY_LENGTH = 20_000
const MAX_QUERY_FILTER_LENGTH = 200
const MAX_LABELS_FILTER_LENGTH = 500
const MAX_LABEL_NAME_LENGTH = 100

const LIST_STATES = new Set(['open', 'closed', 'all'])

// ── Metadata catalogue bounds ───────────────────────────────────────────────
/** Forgejo's default response cap is 50 items per page. */
const CATALOGUE_PAGE_SIZE = 50
/** Hard bound on catalogue pages scanned; labels/milestones never fan out further. */
const MAX_CATALOGUE_PAGES = 4
/** Default/maximum number of labels returned by `GET .../labels`. */
const MAX_LABEL_OPTIONS = 100
/** Name resolution scans the same bounded catalogue (larger than the list cap). */
const RESOLVE_LABEL_CATALOGUE_LIMIT = MAX_CATALOGUE_PAGES * CATALOGUE_PAGE_SIZE
/** Hard cap for the milestone catalogue. */
const MAX_MILESTONE_OPTIONS = 100
const MAX_LABELS_PER_UPDATE = 50
const MAX_ASSIGNEES_PER_UPDATE = 20
const MAX_ASSIGNEE_LOGIN_LENGTH = 100
const ASSIGNEE_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MILESTONE_STATES = new Set(['open', 'closed', 'all'])

const createIssueSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'An issue title is required.')
    .max(MAX_TITLE_LENGTH, `The issue title must be at most ${MAX_TITLE_LENGTH} characters.`),
  body: z
    .string()
    .max(MAX_BODY_LENGTH, `The issue body must be at most ${MAX_BODY_LENGTH} characters.`)
    .default(''),
})

const createCommentSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'A comment body is required.')
    .max(MAX_BODY_LENGTH, `The comment must be at most ${MAX_BODY_LENGTH} characters.`),
})

const editStateSchema = z.object({
  state: z.enum(['open', 'closed']),
})

/**
 * Partial issue-metadata update. Every field is optional and an omitted field
 * is left untouched (`labels: []`/`assignees: []` clear, `milestone: null`
 * clears the milestone). Label entries may be names or numeric ids; names are
 * resolved against the repository label catalogue. Arrays are bounded and
 * deduplicated before any upstream write.
 */
const patchMetadataSchema = z
  .object({
    labels: z
      .array(z.union([z.string(), z.number()]))
      .max(MAX_LABELS_PER_UPDATE, `An issue can have at most ${MAX_LABELS_PER_UPDATE} labels.`)
      .optional(),
    assignees: z
      .array(
        z
          .string()
          .trim()
          .min(1, 'An assignee login is required.')
          .max(MAX_ASSIGNEE_LOGIN_LENGTH)
          .regex(ASSIGNEE_LOGIN_PATTERN, 'The assignee login is not valid.'),
      )
      .max(MAX_ASSIGNEES_PER_UPDATE, `At most ${MAX_ASSIGNEES_PER_UPDATE} assignees are allowed.`)
      .optional(),
    milestone: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.labels === undefined &&
      value.assignees === undefined &&
      value.milestone === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: 'At least one of "labels", "assignees" or "milestone" must be provided.',
      })
    }
  })

type CreateIssueBody = z.infer<typeof createIssueSchema>
type CreateCommentBody = z.infer<typeof createCommentSchema>
type EditStateBody = z.infer<typeof editStateSchema>
type PatchMetadataBody = z.infer<typeof patchMetadataSchema>

interface IssueCounts {
  open: number
  closed: number
}

export function registerIssueRoutes(app: FastifyInstance, services: Services): void {
  const countsCache = new TimedCache<IssueCounts>(COUNTS_CACHE_TTL_MS, COUNTS_CACHE_MAX_REPOS)

  // ── GET /api/repos/:owner/:repo/labels ─────────────────────────────────────
  app.get('/api/repos/:owner/:repo/labels', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: MAX_LABEL_OPTIONS,
      max: MAX_LABEL_OPTIONS,
    })

    const body: IssueLabelOption[] = await loadLabelCatalogue(
      client,
      repoApiPath(owner, repo),
      limit,
    )
    return body
  })

  // ── GET /api/repos/:owner/:repo/milestones ─────────────────────────────────
  app.get('/api/repos/:owner/:repo/milestones', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const state = readMilestoneState(request.query)

    const body: IssueMilestoneOption[] = await loadMilestoneCatalogue(
      client,
      repoApiPath(owner, repo),
      state,
      MAX_MILESTONE_OPTIONS,
    )
    return body
  })

  // ── GET /api/repos/:owner/:repo/issues ─────────────────────────────────────
  app.get('/api/repos/:owner/:repo/issues', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const state = readListState(request.query)
    const page = readPositiveIntQuery(request.query, 'page', { fallback: 1, max: MAX_LIST_PAGE })
    const limit = readPositiveIntQuery(request.query, 'limit', {
      fallback: DEFAULT_LIST_LIMIT,
      max: MAX_LIST_LIMIT,
    })
    const q = readSearchFilter(request.query)
    const labels = readLabelsFilter(request.query)
    const base = repoApiPath(owner, repo)

    const listQuery: Record<string, ForgejoQueryValue> = {
      state,
      // Forgejo's issue endpoint doubles as an issue+PR list; restrict it.
      type: 'issues',
      page,
      limit,
    }
    if (q !== undefined) listQuery.q = q
    if (labels !== undefined) listQuery.labels = labels

    const [list, counts] = await Promise.all([
      client.getWithMeta<unknown>(`${base}/issues`, listQuery),
      loadIssueCounts(client, base, owner, repo, q, labels, countsCache, session.record.login),
    ])

    const items: IssueSummary[] = []
    for (const raw of asIssueArray(list.data)) {
      if (isPullRequestIssue(raw)) continue
      const summary = toIssueSummary(raw)
      if (summary.number > 0) items.push(summary)
    }

    const body: IssueListResponse = {
      items,
      counts,
      generatedAt: new Date().toISOString(),
    }
    return body
  })

  // ── GET /api/repos/:owner/:repo/issues/:number ─────────────────────────────
  app.get('/api/repos/:owner/:repo/issues/:number', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    return loadIssueDetail(client, owner, repo, number)
  })

  // ── POST /api/repos/:owner/:repo/issues ────────────────────────────────────
  app.post('/api/repos/:owner/:repo/issues', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const body = parseJsonBody<CreateIssueBody>(request, createIssueSchema)

    let created: unknown
    try {
      created = await client.post<ForgejoIssue>(`${repoApiPath(owner, repo)}/issues`, {
        title: body.title,
        body: body.body,
      })
    } catch (error) {
      throw mapIssueWriteError(error, 'The issue could not be created.')
    }

    // The create response is already the full issue resource; comments cannot
    // exist yet, so there is nothing extra to read back.
    const detail = toIssueDetail(created, [])
    if (detail === null) {
      throw new ApiError(
        502,
        'upstream_invalid_response',
        'Forgejo created the issue but returned an unreadable response. Reload the issue list.',
      )
    }
    return detail
  })

  // ── POST /api/repos/:owner/:repo/issues/:number/comments ──────────────────
  app.post('/api/repos/:owner/:repo/issues/:number/comments', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    const body = parseJsonBody<CreateCommentBody>(request, createCommentSchema)

    let created: ForgejoIssueComment | null = null
    try {
      created = await client.post<ForgejoIssueComment>(
        `${repoApiPath(owner, repo)}/issues/${number}/comments`,
        { body: body.body },
      )
    } catch (error) {
      throw mapIssueWriteError(error, 'The comment could not be posted.')
    }

    // Real author metadata comes from Forgejo's response; if a build omits the
    // body, fall back to the verified session identity instead of inventing one.
    if (typeof created === 'object' && created !== null) {
      return toIssueComment(created)
    }
    const response: IssueComment = {
      id: 0,
      author: {
        login: session.record.login,
        name: session.record.name,
        avatarUrl: session.record.avatarUrl,
      },
      body: body.body,
      createdAt: new Date().toISOString(),
    }
    return response
  })

  // ── PATCH /api/repos/:owner/:repo/issues/:number ──────────────────────────
  app.patch('/api/repos/:owner/:repo/issues/:number', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    const body = parseJsonBody<EditStateBody>(request, editStateSchema)

    try {
      await client.patch<unknown>(`${repoApiPath(owner, repo)}/issues/${number}`, {
        state: body.state,
      })
    } catch (error) {
      throw mapIssueWriteError(error, 'The issue state could not be changed.')
    }

    // Return the refreshed detail so the SPA can reconcile comments, state and
    // the state reason without a second round trip.
    return loadIssueDetail(client, owner, repo, number)
  })

  // ── PATCH /api/repos/:owner/:repo/issues/:number/metadata ──────────────────
  /**
   * Partial metadata update: labels, assignees and milestone are independent
   * and an omitted field is never touched.
   *
   * Ownership is enforced before any write: every requested label (name *and*
   * numeric id) must exist in this repository's label catalogue, and a non-null
   * milestone id must exist in its milestone catalogue. That prevents attaching
   * a foreign repository's label/milestone and turns a mistyped numeric id into
   * a 400 instead of a silent upstream no-op.
   *
   * When both halves are requested, Forgejo has no combined transaction across
   * its labels endpoint and issue edit endpoint. The BFF snapshots the issue's
   * current labels, writes labels first, then edits the issue; if the issue
   * edit fails, the label snapshot is restored best-effort so the caller does
   * not receive a silently half-applied update. If that compensation also
   * fails, the original error is still returned and the failure is logged
   * server-side (a true atomic update is impossible through the upstream API).
   */
  app.patch('/api/repos/:owner/:repo/issues/:number/metadata', async (request) => {
    const session = requireSession(request)
    const client = services.forgejo({ login: session.record.login })
    const { owner, repo } = readRepoParams(request.params)
    const number = readIssueNumber(request.params)
    const body = parseJsonBody<PatchMetadataBody>(request, patchMetadataSchema)
    const base = repoApiPath(owner, repo)

    // Pure body normalization happens before any network call: a request that
    // fails schema validation can never mutate the issue.
    const editPayload: Record<string, unknown> = {}
    if (body.assignees !== undefined) editPayload.assignees = dedupeAssignees(body.assignees)
    if (body.milestone !== undefined) {
      // Forgejo clears a milestone when the id is 0 (the API field is not
      // nullable); the ForgeLite contract uses `null` for "clear".
      editPayload.milestone = body.milestone === null ? 0 : body.milestone
    }

    // Ownership validation runs before any write. The label and milestone
    // catalogue reads are independent, so they run in parallel.
    const milestoneId = typeof body.milestone === 'number' ? body.milestone : null
    const [resolvedLabelIds] = await Promise.all([
      body.labels !== undefined ? resolveLabelIds(client, base, body.labels) : Promise.resolve(undefined),
      milestoneId !== null ? assertMilestoneExists(client, base, milestoneId) : Promise.resolve(),
    ])

    const hasLabelWrite = resolvedLabelIds !== undefined
    const hasIssueEdit = Object.keys(editPayload).length > 0

    if (hasLabelWrite && hasIssueEdit) {
      // Snapshot for the compensating write; a failure here happens before any
      // mutation, so the caller gets a clean error and unchanged metadata.
      const originalLabelIds = await loadIssueLabelIds(client, base, number)
      await writeIssueLabels(client, base, number, resolvedLabelIds)
      try {
        await writeIssueEdit(client, base, number, editPayload)
      } catch (error) {
        try {
          await client.put<unknown>(`${base}/issues/${number}/labels`, {
            labels: originalLabelIds,
          })
        } catch (rollbackError) {
          request.log.error(
            { err: rollbackError, owner, repo, issue: number },
            'issue metadata rollback failed; labels may differ from the pre-update state',
          )
        }
        throw error
      }
    } else if (hasLabelWrite) {
      await writeIssueLabels(client, base, number, resolvedLabelIds)
    } else if (hasIssueEdit) {
      await writeIssueEdit(client, base, number, editPayload)
    }

    return loadIssueDetail(client, owner, repo, number)
  })
}

// ── Detail assembly ────────────────────────────────────────────────────────

/**
 * Read one issue plus its comments. The issue resource is a hard dependency;
 * the comment list is best-effort so a restricted/failing comments API never
 * blanks the issue detail (only the conversation degrades).
 */
export async function loadIssueDetail(
  client: ForgejoClient,
  owner: string,
  repo: string,
  number: number,
): Promise<IssueDetail> {
  const base = repoApiPath(owner, repo)
  const raw = await client.get<unknown>(`${base}/issues/${number}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ApiError(404, 'not_found', 'The requested issue was not found.')
  }

  const commentsRaw = await client
    .get<unknown>(`${base}/issues/${number}/comments`, { limit: DETAIL_COMMENTS_LIMIT })
    .catch(() => [] as unknown[])

  const detail = toIssueDetail(raw, commentsRaw)
  if (detail === null || detail.number <= 0) {
    throw new ApiError(404, 'not_found', 'The requested issue was not found.')
  }
  return detail
}

async function loadIssueCounts(
  client: ForgejoClient,
  base: string,
  owner: string,
  repo: string,
  q: string | undefined,
  labels: string | undefined,
  cache: TimedCache<IssueCounts>,
  viewerLogin: string,
): Promise<IssueCounts> {
  // Counts can depend on the viewer's repository permissions; never share a
  // cache entry across identities even when the path and filters match.
  const cacheKey = `${viewerLogin.toLowerCase()}|${owner}/${repo}|${q ?? ''}|${labels ?? ''}`.toLowerCase()
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const baseQuery: Record<string, ForgejoQueryValue> = { type: 'issues', limit: 1, page: 1 }
  if (q !== undefined) baseQuery.q = q
  if (labels !== undefined) baseQuery.labels = labels

  const [open, closed] = await Promise.all([
    client.getWithMeta<unknown>(`${base}/issues`, { ...baseQuery, state: 'open' }),
    client.getWithMeta<unknown>(`${base}/issues`, { ...baseQuery, state: 'closed' }),
  ])

  // `X-Total-Count` is the exact server-side total; the 1-item payload is only
  // a fallback for proxies that strip the header.
  const counts: IssueCounts = {
    open: open.totalCount ?? asIssueArray(open.data).length,
    closed: closed.totalCount ?? asIssueArray(closed.data).length,
  }
  cache.set(cacheKey, counts)
  return counts
}

// ── Metadata catalogues & label resolution ─────────────────────────────────

/**
 * Bounded catalogue scan. Forgejo caps a response at 50 items, so a catalogue
 * larger than that needs pagination; the scan stops at `maxItems` and at
 * `MAX_CATALOGUE_PAGES` so a huge label/milestone set can never fan out
 * unboundedly (spec 5.11).
 */
async function loadBoundedCatalogue<T>(
  client: ForgejoClient,
  path: string,
  query: Record<string, ForgejoQueryValue>,
  maxItems: number,
  map: (raw: unknown) => T | null,
): Promise<T[]> {
  const pageSize = Math.max(1, Math.min(CATALOGUE_PAGE_SIZE, maxItems))
  const maxPages = Math.min(MAX_CATALOGUE_PAGES, Math.ceil(maxItems / pageSize))
  const items: T[] = []
  let fetched = 0
  let total: number | null = null

  for (let page = 1; page <= maxPages && items.length < maxItems; page += 1) {
    const response = await client.getWithMeta<unknown>(path, { ...query, page, limit: pageSize })
    const batch = asUnknownArray(response.data)
    if (batch.length === 0) break

    for (const raw of batch) {
      if (items.length >= maxItems) break
      const mapped = map(raw)
      if (mapped !== null) items.push(mapped)
    }

    fetched += batch.length
    // The page-size stop condition holds even when Forgejo caps the requested
    // `limit`; the total header avoids a needless extra request when present.
    if (batch.length < pageSize) break
    if (total === null) total = response.totalCount
    if (total !== null && fetched >= total) break
  }
  return items
}

async function loadLabelCatalogue(
  client: ForgejoClient,
  base: string,
  maxItems: number,
): Promise<IssueLabelOption[]> {
  return loadBoundedCatalogue<IssueLabelOption>(client, `${base}/labels`, {}, maxItems, (raw) =>
    typeof raw === 'object' && raw !== null ? toIssueLabelOption(raw as ForgejoLabel) : null,
  )
}

async function loadMilestoneCatalogue(
  client: ForgejoClient,
  base: string,
  state: 'open' | 'closed' | 'all',
  maxItems: number,
): Promise<IssueMilestoneOption[]> {
  const query: Record<string, ForgejoQueryValue> = {}
  // Forgejo's default is unfiltered ("all"); forward explicit states only.
  if (state !== 'all') query.state = state
  return loadBoundedCatalogue<IssueMilestoneOption>(
    client,
    `${base}/milestones`,
    query,
    maxItems,
    (raw) =>
      typeof raw === 'object' && raw !== null
        ? toIssueMilestoneOption(raw as ForgejoIssueMilestone)
        : null,
  )
}

/**
 * Resolve the requested labels to Forgejo label ids.
 *
 * - numeric entries are validated as positive integers and de-duplicated;
 * - string entries are looked up case-insensitively in the bounded repository
 *   catalogue;
 * - every requested label (numeric id *and* name) must be present in this
 *   repository's catalogue. A foreign/unknown id is therefore a 400 instead of
 *   a silent upstream no-op (`GetLabelsByIDs` drops unknown ids), and a caller
 *   can never attach another repository's label.
 * - duplicates (by id or case-insensitive name) collapse to a single id.
 *
 * The catalogue is a bounded scan (RESOLVE_LABEL_CATALOGUE_LIMIT); a repository
 * with more labels than that treats entries beyond the bound as unknown rather
 * than guessing.
 */
async function resolveLabelIds(
  client: ForgejoClient,
  base: string,
  labels: ReadonlyArray<string | number>,
): Promise<number[]> {
  if (labels.length === 0) return []

  const requestedIds: number[] = []
  const seenRequestedIds = new Set<number>()
  const names: string[] = []

  for (const entry of labels) {
    if (typeof entry === 'number') {
      if (!Number.isSafeInteger(entry) || entry <= 0) {
        throw invalidLabelsError('Label ids must be positive whole numbers.')
      }
      if (!seenRequestedIds.has(entry)) {
        seenRequestedIds.add(entry)
        requestedIds.push(entry)
      }
      continue
    }

    const name = entry.trim()
    if (name.length === 0) {
      throw invalidLabelsError('Label names must not be empty.')
    }
    if (name.length > MAX_LABEL_NAME_LENGTH) {
      throw invalidLabelsError(`Label names must be at most ${MAX_LABEL_NAME_LENGTH} characters.`)
    }
    names.push(name)
  }

  const catalogue = await loadLabelCatalogue(client, base, RESOLVE_LABEL_CATALOGUE_LIMIT)
  const idSet = new Set(catalogue.map((label) => label.id))
  const idByName = new Map<string, number>()
  for (const label of catalogue) {
    const key = label.name.toLowerCase()
    if (!idByName.has(key)) idByName.set(key, label.id)
  }

  const ids: number[] = []
  const seenIds = new Set<number>()
  const unknown: string[] = []

  // Numeric ids are checked against the same catalogue as names: Forgejo would
  // otherwise silently discard an id that belongs to a different repository.
  for (const id of requestedIds) {
    if (!idSet.has(id)) {
      unknown.push(`#${id}`)
      continue
    }
    if (!seenIds.has(id)) {
      seenIds.add(id)
      ids.push(id)
    }
  }

  const seenNames = new Set<string>()
  for (const name of names) {
    const key = name.toLowerCase()
    if (seenNames.has(key)) continue
    seenNames.add(key)
    const id = idByName.get(key)
    if (id === undefined) {
      unknown.push(`"${name}"`)
      continue
    }
    if (!seenIds.has(id)) {
      seenIds.add(id)
      ids.push(id)
    }
  }

  if (unknown.length > 0) {
    const shown = unknown.slice(0, 5).join(', ')
    const suffix = unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''
    throw invalidLabelsError(
      `Unknown label${unknown.length === 1 ? '' : 's'} in this repository: ${shown}${suffix}.`,
    )
  }
  return ids
}

/**
 * Reject a non-null milestone id that does not belong to this repository.
 * The catalogue is read across all states (closed milestones remain valid
 * assignments) and is a bounded scan; ids beyond the bound are treated as
 * unknown rather than guessed. `null` (clear) never calls this.
 */
async function assertMilestoneExists(
  client: ForgejoClient,
  base: string,
  milestoneId: number,
): Promise<void> {
  const catalogue = await loadMilestoneCatalogue(client, base, 'all', MAX_MILESTONE_OPTIONS)
  if (!catalogue.some((milestone) => milestone.id === milestoneId)) {
    throw new ApiError(
      400,
      'invalid_milestone',
      `Milestone ${milestoneId} does not exist in this repository.`,
      { milestone: 'Choose a milestone from this repository.' },
    )
  }
}

/** Snapshot the issue's current label ids for the best-effort compensation write. */
async function loadIssueLabelIds(
  client: ForgejoClient,
  base: string,
  number: number,
): Promise<number[]> {
  const raw = await client.get<unknown>(`${base}/issues/${number}/labels`)
  const ids: number[] = []
  const seen = new Set<number>()
  for (const item of asUnknownArray(raw)) {
    if (typeof item !== 'object' || item === null) continue
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** Replace an issue's labels (Forgejo `PUT .../issues/{n}/labels`). */
async function writeIssueLabels(
  client: ForgejoClient,
  base: string,
  number: number,
  labelIds: readonly number[],
): Promise<void> {
  try {
    await client.put<unknown>(`${base}/issues/${number}/labels`, { labels: labelIds })
  } catch (error) {
    throw mapIssueWriteError(error, 'The issue labels could not be updated.')
  }
}

/** Edit non-label issue metadata (Forgejo `PATCH .../issues/{n}`). */
async function writeIssueEdit(
  client: ForgejoClient,
  base: string,
  number: number,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await client.patch<unknown>(`${base}/issues/${number}`, payload)
  } catch (error) {
    throw mapIssueWriteError(error, 'The issue metadata could not be updated.')
  }
}

/** Trim/dedupe assignee logins case-insensitively (the schema checked format/bounds). */
function dedupeAssignees(assignees: readonly string[]): string[] {
  const logins: string[] = []
  const seen = new Set<string>()
  for (const login of assignees) {
    const key = login.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    logins.push(login)
  }
  return logins
}

function invalidLabelsError(message: string): ApiError {
  return new ApiError(400, 'invalid_labels', message, { labels: message })
}

// ── Input helpers ───────────────────────────────────────────────────────────

function readListState(query: unknown): 'open' | 'closed' | 'all' {
  const raw = readQueryString(query, 'state')
  if (raw === undefined || raw.trim().length === 0) return 'open'
  const state = raw.trim().toLowerCase()
  if (!LIST_STATES.has(state)) {
    throw new ApiError(
      400,
      'invalid_state',
      'The "state" query parameter must be one of: open, closed, all.',
      { state: 'Expected one of: open, closed, all.' },
    )
  }
  return state as 'open' | 'closed' | 'all'
}

function readIssueNumber(params: unknown): number {
  const raw = readParam(params, 'number')
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) {
    throw new ApiError(400, 'invalid_issue_number', 'The issue number is not valid.')
  }
  const number = Number(raw)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new ApiError(400, 'invalid_issue_number', 'The issue number is not valid.')
  }
  return number
}

function readMilestoneState(query: unknown): 'open' | 'closed' | 'all' {
  const raw = readQueryString(query, 'state')
  if (raw === undefined || raw.trim().length === 0) return 'open'
  const state = raw.trim().toLowerCase()
  if (!MILESTONE_STATES.has(state)) {
    throw new ApiError(
      400,
      'invalid_state',
      'The "state" query parameter must be one of: open, closed, all.',
      { state: 'Expected one of: open, closed, all.' },
    )
  }
  return state as 'open' | 'closed' | 'all'
}

/** Free-text issue filter (`q`); empty is treated as absent, never as error. */
function readSearchFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'q')
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value.length === 0) return undefined
  if (value.length > MAX_QUERY_FILTER_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(
      400,
      'invalid_query',
      `The "q" query parameter must be at most ${MAX_QUERY_FILTER_LENGTH} characters.`,
      { q: 'The search text is too long.' },
    )
  }
  return value
}

/** Comma-separated label names; normalized and bounded before reaching upstream. */
function readLabelsFilter(query: unknown): string | undefined {
  const raw = readQueryString(query, 'labels')
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value.length === 0) return undefined
  if (value.length > MAX_LABELS_FILTER_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(
      400,
      'invalid_labels',
      `The "labels" query parameter must be at most ${MAX_LABELS_FILTER_LENGTH} characters.`,
      { labels: 'The label filter is too long.' },
    )
  }
  const names: string[] = []
  const seen = new Set<string>()
  for (const part of value.split(',')) {
    const name = part.trim()
    if (name.length === 0) continue
    if (name.length > MAX_LABEL_NAME_LENGTH) {
      throw new ApiError(
        400,
        'invalid_labels',
        `Each label name must be at most ${MAX_LABEL_NAME_LENGTH} characters.`,
        { labels: 'A label name is too long.' },
      )
    }
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names.length > 0 ? names.join(',') : undefined
}

function parseJsonBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const result = schema.safeParse(request.body)
  if (result.success) return result.data

  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || 'body'
    if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message
  }
  throw new ApiError(400, 'validation_failed', 'The request body is not valid.', fieldErrors)
}

function mapIssueWriteError(error: unknown, fallbackMessage: string): ApiError {
  if (error instanceof ForgejoHttpError) {
    const upstreamMessage = error.upstreamMessage.trim()
    if (error.status === 422 || error.status === 400) {
      return new ApiError(
        error.status,
        'validation_failed',
        upstreamMessage.length > 0 ? upstreamMessage : fallbackMessage,
        undefined,
        error.status,
      )
    }
    if (error.status === 404) {
      return new ApiError(404, 'not_found', 'The requested issue was not found.', undefined, 404)
    }
    if (error.status === 403) {
      return new ApiError(
        403,
        'forbidden',
        'You do not have permission to change this issue.',
        undefined,
        403,
      )
    }
  }
  return toApiError(error)
}
