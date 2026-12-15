import type { Repo } from '../types';
import { ago } from '../lib/utils';

/**
 * Repository metadata shared across every surface. Code, pull request and
 * workflow data live in their own feature modules and reference these ids.
 */
export const repos: Repo[] = [
  {
    id: 'nimbus',
    owner: 'nimbus-labs',
    name: 'nimbus',
    description:
      'A fault-tolerant, transport-agnostic sync engine for distributed systems. Built in Rust.',
    visibility: 'public',
    language: 'Rust',
    languageColor: '#dea584',
    stars: 4218,
    forks: 318,
    watchers: 96,
    openIssues: 23,
    openPRs: 7,
    defaultBranch: 'main',
    branches: [
      { name: 'main', sha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2', updatedAt: ago({ minutes: 12 }), protected: true, author: 'elena-k' },
      { name: 'feat/quic-transport', sha: '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06', updatedAt: ago({ minutes: 38 }), author: 'kenji-s' },
      { name: 'fix/raft-partition-heal', sha: 'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11', updatedAt: ago({ hours: 3, minutes: 20 }), author: 'elena-k' },
      { name: 'chore/otel-spans', sha: 'a44b7d10c9e235f68ab0471d3c5f9e820cd617af', updatedAt: ago({ hours: 6 }), author: 'noah-w' },
      { name: 'release/v0.4', sha: 'f18d20b9c47a6e531dc80f92ab7e4d61c9f03b2c', updatedAt: ago({ days: 2 }), protected: true, author: 'elena-k' },
    ],
    tags: [
      { name: 'v0.4.2', sha: '3ad9c71e5f0b2468a91d7c3e20bb458f6c1e9a07', date: ago({ days: 4 }), notes: 'Transport hardening and memory fixes', prerelease: false },
      { name: 'v0.4.1', sha: 'c71d30a84b6e92f1507ab3c8d9e245f16b0ac783', date: ago({ days: 18 }), notes: 'Raft read-index regression fix', prerelease: false },
      { name: 'v0.4.0', sha: '86b2e1cd90a47f365be1c082a6d9f7e34b5c2081', date: ago({ days: 47 }), notes: 'Transport trait rewrite', prerelease: false },
      { name: 'v0.5.0-rc.1', sha: '1f74c9a0b3e68d52c7f01b84e9a2d6735c80ef41', date: ago({ days: 1 }), notes: 'QUIC transport preview', prerelease: true },
    ],
    topics: ['rust', 'distributed-systems', 'quic', 'crdt', 'observability'],
    updatedAt: ago({ minutes: 12 }),
    pushedAt: ago({ minutes: 12 }),
    createdAt: ago({ days: 641 }),
    license: 'Apache-2.0',
    homepage: 'nimbus.dev',
    sizeKb: 18432,
    languages: [
      { name: 'Rust', percent: 88.4, color: '#dea584' },
      { name: 'Shell', percent: 5.1, color: '#89e051' },
      { name: 'YAML', percent: 3.6, color: '#cb171e' },
      { name: 'Markdown', percent: 2.9, color: '#083fa1' },
    ],
    release: {
      tag: 'v0.4.2',
      title: 'v0.4.2 — quieter transports',
      date: ago({ days: 4 }),
      notes: 'Reduces ack traffic under sustained load and fixes a memory leak in the Raft log compactor.',
      downloads: 1284,
    },
    about: 'Read the architecture notes in docs/architecture before changing the transport layer.',
    socialPreviewHue: 24,
  },
  {
    id: 'orbit-ui',
    owner: 'nimbus-labs',
    name: 'orbit-ui',
    description:
      'Composable React primitives with obsessive attention to motion, focus, and accessibility.',
    visibility: 'public',
    language: 'TypeScript',
    languageColor: '#3178c6',
    stars: 1843,
    forks: 142,
    watchers: 61,
    openIssues: 12,
    openPRs: 3,
    defaultBranch: 'main',
    branches: [
      { name: 'main', sha: 'b0d18e5a2c74f39608ad91e4c7b53f02a6d8e714', updatedAt: ago({ hours: 2 }), protected: true, author: 'priya-d' },
      { name: 'design/token-v2', sha: 'c9a72f013b8e45d6902f1c7a53e8b04d9f2a6c31', updatedAt: ago({ hours: 9 }), author: 'priya-d' },
      { name: 'fix/popover-focus', sha: '4f8c1a9e07d2b536a8e0cb419d7f62a03e5b1c98', updatedAt: ago({ days: 1 }), author: 'priya-d' },
    ],
    tags: [
      { name: 'v2.3.0', sha: 'dfa90c61e37b24f85a0c9e17b3d56f8e42c09a15', date: ago({ days: 9 }), notes: 'Toast queue, layered elevation tokens', prerelease: false },
      { name: 'v2.2.1', sha: '9c08e4b17a6d3f250e8ba1d74f6c09b3e512a8df', date: ago({ days: 31 }), prerelease: false },
    ],
    topics: ['react', 'design-system', 'typescript', 'a11y', 'motion'],
    updatedAt: ago({ hours: 2 }),
    pushedAt: ago({ hours: 2 }),
    createdAt: ago({ days: 388 }),
    license: 'MIT',
    homepage: 'orbit.nimbus.dev',
    sizeKb: 6210,
    languages: [
      { name: 'TypeScript', percent: 79.6, color: '#3178c6' },
      { name: 'CSS', percent: 14.2, color: '#563d7c' },
      { name: 'Markdown', percent: 4.8, color: '#083fa1' },
      { name: 'YAML', percent: 1.4, color: '#cb171e' },
    ],
    release: {
      tag: 'v2.3.0',
      title: 'v2.3.0 — Layered light',
      date: ago({ days: 9 }),
      notes: 'Adds elevation layers, a queued Toast API, and a fully keyboard-navigable CommandMenu.',
      downloads: 640,
    },
    socialPreviewHue: 268,
  },
  {
    id: 'atlas',
    owner: 'nimbus-labs',
    name: 'atlas',
    description:
      'Terraform modules + ArgoCD definitions for the Nimbus cloud. Every change reviewed by plan.',
    visibility: 'private',
    language: 'HCL',
    languageColor: '#844fba',
    stars: 48,
    forks: 6,
    watchers: 14,
    openIssues: 8,
    openPRs: 2,
    defaultBranch: 'main',
    branches: [
      { name: 'main', sha: '2d91c4a70e3b865f10ca97d2e4b68f35a7c091de', updatedAt: ago({ hours: 5 }), protected: true, author: 'rafael-m' },
      { name: 'feat/arm-runners', sha: '8ab0f2c915d7e46380f1a62cb9d4e70513fa8c26', updatedAt: ago({ hours: 5, minutes: 40 }), author: 'rafael-m' },
      { name: 'hotfix/dns-eu-north', sha: '5e7d3b0ac1f94628d70e5b82fa9c3e6140d2b8f7', updatedAt: ago({ days: 3 }), author: 'noah-w' },
    ],
    tags: [{ name: 'prod-2026.12.11', sha: '6f3a90c2b8e1475d0fa69c3b21e8d74509cf2a16', date: ago({ days: 3 }), notes: 'Production pin — eu-north DNS fix' }],
    topics: ['infrastructure', 'terraform', 'kubernetes', 'argocd'],
    updatedAt: ago({ hours: 5 }),
    pushedAt: ago({ hours: 5 }),
    createdAt: ago({ days: 522 }),
    license: 'Proprietary',
    sizeKb: 9840,
    languages: [
      { name: 'HCL', percent: 68.2, color: '#844fba' },
      { name: 'Go', percent: 18.4, color: '#00add8' },
      { name: 'Shell', percent: 9.1, color: '#89e051' },
      { name: 'YAML', percent: 4.3, color: '#cb171e' },
    ],
    socialPreviewHue: 152,
  },
  {
    id: 'telemetry-playground',
    owner: 'nimbus-labs',
    name: 'telemetry-playground',
    description: 'Scratch space for exploring OpenTelemetry pipelines. Brand new.',
    visibility: 'private',
    language: 'Rust',
    languageColor: '#dea584',
    stars: 0,
    forks: 0,
    watchers: 1,
    openIssues: 0,
    openPRs: 0,
    defaultBranch: 'main',
    branches: [],
    tags: [],
    topics: [],
    updatedAt: ago({ minutes: 3 }),
    pushedAt: ago({ minutes: 3 }),
    createdAt: ago({ minutes: 3 }),
    license: 'No license',
    empty: true,
    sizeKb: 0,
    languages: [],
    socialPreviewHue: 202,
  },
];

export const repoById = Object.fromEntries(repos.map((repo) => [repo.id, repo])) as Record<
  string,
  Repo
>;

export function getRepo(owner: string, name: string): Repo | undefined {
  return repos.find((repo) => repo.owner === owner && repo.name === name);
}

export function getRepoById(id: string): Repo | undefined {
  return repoById[id];
}

export function reposForOrg(login: string): Repo[] {
  return repos.filter((repo) => repo.owner === login);
}

export const pinnedRepoIds = ['nimbus', 'orbit-ui', 'atlas'];
