import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  deleteState,
  locateState,
  readState,
  writeState,
} from '../src/state.ts'
import {
  initGitRepo,
  makeTempDir,
  removeDir,
  testEnv,
} from './helpers.ts'

const ENV = testEnv()

test('state is written atomically under the git dir with mode 0600', async (t) => {
  const dir = await makeTempDir('opengit-cli-state-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)

  const location = await locateState(dir, ENV)
  assert.ok(location !== null)
  assert.equal(location.file, path.join(dir, '.git', 'opengit', 'state.json'))

  const initial = await readState(dir, ENV)
  assert.deepEqual(initial?.state, {})
  assert.equal(initial?.existed, false)
  assert.equal(initial?.warning, undefined)

  const state = {
    taskId: 'agt_0123456789abcdef01234567',
    repo: 'owner/repo',
    base: 'main',
    topic: 'feature-x',
    branch: 'feature/x',
    prNumber: 7,
  }
  await writeState(location, state)
  const fileStat = await stat(location.file)
  assert.equal(fileStat.mode & 0o777, 0o600)
  const dirStat = await stat(path.dirname(location.file))
  assert.equal(dirStat.mode & 0o777, 0o700)

  const read = await readState(dir, ENV)
  assert.deepEqual(read?.state, state)
  assert.equal(read?.existed, true)
  assert.equal(read?.warning, undefined)

  const raw = JSON.parse(await readFile(location.file, 'utf8')) as Record<string, unknown>
  assert.deepEqual(Object.keys(raw).sort(), [
    'base',
    'branch',
    'prNumber',
    'repo',
    'taskId',
    'topic',
  ])
  assert.equal(JSON.stringify(raw).includes('token'), false)

  // No temporary files are left behind after the atomic rename.
  const entries = await readdir(path.dirname(location.file))
  assert.deepEqual(entries, ['state.json'])

  await deleteState(location)
  await assert.rejects(stat(location.file))
  // Deleting again is idempotent.
  await deleteState(location)
  const afterDelete = await readState(dir, ENV)
  assert.deepEqual(afterDelete?.state, {})
  assert.equal(afterDelete?.existed, false)
})

test('state outside a git repository is unavailable', async (t) => {
  const dir = await makeTempDir('opengit-cli-nogit-')
  t.after(() => removeDir(dir))
  assert.equal(await locateState(dir, ENV), null)
  assert.equal(await readState(dir, ENV), null)
})

test('corrupt or invalid state is tolerated and never echoed', async (t) => {
  const dir = await makeTempDir('opengit-cli-state-corrupt-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const location = await locateState(dir, ENV)
  assert.ok(location !== null)

  // Create the `.git/opengit` directory, then overwrite the file with junk.
  await writeState(location, {})
  await writeFile(location.file, '{not json', 'utf8')
  const corrupt = await readState(dir, ENV)
  assert.deepEqual(corrupt?.state, {})
  assert.match(corrupt?.warning ?? '', /corrupt/i)
  assert.equal(corrupt?.warning?.includes('{not json'), false)

  await writeFile(
    location.file,
    JSON.stringify({
      taskId: 'bad id',
      repo: 'owner/repo',
      base: 'bad..base',
      topic: 'not a topic',
      branch: 'feature/x',
      prNumber: -1,
      token: 'do-not-expose',
    }),
    'utf8',
  )
  const invalid = await readState(dir, ENV)
  assert.deepEqual(invalid?.state, { repo: 'owner/repo', branch: 'feature/x' })
  assert.match(invalid?.warning ?? '', /invalid fields/i)
  assert.equal(JSON.stringify(invalid).includes('do-not-expose'), false)

  // A state with unexpected extra fields is still readable; only allowlisted
  // fields are returned.
  await writeFile(
    location.file,
    JSON.stringify({ taskId: 'agt_abc', url: 'https://app.example.com', token: 'secret' }),
    'utf8',
  )
  const extra = await readState(dir, ENV)
  assert.deepEqual(extra?.state, { taskId: 'agt_abc' })
  assert.equal(extra?.warning, undefined)
})

test('unreadable state files (EACCES) warn instead of failing', async (t) => {
  const dir = await makeTempDir('opengit-cli-state-eacces-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const location = await locateState(dir, ENV)
  assert.ok(location !== null)
  if (process.getuid?.() === 0) {
    t.skip('root can read mode-000 files')
    return
  }
  await writeState(location, { taskId: 'agt_abc' })
  await chmod(location.file, 0o000)
  const read = await readState(dir, ENV)
  assert.deepEqual(read?.state, {})
  assert.match(read?.warning ?? '', /Could not read/)
  await chmod(location.file, 0o600)
})
