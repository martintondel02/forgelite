import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import {
  makeTempDir,
  removeDir,
  runCliInProcess,
  startFakeBff,
  testEnv,
} from './helpers.ts'

const execFileAsync = promisify(execFile)
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')

async function npm(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync(npmCommand, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  })
  return { stdout: result.stdout, stderr: result.stderr }
}

test('npm pack -w @opengit/cli installs globally and the installed binary works', async (t) => {
  const temp = await makeTempDir('opengit-cli-pack-')
  t.after(() => removeDir(temp))

  const pack = await npm(
    ['pack', '-w', '@opengit/cli', '--pack-destination', temp, '--json'],
    repoRoot,
  )
  let filename: string | undefined
  try {
    const parsed = JSON.parse(pack.stdout) as Array<{ filename?: string }>
    filename = parsed[0]?.filename
  } catch {
    // Fall back to locating the single tarball below.
  }
  const tarballs = (await readdir(temp)).filter((entry) => entry.endsWith('.tgz'))
  assert.ok(tarballs.length >= 1, `expected a tarball, got: ${pack.stdout}\n${pack.stderr}`)
  const tarball = path.join(temp, filename ?? tarballs[0]!)
  assert.match(path.basename(tarball), /^opengit-cli-0\.8\.0\.tgz$/)

  const prefix = path.join(temp, 'prefix')
  const install = await npm(
    [
      'install',
      '-g',
      '--prefix',
      prefix,
      tarball,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--offline',
    ],
    temp,
  )
  assert.equal(install.stderr.includes('npm error'), false, install.stderr)

  const binName = process.platform === 'win32' ? 'opengit.cmd' : 'opengit'
  const bin = path.join(prefix, 'bin', binName)
  // Run the installed binary with a minimal environment: it must not depend on
  // the workspace, @opengit/shared, or any dev dependency at runtime.
  const version = await execFileAsync(bin, ['--version'], {
    cwd: temp,
    encoding: 'utf8',
    env: testEnv(),
  })
  assert.equal(version.stdout.trim(), '0.8.0')
  assert.equal(version.stderr, '')

  const help = await execFileAsync(bin, ['--help'], {
    cwd: temp,
    encoding: 'utf8',
    env: testEnv(),
  })
  assert.match(help.stdout, /opengit 0\.8\.0/)
  assert.match(help.stdout, /task start/)
  assert.match(help.stdout, /pr create/)
  assert.equal(help.stderr, '')

  const installedMain = await readFile(
    path.join(prefix, 'lib', 'node_modules', '@opengit', 'cli', 'package.json'),
    'utf8',
  )
  const installedPackage = JSON.parse(installedMain) as {
    name?: string
    version?: string
    bin?: Record<string, string>
    dependencies?: Record<string, string>
  }
  assert.equal(installedPackage.name, '@opengit/cli')
  assert.equal(installedPackage.version, '0.8.0')
  assert.equal(installedPackage.bin?.opengit, './dist/cli.js')
  assert.equal(installedPackage.dependencies, undefined)

  // Exercise the compiled binary against the fake BFF, not just --help.
  const bff = await startFakeBff({ token: 'pack-installed-token', login: 'packuser' })
  t.after(() => bff.close())
  const status = await execFileAsync(bin, ['status', '--json'], {
    cwd: temp,
    encoding: 'utf8',
    env: testEnv({
      OPENGIT_URL: bff.url,
      OPENGIT_TOKEN: 'pack-installed-token',
    }),
  })
  const statusJson = JSON.parse(status.stdout) as { login?: string; url?: string }
  assert.equal(statusJson.login, 'packuser')
  assert.equal(statusJson.url, bff.url)
  assert.equal(status.stderr, '')
  assert.equal(status.stdout.includes('pack-installed-token'), false)
  const usage = bff.commands.find((record) => record.command === 'status')
  assert.ok(usage !== undefined)
  assert.equal(usage.exitCode, 0)
})

test('the TypeScript entrypoint also runs directly under Node 24 for development', async () => {
  const help = await runCliInProcess(['--help'], { env: {} })
  assert.equal(help.code, 0)
  assert.match(help.stdout, /opengit 0\.8\.0/)
})
