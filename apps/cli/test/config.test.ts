import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isNoUsage,
  isSafeBranchName,
  isSafeRepoName,
  isSafeTaskId,
  isSafeTopic,
  normalizeHttpUrl,
  resolveAgentName,
  resolveConnection,
  resolveGitAuth,
  resolveGitUrl,
  resolveRepoEnv,
  resolveTaskIdEnv,
  readTruthyEnv,
  validateAgentName,
} from '../src/config.ts'
import { ConfigError } from '../src/errors.ts'

test('normalizeHttpUrl validates http(s), strips trailing slashes and keeps a base path', () => {
  assert.equal(normalizeHttpUrl('https://app.example.com/', 'OPENGIT_URL'), 'https://app.example.com')
  assert.equal(normalizeHttpUrl('https://app.example.com///', 'OPENGIT_URL'), 'https://app.example.com')
  assert.equal(normalizeHttpUrl('http://localhost:3000/opengit/', 'OPENGIT_URL'), 'http://localhost:3000/opengit')
  assert.equal(normalizeHttpUrl('  https://app.example.com  ', 'OPENGIT_URL'), 'https://app.example.com')
})

test('normalizeHttpUrl rejects non-http(s) schemes, credentials, queries and fragments', () => {
  assert.throws(() => normalizeHttpUrl('ftp://app.example.com', 'OPENGIT_URL'), ConfigError)
  assert.throws(() => normalizeHttpUrl('not a url', 'OPENGIT_URL'), ConfigError)
  assert.throws(
    () => normalizeHttpUrl('https://user:secret@app.example.com', 'OPENGIT_URL'),
    (error: unknown) => error instanceof ConfigError && /credentials/.test(error.message),
  )
  assert.throws(
    () => normalizeHttpUrl('https://user@app.example.com', 'OPENGIT_URL'),
    (error: unknown) => error instanceof ConfigError && /credentials/.test(error.message),
  )
  assert.throws(() => normalizeHttpUrl('https://app.example.com/?x=1', 'OPENGIT_URL'), ConfigError)
  assert.throws(() => normalizeHttpUrl('https://app.example.com/#frag', 'OPENGIT_URL'), ConfigError)
})

test('resolveConnection reports every missing variable with actionable names', () => {
  assert.throws(
    () => resolveConnection({}, { require: true }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /OPENGIT_URL/.test(error.message) &&
      /OPENGIT_TOKEN/.test(error.message) &&
      /Missing required environment variables/.test(error.message),
  )
  assert.throws(
    () => resolveConnection({ OPENGIT_URL: 'https://app.example.com' }, { require: true }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /OPENGIT_TOKEN/.test(error.message) &&
      !/OPENGIT_URL/.test(error.message.replace('OPENGIT_TOKEN', '')),
  )
  assert.throws(
    () => resolveConnection({ OPENGIT_TOKEN: 'abc123' }, { require: true }),
    (error: unknown) =>
      error instanceof ConfigError && /OPENGIT_URL/.test(error.message) && /https:\/\/app\.example\.com/.test(error.message),
  )
})

test('resolveConnection returns undefined for incomplete optional pairs and validates full ones', () => {
  assert.equal(resolveConnection({}, { require: false }), undefined)
  assert.equal(
    resolveConnection({ OPENGIT_URL: 'https://app.example.com' }, { require: false }),
    undefined,
  )
  assert.equal(
    resolveConnection({ OPENGIT_TOKEN: 'abc123' }, { require: false }),
    undefined,
  )
  assert.deepEqual(
    resolveConnection(
      { OPENGIT_URL: 'https://app.example.com/', OPENGIT_TOKEN: '  abc123  ' },
      { require: false },
    ),
    { url: 'https://app.example.com', token: 'abc123' },
  )
})

test('token validation never echoes the token value', () => {
  const secret = 'super-secret-token-value'
  assert.throws(
    () =>
      resolveConnection(
        { OPENGIT_URL: 'https://app.example.com', OPENGIT_TOKEN: `${secret}\nmore` },
        { require: true },
      ),
    (error: unknown) =>
      error instanceof ConfigError &&
      !error.message.includes(secret) &&
      /OPENGIT_TOKEN/.test(error.message),
  )
  assert.throws(
    () =>
      resolveConnection(
        { OPENGIT_URL: 'https://app.example.com', OPENGIT_TOKEN: 'has space' },
        { require: true },
      ),
    (error: unknown) =>
      error instanceof ConfigError && !error.message.includes('has space'),
  )
  assert.deepEqual(
    resolveConnection(
      { OPENGIT_URL: 'https://app.example.com', OPENGIT_TOKEN: ' abc123\n' },
      { require: true },
    ),
    { url: 'https://app.example.com', token: 'abc123' },
  )
})

test('agent name resolution: env, flag override, trimming and rejection', () => {
  assert.equal(resolveAgentName({}, undefined), undefined)
  assert.equal(resolveAgentName({ OPENGIT_AGENT: '' }, undefined), undefined)
  assert.equal(resolveAgentName({ OPENGIT_AGENT: '  DeepSeek Harness  ' }, undefined), 'DeepSeek Harness')
  assert.equal(
    resolveAgentName({ OPENGIT_AGENT: 'env-agent' }, 'Flag Agent'),
    'Flag Agent',
  )
  // A valid flag wins over a broken env value instead of silently misattributing.
  assert.equal(
    resolveAgentName({ OPENGIT_AGENT: 'bad\nagent' }, 'Flag Agent'),
    'Flag Agent',
  )
  assert.throws(
    () => resolveAgentName({ OPENGIT_AGENT: '   ' }, undefined),
    (error: unknown) => error instanceof ConfigError && /OPENGIT_AGENT/.test(error.message),
  )
  assert.throws(
    () => resolveAgentName({ OPENGIT_AGENT: 'x'.repeat(61) }, undefined),
    (error: unknown) => error instanceof ConfigError && /1-60/.test(error.message),
  )
  assert.throws(
    () => resolveAgentName({ OPENGIT_AGENT: 'agent\nname' }, undefined),
    (error: unknown) => error instanceof ConfigError && /control characters/.test(error.message),
  )
  assert.throws(
    () => validateAgentName('agent\tname', '--agent'),
    (error: unknown) => error instanceof ConfigError && /--agent/.test(error.message),
  )
})

test('repository, branch, topic and task id predicates match the BFF bounds', () => {
  assert.equal(isSafeRepoName('owner/name'), true)
  assert.equal(isSafeRepoName('owner/name.git'), true)
  assert.equal(isSafeRepoName('owner'), false)
  assert.equal(isSafeRepoName('owner/../escape'), false)
  assert.equal(isSafeRepoName('/owner/name'), false)
  assert.equal(isSafeRepoName('owner/na me'), false)
  assert.equal(isSafeRepoName(`${'a'.repeat(101)}/name`), false)

  assert.equal(isSafeBranchName('feature/login'), true)
  assert.equal(isSafeBranchName('release/1.0'), true)
  assert.equal(isSafeBranchName('user@example+tag'), true)
  assert.equal(isSafeBranchName('bad branch'), false)
  assert.equal(isSafeBranchName('bad..branch'), false)
  assert.equal(isSafeBranchName('-leading'), false)
  assert.equal(isSafeBranchName('trailing.'), false)
  assert.equal(isSafeBranchName('topic.lock'), false)
  assert.equal(isSafeBranchName(''), false)
  assert.equal(isSafeBranchName('x'.repeat(201)), false)

  assert.equal(isSafeTopic('feature-login'), true)
  assert.equal(isSafeTopic('feature/login'), false)
  assert.equal(isSafeTopic('..'), false)
  assert.equal(isSafeTopic(''), false)

  assert.equal(isSafeTaskId('agt_0123456789abcdef01234567'), true)
  assert.equal(isSafeTaskId('agt_short'), true)
  assert.equal(isSafeTaskId('bad/id'), false)
  assert.equal(isSafeTaskId(''), false)
})

test('resolveRepoEnv / resolveTaskIdEnv / resolveGitUrl validate optional values', () => {
  assert.equal(resolveRepoEnv({}), undefined)
  assert.equal(resolveRepoEnv({ OPENGIT_REPO: ' owner/name ' }), 'owner/name')
  assert.throws(() => resolveRepoEnv({ OPENGIT_REPO: 'not-a-repo' }), ConfigError)

  assert.equal(resolveTaskIdEnv({}), undefined)
  assert.equal(resolveTaskIdEnv({ OPENGIT_TASK_ID: ' agt_abc ' }), 'agt_abc')
  assert.throws(() => resolveTaskIdEnv({ OPENGIT_TASK_ID: 'bad id!' }), ConfigError)

  assert.equal(resolveGitUrl({}, { require: false }), undefined)
  assert.equal(
    resolveGitUrl({ OPENGIT_GIT_URL: 'https://git.example.com/' }, { require: false }),
    'https://git.example.com',
  )
  assert.throws(
    () => resolveGitUrl({}, { require: true }),
    (error: unknown) => error instanceof ConfigError && /OPENGIT_GIT_URL/.test(error.message),
  )
  assert.throws(
    () => resolveGitUrl({ OPENGIT_GIT_URL: 'file:///tmp/repo' }, { require: true }),
    ConfigError,
  )
})

test('resolveGitAuth reads the token/user but rejects control characters', () => {
  assert.deepEqual(resolveGitAuth({}), {})
  assert.deepEqual(
    resolveGitAuth({ OPENGIT_TOKEN: ' token ', OPENGIT_USER: ' alice ' }),
    { token: 'token', user: 'alice' },
  )
  assert.throws(
    () => resolveGitAuth({ OPENGIT_USER: 'ali\nce' }),
    (error: unknown) => error instanceof ConfigError && /OPENGIT_USER/.test(error.message),
  )
  assert.throws(
    () => resolveGitAuth({}, { requireToken: true }),
    (error: unknown) => error instanceof ConfigError && /OPENGIT_TOKEN/.test(error.message),
  )
  assert.deepEqual(resolveGitAuth({ OPENGIT_TOKEN: 'abc' }, { requireToken: true }), { token: 'abc' })
})

test('usage opt-out accepts only documented truthy values', () => {
  assert.equal(readTruthyEnv({ OPENGIT_DEBUG: '1' }, 'OPENGIT_DEBUG'), true)
  assert.equal(readTruthyEnv({ OPENGIT_DEBUG: 'TRUE' }, 'OPENGIT_DEBUG'), true)
  assert.equal(readTruthyEnv({ OPENGIT_DEBUG: 'yes' }, 'OPENGIT_DEBUG'), false)
  assert.equal(readTruthyEnv({ OPENGIT_DEBUG: '0' }, 'OPENGIT_DEBUG'), false)
  assert.equal(readTruthyEnv({}, 'OPENGIT_DEBUG'), false)
  assert.equal(isNoUsage({}, false), false)
  assert.equal(isNoUsage({ OPENGIT_NO_USAGE: '1' }, false), true)
  assert.equal(isNoUsage({ OPENGIT_NO_USAGE: 'true' }, false), true)
  assert.equal(isNoUsage({}, true), true)
})
