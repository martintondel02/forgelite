import type { AccessToken, AuditEntry, Runner, ServiceHealth, Webhook } from '../types';
import { ago } from '../lib/utils';

/**
 * Ops workstream fixture data for repository settings, user security and the
 * self-hosted instance admin surfaces. Everything is deterministic: relative
 * timestamps are derived from `ago()` at module load so the instance always
 * looks live, while ids and payloads stay stable across rerenders.
 */

const json = (value: unknown) => JSON.stringify(value, null, 2);

/* ======================================================================== *
 *  Webhooks + delivery history
 * ======================================================================== */

const pushPayload = (repo: string, branch: string, after: string) =>
  json({
    ref: `refs/heads/${branch}`,
    before: '3ad9c71e5f0b2468a91d7c3e20bb458f6c1e9a07',
    after,
    created: false,
    deleted: false,
    forced: false,
    compare: `https://forge.nimbus.dev/${repo}/compare/3ad9c71e5f0b…${after.slice(0, 7)}`,
    repository: {
      id: repo === 'nimbus-labs/nimbus' ? 'repo-nimbus' : 'repo-atlas',
      full_name: repo,
      private: repo !== 'nimbus-labs/nimbus',
      default_branch: 'main',
    },
    commits: [
      {
        id: after,
        message: 'raft: hold read index across partition heal',
        author: { name: 'Elena Kovacs', email: 'elena@nimbus.dev', username: 'elena-k' },
        added: ['crates/raft/src/index.rs'],
        modified: ['crates/raft/src/partition_heal.rs', 'crates/raft/tests/heal.rs'],
        removed: [],
      },
      {
        id: '0d4f8a2c6b19e375fa8201c4d9e6b75a13c08f42',
        message: 'docs: clarify read-index invariants during heal',
        author: { name: 'Martin Tondel', email: 'martin@nimbus.dev', username: 'martin-tondel' },
        added: [],
        modified: ['docs/architecture/raft.md'],
        removed: [],
      },
    ],
    sender: { login: 'elena-k', id: 'user-elena-k', type: 'User' },
  });

const prPayload = (repo: string, number: number, title: string, action: string) =>
  json({
    action,
    number,
    pull_request: {
      number,
      title,
      state: 'open',
      draft: false,
      merged: false,
      html_url: `https://forge.nimbus.dev/${repo}/pull/${number}`,
      head: { ref: 'feat/quic-transport', sha: '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06' },
      base: { ref: 'main', sha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2' },
      user: { login: 'kenji-s', type: 'User' },
      additions: 1841,
      deletions: 212,
      changed_files: 14,
      labels: [{ name: 'transport' }, { name: 'performance' }],
      requested_reviewers: [{ login: 'elena-k' }, { login: 'martin-tondel' }],
    },
    repository: { full_name: repo, private: false, default_branch: 'main' },
    sender: { login: 'kenji-s', type: 'User' },
  });

export const webhooks: Webhook[] = [
  {
    id: 'wh-nimbus-ci',
    repoId: 'nimbus',
    url: 'https://ci.nimbus.dev/hooks/forgelite',
    events: ['push', 'pull_request', 'workflow_run'],
    active: true,
    contentType: 'application/json',
    secret: 'whsec_9f21c4d8e7a34b6f05c1',
    lastStatus: 200,
    lastDeliveredAt: ago({ minutes: 12 }),
    createdAt: ago({ days: 214 }),
    deliveries: [
      {
        id: 'del_7f2c1a94',
        event: 'pull_request',
        status: 200,
        duration: 142,
        deliveredAt: ago({ minutes: 12 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'pull_request',
          'X-ForgeLite-Delivery': '7f2c1a94-51d8-4c0e-9a31-6b8f0f2a1e77',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-ci',
          'X-ForgeLite-Hook-Repo': 'nimbus-labs/nimbus',
          'X-Hub-Signature-256': 'sha256=1f8c94de22a7b6c0e3d45198ff0a72bc1d9e4f60a7b2c8d31ae5f0c4b7d29a86',
        },
        requestBody: prPayload('nimbus-labs/nimbus', 142, 'transport: implement QUIC connection migration + 0-RTT resumption', 'opened'),
        responseHeaders: {
          'content-type': 'application/json; charset=utf-8',
          'x-request-id': 'req_01J8K4Q6N7M2F1',
          server: 'nimbus-ci/2.14.0',
          'cache-control': 'no-store',
        },
        responseBody: json({
          ok: true,
          accepted: 1,
          pipeline: 'transport-e2e',
          queued_run: 'run-1848',
          message: 'pipeline accepted in 18ms',
        }),
        ok: true,
      },
      {
        id: 'del_5b90d3e1',
        event: 'push',
        status: 200,
        duration: 118,
        deliveredAt: ago({ minutes: 46 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'push',
          'X-ForgeLite-Delivery': '5b90d3e1-0a2f-4e88-b7bd-32c4f6a90c1d',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-ci',
          'X-ForgeLite-Hook-Repo': 'nimbus-labs/nimbus',
          'X-Hub-Signature-256': 'sha256=ab29f0c4d18e7b3a96f2501cc47d9e8ab0f6c2d13e4a7b89105fd3c6e2a4b7d9',
        },
        requestBody: pushPayload('nimbus-labs/nimbus', 'fix/raft-partition-heal', 'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11'),
        responseHeaders: {
          'content-type': 'application/json; charset=utf-8',
          'x-request-id': 'req_01J8K3X2B9Q7T4',
          server: 'nimbus-ci/2.14.0',
        },
        responseBody: json({ ok: true, accepted: 1, pipeline: 'ci', queued_run: 'run-1847', message: 'pipeline accepted in 21ms' }),
        ok: true,
      },
      {
        id: 'del_1a4e77c2',
        event: 'workflow_run',
        status: 202,
        duration: 96,
        deliveredAt: ago({ hours: 2, minutes: 12 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'workflow_run',
          'X-ForgeLite-Delivery': '1a4e77c2-9d31-4a5b-8e02-f0c6b41d2a93',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-ci',
          'X-ForgeLite-Hook-Repo': 'nimbus-labs/nimbus',
          'X-Hub-Signature-256': 'sha256=76e2b0c19af34d8e5c2b7f019a48e6d3c0b29f715d8a4e6c31b07f9a2d5c8e14',
        },
        requestBody: json({
          action: 'completed',
          workflow_run: {
            id: 'run-1846',
            name: 'Nightly fuzz',
            conclusion: 'success',
            head_branch: 'main',
            head_sha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
            run_attempt: 1,
            duration_in_seconds: 2892,
          },
          repository: { full_name: 'nimbus-labs/nimbus' },
          sender: { login: 'forge-ci[bot]', type: 'Bot' },
        }),
        responseHeaders: {
          'content-type': 'application/json',
          'x-request-id': 'req_01J8JZ8V1R6P2B',
          server: 'nimbus-ci/2.14.0',
        },
        responseBody: json({ ok: true, accepted: 1, artifact: 'fuzz-summary-1846.json' }),
        ok: true,
      },
      {
        id: 'del_2c81f0ab',
        event: 'pull_request',
        status: 410,
        duration: 612,
        deliveredAt: ago({ days: 3, hours: 1 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'pull_request',
          'X-ForgeLite-Delivery': '2c81f0ab-6f24-4b8d-90e1-b1a7c40d55fa',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-ci',
          'X-ForgeLite-Hook-Repo': 'nimbus-labs/nimbus',
          'X-Hub-Signature-256': 'sha256=5d04a97e3c1b8f260e47d9a1c058b3f6e2a4d7c90b1e8f3a6c5d2b4e7f019a38',
        },
        requestBody: prPayload('nimbus-labs/nimbus', 139, 'fix(raft): don’t step down during partition heal', 'synchronize'),
        responseHeaders: {
          'content-type': 'text/plain',
          'x-request-id': 'req_01J8H2M4K3N8V1',
          server: 'nimbus-ci/2.13.4',
        },
        responseBody: '410 Gone — pipeline transport-e2e was retired on 2026-12-10.\nUpdate the ForgeLite webhook to the ci-v2 endpoint.',
        ok: false,
      },
    ],
  },
  {
    id: 'wh-nimbus-slack',
    repoId: 'nimbus',
    url: 'https://hooks.slack.com/services/T06NIMBUS/B08C4F2KQ/x9Vt4rPz7Lm2',
    events: ['pull_request', 'workflow_run', 'release'],
    active: true,
    contentType: 'application/json',
    secret: 'whsec_4d82b7e091c6a3f5',
    lastStatus: 200,
    lastDeliveredAt: ago({ hours: 2, minutes: 12 }),
    createdAt: ago({ days: 92 }),
    deliveries: [
      {
        id: 'del_9e30c1f7',
        event: 'workflow_run',
        status: 200,
        duration: 204,
        deliveredAt: ago({ hours: 2, minutes: 12 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'workflow_run',
          'X-ForgeLite-Delivery': '9e30c1f7-4a2d-4c31-85e6-17b0a2d4f6c9',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-slack',
          'X-Hub-Signature-256': 'sha256=b0e41c7a9d2f8e16c5a407b3d9e2f6c18a5d7042e9b31f6c8a4d27e0b5f9c1a3',
        },
        requestBody: json({
          text: 'Nightly fuzz passed on nimbus',
          blocks: [
            { type: 'section', text: { type: 'mrkdwn', text: '*Nightly fuzz* completed successfully in `48m 12s`' } },
            { type: 'context', elements: [{ type: 'mrkdwn', text: '8,637,034 executions · 0 crashes · main@7c1e4a9' }] },
          ],
        }),
        responseHeaders: { 'content-type': 'text/plain', 'x-slack-req-id': 'f7c9a2e1b4', server: 'cloudflare' },
        responseBody: 'ok',
        ok: true,
      },
      {
        id: 'del_3d7a8b02',
        event: 'pull_request',
        status: 200,
        duration: 188,
        deliveredAt: ago({ hours: 3, minutes: 41 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'pull_request',
          'X-ForgeLite-Delivery': '3d7a8b02-8c5e-4f19-a7b3-02d1c6e9f845',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-slack',
          'X-Hub-Signature-256': 'sha256=c41d90e7b2a8f6c3e15d7042b9a8c6f0e3d1b7a2c9f4e6d085a3b7c1e2f9d4a6',
        },
        requestBody: json({
          text: 'Review requested: transport: implement QUIC connection migration + 0-RTT resumption',
          blocks: [
            { type: 'section', text: { type: 'mrkdwn', text: '*<@U04NIMBUS> review requested* on `nimbus#142`' } },
            { type: 'context', elements: [{ type: 'mrkdwn', text: '+1,841 −212 · 14 files · checks 3/3 passing' }] },
          ],
        }),
        responseHeaders: { 'content-type': 'text/plain', 'x-slack-req-id': 'e1b4c7a90d', server: 'cloudflare' },
        responseBody: 'ok',
        ok: true,
      },
    ],
  },
  {
    id: 'wh-nimbus-release',
    repoId: 'nimbus',
    url: 'https://ops.nimbus.dev/api/github/release',
    events: ['release'],
    active: false,
    contentType: 'application/x-www-form-urlencoded',
    secret: 'whsec_7c1a9e0b4d2f8c63',
    lastStatus: 503,
    lastDeliveredAt: ago({ days: 2, hours: 4 }),
    createdAt: ago({ days: 61 }),
    deliveries: [
      {
        id: 'del_6f2a91c4',
        event: 'release',
        status: 503,
        duration: 3021,
        deliveredAt: ago({ days: 2, hours: 4 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-ForgeLite-Event': 'release',
          'X-ForgeLite-Delivery': '6f2a91c4-2d70-4b8e-91c3-58a0f7d2e614',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-release',
          'X-Hub-Signature-256': 'sha256=90a3c7e2b1d4f8a6c0e5d2b7f19a3c8e6d4b0f2a7c1e9d5b386a4f0c2e7b1d94',
        },
        requestBody: json({
          action: 'published',
          release: {
            tag_name: 'v0.4.2',
            name: 'v0.4.2 — quieter transports',
            prerelease: false,
            draft: false,
            target_commitish: 'main',
            assets: [
              { name: 'nimbus-v0.4.2-x86_64.tar.zst', size: 44892160, download_count: 812 },
              { name: 'nimbus-v0.4.2-aarch64.tar.zst', size: 41267712, download_count: 472 },
            ],
          },
          repository: { full_name: 'nimbus-labs/nimbus' },
        }),
        responseHeaders: { 'content-type': 'text/html', server: 'nginx/1.27.3', 'retry-after': '30' },
        responseBody:
          '<html>\n<head><title>503 Service Temporarily Unavailable</title></head>\n<body><h1>503 Service Temporarily Unavailable</h1>\n<p>ops-api is restarting (deploy 2026.12.11-4). Retry with backoff.</p>\n</body>\n</html>',
        ok: false,
      },
      {
        id: 'del_0c48e2b7',
        event: 'release',
        status: 200,
        duration: 174,
        deliveredAt: ago({ days: 18, hours: 2 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-ForgeLite-Event': 'release',
          'X-ForgeLite-Delivery': '0c48e2b7-51a9-4d3f-80c6-9be27a1f5d08',
          'X-ForgeLite-Hook-Id': 'wh-nimbus-release',
          'X-Hub-Signature-256': 'sha256=2b8f6a13c0d7e594a2b6f081c3d9e7a4b2f0c8d61e3a9b5f7c2d408e6a1b9f53',
        },
        requestBody: json({ action: 'published', release: { tag_name: 'v0.4.1', prerelease: false } }),
        responseHeaders: { 'content-type': 'application/json', server: 'nginx/1.27.3' },
        responseBody: json({ ok: true, mirror: 'us-east-1', replicated: true }),
        ok: true,
      },
    ],
  },
  {
    id: 'wh-atlas-argocd',
    repoId: 'atlas',
    url: 'https://argocd.nimbus.dev/api/webhook',
    events: ['push', 'release'],
    active: true,
    contentType: 'application/json',
    secret: 'whsec_1e7f0c93ab42d865',
    lastStatus: 200,
    lastDeliveredAt: ago({ days: 1, hours: 2 }),
    createdAt: ago({ days: 401 }),
    deliveries: [
      {
        id: 'del_8b14d6e0',
        event: 'push',
        status: 200,
        duration: 231,
        deliveredAt: ago({ days: 1, hours: 2 }),
        requestHeaders: {
          'User-Agent': 'ForgeLite-Hookshot/1.8.3',
          'Content-Type': 'application/json',
          'X-ForgeLite-Event': 'push',
          'X-ForgeLite-Delivery': '8b14d6e0-3f92-4a71-b6c8-41d0f7e2a95b',
          'X-ForgeLite-Hook-Id': 'wh-atlas-argocd',
          'X-Hub-Signature-256': 'sha256=6e1d8f0b3a7c2e59d4b1f806c3a9e5d72b4f0c8a61d3e9b5f7c2a04d8e1b6f39',
        },
        requestBody: pushPayload('nimbus-labs/atlas', 'main', '6f3a90c2b8e1475d0fa69c3b21e8d74509cf2a16'),
        responseHeaders: { 'content-type': 'application/json', server: 'argocd-server/v2.13.1' },
        responseBody: json({ status: 'ok', apps: ['edge-router', 'edge-router-canary'], synced: false, message: 'sync queued' }),
        ok: true,
      },
    ],
  },
];

/* ======================================================================== *
 *  Personal access tokens
 * ======================================================================== */

export const accessTokens: AccessToken[] = [
  {
    id: 'tok-nimbus-cli',
    name: 'nimbus-cli · MacBook Pro',
    prefix: 'flt_pat_9k2h4x',
    scopes: ['repo:read', 'workflow:read', 'user:read'],
    createdAt: ago({ days: 92 }),
    lastUsedAt: ago({ hours: 2, minutes: 4 }),
    expiresAt: ago({ days: -88 }),
  },
  {
    id: 'tok-ci-deploy',
    name: 'CI deploy · staging',
    prefix: 'flt_pat_3m8q1z',
    scopes: ['repo:write', 'workflow:write', 'packages:read'],
    createdAt: ago({ days: 41 }),
    lastUsedAt: ago({ minutes: 12 }),
    expiresAt: ago({ days: -141 }),
  },
  {
    id: 'tok-terraform-atlas',
    name: 'terraform-atlas',
    prefix: 'flt_pat_7c0e5v',
    scopes: ['repo:read', 'org:read'],
    createdAt: ago({ days: 200 }),
    lastUsedAt: ago({ days: 30 }),
    expiresAt: ago({ days: 3 }),
  },
  {
    id: 'tok-orbit-design-sync',
    name: 'orbit tokens sync',
    prefix: 'flt_pat_2p6r8d',
    scopes: ['repo:read', 'packages:write'],
    createdAt: ago({ days: 12 }),
    lastUsedAt: ago({ days: 1, hours: 6 }),
    expiresAt: ago({ days: -318 }),
  },
  {
    id: 'tok-old-laptop',
    name: 'old-laptop (retired)',
    prefix: 'flt_pat_5t1u3n',
    scopes: ['repo:write', 'user:read'],
    createdAt: ago({ days: 302 }),
    lastUsedAt: ago({ days: 164 }),
    revoked: true,
  },
];

export interface TokenScope {
  id: string;
  label: string;
  description: string;
}

export interface TokenScopeGroup {
  id: string;
  label: string;
  description: string;
  scopes: TokenScope[];
}

export const tokenScopeGroups: TokenScopeGroup[] = [
  {
    id: 'repo',
    label: 'Repositories',
    description: 'Repository content, pull requests and settings.',
    scopes: [
      { id: 'repo:read', label: 'repo:read', description: 'Clone, fetch and read files, issues and pull requests.' },
      { id: 'repo:write', label: 'repo:write', description: 'Push commits, open pull requests and manage labels.' },
      { id: 'repo:admin', label: 'repo:admin', description: 'Manage webhooks, deploy keys and branch protection.' },
    ],
  },
  {
    id: 'workflow',
    label: 'Workflows',
    description: 'CI pipelines, artifacts and runner infrastructure.',
    scopes: [
      { id: 'workflow:read', label: 'workflow:read', description: 'Read runs, logs, artifacts and check results.' },
      { id: 'workflow:write', label: 'workflow:write', description: 'Trigger workflows, cancel runs and re-run jobs.' },
      { id: 'runner:admin', label: 'runner:admin', description: 'Register, pause and remove self-hosted runners.' },
    ],
  },
  {
    id: 'packages',
    label: 'Packages',
    description: 'Container and binary package registries.',
    scopes: [
      { id: 'packages:read', label: 'packages:read', description: 'Download packages from the instance registry.' },
      { id: 'packages:write', label: 'packages:write', description: 'Publish and delete packages.' },
    ],
  },
  {
    id: 'org',
    label: 'Organisation',
    description: 'Teams, membership and instance-level settings.',
    scopes: [
      { id: 'org:read', label: 'org:read', description: 'Read organisation members, teams and audit events.' },
      { id: 'org:admin', label: 'org:admin', description: 'Manage members, seats, SSO and audit export.' },
    ],
  },
  {
    id: 'user',
    label: 'User',
    description: 'Information about the token owner.',
    scopes: [
      { id: 'user:read', label: 'user:read', description: 'Read your profile, emails and SSH keys.' },
      { id: 'user:email', label: 'user:email', description: 'Request the primary email address via the API.' },
    ],
  },
];

/* ======================================================================== *
 *  Self-hosted runners
 * ======================================================================== */

export const runners: Runner[] = [
  {
    id: 'runner-nimbus-01',
    name: 'nimbus-runner-01',
    status: 'busy',
    labels: ['self-hosted', 'linux', 'x64', 'nimbus-large'],
    os: 'Ubuntu 24.04.2 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 18422,
    lastSeen: ago({ seconds: 8 }),
    uptime: '41d 6h',
    cpu: 78,
    memory: 64,
  },
  {
    id: 'runner-nimbus-02',
    name: 'nimbus-runner-02',
    status: 'online',
    labels: ['self-hosted', 'linux', 'x64'],
    os: 'Ubuntu 24.04.2 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 18007,
    lastSeen: ago({ seconds: 14 }),
    uptime: '41d 6h',
    cpu: 23,
    memory: 41,
  },
  {
    id: 'runner-nimbus-03',
    name: 'nimbus-runner-03',
    status: 'busy',
    labels: ['self-hosted', 'linux', 'x64', 'nimbus-large'],
    os: 'Ubuntu 24.04.2 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 17988,
    lastSeen: ago({ seconds: 5 }),
    uptime: '41d 6h',
    cpu: 61,
    memory: 52,
  },
  {
    id: 'runner-mac-01',
    name: 'mac-mini-m2-01',
    status: 'online',
    labels: ['self-hosted', 'macos', 'arm64', 'xcode-16'],
    os: 'macOS 15.2 Sequoia',
    arch: 'arm64',
    version: 'forge-runner 1.8.3',
    jobs: 6218,
    lastSeen: ago({ seconds: 21 }),
    uptime: '12d 19h',
    cpu: 12,
    memory: 38,
  },
  {
    id: 'runner-mac-02',
    name: 'mac-mini-m2-02',
    status: 'offline',
    labels: ['self-hosted', 'macos', 'arm64', 'xcode-16'],
    os: 'macOS 15.2 Sequoia',
    arch: 'arm64',
    version: 'forge-runner 1.8.3',
    jobs: 5980,
    lastSeen: ago({ hours: 3, minutes: 12 }),
    uptime: '—',
    cpu: 0,
    memory: 0,
  },
  {
    id: 'runner-gpu-01',
    name: 'gpu-fuzzer-01',
    status: 'online',
    labels: ['self-hosted', 'linux', 'x64', 'gpu', 'fuzz'],
    os: 'Ubuntu 22.04.5 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 912,
    lastSeen: ago({ seconds: 11 }),
    uptime: '6d 4h',
    cpu: 44,
    memory: 71,
  },
  {
    id: 'runner-gpu-02',
    name: 'gpu-fuzzer-02',
    status: 'offline',
    labels: ['self-hosted', 'linux', 'x64', 'gpu', 'fuzz'],
    os: 'Ubuntu 22.04.5 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 887,
    lastSeen: ago({ days: 2, hours: 6 }),
    uptime: '—',
    cpu: 0,
    memory: 0,
  },
  {
    id: 'runner-atlas-01',
    name: 'atlas-runner-01',
    status: 'online',
    labels: ['self-hosted', 'linux', 'x64', 'terraform'],
    os: 'Ubuntu 24.04.2 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 2441,
    lastSeen: ago({ seconds: 33 }),
    uptime: '18d 2h',
    cpu: 17,
    memory: 29,
  },
  {
    id: 'runner-arc-7f2c',
    name: 'arc-ephemeral-7f2c',
    status: 'busy',
    labels: ['self-hosted', 'linux', 'x64', 'ephemeral'],
    os: 'Ubuntu 24.04.2 LTS',
    arch: 'x86_64',
    version: 'forge-runner 1.8.3',
    jobs: 3,
    lastSeen: ago({ seconds: 2 }),
    uptime: '22m',
    cpu: 89,
    memory: 73,
  },
];

export const runnerRegistrationToken = {
  token: 'GRT_2f8c41a9d7e053b6',
  createdAt: ago({ days: 12 }),
  expiresAt: ago({ days: -18 }),
  prefix: 'GRT_2f8c…',
};

export const runnerFleetTotals = {
  total: 9,
  online: 4,
  busy: 3,
  offline: 2,
  jobsLast24h: 214,
  avgCpu: 42,
  avgMemory: 51,
};

/* ======================================================================== *
 *  Service health + incidents
 * ======================================================================== */

export const serviceHealth: ServiceHealth[] = [
  {
    name: 'Web app',
    status: 'operational',
    latency: '34 ms',
    uptime: '99.99%',
    detail: 'p95 across 3 probes · forge.nimbus.dev',
  },
  {
    name: 'Git HTTP',
    status: 'operational',
    latency: '41 ms',
    uptime: '99.98%',
    detail: '1,284 clones and 342 pushes in the last 24h',
  },
  {
    name: 'SSH frontend',
    status: 'operational',
    latency: '12 ms',
    uptime: '99.99%',
    detail: 'ed25519 host key · 22/tcp · 96 concurrent sessions',
  },
  {
    name: 'Webhooks dispatcher',
    status: 'operational',
    latency: '88 ms',
    uptime: '99.97%',
    detail: '24,118 deliveries in the last 24h · 0 stuck',
  },
  {
    name: 'PostgreSQL 16.4',
    status: 'operational',
    latency: '2.1 ms',
    uptime: '99.999%',
    detail: 'Primary + 2 read replicas · lag 84 ms',
  },
  {
    name: 'Redis 7.2',
    status: 'operational',
    latency: '0.6 ms',
    uptime: '100%',
    detail: 'Cache + job queue · 4.2 GB / 16 GB',
  },
  {
    name: 'Object storage (MinIO)',
    status: 'degraded',
    latency: '412 ms',
    uptime: '99.91%',
    detail: 'Compaction backlog · writes still accepted',
  },
  {
    name: 'Search indexer',
    status: 'degraded',
    latency: '180 ms',
    uptime: '99.84%',
    detail: 'Re-indexing 4,218 records after runner upgrade',
  },
  {
    name: 'Runner controller',
    status: 'operational',
    latency: '18 ms',
    uptime: '99.99%',
    detail: '9 registered runners · 5 jobs in flight',
  },
  {
    name: 'SMTP relay',
    status: 'operational',
    latency: '204 ms',
    uptime: '99.95%',
    detail: 'Last digest batch 06:00 UTC · 128 recipients',
  },
];

export interface IncidentUpdate {
  at: string;
  body: string;
}

export interface ServiceIncident {
  id: string;
  service: string;
  title: string;
  severity: 'minor' | 'major';
  status: 'monitoring' | 'identified';
  owner: string;
  startedAt: string;
  updates: IncidentUpdate[];
}

export const incidents: ServiceIncident[] = [
  {
    id: 'inc-2026-0412',
    service: 'Object storage (MinIO)',
    title: 'Elevated PUT latency while the storage cluster compacts',
    severity: 'minor',
    status: 'monitoring',
    owner: 'noah-w',
    startedAt: ago({ hours: 1, minutes: 46 }),
    updates: [
      { at: ago({ hours: 1, minutes: 46 }), body: 'Automated probe flagged p99 PUT latency above 300 ms. Writes are succeeding; artifact uploads are slower than usual.' },
      { at: ago({ hours: 1, minutes: 12 }), body: 'Root cause: a full compaction sweep of the artifacts bucket is competing for disk throughput. Throttled compaction to 60% of IOPS.' },
      { at: ago({ minutes: 24 }), body: 'Latency trending down (412 ms → 268 ms p99). Keeping the incident open until the sweep finishes.' },
    ],
  },
  {
    id: 'inc-2026-0411',
    service: 'Search indexer',
    title: 'Search backlog after runner upgrade re-indexes workflow history',
    severity: 'minor',
    status: 'identified',
    owner: 'rafael-m',
    startedAt: ago({ hours: 3, minutes: 8 }),
    updates: [
      { at: ago({ hours: 3, minutes: 8 }), body: 'Repository search results are delayed for workflow and issue content. Code search is unaffected.' },
      { at: ago({ hours: 2, minutes: 20 }), body: 'Upgrade to forge-runner 1.8.3 invalidated 4,218 cached index documents; re-index worker is draining the queue at 42 records/s.' },
    ],
  },
];

/* ======================================================================== *
 *  30-day activity + instance capacity
 * ======================================================================== */

export interface ActivityDay {
  date: string;
  runs: number;
  failures: number;
  pushes: number;
  merges: number;
}

const activityPattern: Array<[number, number, number, number]> = [
  [64, 1, 28, 4],
  [71, 2, 31, 6],
  [83, 3, 38, 9],
  [96, 2, 44, 11],
  [87, 4, 39, 8],
  [52, 1, 22, 3],
  [41, 0, 14, 2],
  [78, 2, 34, 5],
  [92, 4, 41, 8],
  [104, 3, 47, 12],
  [98, 2, 42, 10],
  [89, 5, 39, 7],
  [47, 1, 19, 3],
  [38, 0, 12, 1],
  [81, 2, 35, 6],
  [95, 3, 44, 9],
  [112, 4, 52, 14],
  [109, 2, 48, 12],
  [101, 6, 43, 9],
  [58, 1, 24, 4],
  [45, 0, 17, 2],
  [86, 2, 38, 7],
  [99, 3, 45, 10],
  [118, 4, 56, 15],
  [114, 2, 51, 13],
  [107, 7, 47, 11],
  [63, 1, 27, 5],
  [49, 0, 19, 3],
  [91, 2, 41, 9],
  [104, 3, 48, 12],
];

export const activity30d: ActivityDay[] = activityPattern.map(([runs, failures, pushes, merges], index) => ({
  date: ago({ days: 29 - index }),
  runs,
  failures,
  pushes,
  merges,
}));

export interface StorageSegment {
  id: string;
  label: string;
  gb: number;
  tone: 'accent' | 'info' | 'purple' | 'muted';
}

export const storageUsage = {
  totalGb: 768,
  usedGb: 521.4,
  freeGb: 246.6,
  backupSizeGb: 218,
  lastBackupAt: ago({ minutes: 42 }),
  backupSchedule: 'Daily at 01:00 UTC',
  backupRetention: '30 days · off-site replica in eu-west-1',
  segments: [
    { id: 'repos', label: 'Repositories', gb: 184.2, tone: 'accent' },
    { id: 'artifacts', label: 'Artifacts & caches', gb: 96.8, tone: 'info' },
    { id: 'database', label: 'Database & indexes', gb: 22.4, tone: 'purple' },
    { id: 'backups', label: 'Backups & snapshots', gb: 218.0, tone: 'muted' },
  ] as StorageSegment[],
};

export const buildQueue = {
  running: 5,
  pending: 3,
  capacity: 12,
  avgWaitSeconds: 42,
  p95WaitSeconds: 96,
  runsLastHour: 34,
  failureRate: 2.8,
  longestWaitLabel: 'macos-arm64 · 1m 36s',
};

export interface InstanceInfo {
  name: string;
  hostname: string;
  version: string;
  updateChannel: string;
  latestVersion: string;
  updateAvailable: boolean;
  releasedAt: string;
  region: string;
  edition: string;
  seatsUsed: number;
  seatsTotal: number;
  uptime: string;
  uptimeDays: number;
  startedAt: string;
  lastBackupAt: string;
  backupSchedule: string;
  backupRetention: string;
  maintenanceWindow: string;
  supportBundle: string;
}

export const instanceInfo: InstanceInfo = {
  name: 'nimbus-forge',
  hostname: 'forge-01.nimbus.internal',
  version: '1.8.3',
  updateChannel: 'stable',
  latestVersion: '1.9.0-rc.2',
  updateAvailable: true,
  releasedAt: ago({ days: 26 }),
  region: 'eu-north-1',
  edition: 'Self-hosted · Enterprise',
  seatsUsed: 34,
  seatsTotal: 50,
  uptime: '99.982%',
  uptimeDays: 146,
  startedAt: ago({ days: 146, hours: 4 }),
  lastBackupAt: ago({ minutes: 42 }),
  backupSchedule: 'Daily at 01:00 UTC',
  backupRetention: '30 days · off-site replica in eu-west-1',
  maintenanceWindow: 'Sundays 02:00–03:00 UTC',
  supportBundle: 'bundle-2026-12-13T09-12Z.tar.zst',
};

export const instanceTotals = {
  repositories: 128,
  privateRepositories: 74,
  users: 34,
  pendingInvites: 2,
  activeRunners: 7,
  totalRunners: 9,
  runsLast24h: 214,
  pushesLast24h: 412,
  releasesLast30d: 7,
  webhookDeliveries24h: 24118,
  failedDeliveries24h: 37,
};

/* ======================================================================== *
 *  Audit log
 * ======================================================================== */

export const auditEntries: AuditEntry[] = [
  {
    id: 'audit-01',
    actor: 'elena-k',
    action: 'workflow.rerun',
    target: 'nimbus-labs/nimbus · run-1847 (test integration)',
    ip: '10.4.2.18',
    createdAt: ago({ minutes: 4 }),
  },
  {
    id: 'audit-02',
    actor: 'forge-ci[bot]',
    action: 'backup.completed',
    target: 'snapshot 2026-12-14T01:00Z · 218.0 GB',
    ip: '10.4.0.12',
    createdAt: ago({ minutes: 18 }),
  },
  {
    id: 'audit-03',
    actor: 'martin-tondel',
    action: 'settings.updated',
    target: 'instance / webhook retry policy',
    ip: '10.4.2.31',
    createdAt: ago({ minutes: 37 }),
  },
  {
    id: 'audit-04',
    actor: 'lena-h',
    action: 'token.revoked',
    target: 'old-laptop (retired) · flt_pat_5t1u3n',
    ip: '10.4.2.44',
    createdAt: ago({ hours: 1, minutes: 6 }),
  },
  {
    id: 'audit-05',
    actor: 'noah-w',
    action: 'runner.registered',
    target: 'mac-mini-m2-02 · labels: macos, arm64',
    ip: '10.4.1.90',
    createdAt: ago({ hours: 1, minutes: 48 }),
  },
  {
    id: 'audit-06',
    actor: 'rafael-m',
    action: 'repo.visibility_changed',
    target: 'nimbus-labs/atlas → private',
    ip: '10.4.2.77',
    createdAt: ago({ hours: 2, minutes: 22 }),
  },
  {
    id: 'audit-07',
    actor: 'priya-d',
    action: 'member.invited',
    target: 'jules-b@nimbus.dev · role: write',
    ip: '10.4.2.56',
    createdAt: ago({ hours: 3, minutes: 2 }),
  },
  {
    id: 'audit-08',
    actor: 'noah-w',
    action: 'service.restarted',
    target: 'webhooks-dispatcher-6f8c',
    ip: '10.4.1.90',
    createdAt: ago({ hours: 4, minutes: 15 }),
  },
  {
    id: 'audit-09',
    actor: 'elena-k',
    action: 'token.created',
    target: 'terraform-atlas · scopes: repo:read, org:read',
    ip: '10.4.2.18',
    createdAt: ago({ hours: 5, minutes: 40 }),
  },
  {
    id: 'audit-10',
    actor: 'lena-h',
    action: 'login.failed',
    target: 'martin-tondel from 185.42.12.9 (unfamiliar device)',
    ip: '185.42.12.9',
    createdAt: ago({ hours: 7, minutes: 12 }),
  },
  {
    id: 'audit-11',
    actor: 'martin-tondel',
    action: 'login.succeeded',
    target: 'web session · Safari 18.2 · Oslo',
    ip: '10.4.2.31',
    createdAt: ago({ hours: 7, minutes: 14 }),
  },
  {
    id: 'audit-12',
    actor: 'martin-tondel',
    action: 'org.seat_purchased',
    target: 'Nimbus Labs · +3 seats (34/50 used)',
    ip: '10.4.2.31',
    createdAt: ago({ hours: 9, minutes: 5 }),
  },
  {
    id: 'audit-13',
    actor: 'rafael-m',
    action: 'audit.exported',
    target: 'JSON · 1,842 events · 2026-11-14 → 2026-12-14',
    ip: '10.4.2.77',
    createdAt: ago({ days: 1, hours: 2 }),
  },
  {
    id: 'audit-14',
    actor: 'elena-k',
    action: 'runner.removed',
    target: 'gpu-fuzzer-03 · stale for 14 days',
    ip: '10.4.2.18',
    createdAt: ago({ days: 2, hours: 3 }),
  },
];

export const webhookEventCatalog: Array<{ id: string; label: string; description: string }> = [
  { id: 'push', label: 'push', description: 'Commits pushed to any branch or tag.' },
  { id: 'pull_request', label: 'pull_request', description: 'Pull request opened, synchronised, closed or merged.' },
  { id: 'pull_request_review', label: 'pull_request_review', description: 'A review was submitted or dismissed.' },
  { id: 'issues', label: 'issues', description: 'Issues opened, edited, closed or assigned.' },
  { id: 'issue_comment', label: 'issue_comment', description: 'Comments on issues and pull requests.' },
  { id: 'release', label: 'release', description: 'A release or tag was published.' },
  { id: 'workflow_run', label: 'workflow_run', description: 'A workflow run was requested or completed.' },
  { id: 'create', label: 'create', description: 'A branch or tag was created.' },
];

export const auditActionCatalog = Array.from(new Set(auditEntries.map((entry) => entry.action))).sort();
