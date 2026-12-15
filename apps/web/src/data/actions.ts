import type { WorkflowJob, WorkflowRun, WorkflowStep } from '../types';
import { ago } from '../lib/utils';

/**
 * Ops workstream fixture data.
 *
 * Every workflow run is an end-to-end believable pipeline for the nimbus-labs
 * fleet: a queued PR run, a live run mid-build, a flagship failing run that can
 * be re-run from the UI, nightly fuzzing, a cancelled release dry-run, and
 * infrastructure/design-system pipelines for atlas and orbit-ui.
 *
 * Logs are stored as raw ANSI strings (the terminal component parses SGR codes)
 * so the prototype can render genuine coloured CI output rather than pretend
 * "log lines". `rerunSuccessLogs` supplies the replacement output used by the
 * re-run simulation for the steps that previously failed.
 */

/* ----------------------------- ANSI helpers ----------------------------- */

const esc = (code: number | string) => `\u001b[${code}m`;
const R = esc(0);
const dim = (value: string) => `${esc(2)}${value}${R}`;
const bold = (value: string) => `${esc(1)}${value}${R}`;
const red = (value: string) => `${esc(31)}${value}${R}`;
const green = (value: string) => `${esc(32)}${value}${R}`;
const yellow = (value: string) => `${esc(33)}${value}${R}`;
const blue = (value: string) => `${esc(34)}${value}${R}`;
const magenta = (value: string) => `${esc(35)}${value}${R}`;
const cyan = (value: string) => `${esc(36)}${value}${R}`;
const white = (value: string) => `${esc(97)}${value}${R}`;
const ok = () => green('✓');
const fail = () => red('✗');

/** Job-elapsed timestamp + ANSI body, matching the runner's log format. */
const t = (elapsed: string, body: string) =>
  `${dim(`[${elapsed.padStart(10, ' ')}]`)} ${body}`;

/* ------------------------------ Type seeds ------------------------------ */

interface StepSeed {
  id: string;
  name: string;
  duration: string;
  status?: WorkflowStep['status'];
  conclusion?: WorkflowStep['conclusion'];
  log?: string[];
}

function buildSteps(seeds: StepSeed[]): WorkflowStep[] {
  return seeds.map((seed) => ({
    id: seed.id,
    name: seed.name,
    status: seed.status ?? (seed.conclusion ? 'completed' : 'queued'),
    conclusion: seed.conclusion,
    duration: seed.duration,
    log: seed.log ?? [],
  }));
}

interface JobSeed {
  id: string;
  name: string;
  status: WorkflowJob['status'];
  conclusion?: WorkflowJob['conclusion'];
  duration: string;
  runner: string;
  needs?: string[];
  preamble?: string[];
  steps: StepSeed[];
}

function buildJobs(seeds: JobSeed[]): WorkflowJob[] {
  return seeds.map((seed) => ({
    id: seed.id,
    name: seed.name,
    status: seed.status,
    conclusion: seed.conclusion,
    duration: seed.duration,
    runner: seed.runner,
    needs: seed.needs ?? [],
    preamble: seed.preamble,
    steps: buildSteps(seed.steps),
    log: [],
  }));
}

interface RunSeed extends Omit<WorkflowRun, 'jobs'> {
  jobs: JobSeed[];
}

function buildRun(seed: RunSeed): WorkflowRun {
  return { ...seed, jobs: buildJobs(seed.jobs) };
}

/* ----------------------- Shared log fragments --------------------------- */

const runnerPreamble = (runner: string, group: string, actor: string) => [
  dim(`Runner: ${runner}`),
  dim(`Runner group: ${group}`),
  dim(`Requested labels: self-hosted, linux, x64`),
  dim(`Job started by: ${actor}`),
];

const checkoutLog = [
  t('0.000s', dim('##[group]Run actions/checkout@v4')),
  t('0.004s', `Syncing repository: nimbus-labs/nimbus`),
  t('0.312s', `${ok()} ${dim('Determined repository is public')}`),
  t('0.884s', `${ok()} ${dim('Fetching the repository')} ${dim('(depth=1)')}`),
  t('2.118s', `${ok()} ${dim('Checking out the ref')} ${white('9b3f5c2')}`),
  t('2.402s', dim('##[endgroup]')),
];

const toolchainLog = [
  t('0.000s', dim('##[group]Install Rust toolchain 1.85.1')),
  t('0.204s', dim('info: syncing channel updates for 1.85.1-x86_64-unknown-linux-gnu')),
  t('8.412s', `${ok()} ${dim('1.85.1-x86_64-unknown-linux-gnu installed')}`),
  t('8.430s', `${dim('rustc')} ${white('1.85.1 (4eb161250 2026-11-19)')}`),
  t('8.434s', `${dim('cargo')} ${white('1.85.1 (a2b6b0c 2026-11-17)')}`),
  t('8.441s', dim('##[endgroup]')),
];

const cacheLog = (hit: boolean) => [
  t('0.000s', dim('##[group]Restore cargo registry cache')),
  t('0.212s', dim(`Cache key: Linux-cargo-${hit ? '8f21c4d9' : 'f14ae207'}`)),
  hit
    ? t('4.882s', `${ok()} ${green('Cache restored')} ${dim('(612 MB in 4.6s)')}`)
    : t('1.204s', `${yellow('!')} ${yellow('Cache not found for key')} ${dim('Linux-cargo-f14ae207')}`),
  t('4.901s', dim('##[endgroup]')),
];

/* ======================================================================== *
 *  Run 1849 — queued behind the runner pool
 * ======================================================================== */

const run1849 = buildRun({
  id: 'run-1849',
  number: 1849,
  repoId: 'nimbus',
  workflow: 'CI',
  title: 'chore(otel): add span attributes to the ack scheduler',
  branch: 'chore/otel-spans',
  sha: 'a44b7d10c9e235f68ab0471d3c5f9e820cd617af',
  shortSha: 'a44b7d1',
  event: 'pull_request',
  actor: 'noah-w',
  status: 'queued',
  conclusion: null,
  createdAt: ago({ minutes: 1 }),
  duration: '—',
  attempt: 1,
  jobs: [
    {
      id: 'j-1849-lint',
      name: 'lint',
      status: 'queued',
      duration: '—',
      runner: 'self-hosted · linux-x64',
      steps: [
        { id: 's-1849-setup', name: 'Set up job', duration: '—' },
        { id: 's-1849-checkout', name: 'Checkout nimbus', duration: '—' },
        { id: 's-1849-toolchain', name: 'Install toolchain', duration: '—' },
        { id: 's-1849-fmt', name: 'cargo fmt --check', duration: '—' },
        { id: 's-1849-clippy', name: 'cargo clippy', duration: '—' },
      ],
    },
    {
      id: 'j-1849-build-linux',
      name: 'build (linux-x86_64)',
      status: 'queued',
      duration: '—',
      runner: '—',
      needs: ['j-1849-lint'],
      steps: [
        { id: 's-1849-bl-setup', name: 'Set up job', duration: '—' },
        { id: 's-1849-bl-build', name: 'cargo build --release', duration: '—' },
        { id: 's-1849-bl-upload', name: 'Upload artifacts', duration: '—' },
      ],
    },
    {
      id: 'j-1849-build-macos',
      name: 'build (macos-arm64)',
      status: 'queued',
      duration: '—',
      runner: '—',
      needs: ['j-1849-lint'],
      steps: [
        { id: 's-1849-bm-setup', name: 'Set up job', duration: '—' },
        { id: 's-1849-bm-build', name: 'cargo build --release', duration: '—' },
        { id: 's-1849-bm-upload', name: 'Upload artifacts', duration: '—' },
      ],
    },
    {
      id: 'j-1849-test',
      name: 'test (integration)',
      status: 'waiting',
      duration: '—',
      runner: '—',
      needs: ['j-1849-build-linux', 'j-1849-build-macos'],
      steps: [
        { id: 's-1849-t-setup', name: 'Set up job', duration: '—' },
        { id: 's-1849-t-cargo', name: 'cargo test --workspace', duration: '—' },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 1848 — live run, macOS build in flight
 * ======================================================================== */

const run1848 = buildRun({
  id: 'run-1848',
  number: 1848,
  repoId: 'nimbus',
  workflow: 'CI',
  title: 'feat(quic): connection migration + 0-RTT resumption',
  branch: 'feat/quic-transport',
  sha: '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06',
  shortSha: '9b3f5c2',
  event: 'pull_request',
  actor: 'kenji-s',
  status: 'in_progress',
  conclusion: null,
  createdAt: ago({ minutes: 4, seconds: 12 }),
  duration: '4m 31s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-1848-lint',
      name: 'lint',
      status: 'completed',
      conclusion: 'success',
      duration: '1m 12s',
      runner: 'self-hosted · linux-x64',
      preamble: runnerPreamble('nimbus-runner-01', 'nimbus-labs / production', 'kenji-s'),
      steps: [
        {
          id: 's-1848-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [
            t('0.000s', bold('ForgeLite runner 1.8.3')),
            t('0.104s', dim('Operating system: Ubuntu 24.04.2 LTS')),
            t('1.842s', `${ok()} ${dim('Runner registered and workspace prepared')}`),
          ],
        },
        {
          id: 's-1848-checkout',
          name: 'Checkout nimbus',
          duration: '3s',
          conclusion: 'success',
          log: checkoutLog,
        },
        {
          id: 's-1848-toolchain',
          name: 'Install toolchain',
          duration: '14s',
          conclusion: 'success',
          log: toolchainLog,
        },
        {
          id: 's-1848-fmt',
          name: 'cargo fmt --check',
          duration: '6s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo fmt --all -- --check')),
            t('0.212s', dim('> cargo fmt --all -- --check')),
            t('5.804s', `${ok()} ${dim('No formatting changes required')}`),
            t('5.812s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1848-clippy',
          name: 'cargo clippy --all-targets',
          duration: '43s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo clippy --all-targets -- -D warnings')),
            t('0.008s', dim('> cargo clippy --all-targets -- -D warnings')),
            t('2.114s', dim('    Checking nimbus-transport v0.4.2 (/build/nimbus/crates/transport)')),
            t('18.662s', dim('    Checking nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('41.118s', dim('    Checking nimbus v0.4.2 (/build/nimbus)')),
            t('42.704s', dim('    Finished `dev` profile in 41.9s')),
            t('42.712s', `${ok()} ${green('No warnings')}`),
            t('42.720s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-1848-build-linux',
      name: 'build (linux-x86_64)',
      status: 'completed',
      conclusion: 'success',
      duration: '3m 04s',
      runner: 'nimbus-large · 8 vCPU',
      needs: ['j-1848-lint'],
      steps: [
        {
          id: 's-1848-bl-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-runner:1.8.3')), t('1.220s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1848-bl-checkout',
          name: 'Checkout nimbus',
          duration: '3s',
          conclusion: 'success',
          log: checkoutLog,
        },
        {
          id: 's-1848-bl-cache',
          name: 'Restore cargo cache',
          duration: '5s',
          conclusion: 'success',
          log: cacheLog(true),
        },
        {
          id: 's-1848-bl-build',
          name: 'cargo build --release --locked',
          duration: '2m 46s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo build --release --locked --workspace')),
            t('0.104s', dim('   Compiling serde v1.0.217')),
            t('42.118s', dim('   Compiling nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('96.004s', dim('   Compiling nimbus-transport v0.4.2 (/build/nimbus/crates/transport)')),
            t('164.882s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('165.201s', green('warning: ') + dim('unused import in crates/transport/src/lib.rs:14')),
            t('165.221s', `${dim('   Finished')} ${green('release')} ${dim('profile [optimized] target(s) in 2m 45s')}`),
            t('165.240s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1848-bl-upload',
          name: 'Upload artifacts',
          duration: '9s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Uploading nimbus-release.tar.zst (42.8 MB)')),
            t('8.114s', `${ok()} ${dim('Artifact uploaded')} ${white('nimbus-release-9b3f5c2')}`),
          ],
        },
        {
          id: 's-1848-bl-cleanup',
          name: 'Post job cleanup',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Removing workspace /build/_work/nimbus/nimbus')), t('2.601s', `${ok()} ${dim('Cleanup complete')}`)],
        },
      ],
    },
    {
      id: 'j-1848-build-macos',
      name: 'build (macos-arm64)',
      status: 'in_progress',
      duration: '2m 42s',
      runner: 'mac-mini-m2 · arm64',
      needs: ['j-1848-lint'],
      steps: [
        {
          id: 's-1848-bm-setup',
          name: 'Set up job',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-macos-runner:1.8.3')), t('2.118s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1848-bm-checkout',
          name: 'Checkout nimbus',
          duration: '4s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Fetching nimbus-labs/nimbus @ 9b3f5c2 (--depth=1)')),
            t('3.612s', `${ok()} ${dim('Checked out 9b3f5c2')}`),
          ],
        },
        {
          id: 's-1848-bm-cache',
          name: 'Restore cargo cache',
          duration: '6s',
          conclusion: 'success',
          log: cacheLog(true),
        },
        {
          id: 's-1848-bm-build',
          name: 'cargo build --release --locked',
          duration: '2m 29s',
          status: 'in_progress',
          log: [
            t('0.000s', dim('##[group]Run cargo build --release --locked --workspace')),
            t('0.008s', dim('   Compiling libc v0.2.169')),
            t('12.204s', dim('   Compiling nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('58.772s', dim('   Compiling nimbus-transport v0.4.2 (/build/nimbus/crates/transport)')),
            t('112.418s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('148.006s', `${dim('   Building')} ${cyan('[===========>       ]')} ${dim('184/312 crates')}`),
          ],
        },
        { id: 's-1848-bm-upload', name: 'Upload artifacts', duration: '—' },
        { id: 's-1848-bm-cleanup', name: 'Post job cleanup', duration: '—' },
      ],
    },
    {
      id: 'j-1848-test',
      name: 'test (integration)',
      status: 'waiting',
      duration: '—',
      runner: '—',
      needs: ['j-1848-build-linux', 'j-1848-build-macos'],
      steps: [
        { id: 's-1848-t-setup', name: 'Set up job', duration: '—' },
        { id: 's-1848-t-nats', name: 'Start NATS JetStream', duration: '—' },
        { id: 's-1848-test-run', name: 'cargo test --workspace', duration: '—' },
        { id: 's-1848-t-report', name: 'Publish test report', duration: '—' },
      ],
    },
    {
      id: 'j-1848-e2e',
      name: 'e2e (kind cluster)',
      status: 'queued',
      duration: '—',
      runner: '—',
      needs: ['j-1848-build-linux'],
      steps: [
        { id: 's-1848-e2e-setup', name: 'Create kind cluster', duration: '—' },
        { id: 's-1848-e2e-suite', name: 'run e2e suite', duration: '—' },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 1847 — flagship failing run (re-run from the UI)
 * ======================================================================== */

const run1847 = buildRun({
  id: 'run-1847',
  number: 1847,
  repoId: 'nimbus',
  workflow: 'CI',
  title: "fix(raft): don't step down during partition heal",
  branch: 'fix/raft-partition-heal',
  sha: 'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11',
  shortSha: 'e2a6c90',
  event: 'pull_request',
  actor: 'elena-k',
  status: 'completed',
  conclusion: 'failure',
  createdAt: ago({ minutes: 28, seconds: 40 }),
  duration: '12m 41s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-1847-lint',
      name: 'lint',
      status: 'completed',
      conclusion: 'success',
      duration: '1m 08s',
      runner: 'self-hosted · linux-x64',
      preamble: runnerPreamble('nimbus-runner-02', 'nimbus-labs / production', 'elena-k'),
      steps: [
        {
          id: 's-1847-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [
            t('0.000s', bold('ForgeLite runner 1.8.3')),
            t('0.088s', dim('Operating system: Ubuntu 24.04.2 LTS')),
            t('1.604s', `${ok()} ${dim('Runner ready — 8 vCPU / 32 GB')}`),
          ],
        },
        {
          id: 's-1847-checkout',
          name: 'Checkout nimbus',
          duration: '3s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run actions/checkout@v4')),
            t('0.212s', `${ok()} ${dim('Fetching the repository')} ${dim('(depth=1)')}`),
            t('2.884s', `${ok()} ${dim('Checking out the ref')} ${white('e2a6c90')}`),
            t('2.902s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1847-toolchain',
          name: 'Install toolchain',
          duration: '11s',
          conclusion: 'success',
          log: toolchainLog,
        },
        {
          id: 's-1847-fmt',
          name: 'cargo fmt --check',
          duration: '8s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo fmt --all -- --check')),
            t('7.882s', `${ok()} ${dim('No formatting changes required')}`),
            t('7.890s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1847-clippy',
          name: 'cargo clippy --all-targets',
          duration: '44s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo clippy --all-targets -- -D warnings')),
            t('6.210s', dim('    Checking nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('22.418s', dim('    Checking nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('43.220s', dim('    Finished `dev` profile in 43.1s')),
            t('43.228s', `${ok()} ${green('No warnings')}`),
            t('43.240s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-1847-build-linux',
      name: 'build (linux-x86_64)',
      status: 'completed',
      conclusion: 'success',
      duration: '3m 22s',
      runner: 'nimbus-large · 8 vCPU',
      needs: ['j-1847-lint'],
      steps: [
        {
          id: 's-1847-bl-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-runner:1.8.3')), t('1.118s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1847-bl-checkout',
          name: 'Checkout nimbus',
          duration: '3s',
          conclusion: 'success',
          log: checkoutLog,
        },
        {
          id: 's-1847-bl-cache',
          name: 'Restore cargo cache',
          duration: '5s',
          conclusion: 'success',
          log: cacheLog(true),
        },
        {
          id: 's-1847-bl-build',
          name: 'cargo build --release --locked',
          duration: '3m 01s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo build --release --locked --workspace')),
            t('38.104s', dim('   Compiling nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('101.882s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('179.440s', `${dim('   Finished')} ${green('release')} ${dim('profile [optimized] target(s) in 3m 0s')}`),
            t('179.460s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1847-bl-upload',
          name: 'Upload artifacts',
          duration: '9s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Uploading nimbus-release.tar.zst (42.1 MB)')),
            t('8.884s', `${ok()} ${dim('Artifact uploaded')} ${white('nimbus-release-e2a6c90')}`),
          ],
        },
        {
          id: 's-1847-bl-cleanup',
          name: 'Post job cleanup',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Removing workspace')), t('1.884s', `${ok()} ${dim('Cleanup complete')}`)],
        },
      ],
    },
    {
      id: 'j-1847-build-macos',
      name: 'build (macos-arm64)',
      status: 'completed',
      conclusion: 'success',
      duration: '3m 58s',
      runner: 'mac-mini-m2 · arm64',
      needs: ['j-1847-lint'],
      steps: [
        {
          id: 's-1847-bm-setup',
          name: 'Set up job',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-macos-runner:1.8.3')), t('2.440s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1847-bm-checkout',
          name: 'Checkout nimbus',
          duration: '4s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Fetching nimbus-labs/nimbus @ e2a6c90 (--depth=1)')),
            t('3.884s', `${ok()} ${dim('Checked out e2a6c90')}`),
          ],
        },
        {
          id: 's-1847-bm-build',
          name: 'cargo build --release --locked',
          duration: '3m 42s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo build --release --locked --workspace')),
            t('64.204s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('221.118s', `${dim('   Finished')} ${green('release')} ${dim('profile [optimized] target(s) in 3m 41s')}`),
            t('221.140s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1847-bm-upload',
          name: 'Upload artifacts',
          duration: '7s',
          conclusion: 'success',
          log: [t('0.000s', dim('Uploading nimbus-release-aarch64.tar.zst (39.4 MB)')), t('6.882s', `${ok()} ${dim('Artifact uploaded')}`)],
        },
        {
          id: 's-1847-bm-cleanup',
          name: 'Post job cleanup',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Removing workspace')), t('1.440s', `${ok()} ${dim('Cleanup complete')}`)],
        },
      ],
    },
    {
      id: 'j-1847-test',
      name: 'test (integration)',
      status: 'completed',
      conclusion: 'failure',
      duration: '6m 47s',
      runner: 'nimbus-large · 8 vCPU',
      needs: ['j-1847-build-linux', 'j-1847-build-macos'],
      preamble: runnerPreamble('nimbus-runner-03', 'nimbus-labs / production', 'elena-k'),
      steps: [
        {
          id: 's-1847-t-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-runner:1.8.3')), t('1.882s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1847-t-checkout',
          name: 'Checkout nimbus',
          duration: '3s',
          conclusion: 'success',
          log: checkoutLog,
        },
        {
          id: 's-1847-t-cache',
          name: 'Restore cargo cache',
          duration: '6s',
          conclusion: 'success',
          log: cacheLog(true),
        },
        {
          id: 's-1847-t-nats',
          name: 'Start NATS JetStream',
          duration: '4s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Starting nats-server v2.10.22 with JetStream enabled')),
            t('0.404s', dim('  Listening for client connections on 0.0.0.0:4222')),
            t('0.612s', dim('  JetStream: enabled, store dir /tmp/nats/jetstream')),
            t('3.882s', `${ok()} ${dim('NATS server is ready')}`),
          ],
        },
        {
          id: 's-1847-test-run',
          name: 'cargo test --workspace',
          duration: '6m 12s',
          conclusion: 'failure',
          log: [
            t('0.000s', dim('##[group]Run cargo test --workspace -- --nocapture')),
            t('0.008s', `${dim('>')} cargo test --workspace -- --nocapture`),
            t('0.104s', dim('   Compiling proc-macro2 v1.0.92')),
            t('12.408s', dim('   Compiling serde v1.0.217')),
            t('96.882s', dim('   Compiling nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('218.440s', dim('   Compiling nimbus-transport v0.4.2 (/build/nimbus/crates/transport)')),
            t('292.118s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
            t('318.442s', dim('    Finished `test` profile [unoptimized + debuginfo] target(s) in 5m 13s')),
            t('318.510s', dim('     Running unittests src/lib.rs (target/debug/deps/nimbus_transport)')),
            t('318.612s', `${green('test result: ok.')} 42 passed; 0 failed; 0 ignored; finished in 0.48s`),
            t('328.404s', dim('     Running unittests src/lib.rs (target/debug/deps/nimbus_raft)')),
            t('329.118s', `${green('test raft::election::single_node_becomes_leader ...')} ${green('ok')}`),
            t('331.882s', `${green('test raft::replication::lagging_follower_catches_up ...')} ${green('ok')}`),
            t('336.204s', `${green('test raft::read_index::linearizable_read_after_leader_change ...')} ${green('ok')}`),
            t('392.118s', `${red('test raft::partition_heal::heals_without_stepping_down ...')} ${red('FAILED')}`),
            t('392.204s', ''),
            t('392.204s', bold(cyan('failures:'))),
            t('392.204s', ''),
            t('392.204s', cyan('---- raft::partition_heal::heals_without_stepping_down stdout ----')),
            t('392.206s', red('thread panicked at crates/raft/src/partition_heal.rs:214:9:')),
            t('392.206s', red('assertion `left == right` failed')),
            t('392.206s', red('  left: Term(7)')),
            t('392.206s', red(' right: Term(6)')),
            t('392.208s', dim('note: run with RUST_BACKTRACE=1 environment variable to display a backtrace')),
            t('392.212s', bold(cyan('failures:'))),
            t('392.212s', `    raft::partition_heal::heals_without_stepping_down`),
            t('392.214s', dim('test result: ') + red('FAILED.') + dim(' 87 passed; 1 failed; 2 ignored; finished in 63.72s')),
            t('392.998s', ''),
            t('393.002s', `${red('error')}: test failed, to rerun pass -p nimbus-raft --lib raft::partition_heal`),
            t('393.010s', bold(red('Error: Process completed with exit code 101.'))),
          ],
        },
        {
          id: 's-1847-t-report',
          name: 'Publish test report',
          duration: '0s',
          conclusion: 'skipped',
          log: [t('0.000s', dim('Skipped: previous step did not succeed'))],
        },
        {
          id: 's-1847-t-teardown',
          name: 'Tear down NATS',
          duration: '1s',
          conclusion: 'success',
          log: [t('0.000s', dim('Stopping nats-server')), t('0.884s', `${ok()} ${dim('NATS stopped')}`)],
        },
        {
          id: 's-1847-t-cleanup',
          name: 'Post job cleanup',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Removing workspace')), t('1.640s', `${ok()} ${dim('Cleanup complete')}`)],
        },
      ],
    },
    {
      id: 'j-1847-deploy',
      name: 'deploy (staging)',
      status: 'completed',
      conclusion: 'skipped',
      duration: '0s',
      runner: '—',
      needs: ['j-1847-test'],
      steps: [
        { id: 's-1847-d-setup', name: 'Set up job', duration: '0s', conclusion: 'skipped', log: [t('0.000s', dim('Job skipped: dependency test (integration) failed'))] },
        { id: 's-1847-d-apply', name: 'argocd app sync nimbus-staging', duration: '0s', conclusion: 'skipped' },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 1846 — nightly fuzz campaign (success)
 * ======================================================================== */

const fuzzLog = (shard: string, seedRange: string, minutes: string, execs: string) => [
  t('0.000s', dim(`##[group]cargo fuzz run transport_frame_decoder -- -rss_limit_mb=4096 -max_total_time=${minutes}`)),
  t('0.104s', `Configuring libFuzzer with corpus ${shard}`),
  t('0.412s', dim(`Seed corpus range: ${seedRange}`)),
  t('12.882s', dim(`#${seedRange.split('-')[0]}  NEW    cov: 1842 ft: 4121 corp: 264/12.8MB lim: 4096 exec/s: 1182 rss: 842MB`)),
  t('64.204s', dim('#21841  REDUCE cov: 1842 ft: 4121 corp: 263/12.7MB lim: 4096 exec/s: 1204 rss: 904MB')),
  t('128.440s', dim('#44120  pulse  cov: 1845 ft: 4130 corp: 267/13.1MB lim: 4096 exec/s: 1211 rss: 961MB')),
  t('180.006s', dim(`Done ${execs} runs in ${minutes}s`)),
  t('180.012s', `${ok()} ${dim('No crashes found')}`),
  t('180.020s', dim('##[endgroup]')),
];

const run1846 = buildRun({
  id: 'run-1846',
  number: 1846,
  repoId: 'nimbus',
  workflow: 'Nightly fuzz',
  title: 'Scheduled fuzz — transport frame decoder + ack scheduler',
  branch: 'main',
  sha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
  shortSha: '7c1e4a9',
  event: 'schedule',
  actor: 'forge-ci[bot]',
  status: 'completed',
  conclusion: 'success',
  createdAt: ago({ hours: 2, minutes: 12 }),
  duration: '48m 12s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-1846-build',
      name: 'build fuzz targets',
      status: 'completed',
      conclusion: 'success',
      duration: '6m 31s',
      runner: 'nimbus-large · 8 vCPU',
      steps: [
        {
          id: 's-1846-b-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-runner:1.8.3 (nightly)')), t('1.440s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1846-b-build',
          name: 'cargo +nightly fuzz build',
          duration: '6m 22s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run cargo +nightly fuzz build --dev')),
            t('0.004s', dim('   Compiling libfuzzer-sys v0.4.9')),
            t('182.118s', dim('   Compiling nimbus-fuzz v0.4.2 (/build/nimbus/fuzz)')),
            t('381.642s', `${dim('   Finished')} ${green('dev')} ${dim('profile [unoptimized] target(s) in 6m 21s')}`),
            t('381.660s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-1846-b-upload',
          name: 'Upload fuzz binaries',
          duration: '7s',
          conclusion: 'success',
          log: [t('0.000s', dim('Uploading 3 fuzz targets (68.4 MB)')), t('6.440s', `${ok()} ${dim('Artifacts uploaded')}`)],
        },
      ],
    },
    {
      id: 'j-1846-fuzz-1',
      name: 'fuzz · transport frames (1/3)',
      status: 'completed',
      conclusion: 'success',
      duration: '41m 12s',
      runner: 'gpu-fuzzer-01 · 16 vCPU',
      needs: ['j-1846-build'],
      steps: [
        {
          id: 's-1846-f1-setup',
          name: 'Set up job',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-fuzzer:1.8.3')), t('2.118s', `${ok()} ${dim('Corpus cache mounted')}`)],
        },
        {
          id: 's-1846-f1-run',
          name: 'fuzz transport_frame_decoder',
          duration: '41m 04s',
          conclusion: 'success',
          log: fuzzLog('transport', '182204-183190', '2400', '2,918,442'),
        },
        {
          id: 's-1846-f1-corpus',
          name: 'Update corpus cache',
          duration: '5s',
          conclusion: 'success',
          log: [t('0.000s', dim('Corpus changed: 4 new edges, 2 new entries')), t('4.882s', `${ok()} ${dim('Cache saved')}`)],
        },
      ],
    },
    {
      id: 'j-1846-fuzz-2',
      name: 'fuzz · ack scheduler (2/3)',
      status: 'completed',
      conclusion: 'success',
      duration: '38m 44s',
      runner: 'gpu-fuzzer-02 · 16 vCPU',
      needs: ['j-1846-build'],
      steps: [
        {
          id: 's-1846-f2-setup',
          name: 'Set up job',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-fuzzer:1.8.3')), t('2.204s', `${ok()} ${dim('Corpus cache mounted')}`)],
        },
        {
          id: 's-1846-f2-run',
          name: 'fuzz ack_scheduler',
          duration: '38m 36s',
          conclusion: 'success',
          log: fuzzLog('ack-scheduler', '99411-100402', '2280', '2,614,880'),
        },
        {
          id: 's-1846-f2-corpus',
          name: 'Update corpus cache',
          duration: '5s',
          conclusion: 'success',
          log: [t('0.000s', dim('Corpus unchanged')), t('4.440s', `${ok()} ${dim('Cache saved')}`)],
        },
      ],
    },
    {
      id: 'j-1846-fuzz-3',
      name: 'fuzz · raft log (3/3)',
      status: 'completed',
      conclusion: 'success',
      duration: '44m 02s',
      runner: 'gpu-fuzzer-03 · 16 vCPU',
      needs: ['j-1846-build'],
      steps: [
        {
          id: 's-1846-f3-setup',
          name: 'Set up job',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-fuzzer:1.8.3')), t('1.882s', `${ok()} ${dim('Corpus cache mounted')}`)],
        },
        {
          id: 's-1846-f3-run',
          name: 'fuzz raft_log',
          duration: '43m 54s',
          conclusion: 'success',
          log: fuzzLog('raft-log', '55210-56118', '2580', '3,104,712'),
        },
        {
          id: 's-1846-f3-corpus',
          name: 'Update corpus cache',
          duration: '5s',
          conclusion: 'success',
          log: [t('0.000s', dim('Corpus changed: 1 new entry')), t('4.220s', `${ok()} ${dim('Cache saved')}`)],
        },
      ],
    },
    {
      id: 'j-1846-triage',
      name: 'triage',
      status: 'completed',
      conclusion: 'success',
      duration: '12s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-1846-fuzz-1', 'j-1846-fuzz-2', 'j-1846-fuzz-3'],
      steps: [
        {
          id: 's-1846-t-summary',
          name: 'Summarise campaign',
          duration: '11s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Collecting crash reports from 3 shards')),
            t('0.612s', `${ok()} ${dim('0 crashes, 0 timeouts, 0 OOMs')}`),
            t('1.204s', `${ok()} ${dim('8,637,034 total executions · 4 new corpus entries')}`),
            t('2.118s', `${ok()} ${dim('Nightly fuzz summary published to observability pipeline')}`),
          ],
        },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 1845 — cancelled release dry-run
 * ======================================================================== */

const run1845 = buildRun({
  id: 'run-1845',
  number: 1845,
  repoId: 'nimbus',
  workflow: 'Release',
  title: 'v0.5.0-rc.2 — dry run release pipeline',
  branch: 'release/v0.4',
  sha: 'f18d20b9c47a6e531dc80f92ab7e4d61c9f03b2c',
  shortSha: 'f18d20b',
  event: 'workflow_dispatch',
  actor: 'elena-k',
  status: 'completed',
  conclusion: 'cancelled',
  createdAt: ago({ hours: 5, minutes: 4 }),
  duration: '3m 52s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-1845-prepare',
      name: 'prepare release',
      status: 'completed',
      conclusion: 'success',
      duration: '28s',
      runner: 'self-hosted · linux-x64',
      steps: [
        {
          id: 's-1845-p-check',
          name: 'Verify changelog and version',
          duration: '24s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Verify release metadata')),
            t('0.004s', dim('cargo release version 0.5.0-rc.2 --dry-run -p nimbus')),
            t('1.882s', `${ok()} ${dim('CHANGELOG.md contains 0.5.0-rc.2')}`),
            t('22.440s', `${ok()} ${dim('Signed-off-by trailer present on all commits since v0.4.2')}`),
            t('22.460s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-1845-build',
      name: 'build release artifacts',
      status: 'completed',
      conclusion: 'cancelled',
      duration: '2m 41s',
      runner: 'nimbus-large · 8 vCPU',
      steps: [
        {
          id: 's-1845-b-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: nimbus-runner:1.8.3')), t('1.204s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-1845-b-build',
          name: 'cargo build --release --workspace',
          duration: '2m 39s',
          status: 'in_progress',
          log: [
            t('0.000s', dim('##[group]Run cargo build --release --workspace')),
            t('0.104s', dim('   Compiling serde v1.0.217')),
            t('64.882s', dim('   Compiling nimbus-core v0.4.2 (/build/nimbus/crates/core)')),
            t('128.204s', dim('   Compiling nimbus-transport v0.4.2 (/build/nimbus/crates/transport)')),
            t('152.004s', `${dim('   Building')} ${cyan('[======>            ]')} ${dim('96/312 crates')}`),
            t('158.882s', bold(yellow('##[warning]Run cancelled by elena-k'))),
            t('159.004s', bold(red('Error: The operation was cancelled.'))),
          ],
        },
        { id: 's-1845-b-upload', name: 'Upload artifacts', duration: '0s', status: 'queued', conclusion: 'cancelled', log: [t('0.000s', dim('Cancelled before this step started'))] },
      ],
    },
    {
      id: 'j-1845-sign',
      name: 'sign artifacts',
      status: 'cancelled',
      duration: '—',
      runner: '—',
      needs: ['j-1845-build'],
      steps: [{ id: 's-1845-s-cosign', name: 'cosign sign (keyless)', duration: '—' }],
    },
    {
      id: 'j-1845-publish',
      name: 'publish to crates.io',
      status: 'cancelled',
      duration: '—',
      runner: '—',
      needs: ['j-1845-sign'],
      steps: [{ id: 's-1845-p-publish', name: 'cargo publish', duration: '—' }],
    },
  ],
});

/* ======================================================================== *
 *  Run 1844 — docs build, retried once (success on attempt 2)
 * ======================================================================== */

const run1844 = buildRun({
  id: 'run-1844',
  number: 1844,
  repoId: 'nimbus',
  workflow: 'Docs',
  title: 'docs: clarify transport trait invariants',
  branch: 'main',
  sha: '0d4f8a2c6b19e375fa8201c4d9e6b75a13c08f42',
  shortSha: '0d4f8a2',
  event: 'push',
  actor: 'martin-tondel',
  status: 'completed',
  conclusion: 'success',
  createdAt: ago({ hours: 9, minutes: 6 }),
  duration: '2m 06s',
  attempt: 2,
  isLatest: true,
  jobs: [
    {
      id: 'j-1844-build',
      name: 'build docs',
      status: 'completed',
      conclusion: 'success',
      duration: '1m 24s',
      runner: 'self-hosted · linux-x64',
      steps: [
        {
          id: 's-1844-b-mdbook',
          name: 'mdbook build',
          duration: '1m 21s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run mdbook build docs')),
            t('1.204s', dim('[INFO] (mdbook::book): Book building has started')),
            t('2.880s', dim('[INFO] (mdbook::book): Running the html backend')),
            t('80.440s', dim('[INFO] (mdbook::book): Book built in 1.3s')),
            t('80.460s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-1844-links',
      name: 'link check',
      status: 'completed',
      conclusion: 'success',
      duration: '38s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-1844-build'],
      steps: [
        {
          id: 's-1844-l-mdbook',
          name: 'lychee --offline docs/book',
          duration: '35s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run lychee --offline --no-progress docs/book')),
            t('4.882s', dim('  1.8s 200 OK   docs/book/architecture/transport.html')),
            t('5.204s', dim('  0.9s 200 OK   docs/book/architecture/transport.html#invariants')),
            t('33.612s', `${ok()} ${dim('186 links checked — 0 errors (14 excluded)')}`),
            t('33.640s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-1844-deploy',
      name: 'deploy to docs.nimbus.dev',
      status: 'completed',
      conclusion: 'success',
      duration: '4s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-1844-links'],
      steps: [
        {
          id: 's-1844-d-sync',
          name: 'rsync docs/book',
          duration: '3s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Syncing 214 files (18.4 MB) to docs.nimbus.dev')),
            t('2.882s', `${ok()} ${dim('Deployed')} ${white('docs-0d4f8a2')}`),
          ],
        },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 814 — atlas terraform plan denied by policy (failure)
 * ======================================================================== */

const run814 = buildRun({
  id: 'run-814',
  number: 814,
  repoId: 'atlas',
  workflow: 'Terraform plan',
  title: 'feat(infra): move the build fleet to ARM runners',
  branch: 'feat/arm-runners',
  sha: '8ab0f2c915d7e46380f1a62cb9d4e70513fa8c26',
  shortSha: '8ab0f2c',
  event: 'pull_request',
  actor: 'rafael-m',
  status: 'completed',
  conclusion: 'failure',
  createdAt: ago({ hours: 5, minutes: 22 }),
  duration: '3m 18s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-814-validate',
      name: 'fmt & validate',
      status: 'completed',
      conclusion: 'success',
      duration: '41s',
      runner: 'self-hosted · linux-x64',
      steps: [
        {
          id: 's-814-v-fmt',
          name: 'terraform fmt -check',
          duration: '8s',
          conclusion: 'success',
          log: [t('0.000s', dim('##[group]Run terraform fmt -check -recursive')), t('0.204s', `${ok()} ${dim('31 files formatted correctly')}`), t('0.212s', dim('##[endgroup]'))],
        },
        {
          id: 's-814-v-validate',
          name: 'terraform validate',
          duration: '28s',
          conclusion: 'success',
          log: [t('0.000s', dim('Initialising modules: 14')), t('27.118s', `${ok()} ${green('Success! The configuration is valid.')}`)],
        },
        {
          id: 's-814-v-opa',
          name: 'opa fmt --diff',
          duration: '4s',
          conclusion: 'success',
          log: [t('0.000s', `${ok()} ${dim('7 policy files formatted correctly')}`)],
        },
      ],
    },
    {
      id: 'j-814-plan',
      name: 'plan (eu-north-1)',
      status: 'completed',
      conclusion: 'failure',
      duration: '2m 26s',
      runner: 'atlas-runner · 4 vCPU',
      needs: ['j-814-validate'],
      steps: [
        {
          id: 's-814-p-setup',
          name: 'Set up job',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Runner image: atlas-runner:1.8.3')), t('1.204s', `${ok()} ${dim('Workspace ready')}`)],
        },
        {
          id: 's-814-p-init',
          name: 'terraform init',
          duration: '38s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run terraform init -input=false')),
            t('2.118s', dim('Initializing modules...')),
            t('4.440s', dim('- module.eks in modules/eks')),
            t('36.884s', `${ok()} ${dim('Terraform has been successfully initialized!')}`),
            t('36.902s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-814-p-plan',
          name: 'terraform plan -out=tfplan',
          duration: '1m 42s',
          conclusion: 'failure',
          log: [
            t('0.000s', dim('##[group]Run terraform plan -input=false -lock-timeout=60s -out=tfplan')),
            t('1.882s', dim('module.eks.aws_eks_node_group.build: Refreshing state... [id=nimbus-build-2026]')),
            t('18.004s', dim('module.builders.aws_launch_template.build: Refreshing state... [id=lt-0a91c4f78b2e]')),
            t('38.220s', ''),
            t('38.220s', bold('Terraform used the selected providers to generate the following execution plan.')),
            t('38.224s', dim('Resource actions are indicated with the following symbols:')),
            t('38.230s', `  ${red('-')} destroy    ${green('+')} create     ${yellow('~')} update in-place`),
            t('38.240s', ''),
            t('38.244s', `  ${yellow('~')} module.builders.aws_launch_template.build`),
            t('38.250s', `      ${yellow('~')} instance_type = "m6i.4xlarge" -> "m7g.4xlarge"`),
            t('38.254s', `      ${yellow('~')} user_data     = (sensitive value) -> (sensitive value)`),
            t('38.258s', ''),
            t('38.262s', `Plan: ${bold('12 to add, 4 to change, 2 to destroy.')}`),
            t('38.268s', ''),
            t('38.272s', `${bold(cyan('##[group]'))}Evaluate OPA policies${bold(cyan(''))}`),
            t('39.004s', dim('opa eval --format pretty --data policies/ --input tfplan.json data.infrastructure.deny')),
            t('39.412s', `${red('deny: instance family m7g is not approved for the production fleet')}`),
            t('39.416s', `${red('deny: changing instance family requires a capacity review (RFC-118)')}`),
            t('39.440s', `${dim('2 policy violations found')}`),
            t('39.460s', bold(red('[ERROR] Policy gate failed — plan was not applied'))),
            t('39.882s', bold(red('Error: Process completed with exit code 2.'))),
          ],
        },
        {
          id: 's-814-p-upload',
          name: 'Upload plan artifact',
          duration: '3s',
          conclusion: 'success',
          log: [t('0.000s', dim('Uploading tfplan.json (1.8 MB)')), t('2.880s', `${ok()} ${dim('Artifact uploaded')}`)],
        },
      ],
    },
    {
      id: 'j-814-comment',
      name: 'comment plan on pull request',
      status: 'completed',
      conclusion: 'skipped',
      duration: '0s',
      runner: '—',
      needs: ['j-814-plan'],
      steps: [{ id: 's-814-c-comment', name: 'Post plan summary', duration: '0s', conclusion: 'skipped', log: [t('0.000s', dim('Job skipped: plan (eu-north-1) failed'))] }],
    },
  ],
});

/* ======================================================================== *
 *  Run 813 — atlas production deploy (success)
 * ======================================================================== */

const run813 = buildRun({
  id: 'run-813',
  number: 813,
  repoId: 'atlas',
  workflow: 'Deploy production',
  title: 'prod-2026.12.11 — eu-north DNS resilience',
  branch: 'main',
  sha: '6f3a90c2b8e1475d0fa69c3b21e8d74509cf2a16',
  shortSha: '6f3a90c',
  event: 'workflow_dispatch',
  actor: 'noah-w',
  status: 'completed',
  conclusion: 'success',
  createdAt: ago({ days: 1, hours: 2 }),
  duration: '9m 44s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-813-build',
      name: 'build image',
      status: 'completed',
      conclusion: 'success',
      duration: '3m 18s',
      runner: 'atlas-runner · 4 vCPU',
      steps: [
        {
          id: 's-813-b-build',
          name: 'docker buildx build',
          duration: '3m 12s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Building atlas/edge-router:2026.12.11')),
            t('4.204s', dim('#4 [1/6] FROM docker.io/library/golang:1.23-alpine')),
            t('48.882s', dim('#9 [5/6] RUN go build -trimpath -ldflags="-s -w" ./cmd/edge-router')),
            t('176.118s', dim('#12 exporting to image — writing layers 8/8')),
            t('192.440s', `${ok()} ${dim('Pushed atlas/edge-router:2026.12.11')} ${white('sha256:4f1c…')}`),
            t('192.460s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-813-b-scan',
          name: 'trivy image scan',
          duration: '5s',
          conclusion: 'success',
          log: [t('0.000s', dim('Scanning atlas/edge-router:2026.12.11')), t('4.440s', `${ok()} ${dim('0 critical, 0 high findings')}`)],
        },
      ],
    },
    {
      id: 'j-813-plan',
      name: 'plan production',
      status: 'completed',
      conclusion: 'success',
      duration: '1m 48s',
      runner: 'atlas-runner · 4 vCPU',
      needs: ['j-813-build'],
      steps: [
        {
          id: 's-813-p-plan',
          name: 'terraform plan -target=module.edge',
          duration: '1m 44s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run terraform plan -target=module.edge -input=false')),
            t('2.118s', dim('module.edge.aws_route53_record.ns: Refreshing state... [id=Z0918…]')),
            t('28.440s', `  ${yellow('~')} module.edge.aws_route53_record.ns`),
            t('28.444s', `      ${yellow('~')} records = [${red('"ns-114.awsdns-14.org."')} -> ${green('"ns-882.awsdns-22.net."')}]`),
            t('28.450s', `Plan: ${bold('0 to add, 2 to change, 0 to destroy.')}`),
            t('104.118s', `${ok()} ${dim('Plan saved to tfplan')}`),
            t('104.130s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-813-apply',
      name: 'apply production',
      status: 'completed',
      conclusion: 'success',
      duration: '3m 52s',
      runner: 'atlas-runner · 4 vCPU',
      needs: ['j-813-plan'],
      steps: [
        {
          id: 's-813-a-approval',
          name: 'Await production approval',
          duration: '42s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Environment: production')),
            t('0.204s', dim('Required reviewers: noah-w, elena-k')),
            t('41.882s', `${ok()} ${dim('Approved by elena-k after 41s')}`),
          ],
        },
        {
          id: 's-813-a-apply',
          name: 'terraform apply tfplan',
          duration: '3m 04s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run terraform apply -input=false tfplan')),
            t('2.118s', dim('module.edge.aws_route53_record.ns: Modifying... [id=Z0918…]')),
            t('64.440s', dim('module.edge.aws_route53_record.ns: Modifications complete after 62s')),
            t('88.118s', dim('module.edge.aws_route53_record.ca: Modifications complete after 23s')),
            t('182.004s', `${bold(green('Apply complete!'))} ${dim('Resources: 0 added, 2 changed, 0 destroyed.')}`),
            t('182.012s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-813-a-invalidate',
          name: 'invalidate CloudFront cache',
          duration: '2s',
          conclusion: 'success',
          log: [t('0.000s', dim('Invalidation I2K91F4B8 created for /*')), t('1.882s', `${ok()} ${dim('Invalidation accepted')}`)],
        },
      ],
    },
    {
      id: 'j-813-smoke',
      name: 'smoke tests',
      status: 'completed',
      conclusion: 'success',
      duration: '46s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-813-apply'],
      steps: [
        {
          id: 's-813-s-edge',
          name: 'edge-router probes (3 regions)',
          duration: '42s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('Probing edge-router in eu-north-1, eu-west-1, us-east-1')),
            t('18.204s', `${ok()} ${dim('eu-north-1  200 OK  p95 41ms')}`),
            t('22.880s', `${ok()} ${dim('eu-west-1   200 OK  p95 78ms')}`),
            t('41.004s', `${ok()} ${dim('us-east-1   200 OK  p95 112ms')}`),
            t('41.016s', `${ok()} ${bold(green('All smoke checks passed'))}`),
          ],
        },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 2214 — orbit-ui PR checks (success)
 * ======================================================================== */

const run2214 = buildRun({
  id: 'run-2214',
  number: 2214,
  repoId: 'orbit-ui',
  workflow: 'PR checks',
  title: 'feat(tokens): layered elevation tokens',
  branch: 'design/token-v2',
  sha: 'c9a72f013b8e45d6902f1c7a53e8b04d9f2a6c31',
  shortSha: 'c9a72f0',
  event: 'pull_request',
  actor: 'priya-d',
  status: 'completed',
  conclusion: 'success',
  createdAt: ago({ hours: 3, minutes: 40 }),
  duration: '4m 12s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-2214-lint',
      name: 'typecheck & lint',
      status: 'completed',
      conclusion: 'success',
      duration: '52s',
      runner: 'self-hosted · linux-x64',
      steps: [
        {
          id: 's-2214-l-typecheck',
          name: 'tsc --noEmit',
          duration: '41s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run pnpm exec tsc --noEmit')),
            t('0.412s', dim('$ tsc --noEmit')),
            t('40.882s', `${ok()} ${dim('No type errors in 214 files')}`),
            t('40.890s', dim('##[endgroup]')),
          ],
        },
        {
          id: 's-2214-l-eslint',
          name: 'eslint',
          duration: '9s',
          conclusion: 'success',
          log: [t('0.000s', dim('$ eslint . --max-warnings=0')), t('8.440s', `${ok()} ${dim('0 errors, 0 warnings')}`)],
        },
      ],
    },
    {
      id: 'j-2214-test',
      name: 'unit tests (vitest)',
      status: 'completed',
      conclusion: 'success',
      duration: '1m 12s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-2214-lint'],
      steps: [
        {
          id: 's-2214-t-vitest',
          name: 'vitest run --coverage',
          duration: '1m 08s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run pnpm test -- --run --coverage')),
            t('0.884s', dim('RUN  v2.1.8 /build/orbit-ui')),
            t('12.440s', `${green('✓')} src/components/Dialog/Dialog.test.tsx ${dim('(18 tests) 214ms')}`),
            t('18.118s', `${green('✓')} src/components/Toast/Toast.test.tsx ${dim('(12 tests) 98ms')}`),
            t('26.804s', `${green('✓')} src/tokens/elevation.test.ts ${dim('(9 tests) 12ms')}`),
            t('66.204s', `${dim('Test Files')}  ${green('38 passed (38)')}`),
            t('66.208s', `${dim('     Tests')}  ${green('412 passed (412)')}`),
            t('66.212s', `${dim('  Coverage')}  92.4% statements · 88.1% branches`),
            t('66.220s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-2214-storybook',
      name: 'build storybook',
      status: 'completed',
      conclusion: 'success',
      duration: '2m 04s',
      runner: 'nimbus-large · 8 vCPU',
      needs: ['j-2214-lint'],
      steps: [
        {
          id: 's-2214-s-build',
          name: 'storybook build',
          duration: '2m 01s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run pnpm build-storybook --quiet')),
            t('44.118s', dim('vite v6.0.7 building for production...')),
            t('96.440s', dim('✓ 1842 modules transformed.')),
            t('116.882s', dim('dist/assets/index-8f21c4d9.js  412.08 kB │ gzip: 118.44 kB')),
            t('120.006s', `${ok()} ${dim('Storybook built to storybook-static')}`),
            t('120.012s', dim('##[endgroup]')),
          ],
        },
      ],
    },
    {
      id: 'j-2214-visual',
      name: 'visual regression',
      status: 'completed',
      conclusion: 'success',
      duration: '2m 31s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-2214-storybook'],
      steps: [
        {
          id: 's-2214-v-chromatic',
          name: 'playwright visual snapshots',
          duration: '2m 26s',
          conclusion: 'success',
          log: [
            t('0.000s', dim('##[group]Run playwright test --project=visual')),
            t('4.882s', dim('Running 128 snapshots across 32 stories')),
            t('88.204s', `${green('✓')} 128 snapshots passed`),
            t('142.440s', `${ok()} ${dim('0 visual changes against baseline v2.3.0')}`),
            t('142.460s', dim('##[endgroup]')),
          ],
        },
      ],
    },
  ],
});

/* ======================================================================== *
 *  Run 2213 — orbit-ui PR checks (failing focus test)
 * ======================================================================== */

const run2213 = buildRun({
  id: 'run-2213',
  number: 2213,
  repoId: 'orbit-ui',
  workflow: 'PR checks',
  title: 'fix(popover): restore focus return for nested dialogs',
  branch: 'fix/popover-focus',
  sha: '4f8c1a9e07d2b536a8e0cb419d7f62a03e5b1c98',
  shortSha: '4f8c1a9',
  event: 'pull_request',
  actor: 'priya-d',
  status: 'completed',
  conclusion: 'failure',
  createdAt: ago({ days: 1, hours: 2 }),
  duration: '2m 51s',
  attempt: 1,
  isLatest: true,
  jobs: [
    {
      id: 'j-2213-lint',
      name: 'typecheck & lint',
      status: 'completed',
      conclusion: 'success',
      duration: '47s',
      runner: 'self-hosted · linux-x64',
      steps: [
        {
          id: 's-2213-l-typecheck',
          name: 'tsc --noEmit',
          duration: '39s',
          conclusion: 'success',
          log: [t('0.000s', dim('$ tsc --noEmit')), t('38.440s', `${ok()} ${dim('No type errors in 216 files')}`)],
        },
        {
          id: 's-2213-l-eslint',
          name: 'eslint',
          duration: '8s',
          conclusion: 'success',
          log: [t('0.000s', dim('$ eslint . --max-warnings=0')), t('7.882s', `${ok()} ${dim('0 errors, 0 warnings')}`)],
        },
      ],
    },
    {
      id: 'j-2213-test',
      name: 'unit tests (vitest)',
      status: 'completed',
      conclusion: 'failure',
      duration: '1m 58s',
      runner: 'self-hosted · linux-x64',
      needs: ['j-2213-lint'],
      steps: [
        {
          id: 's-2213-t-vitest',
          name: 'vitest run --coverage',
          duration: '1m 54s',
          conclusion: 'failure',
          log: [
            t('0.000s', dim('##[group]Run pnpm test -- --run')),
            t('0.884s', dim('RUN  v2.1.8 /build/orbit-ui')),
            t('8.204s', `${green('✓')} src/components/Dialog/Dialog.test.tsx ${dim('(18 tests) 212ms')}`),
            t('22.440s', `${red('❯')} src/components/Dialog/Dialog.nested.test.tsx ${dim('(6 tests | 1 failed) 480ms')}`),
            t('48.118s', `${red('×')} returns focus to the trigger after the nested dialog closes`),
            t('48.122s', red('  → expected document.activeElement to be <button data-testid="open-popover">')),
            t('48.126s', red('    received <body>')),
            t('48.130s', ''),
            t('48.134s', dim('  at src/components/Dialog/Dialog.nested.test.tsx:88:31')),
            t('48.140s', dim('  at runTest (node_modules/.pnpm/@vitest+runner.../runner.js:1826:9)')),
            t('118.004s', ''),
            t('118.008s', `${red('Test Files')}  ${red('1 failed')} | 37 passed (38)`),
            t('118.012s', `${red('     Tests')}  ${red('1 failed')} | 411 passed (412)`),
            t('118.016s', `${dim('  Duration')}  42.18s`),
            t('118.020s', dim('##[endgroup]')),
            t('118.024s', bold(red('Error: Process completed with exit code 1.'))),
          ],
        },
      ],
    },
    {
      id: 'j-2213-visual',
      name: 'visual regression',
      status: 'completed',
      conclusion: 'skipped',
      duration: '0s',
      runner: '—',
      needs: ['j-2213-test'],
      steps: [{ id: 's-2213-v-skip', name: 'playwright visual snapshots', duration: '0s', conclusion: 'skipped', log: [t('0.000s', dim('Skipped: unit tests (vitest) failed'))] }],
    },
  ],
});

/* ======================================================================== *
 *  Exports
 * ======================================================================== */

export const workflowRuns: WorkflowRun[] = [
  run1849,
  run1848,
  run1847,
  run1846,
  run1845,
  run1844,
  run814,
  run813,
  run2214,
  run2213,
];

export function getRunById(id: string): WorkflowRun | undefined {
  return workflowRuns.find((run) => run.id === id);
}

/**
 * Replacement logs used by the re-run simulation. Keyed by step id, these are
 * what the step prints once the pipeline is fixed — no red lines, a happy
 * exit code, and a realistic summary.
 */
export const rerunSuccessLogs: Record<string, string[]> = {
  's-1847-test-run': [
    t('0.000s', dim('##[group]Run cargo test --workspace -- --nocapture')),
    t('0.008s', `${dim('>')} cargo test --workspace -- --nocapture`),
    t('0.104s', dim('   Compiling nimbus-raft v0.4.2 (/build/nimbus/crates/raft)')),
    t('12.882s', dim('    Finished `test` profile [unoptimized + debuginfo] target(s) in 12.9s')),
    t('12.940s', dim('     Running unittests src/lib.rs (target/debug/deps/nimbus_transport)')),
    t('13.118s', `${green('test result: ok.')} 42 passed; 0 failed; 0 ignored; finished in 0.51s`),
    t('16.204s', dim('     Running unittests src/lib.rs (target/debug/deps/nimbus_raft)')),
    t('16.440s', `${green('test raft::election::single_node_becomes_leader ...')} ${green('ok')}`),
    t('17.118s', `${green('test raft::replication::lagging_follower_catches_up ...')} ${green('ok')}`),
    t('18.004s', `${green('test raft::partition_heal::heals_without_stepping_down ...')} ${green('ok')}`),
    t('19.882s', `${green('test raft::read_index::linearizable_read_after_leader_change ...')} ${green('ok')}`),
    t('64.220s', dim('test result: ') + green('ok.') + dim(' 88 passed; 0 failed; 2 ignored; finished in 48.02s')),
    t('64.228s', ''),
    t('64.232s', `${ok()} ${bold(green('All 130 tests passed'))} ${dim('in 64.2s')}`),
  ],
  's-814-p-plan': [
    t('0.000s', dim('##[group]Run terraform plan -input=false -lock-timeout=60s -out=tfplan')),
    t('1.882s', dim('module.eks.aws_eks_node_group.build: Refreshing state... [id=nimbus-build-2026]')),
    t('22.440s', dim('module.builders.aws_launch_template.build: Refreshing state... [id=lt-0a91c4f78b2e]')),
    t('38.220s', ''),
    t('38.224s', bold('Terraform used the selected providers to generate the following execution plan.')),
    t('38.240s', `  ${yellow('~')} module.builders.aws_launch_template.build`),
    t('38.244s', `      ${yellow('~')} instance_type = "m6i.4xlarge" -> "m7g.4xlarge"`),
    t('38.262s', `Plan: ${bold('12 to add, 4 to change, 2 to destroy.')}`),
    t('38.272s', ''),
    t('39.004s', dim('opa eval --format pretty --data policies/ --input tfplan.json data.infrastructure.deny')),
    t('39.412s', `${ok()} ${dim('0 policy violations — capacity review RFC-118 approved')}`),
    t('41.118s', `${ok()} ${dim('Plan saved to tfplan')}`),
    t('41.130s', dim('##[endgroup]')),
  ],
  's-2213-t-vitest': [
    t('0.000s', dim('##[group]Run pnpm test -- --run')),
    t('0.884s', dim('RUN  v2.1.8 /build/orbit-ui')),
    t('8.204s', `${green('✓')} src/components/Dialog/Dialog.test.tsx ${dim('(18 tests) 210ms')}`),
    t('22.440s', `${green('✓')} src/components/Dialog/Dialog.nested.test.tsx ${dim('(6 tests) 452ms')}`),
    t('34.118s', `${green('✓')} src/components/Popover/Popover.test.tsx ${dim('(24 tests) 680ms')}`),
    t('118.004s', ''),
    t('118.008s', `${dim('Test Files')}  ${green('38 passed (38)')}`),
    t('118.012s', `${dim('     Tests')}  ${green('412 passed (412)')}`),
    t('118.016s', `${dim('  Duration')}  41.94s`),
    t('118.020s', dim('##[endgroup]')),
    t('118.024s', `${ok()} ${bold(green('Focus return verified for nested dialogs'))}`),
  ],
};
