import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildParsedCli,
  buildSafeArgs,
  parseArgv,
  resolveCommand,
} from '../src/args.ts'
import { UsageError } from '../src/errors.ts'
import { getVersion } from '../src/version.ts'
import { runCliInProcess } from './helpers.ts'

function parse(argv: string[]) {
  const raw = parseArgv(argv)
  if (raw.errors.length > 0) throw new UsageError(raw.errors.join(' '))
  const resolved = resolveCommand(raw.positionals)
  assert.equal(resolved.error, undefined)
  assert.notEqual(resolved.command, undefined)
  return buildParsedCli(resolved.command!, raw, resolved.rest)
}

test('parses status and task start flags', () => {
  const status = parse(['status', '--json'])
  assert.equal(status.command, 'status')
  assert.equal(status.options.json, true)

  const start = parse([
    'task',
    'start',
    '--title',
    'Fix the login bug',
    '--branch',
    'feature/login',
    '--message',
    'Started work',
    '--json',
  ])
  assert.equal(start.command, 'task start')
  assert.equal(start.options.title, 'Fix the login bug')
  assert.equal(start.options.branch, 'feature/login')
  assert.equal(start.options.message, 'Started work')
  assert.equal(start.options.json, true)
})

test('parseArgv treats text after -m as a message, not as help', () => {
  const raw = parseArgv(['commit', '-m', '--help'])
  assert.equal(raw.help, false)
  assert.deepEqual(raw.flags['-m'], ['--help'])
  assert.deepEqual(raw.positionals, ['commit'])
})

test('parses repeatable -m and paths after -- for commit', () => {
  const commit = parse([
    'commit',
    '-m',
    'subject',
    '-m',
    'body',
    '--',
    'src/a.ts',
    '--weird-name',
  ])
  assert.equal(commit.command, 'commit')
  assert.deepEqual(commit.options.messages, ['subject', 'body'])
  assert.equal(commit.options.all, false)
  assert.deepEqual(commit.options.paths, ['src/a.ts', '--weird-name'])

  const all = parse(['commit', '-m', 'subject', '--all'])
  assert.equal(all.options.all, true)
  assert.deepEqual(all.options.paths, [])
})

test('unknown commands and options are usage errors', () => {
  const unknown = parseArgv(['nope'])
  assert.match(resolveCommand(unknown.positionals).error ?? '', /Unknown command: nope/)
  assert.throws(() => parse(['status', '--bogus']), UsageError)
  assert.throws(() => parse(['status', '--title', 'x']), UsageError)
  assert.throws(() => parse(['task', 'start']), (error: unknown) =>
    error instanceof UsageError && /Missing required option --title/.test(error.message),
  )
  assert.throws(() => parse(['task', 'start', '--title', '   ']), UsageError)
  assert.throws(() => parse(['task', 'start', '--title', 'x', '--branch', 'bad branch']), UsageError)
  assert.throws(() => parse(['task', 'start', '--title', 'x', '--message', '   ']), UsageError)
})

test('task update requires a field and validates each value', () => {
  assert.throws(
    () => parse(['task', 'update']),
    (error: unknown) => error instanceof UsageError && /at least one/.test(error.message),
  )
  const update = parse([
    'task',
    'update',
    '--status',
    'blocked',
    '--pr',
    '12',
    '--summary',
    'blocked on review',
    '--message',
    'waiting',
    '--branch',
    'feature/x',
    '--task',
    'agt_abc',
  ])
  assert.equal(update.options.status, 'blocked')
  assert.equal(update.options.pr, 12)
  assert.equal(update.options.summary, 'blocked on review')
  assert.equal(update.options.message, 'waiting')
  assert.equal(update.options.branch, 'feature/x')
  assert.equal(update.options.task, 'agt_abc')
  assert.throws(() => parse(['task', 'update', '--status', 'done']), UsageError)
  assert.throws(() => parse(['task', 'update', '--pr', '0']), UsageError)
  assert.throws(() => parse(['task', 'update', '--pr', '1.5']), UsageError)
  assert.throws(() => parse(['task', 'update', '--pr', '10', '--task', 'bad id']), UsageError)
})

test('task list limit, task done and pr create validation', () => {
  assert.equal(parse(['task', 'list']).options.limit, 50)
  assert.equal(parse(['task', 'list', '--limit', '5']).options.limit, 5)
  assert.throws(() => parse(['task', 'list', '--limit', '0']), UsageError)
  assert.throws(() => parse(['task', 'list', '--limit', '101']), UsageError)
  assert.throws(() => parse(['task', 'list', '--limit', 'abc']), UsageError)

  const done = parse(['task', 'done', '--pr', '7', '--summary', 'done', '--task', 'agt_x'])
  assert.equal(done.options.pr, 7)
  assert.equal(done.options.summary, 'done')
  assert.equal(done.options.task, 'agt_x')

  assert.throws(() => parse(['pr', 'create']), UsageError)
  const pr = parse([
    'pr',
    'create',
    '--title',
    'Open PR',
    '--description',
    'line1\nline2',
    '--base',
    'release/1.0',
    '--topic',
    'feature-x',
    '--remote',
    'upstream',
    '--force',
  ])
  assert.equal(pr.options.title, 'Open PR')
  assert.equal(pr.options.description, 'line1\nline2')
  assert.equal(pr.options.base, 'release/1.0')
  assert.equal(pr.options.topic, 'feature-x')
  assert.equal(pr.options.remote, 'upstream')
  assert.equal(pr.options.force, true)
  assert.throws(() => parse(['pr', 'create', '--title', 'x', '--remote', '--bad']), UsageError)
})

test('clone accepts at most one repository and validates --dir', () => {
  const clone = parse(['clone', 'owner/name', '--dir', 'checkout'])
  assert.equal(clone.options.repoArg, 'owner/name')
  assert.equal(clone.options.dir, 'checkout')
  assert.throws(() => parse(['clone', 'a/b', 'c/d']), UsageError)
  assert.throws(() => parse(['clone', 'not-a-repo']), UsageError)
  assert.throws(() => parse(['clone', '--dir', '']), UsageError)
  assert.throws(() => parse(['clone', 'a/b', '--dir', 'bad\nname']), UsageError)
})

test('commit requires -m and rejects --all with explicit paths', () => {
  assert.throws(
    () => parse(['commit']),
    (error: unknown) => error instanceof UsageError && /-m/.test(error.message),
  )
  assert.throws(() => parse(['commit', '-m', '   ']), UsageError)
  assert.throws(() => parse(['commit', '-m', 'x', '--all', '--', 'file']), UsageError)
})

test('help and version work without any environment and are skipped before validation', async () => {
  const help = await runCliInProcess(['--help'], { env: {} })
  assert.equal(help.code, 0)
  assert.match(help.stdout, /Usage:/)
  assert.match(help.stdout, /task start/)
  assert.match(help.stdout, /OPENGIT_TOKEN/)
  assert.equal(help.stderr, '')

  const commandHelp = await runCliInProcess(['task', 'start', '--help'], { env: {} })
  assert.equal(commandHelp.code, 0)
  assert.match(commandHelp.stdout, /--title/)

  const version = await runCliInProcess(['--version'], { env: {} })
  assert.equal(version.code, 0)
  assert.equal(version.stdout.trim(), getVersion())
  assert.equal(version.stdout, `${getVersion()}\n`)

  // Help wins even when other options would be invalid.
  const helpWithJunk = await runCliInProcess(['status', '--bogus', '--help'], { env: {} })
  assert.equal(helpWithJunk.code, 0)
  assert.match(helpWithJunk.stdout, /Usage:/)
})

test('buildSafeArgs redacts free text and keeps safe flags', () => {
  assert.deepEqual(
    buildSafeArgs('task start', [
      'task',
      'start',
      '--title',
      'Secret title content',
      '--branch',
      'feature/x',
      '--message',
      'Secret message content',
      '--json',
    ]),
    ['--title', '\u2026', '--branch', 'feature/x', '--message', '\u2026', '--json'],
  )

  assert.deepEqual(
    buildSafeArgs('task update', [
      'task',
      'update',
      '--status',
      'blocked',
      '--pr',
      '5',
      '--summary',
      'secret summary',
      '--message',
      'secret message',
      '--branch',
      'feature/y',
      '--task',
      'agt_abc',
    ]),
    [
      '--status',
      'blocked',
      '--pr',
      '5',
      '--summary',
      '\u2026',
      '--message',
      '\u2026',
      '--branch',
      'feature/y',
      '--task',
      'agt_abc',
    ],
  )
})

test('buildSafeArgs redacts pr titles/descriptions and keeps base/topic/force', () => {
  const args = buildSafeArgs('pr create', [
    'pr',
    'create',
    '--title',
    'Secret PR title',
    '--description',
    'line1\nsecret line2',
    '--base',
    'main',
    '--topic',
    'feature-x',
    '--remote',
    'origin',
    '--force',
  ])
  assert.deepEqual(args, [
    '--title',
    '\u2026',
    '--description',
    '\u2026',
    '--base',
    'main',
    '--topic',
    'feature-x',
    '--remote',
    'origin',
    '--force',
  ])
  assert.equal(args.join(' ').includes('Secret'), false)
  assert.equal(args.join(' ').includes('secret line2'), false)
})

test('buildSafeArgs never reports commit messages or paths', () => {
  const args = buildSafeArgs('commit', [
    'commit',
    '-m',
    'subject with secret',
    '-m',
    'body secret',
    '--all',
    '--',
    'secret/path.txt',
  ])
  assert.deepEqual(args, ['-m', '\u2026', '-m', '\u2026', '--all'])
  assert.equal(args.join(' ').includes('secret'), false)
})

test('buildSafeArgs omits --agent, redacts inline = values and includes clone repo', () => {
  assert.deepEqual(buildSafeArgs('status', ['status', '--agent', 'Secret Agent', '--json']), [
    '--json',
  ])
  assert.deepEqual(buildSafeArgs('status', ['status', '--agent=Bot']), [])
  assert.deepEqual(buildSafeArgs('task start', ['task', 'start', '--title=inline secret']), [
    '--title',
    '\u2026',
  ])
  assert.deepEqual(
    buildSafeArgs('clone', ['clone', 'owner/repo', '--dir', 'checkout']),
    ['owner/repo', '--dir', 'checkout'],
  )
  assert.deepEqual(buildSafeArgs('status', ['status', '--no-usage', '--json']), [
    '--no-usage',
    '--json',
  ])
  assert.deepEqual(buildSafeArgs('commit', ['commit', '-m=inline secret']), ['-m', '\u2026'])
})

test('buildSafeArgs is bounded to 20 entries of at most 200 characters', () => {
  const longDir = 'd'.repeat(300)
  const args = buildSafeArgs('clone', ['clone', 'owner/repo', '--dir', longDir])
  assert.ok(args.length <= 20)
  for (const arg of args) assert.ok(arg.length <= 200)
  assert.equal(args.includes(longDir), false)

  const many: string[] = ['task', 'start']
  for (let index = 0; index < 30; index += 1) many.push('--json')
  const bounded = buildSafeArgs('task start', many)
  assert.equal(bounded.length, 20)
  assert.ok(bounded.every((entry) => entry === '--json'))
})
