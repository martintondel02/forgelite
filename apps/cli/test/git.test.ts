import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  CREDENTIAL_HELPER,
  agitRefspec,
  buildAgitPushArgs,
  buildCloneArgs,
  buildCommitArgs,
  buildCommitMessages,
  encodeAgitDescription,
  fallbackGitIdentity,
  generateTopic,
  hasAgentTrailer,
  parsePrNumber,
  parseRepoFromRemoteUrl,
  sanitizeTopic,
} from '../src/git.ts'
import {
  git,
  initGitRepo,
  makeTempDir,
  removeDir,
  runCliInProcess,
  testEnv,
} from './helpers.ts'

const SECRET = 'secret-token-should-never-be-in-argv'

test('clone argv uses a one-shot credential helper with env var names only', () => {
  const args = buildCloneArgs({
    url: 'https://git.example.com/owner/repo.git',
    dir: 'repo',
    useCredentials: true,
  })
  assert.deepEqual(args.slice(0, 4), [
    '-c',
    `credential.helper=${CREDENTIAL_HELPER}`,
    'clone',
    '--',
  ])
  assert.deepEqual(args.slice(4), ['https://git.example.com/owner/repo.git', 'repo'])
  assert.ok(args.includes(`credential.helper=${CREDENTIAL_HELPER}`))
  assert.match(CREDENTIAL_HELPER, /\$OPENGIT_USER/)
  assert.match(CREDENTIAL_HELPER, /\$OPENGIT_TOKEN/)
  assert.equal(args.join(' ').includes(SECRET), false)
  assert.equal(args.join(' ').includes('OPENGIT_TOKEN='), false)

  const anonymous = buildCloneArgs({
    url: 'https://git.example.com/owner/repo.git',
    useCredentials: false,
  })
  assert.equal(anonymous[0], 'clone')
  assert.equal(anonymous.join(' ').includes('credential.helper'), false)
})

test('AGit push argv has the refs/for refspec, plain description and title', () => {
  const args = buildAgitPushArgs({
    remote: 'origin',
    base: 'main',
    topic: 'feature-x',
    title: 'Fix login',
    description: 'A single line description',
    useCredentials: true,
  })
  assert.equal(args[0], '-c')
  assert.equal(args[1], `credential.helper=${CREDENTIAL_HELPER}`)
  assert.equal(args[2], 'push')
  assert.equal(args[3], 'origin')
  assert.equal(args[4], 'HEAD:refs/for/main/feature-x')
  assert.equal(args[5], '-o')
  assert.equal(args[6], 'title=Fix login')
  assert.equal(args[7], '-o')
  assert.equal(args[8], 'description=A single line description')
  assert.equal(args.includes('--force'), false)
  assert.equal(args.join(' ').includes(SECRET), false)
  assert.ok(args.join(' ').includes('$OPENGIT_TOKEN'))
})

test('AGit push description is base64 on one line when multiline, omitted when empty', () => {
  const description = 'Line one\nLine two\n\n- bullet'
  const encoded = encodeAgitDescription(description)
  assert.ok(encoded !== undefined)
  assert.ok(encoded.startsWith('{base64}'))
  assert.equal(encoded.includes('\n'), false)
  assert.equal(encoded.includes('\r'), false)
  assert.equal(Buffer.from(encoded.slice('{base64}'.length), 'base64').toString('utf8'), description)

  const args = buildAgitPushArgs({
    remote: 'origin',
    base: 'main',
    topic: 'topic',
    title: 'Title',
    description,
    useCredentials: false,
  })
  const descriptionArg = args[args.indexOf('-o', args.indexOf('title=Title') + 1) + 1]
  assert.equal(descriptionArg, `description=${encoded}`)
  assert.equal(args.slice(1).some((arg) => arg.includes('\n')), false)

  const noDescription = buildAgitPushArgs({
    remote: 'origin',
    base: 'main',
    topic: 'topic',
    title: 'Title',
    description: '',
    useCredentials: false,
  })
  assert.equal(noDescription.some((arg) => arg.startsWith('description=')), false)
  assert.equal(encodeAgitDescription(''), undefined)
  assert.equal(encodeAgitDescription(undefined), undefined)
  assert.equal(encodeAgitDescription('plain'), 'plain')
})

test('AGit --force is an option, never git --force', () => {
  const args = buildAgitPushArgs({
    remote: 'upstream',
    base: 'release/1.0',
    topic: 'topic',
    title: 'Title',
    force: true,
    useCredentials: true,
  })
  assert.equal(args[3], 'upstream')
  assert.equal(args[4], 'HEAD:refs/for/release/1.0/topic')
  assert.deepEqual(args.slice(-2), ['-o', 'force-push=true'])
  assert.equal(args.includes('--force'), false)
  assert.equal(args.includes('-f'), false)
  assert.equal(agitRefspec('main', 'topic'), 'HEAD:refs/for/main/topic')
})

test('parsePrNumber reads /pulls/<n> from synthetic AGit output', () => {
  assert.equal(parsePrNumber('remote: https://forgejo.test/owner/repo/pulls/5\n'), 5)
  assert.equal(parsePrNumber('remote: Create a new pull request for refs/for/main/x: https://host/pulls/12/files'), 12)
  assert.equal(parsePrNumber('To https://git.example.com/owner/repo.git\n * [new reference] HEAD -> refs/for/main/x'), null)
  assert.equal(parsePrNumber('https://host/pulls/abc'), null)
  assert.equal(parsePrNumber('http://host/pulls/0'), null)
  assert.equal(parsePrNumber(''), null)
})

test('sanitizeTopic produces one safe component, bounded to 80 chars', () => {
  assert.equal(sanitizeTopic('feature/foo bar'), 'feature-foo-bar')
  assert.equal(sanitizeTopic('feat//x'), 'feat-x')
  assert.equal(sanitizeTopic('  ...dots...  '), 'dots')
  assert.equal(sanitizeTopic('a..b'), 'a-b')
  assert.equal(sanitizeTopic('topic.lock'), 'topic')
  assert.equal(sanitizeTopic('a.lock.lock'), 'a')
  assert.equal(sanitizeTopic(''), '')
  assert.equal(sanitizeTopic('///'), '')
  assert.equal(sanitizeTopic('....'), '')
  assert.equal(sanitizeTopic('Fix: Login (bug)'), 'Fix-Login-bug')
  assert.equal(sanitizeTopic('naïve/café'), 'na-ve-caf')
  const long = sanitizeTopic(`a${'/'.repeat(120)}b`)
  assert.ok(long.length <= 80)
  assert.match(long, /^[A-Za-z0-9._-]+$/)
  assert.equal(long.endsWith('-'), false)
  assert.match(generateTopic(0), /^[A-Za-z0-9._-]+$/)
  assert.equal(sanitizeTopic(generateTopic(123456789)), generateTopic(123456789))
  assert.ok(generateTopic(123456789).length <= 80)
})

test('buildCommitArgs and agent trailer logic', () => {
  assert.deepEqual(buildCommitArgs({ messages: ['one', 'two'] }), [
    'commit',
    '-m',
    'one',
    '-m',
    'two',
  ])
  assert.deepEqual(buildCommitArgs({ messages: ['one'], all: true }), [
    'commit',
    '-m',
    'one',
    '-a',
  ])
  assert.deepEqual(buildCommitArgs({ messages: ['one'], paths: ['a.txt'] }), [
    'commit',
    '-m',
    'one',
    '--',
    'a.txt',
  ])

  assert.equal(hasAgentTrailer(['Normal message'], 'DeepSeek Harness'), false)
  assert.equal(
    hasAgentTrailer(['Subject\n\nOpenGit-Agent: DeepSeek Harness'], 'DeepSeek Harness'),
    true,
  )
  assert.equal(
    hasAgentTrailer(['Subject\n\nOpenGit-Agent:   DeepSeek Harness  '], 'DeepSeek Harness'),
    true,
  )
  assert.equal(
    hasAgentTrailer(['Subject\n\nOpenGit-Agent: Other Agent'], 'DeepSeek Harness'),
    false,
  )
  // Regex metacharacters in the agent name are treated literally.
  assert.equal(hasAgentTrailer(['OpenGit-Agent: Bot (v2)+'], 'Bot (v2)+'), true)

  assert.deepEqual(buildCommitMessages(['subject'], 'Test Agent'), [
    'subject',
    'OpenGit-Agent: Test Agent',
  ])
  assert.deepEqual(buildCommitMessages(['subject'], undefined), ['subject'])
  assert.deepEqual(
    buildCommitMessages(['subject', 'OpenGit-Agent: Test Agent'], 'Test Agent'),
    ['subject', 'OpenGit-Agent: Test Agent'],
  )
  assert.deepEqual(
    buildCommitMessages(['subject', 'OpenGit-Agent: Other'], 'Test Agent'),
    ['subject', 'OpenGit-Agent: Other', 'OpenGit-Agent: Test Agent'],
  )
})

test('parseRepoFromRemoteUrl handles https, ssh and scp-style remotes', () => {
  assert.equal(parseRepoFromRemoteUrl('https://git.example.com/owner/repo.git'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('https://git.example.com/prefix/owner/repo.git'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('http://127.0.0.1:3000/owner/repo'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('ssh://git@git.example.com:2222/owner/repo.git'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('git@git.example.com:owner/repo.git'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('github.com:owner/repo.git'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('https://git.example.com/owner/repo.git/'), 'owner/repo')
  assert.equal(parseRepoFromRemoteUrl('https://git.example.com/single.git'), undefined)
  assert.equal(parseRepoFromRemoteUrl('/tmp/local/owner/repo.git'), undefined)
  assert.equal(parseRepoFromRemoteUrl('file:///tmp/owner/repo.git'), undefined)
  assert.equal(parseRepoFromRemoteUrl('https://git.example.com/owner/re%20po.git'), undefined)
  assert.equal(parseRepoFromRemoteUrl(''), undefined)
})

test('real git commit: agent trailer, existing trailer, human commit and --agent override', async (t) => {
  const dir = await makeTempDir('opengit-cli-commit-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  const file = path.join(dir, 'README.md')

  await writeFile(file, 'changed 1\n', 'utf8')
  const first = await runCliInProcess(['commit', '-m', 'Change one', '--all'], {
    cwd: dir,
    env: testEnv({ OPENGIT_AGENT: 'Test Agent' }),
  })
  assert.equal(first.code, 0, first.stderr)
  let body = await git(['log', '-1', '--format=%B'], dir)
  assert.match(body, /Change one/)
  assert.match(body, /OpenGit-Agent: Test Agent/)
  assert.equal(body.match(/OpenGit-Agent:/g)?.length, 1)

  // Existing trailer for the same agent must not be duplicated.
  await writeFile(file, 'changed 2\n', 'utf8')
  const second = await runCliInProcess(
    ['commit', '-m', 'Change two\n\nOpenGit-Agent: Test Agent', '--all'],
    { cwd: dir, env: testEnv({ OPENGIT_AGENT: 'Test Agent' }) },
  )
  assert.equal(second.code, 0, second.stderr)
  body = await git(['log', '-1', '--format=%B'], dir)
  assert.equal(body.match(/OpenGit-Agent:/g)?.length, 1)

  // Human mode: no trailer.
  await writeFile(file, 'changed 3\n', 'utf8')
  const human = await runCliInProcess(['commit', '-m', 'Human change', '--all'], {
    cwd: dir,
    env: testEnv(),
  })
  assert.equal(human.code, 0, human.stderr)
  body = await git(['log', '-1', '--format=%B'], dir)
  assert.equal(body.includes('OpenGit-Agent:'), false)

  // --agent overrides OPENGIT_AGENT for the commit trailer.
  await writeFile(file, 'changed 4\n', 'utf8')
  const override = await runCliInProcess(
    ['commit', '-m', 'Flag agent change', '--all', '--agent', 'Flag Agent'],
    { cwd: dir, env: testEnv({ OPENGIT_AGENT: 'Env Agent' }) },
  )
  assert.equal(override.code, 0, override.stderr)
  body = await git(['log', '-1', '--format=%B'], dir)
  assert.match(body, /OpenGit-Agent: Flag Agent/)
  assert.equal(body.includes('OpenGit-Agent: Env Agent'), false)

  // Multiple -m values and explicit paths after --.
  await writeFile(file, 'changed 5\n', 'utf8')
  const multi = await runCliInProcess(
    ['commit', '-m', 'Subject five', '-m', 'Body five', '--', 'README.md'],
    { cwd: dir, env: testEnv() },
  )
  assert.equal(multi.code, 0, multi.stderr)
  body = await git(['log', '-1', '--format=%B'], dir)
  assert.match(body, /Subject five/)
  assert.match(body, /Body five/)

  // A failed commit exits non-zero and prints git's output to stderr.
  const noChanges = await runCliInProcess(['commit', '-m', 'Nothing to commit'], {
    cwd: dir,
    env: testEnv(),
  })
  assert.notEqual(noChanges.code, 0)
  assert.notEqual(noChanges.stderr.trim(), '')
  assert.equal(noChanges.stdout.trim(), '')
})

test('fallbackGitIdentity derives a noreply identity without the token', () => {
  assert.deepEqual(
    fallbackGitIdentity({
      OPENGIT_USER: 'alice',
      OPENGIT_GIT_URL: 'https://git.example.test',
      OPENGIT_TOKEN: SECRET,
    }),
    { name: 'alice', email: 'alice@noreply.git.example.test' },
  )
  assert.deepEqual(
    fallbackGitIdentity({ OPENGIT_USER: 'bob', OPENGIT_GIT_URL: 'https://git.example.test', OPENGIT_EMAIL: 'bob@example.test' }),
    { name: 'bob', email: 'bob@example.test' },
  )
  assert.deepEqual(fallbackGitIdentity({}), { name: 'opengit', email: 'opengit@noreply.opengit.local' })
  // Unsafe control characters/whitespace in the override never reach git config.
  assert.deepEqual(
    fallbackGitIdentity({ OPENGIT_USER: 'bad\nname', OPENGIT_EMAIL: 'bad email' }),
    { name: 'opengit', email: 'opengit@noreply.opengit.local' },
  )
})

test('real git commit works without a configured identity using the fallback', async (t) => {
  const dir = await makeTempDir('opengit-cli-identity-')
  t.after(() => removeDir(dir))
  await initGitRepo(dir)
  await git(['config', '--unset', 'user.name'], dir)
  await git(['config', '--unset', 'user.email'], dir)
  await writeFile(path.join(dir, 'README.md'), 'identity fallback\n', 'utf8')

  const result = await runCliInProcess(['commit', '-m', 'Commit without identity', '--all'], {
    cwd: dir,
    env: testEnv({
      OPENGIT_USER: 'alice',
      OPENGIT_GIT_URL: 'https://git.example.test',
      OPENGIT_AGENT: 'DeepSeek Harness',
    }),
  })
  assert.equal(result.code, 0, result.stderr)
  const ident = (await git(['log', '-1', '--format=%an <%ae>'], dir)).trim()
  assert.equal(ident, 'alice <alice@noreply.git.example.test>')
  const body = await git(['log', '-1', '--format=%B'], dir)
  assert.match(body, /OpenGit-Agent: DeepSeek Harness/)
})
