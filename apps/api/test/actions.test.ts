import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { InMemorySessionStore } from '../src/auth/sessions.js'
import { Services } from '../src/context.js'
import { registerErrorHandler } from '../src/errors.js'
import { splitWorkflowStatus, toWorkflowRunList } from '../src/forgejo/actions.js'
import { MAX_LOG_BYTES, normalizeLogText, truncateLogText } from '../src/lib/logs.js'
import { registerSecurityHooks } from '../src/plugins/security.js'
import { registerSessionPlugin } from '../src/plugins/session.js'
import { registerActionRoutes } from '../src/routes/actions.js'
import {
  createFakeForgejo,
  createTestSession,
  jsonResponse,
  sessionCookieHeader,
  testConfig,
  type FakeRoute,
} from './helpers.js'

/**
 * Actions read-slice tests.
 *
 * `app.ts` does not register `registerActionRoutes` yet (the Lead owns that
 * integration), so these tests compose a minimal Fastify instance with the
 * real session/security/error plugins and the Actions routes. That keeps the
 * tests valid before and after the Lead's registration (they never double
 * register the routes on `buildApp`).
 */

const REPO_API = '/api/v1/repos/acme/proj'
const RUNS_API = `${REPO_API}/actions/runs`

async function buildActionsTestApp(routes: FakeRoute[]) {
  const store = new InMemorySessionStore({ sweepIntervalMs: 0 })
  const config = testConfig()
  const fake = createFakeForgejo(routes)
  const app = Fastify({ logger: false })
  await app.register(cookie, {
    secret: config.sessionSecret,
    hook: 'onRequest',
    parseOptions: {},
  })
  const services = new Services(config, {
    sessionStore: store,
    forgejoFetch: fake.fetchImpl,
    oidcFetch: fake.fetchImpl,
    logger: app.log,
  })
  app.addHook('onClose', async () => {
    services.dispose()
  })
  registerSessionPlugin(app, services.sessions)
  registerSecurityHooks(app, config, services.sessions)
  registerErrorHandler(app)
  registerActionRoutes(app, services)
  return { app, config, store, fake }
}

async function sessionHeaders(
  config: ReturnType<typeof testConfig>,
  store: InMemorySessionStore,
): Promise<Record<string, string>> {
  const session = await createTestSession(config, store)
  return { cookie: sessionCookieHeader(session) }
}

/* ----------------------------- Forgejo fixtures ---------------------------- */

const runBaseFixture = {
  title: 'fix(raft): avoid stepping down during partition heal',
  workflow_id: 'ci.yml',
  index_in_repo: 1849,
  trigger_user: {
    id: 7,
    login: 'bob',
    full_name: 'Bob Example',
    avatar_url: 'https://git.example.test/avatars/bob',
  },
  prettyref: 'fix/raft-partition-heal',
  commit_sha: 'abcdef1234567890abcdef1234567890abcdef12',
  event: 'push',
  trigger_event: 'push',
  started: '2026-12-14T08:00:00Z',
  stopped: '2026-12-14T08:04:30Z',
  created: '2026-12-14T07:59:50Z',
  updated: '2026-12-14T08:04:31Z',
  duration: 270_000_000_000, // Forgejo: time.Duration in nanoseconds
  html_url: 'https://git.example.test/acme/proj/actions/runs/1849',
}

const completedRun = { ...runBaseFixture, id: 41, status: 'success' }
const failedRun = {
  ...runBaseFixture,
  id: 42,
  index_in_repo: 1850,
  title: 'test: flaky raft integration suite',
  status: 'failure',
}
const runningRun = {
  ...runBaseFixture,
  id: 43,
  index_in_repo: 1851,
  title: 'nightly fuzz',
  status: 'running',
  stopped: null,
  duration: 60_000_000_000,
}

const jobListFixture = [
  {
    id: 501,
    run_id: 41,
    attempt: 1,
    name: 'build',
    status: 'success',
    needs: [],
    runs_on: ['ubuntu-latest'],
    task_id: 9001,
    html_url: 'https://git.example.test/acme/proj/actions/runs/1849/jobs/501',
  },
  {
    id: 502,
    run_id: 41,
    attempt: 1,
    name: 'test',
    status: 'failure',
    needs: ['build'],
    runs_on: ['ubuntu-latest'],
    task_id: 9002,
    html_url: 'https://git.example.test/acme/proj/actions/runs/1849/jobs/502',
  },
]

const buildJobDetail = {
  ...jobListFixture[0],
  // Forgejo's single-job endpoint returns the synthetic "Set up job" head
  // (number 0) and "Complete job" tail around the real steps.
  steps: [
    { number: 0, name: 'Set up job', status: 'success' },
    {
      number: 1,
      name: 'Checkout',
      status: 'success',
      started: '2026-12-14T08:00:00Z',
      stopped: '2026-12-14T08:00:04Z',
    },
    { number: 2, name: 'Build', status: 'success' },
    { number: 3, name: 'Complete job', status: 'success' },
  ],
}

const logsApiPath = `${REPO_API}/actions/jobs/501/logs`

/* ------------------------------- status split ------------------------------ */

describe('Forgejo status/conclusion mapping', () => {
  it('splits Forgejo statuses that mix lifecycle states and terminal conclusions', () => {
    expect(splitWorkflowStatus('success')).toEqual({ status: 'completed', conclusion: 'success' })
    expect(splitWorkflowStatus('failure')).toEqual({ status: 'completed', conclusion: 'failure' })
    expect(splitWorkflowStatus('cancelled')).toEqual({
      status: 'completed',
      conclusion: 'cancelled',
    })
    expect(splitWorkflowStatus('skipped')).toEqual({ status: 'completed', conclusion: 'skipped' })
    expect(splitWorkflowStatus('running')).toEqual({ status: 'running', conclusion: null })
    expect(splitWorkflowStatus('waiting')).toEqual({ status: 'waiting', conclusion: null })
    expect(splitWorkflowStatus('blocked')).toEqual({ status: 'blocked', conclusion: null })
    expect(splitWorkflowStatus('unknown')).toEqual({ status: 'unknown', conclusion: null })
    // Normalized names and defensive GitHub-style values.
    expect(splitWorkflowStatus(' SUCCESS ')).toEqual({ status: 'completed', conclusion: 'success' })
    expect(splitWorkflowStatus('in_progress')).toEqual({
      status: 'in_progress',
      conclusion: null,
    })
    expect(splitWorkflowStatus('completed', 'failure')).toEqual({
      status: 'completed',
      conclusion: 'failure',
    })
    expect(splitWorkflowStatus('queued')).toEqual({ status: 'queued', conclusion: null })
    expect(splitWorkflowStatus(undefined, 'timed_out')).toEqual({
      status: 'completed',
      conclusion: 'timed_out',
    })
    // Unknown names never invent a conclusion.
    expect(splitWorkflowStatus('teleported')).toEqual({ status: 'unknown', conclusion: null })
    expect(splitWorkflowStatus(null)).toEqual({ status: 'unknown', conclusion: null })
  })

  it('maps Forgejo runs and tolerates drifted/Gitea-style DTO fields', () => {
    const mapped = toWorkflowRunList({ total_count: 57, workflow_runs: [completedRun] })
    expect(mapped.total).toBe(57)
    expect(mapped.items).toHaveLength(1)
    expect(mapped.items[0]).toMatchObject({
      id: 41,
      number: 1849,
      workflow: 'ci.yml',
      title: 'fix(raft): avoid stepping down during partition heal',
      branch: 'fix/raft-partition-heal',
      sha: 'abcdef1234567890abcdef1234567890abcdef12',
      shortSha: 'abcdef1',
      event: 'push',
      actor: {
        login: 'bob',
        name: 'Bob Example',
        avatarUrl: 'https://git.example.test/avatars/bob',
      },
      status: 'completed',
      conclusion: 'success',
      createdAt: '2026-12-14T07:59:50Z',
      startedAt: '2026-12-14T08:00:00Z',
      stoppedAt: '2026-12-14T08:04:30Z',
      durationMs: 270_000,
      attempt: 1,
      htmlUrl: 'https://git.example.test/acme/proj/actions/runs/1849',
    })

    // Payload drift: GitHub/Gitea field names still map, with run_attempt and
    // an explicit conclusion.
    const drifted = toWorkflowRunList({
      workflow_runs: [
        {
          id: 7,
          display_title: 'CI',
          name: 'ci.yml',
          status: 'completed',
          conclusion: 'success',
          head_branch: 'main',
          head_sha: '1234567890abcdef',
          run_number: 3,
          run_attempt: 2,
          event: 'workflow_dispatch',
          run_started_at: '2026-12-14T08:00:00Z',
          updated_at: '2026-12-14T08:01:00Z',
          actor: { login: 'carol' },
        },
      ],
    })
    expect(drifted.total).toBe(1) // no total_count: falls back to page length
    expect(drifted.items[0]).toMatchObject({
      id: 7,
      number: 3,
      workflow: 'ci.yml',
      title: 'CI',
      branch: 'main',
      sha: '1234567890abcdef',
      shortSha: '1234567',
      event: 'workflow_dispatch',
      actor: { login: 'carol', name: 'carol', avatarUrl: '' },
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-12-14T08:00:00Z',
      stoppedAt: '2026-12-14T08:01:00Z',
      durationMs: 60_000,
      attempt: 2,
    })

    // Runs without a usable id are skipped; garbage entries are ignored.
    const skipped = toWorkflowRunList({
      total_count: 2,
      workflow_runs: [{ title: 'no id' }, null, 'not-a-run'],
    })
    expect(skipped.items).toEqual([])
    expect(skipped.total).toBe(2)
    // A bare array (defensive) is accepted too.
    expect(toWorkflowRunList([completedRun]).items[0]?.id).toBe(41)
  })
})

/* --------------------------------- run list -------------------------------- */

describe('GET /api/repos/:owner/:repo/actions/runs', () => {
  it('lists runs as the session user, splitting status and conclusion', async () => {
    const { app, config, store, fake } = await buildActionsTestApp([
      {
        method: 'GET',
        path: RUNS_API,
        respond: () =>
          jsonResponse({
            total_count: 57,
            workflow_runs: [completedRun, failedRun, runningRun],
          }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs',
      headers,
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.total).toBe(57)
    expect(body.generatedAt).toMatch(/Z$/)
    expect(body.items).toHaveLength(3)
    expect(body.items[0]).toMatchObject({
      id: 41,
      status: 'completed',
      conclusion: 'success',
    })
    expect(body.items[1]).toMatchObject({
      id: 42,
      status: 'completed',
      conclusion: 'failure',
    })
    // A running Forgejo run stays active and has no conclusion/stop time.
    expect(body.items[2]).toMatchObject({
      id: 43,
      status: 'running',
      conclusion: null,
      startedAt: '2026-12-14T08:00:00Z',
      durationMs: 60_000,
    })
    expect(body.items[2]).not.toHaveProperty('stoppedAt')

    // Pagination defaults and identity header; no browser credentials leak.
    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]!
    expect(call.url.pathname).toBe(RUNS_API)
    expect(call.url.searchParams.get('limit')).toBe('20')
    expect(call.url.searchParams.get('page')).toBe('1')
    expect(call.url.searchParams.has('status')).toBe(false)
    expect(call.url.searchParams.has('event')).toBe(false)
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
    await app.close()
  })

  it('forwards bounded pagination and the single status/event filters', async () => {
    const { app, config, store, fake } = await buildActionsTestApp([
      {
        method: 'GET',
        path: RUNS_API,
        respond: () => jsonResponse({ total_count: 0, workflow_runs: [] }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs?limit=5&page=2&status=Failure&event=Push',
      headers,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ total: 0, items: [] })
    const call = fake.calls[0]!
    expect(call.url.searchParams.get('limit')).toBe('5')
    expect(call.url.searchParams.get('page')).toBe('2')
    // Normalized to the lowercase names Forgejo expects.
    expect(call.url.searchParams.get('status')).toBe('failure')
    expect(call.url.searchParams.get('event')).toBe('push')
    await app.close()
  })

  it('rejects malformed pagination, filters and owner/repo values with 400s', async () => {
    const { app, config, store, fake } = await buildActionsTestApp([])
    const headers = await sessionHeaders(config, store)

    const cases: Array<{ url: string; code: string }> = [
      { url: '/api/repos/acme/proj/actions/runs?limit=0', code: 'invalid_limit' },
      { url: '/api/repos/acme/proj/actions/runs?limit=51', code: 'invalid_limit' },
      { url: '/api/repos/acme/proj/actions/runs?limit=abc', code: 'invalid_limit' },
      { url: '/api/repos/acme/proj/actions/runs?page=0', code: 'invalid_page' },
      { url: '/api/repos/acme/proj/actions/runs?page=ten', code: 'invalid_page' },
      { url: '/api/repos/acme/proj/actions/runs?status=bogus', code: 'invalid_status' },
      { url: '/api/repos/acme/proj/actions/runs?event=..%2Fevil', code: 'invalid_event' },
      { url: '/api/repos/bad%20owner/proj/actions/runs', code: 'invalid_owner' },
      { url: '/api/repos/acme/proj/actions/runs/-1', code: 'invalid_run_id' },
      { url: '/api/repos/acme/proj/actions/runs/0', code: 'invalid_run_id' },
      { url: '/api/repos/acme/proj/actions/runs/41/jobs/abc/logs', code: 'invalid_job_id' },
      {
        url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?attempt=0',
        code: 'invalid_attempt',
      },
      {
        url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?attempt=101',
        code: 'invalid_attempt',
      },
      {
        url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?step=-1',
        code: 'invalid_step',
      },
      {
        url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?step=abc',
        code: 'invalid_step',
      },
    ]

    for (const { url, code } of cases) {
      const response = await app.inject({ method: 'GET', url, headers })
      expect(response.statusCode, url).toBe(400)
      expect(response.json(), url).toMatchObject({ error: { code } })
    }
    // Validation happens before any upstream call.
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})

/* -------------------------------- run detail ------------------------------- */

describe('GET /api/repos/:owner/:repo/actions/runs/:runId', () => {
  it('maps the run detail, enriches job steps and degrades a failing job', async () => {
    const { app, config, store, fake } = await buildActionsTestApp([
      {
        method: 'GET',
        path: `${RUNS_API}/41`,
        respond: () => jsonResponse(completedRun),
      },
      {
        method: 'GET',
        path: `${RUNS_API}/41/jobs`,
        respond: () => jsonResponse(jobListFixture),
      },
      {
        method: 'GET',
        path: `${REPO_API}/actions/jobs/501`,
        respond: () => jsonResponse(buildJobDetail),
      },
      {
        method: 'GET',
        path: `${REPO_API}/actions/jobs/502`,
        respond: () => jsonResponse({ message: 'boom' }, { status: 500 }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41',
      headers,
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body).toMatchObject({
      id: 41,
      number: 1849,
      workflow: 'ci.yml',
      status: 'completed',
      conclusion: 'success',
      durationMs: 270_000,
    })
    expect(body.jobs).toHaveLength(2)

    const build = body.jobs[0]
    expect(build).toMatchObject({
      id: 501,
      runId: 41,
      name: 'build',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      runner: null,
      needs: [],
      htmlUrl: 'https://git.example.test/acme/proj/actions/runs/1849/jobs/501',
    })
    expect(build.steps).toHaveLength(4)
    expect(build.steps[0]).toMatchObject({
      number: 0,
      name: 'Set up job',
      status: 'completed',
      conclusion: 'success',
    })
    expect(build.steps[1]).toMatchObject({
      number: 1,
      name: 'Checkout',
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-12-14T08:00:00Z',
      stoppedAt: '2026-12-14T08:00:04Z',
    })
    expect(build.steps[3]).toMatchObject({ number: 3, name: 'Complete job' })

    // The single-job endpoint failed upstream: keep the real list metadata and
    // degrade only the step list.
    const testJob = body.jobs[1]
    expect(testJob).toMatchObject({
      id: 502,
      runId: 41,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      needs: ['build'],
      steps: [],
    })

    // run + jobs + one detail call per job (the failed one still counted).
    expect(fake.calls).toHaveLength(4)
    expect(fake.calls.every((call) => call.headers['x-webauth-user'] === 'alice')).toBe(true)
    expect(
      fake.calls.some((call) => call.url.pathname === `${REPO_API}/actions/jobs/502`),
    ).toBe(true)
    await app.close()
  })

  it('caps per-job step enrichment at 20 jobs', async () => {
    const jobs = Array.from({ length: 25 }, (_unused, index) => ({
      id: 700 + index,
      run_id: 41,
      attempt: 1,
      name: `job-${index}`,
      status: 'success',
      needs: [],
      runs_on: ['ubuntu-latest'],
      html_url: '',
    }))
    const { app, config, store, fake } = await buildActionsTestApp([
      { method: 'GET', path: `${RUNS_API}/41`, respond: () => jsonResponse(completedRun) },
      { method: 'GET', path: `${RUNS_API}/41/jobs`, respond: () => jsonResponse(jobs) },
      {
        method: 'GET',
        path: (url) => url.pathname.startsWith(`${REPO_API}/actions/jobs/`),
        respond: (url) => {
          const id = Number(url.pathname.split('/').pop())
          return jsonResponse({
            id,
            run_id: 41,
            attempt: 1,
            name: `job-${id - 700}`,
            status: 'success',
            needs: [],
            html_url: '',
            steps: [
              { number: 0, name: 'Set up job', status: 'success' },
              { number: 1, name: 'Run', status: 'success' },
            ],
          })
        },
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41',
      headers,
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.jobs).toHaveLength(25)
    expect(body.jobs[0].steps).toHaveLength(2)
    expect(body.jobs[19].steps).toHaveLength(2)
    // Jobs beyond the cap are returned with their real metadata, no steps.
    expect(body.jobs[20].steps).toEqual([])
    expect(body.jobs[20]).toMatchObject({ id: 720, name: 'job-20' })

    const detailCalls = fake.calls.filter((call) =>
      call.url.pathname.startsWith(`${REPO_API}/actions/jobs/`),
    )
    expect(detailCalls).toHaveLength(20)
    expect(fake.calls).toHaveLength(22) // run + jobs list + 20 job details
    await app.close()
  })

  it('maps an upstream 404 for a missing run to the shared error contract', async () => {
    const { app, config, store } = await buildActionsTestApp([
      {
        method: 'GET',
        path: `${RUNS_API}/999`,
        respond: () => jsonResponse({ message: 'run not found' }, { status: 404 }),
      },
      {
        method: 'GET',
        path: `${RUNS_API}/999/jobs`,
        respond: () => jsonResponse({ message: 'run not found' }, { status: 404 }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/999',
      headers,
    })

    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({
      error: {
        code: 'not_found',
        message: 'The requested resource was not found.',
        upstreamStatus: 404,
      },
    })
    await app.close()
  })
})

/* ---------------------------------- job logs ------------------------------- */

describe('GET /api/repos/:owner/:repo/actions/runs/:runId/jobs/:jobId/logs', () => {
  it('returns normalized JSON text, preserving ANSI and never serving HTML', async () => {
    const rawLog = '\u001b[31mERROR\u001b[0m build failed\r\n<script>alert(1)</script>\r\n'
    const { app, config, store, fake } = await buildActionsTestApp([
      {
        method: 'GET',
        path: logsApiPath,
        respond: () =>
          new Response(rawLog, {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs',
      headers,
    })

    expect(response.statusCode).toBe(200)
    // Log text is transported as a JSON string, never as an HTML document.
    expect(String(response.headers['content-type'])).toContain('application/json')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['cache-control']).toBe('no-store')

    const body = response.json()
    expect(body).toMatchObject({
      runId: 41,
      jobId: 501,
      truncated: false,
    })
    expect(body.fetchedAt).toMatch(/Z$/)
    // CRLF normalized to LF; ANSI SGR sequences kept for the terminal renderer.
    expect(body.text).toBe('\u001b[31mERROR\u001b[0m build failed\n<script>alert(1)</script>\n')
    expect(body.text).toContain('\u001b[31m')
    // No attempt/step query: they are not echoed back.
    expect(body).not.toHaveProperty('step')
    expect(body).not.toHaveProperty('attempt')

    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]!
    expect(call.url.pathname).toBe(logsApiPath)
    expect(call.url.searchParams.has('attempt')).toBe(false)
    expect(call.url.searchParams.has('step')).toBe(false)
    expect(call.headers['x-webauth-user']).toBe('alice')
    expect(call.headers.authorization).toBeUndefined()
    expect(call.headers.cookie).toBeUndefined()
    await app.close()
  })

  it('forwards the attempt and step filters (step 0 is valid)', async () => {
    const { app, config, store, fake } = await buildActionsTestApp([
      {
        method: 'GET',
        path: logsApiPath,
        respond: () =>
          new Response('step output\n', {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
      },
    ])
    const headers = await sessionHeaders(config, store)

    const attemptAndStep = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?attempt=2&step=3',
      headers,
    })
    expect(attemptAndStep.statusCode).toBe(200)
    expect(attemptAndStep.json()).toMatchObject({ runId: 41, jobId: 501, step: 3 })
    expect(fake.calls[0]!.url.searchParams.get('attempt')).toBe('2')
    expect(fake.calls[0]!.url.searchParams.get('step')).toBe('3')

    // Forgejo numbers the synthetic "Set up job" step 0, so 0 must be accepted.
    const setupStep = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?step=0',
      headers,
    })
    expect(setupStep.statusCode).toBe(200)
    expect(setupStep.json().step).toBe(0)
    expect(fake.calls[1]!.url.searchParams.get('step')).toBe('0')
    expect(fake.calls[1]!.url.searchParams.has('attempt')).toBe(false)
    await app.close()
  })

  it('caps the stored log at 2 MiB on a clean UTF-8 boundary', async () => {
    // One byte under the cap, then a two-byte character that would straddle it.
    const payload = 'x'.repeat(MAX_LOG_BYTES - 1) + 'é' + 'tail'
    const { app, config, store } = await buildActionsTestApp([
      {
        method: 'GET',
        path: logsApiPath,
        respond: () =>
          new Response(payload, {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
      },
    ])
    const headers = await sessionHeaders(config, store)
    const response = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs',
      headers,
    })

    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.truncated).toBe(true)
    expect(Buffer.byteLength(body.text, 'utf8')).toBeLessThanOrEqual(MAX_LOG_BYTES)
    // The truncated character is dropped, not replaced with U+FFFD.
    expect(body.text).not.toContain('\uFFFD')
    expect(body.text).toBe('x'.repeat(MAX_LOG_BYTES - 1))
    await app.close()
  })

  it('turns an upstream 404 into an actionable logs_not_found error', async () => {
    const { app, config, store } = await buildActionsTestApp([
      {
        method: 'GET',
        path: logsApiPath,
        respond: () => jsonResponse({ message: 'job has not run' }, { status: 404 }),
      },
    ])
    const headers = await sessionHeaders(config, store)

    const notRun = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs',
      headers,
    })
    expect(notRun.statusCode).toBe(404)
    expect(notRun.json().error.code).toBe('logs_not_found')
    expect(notRun.json().error.message).toContain('No logs are available for this job yet')
    expect(notRun.json().error.upstreamStatus).toBe(404)

    const stepFiltered = await app.inject({
      method: 'GET',
      url: '/api/repos/acme/proj/actions/runs/41/jobs/501/logs?step=9',
      headers,
    })
    expect(stepFiltered.statusCode).toBe(404)
    expect(stepFiltered.json().error.code).toBe('logs_not_found')
    expect(stepFiltered.json().error.message).toContain('step number may be out of range')
    await app.close()
  })
})

/* -------------------------------- log helpers ------------------------------ */

describe('log normalization helpers', () => {
  it('normalizes CRLF/BOM, keeps ANSI and lone CR progress redraws', () => {
    expect(normalizeLogText('first\r\nsecond\r\n')).toBe('first\nsecond\n')
    expect(normalizeLogText('progress 10%\rprogress 20%\r')).toBe(
      'progress 10%\rprogress 20%\r',
    )
    expect(normalizeLogText('\uFEFFhello\n')).toBe('hello\n')
    expect(normalizeLogText('\u001b[32mok\u001b[0m\r\n')).toBe('\u001b[32mok\u001b[0m\n')
  })

  it('truncates only when over the cap and keeps well-formed sequences', () => {
    expect(truncateLogText('héllo', 100)).toEqual({ text: 'héllo', truncated: false })
    // Cutting inside the two-byte 'é' drops the whole character.
    expect(truncateLogText('aé', 2)).toEqual({ text: 'a', truncated: true })
    // A truncated CSI sequence is dropped rather than left dangling.
    expect(truncateLogText('abc\u001b[31', 6)).toEqual({ text: 'abc', truncated: true })
    expect(truncateLogText('', 0)).toEqual({ text: '', truncated: false })
  })
})

/* ----------------------------------- auth ---------------------------------- */

describe('Actions route authentication', () => {
  it('rejects unauthenticated list, detail and log requests before calling Forgejo', async () => {
    const { app, fake } = await buildActionsTestApp([])

    for (const url of [
      '/api/repos/acme/proj/actions/runs',
      '/api/repos/acme/proj/actions/runs/41',
      '/api/repos/acme/proj/actions/runs/41/jobs/501/logs',
    ]) {
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode, url).toBe(401)
      expect(response.json(), url).toEqual({
        error: { code: 'unauthenticated', message: 'Sign in to continue.' },
      })
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })
})
