import { ago } from '../lib/utils';

export type ActivityCategory = 'reviews' | 'commits' | 'issues';
export type ActivityKind =
  | 'review'
  | 'commit'
  | 'ci'
  | 'merge'
  | 'comment'
  | 'release'
  | 'issue'
  | 'assigned'
  | 'branch';

export interface ActivityEvent {
  id: string;
  kind: ActivityKind;
  category: ActivityCategory;
  actor: string;
  repoId: string;
  action: string;
  subject: string;
  href: string;
  meta?: string;
  hash?: string;
  createdAt: string;
}

export const activityEvents: ActivityEvent[] = [
  {
    id: 'act-1',
    kind: 'review',
    category: 'reviews',
    actor: 'kenji-s',
    repoId: 'nimbus',
    action: 'requested your review on',
    subject: 'transport: implement QUIC connection migration + 0-RTT resumption',
    href: '/repos/nimbus-labs/nimbus/pull/142/files',
    meta: '#142',
    createdAt: ago({ minutes: 38 }),
  },
  {
    id: 'act-2',
    kind: 'commit',
    category: 'commits',
    actor: 'elena-k',
    repoId: 'nimbus',
    action: 'pushed 3 commits to',
    subject: 'main',
    href: '/repos/nimbus-labs/nimbus/commit/7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
    meta: '3 commits',
    hash: '7c1e4a9',
    createdAt: ago({ minutes: 12 }),
  },
  {
    id: 'act-3',
    kind: 'ci',
    category: 'commits',
    actor: 'forge-ci[bot]',
    repoId: 'nimbus',
    action: 'reported a failing check on',
    subject: 'fix(raft): don’t step down during partition heal',
    href: '/repos/nimbus-labs/nimbus/pull/139/checks',
    meta: 'integration-tests',
    createdAt: ago({ minutes: 52 }),
  },
  {
    id: 'act-4',
    kind: 'merge',
    category: 'reviews',
    actor: 'priya-d',
    repoId: 'orbit-ui',
    action: 'merged pull request',
    subject: 'feat(tokens): layered elevation tokens',
    href: '/repos/nimbus-labs/orbit-ui/pull/61',
    meta: '#61',
    createdAt: ago({ hours: 2, minutes: 14 }),
  },
  {
    id: 'act-5',
    kind: 'comment',
    category: 'issues',
    actor: 'noah-w',
    repoId: 'nimbus',
    action: 'commented on',
    subject: 'Connection migration fails behind NAT with symmetric mapping',
    href: '/repos/nimbus-labs/nimbus/issues/214',
    meta: '#214',
    createdAt: ago({ hours: 2, minutes: 50 }),
  },
  {
    id: 'act-6',
    kind: 'review',
    category: 'reviews',
    actor: 'rafael-m',
    repoId: 'atlas',
    action: 'requested your review on',
    subject: 'feat: ARM64 self-hosted runner pool',
    href: '/repos/nimbus-labs/atlas/pull/23/files',
    meta: '#23',
    createdAt: ago({ hours: 3, minutes: 2 }),
  },
  {
    id: 'act-7',
    kind: 'assigned',
    category: 'issues',
    actor: 'rafael-m',
    repoId: 'atlas',
    action: 'assigned you to',
    subject: 'Runner pool saturates when matrix builds exceed 24 jobs',
    href: '/repos/nimbus-labs/atlas/issues/34',
    meta: '#34',
    createdAt: ago({ hours: 3, minutes: 2 }),
  },
  {
    id: 'act-8',
    kind: 'review',
    category: 'reviews',
    actor: 'lena-h',
    repoId: 'nimbus',
    action: 'approved changes in',
    subject: 'security: rotate cluster identity keys without restarts',
    href: '/repos/nimbus-labs/nimbus/pull/137',
    meta: '#137',
    createdAt: ago({ hours: 5, minutes: 20 }),
  },
  {
    id: 'act-9',
    kind: 'branch',
    category: 'commits',
    actor: 'noah-w',
    repoId: 'nimbus',
    action: 'created branch',
    subject: 'chore/otel-spans',
    href: '/repos/nimbus-labs/nimbus/tree/chore/otel-spans',
    meta: 'from main',
    createdAt: ago({ hours: 6 }),
  },
  {
    id: 'act-10',
    kind: 'release',
    category: 'commits',
    actor: 'elena-k',
    repoId: 'nimbus',
    action: 'published release',
    subject: 'v0.4.2 — quieter transports',
    href: '/repos/nimbus-labs/nimbus',
    meta: 'v0.4.2',
    createdAt: ago({ days: 4 }),
  },
  {
    id: 'act-11',
    kind: 'issue',
    category: 'issues',
    actor: 'priya-d',
    repoId: 'orbit-ui',
    action: 'opened issue',
    subject: 'Focus ring clipped inside Dialog overlay',
    href: '/repos/nimbus-labs/orbit-ui/issues/88',
    meta: '#88',
    createdAt: ago({ days: 5 }),
  },
];
