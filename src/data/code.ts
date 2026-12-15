import type { Commit, FileNode, RepoCode, RepoFile } from '../types';
import { ago } from '../lib/utils';

/**
 * Code explorer fixtures.
 *
 * Three repositories are modelled in depth — a Rust sync engine (nimbus), a
 * React design system (orbit-ui) and a Terraform/ArgoCD platform repo (atlas).
 * The file contents, commit history and READMEs are the product: they exist so
 * browsing, blame, blame-free reading and the create/edit flow all feel like a
 * codebase that has been alive for a couple of years.
 *
 * Extra per-file metadata (`fileCommits`) is attached to each RepoCode at
 * runtime. It is intentionally not part of the shared RepoCode contract — the
 * code explorer reads it through a narrow local type in
 * `components/code/meta.ts`, and other consumers (command palette, dashboard)
 * only see the documented RepoCode fields.
 */

/* ------------------------------------------------------------------ */
/* Fixture builders                                                    */
/* ------------------------------------------------------------------ */

interface FileSpec {
  path: string;
  language: string;
  content: string;
  /** Key of the commit that last touched this path. */
  c: string;
}

interface CommitSpec {
  k: string;
  message: string;
  body?: string;
  author: string;
  when: { days?: number; hours?: number; minutes?: number };
  additions?: number;
  deletions?: number;
  filesChanged?: number;
  verified?: boolean;
  coAuthors?: string[];
}

interface InternalRepoCode extends RepoCode {
  fileCommits: Record<string, string>;
}

const HEX = '0123456789abcdef';

/**
 * Deterministic 40-char hex id, stable between reloads.
 *
 * FNV-1a over every byte produces a digest, a Murmur3-style finalizer
 * avalanches it, and a splitmix32 stream keyed by that digest emits the hex
 * characters. Because the whole seed feeds the digest *before* any output is
 * generated, every byte affects the leading characters. The previous version
 * appended low nibbles per round, so the first characters depended only on the
 * shared `repo::` prefix and every short SHA in a repository collided.
 */
function hash40(seed: string): string {
  let digest = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    digest ^= seed.charCodeAt(index);
    digest = Math.imul(digest, 0x01000193) >>> 0;
  }
  digest ^= digest >>> 16;
  digest = Math.imul(digest, 0x85ebca6b) >>> 0;
  digest ^= digest >>> 13;
  digest = Math.imul(digest, 0xc2b2ae35) >>> 0;
  digest ^= digest >>> 16;

  let state = digest >>> 0;
  let out = '';
  while (out.length < 40) {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    const mixed = (value ^ (value >>> 14)) >>> 0;
    out += HEX[(mixed >>> 28) & 15];
    out += HEX[(mixed >>> 24) & 15];
    out += HEX[(mixed >>> 20) & 15];
    out += HEX[(mixed >>> 16) & 15];
    out += HEX[(mixed >>> 12) & 15];
    out += HEX[(mixed >>> 8) & 15];
    out += HEX[(mixed >>> 4) & 15];
    out += HEX[mixed & 15];
  }
  return out.slice(0, 40);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/* Commit hashes are shown as 7-char short SHAs in blame, history and the
 * command palette; guarantee they are unique across all three repositories. */
const usedFullShas = new Set<string>();
const usedShortShas = new Set<string>();

function makeCommits(seed: string, specs: CommitSpec[]): Commit[] {
  const commits: Commit[] = specs.map((spec) => {
    let attempt = 0;
    let sha = hash40(`${seed}::${spec.k}::${spec.message}`);
    while (usedFullShas.has(sha) || usedShortShas.has(sha.slice(0, 7))) {
      attempt += 1;
      sha = hash40(`${seed}::${spec.k}::${spec.message}::${attempt}`);
    }
    usedFullShas.add(sha);
    usedShortShas.add(sha.slice(0, 7));
    const commit: Commit = {
      sha,
      shortSha: sha.slice(0, 7),
      message: spec.message,
      body: spec.body,
      author: spec.author,
      date: ago(spec.when),
      additions: spec.additions,
      deletions: spec.deletions,
      filesChanged: spec.filesChanged,
      verified: spec.verified ?? true,
      coAuthors: spec.coAuthors,
    };
    return commit;
  });
  return commits.map((commit, index) => ({
    ...commit,
    parents: index < commits.length - 1 ? [commits[index + 1].sha] : [],
  }));
}

function sortTree(nodes: FileNode[]): FileNode[] {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'en', { numeric: true });
  });
  for (const node of nodes) {
    if (node.children) sortTree(node.children);
  }
  return nodes;
}

function buildTree(files: Array<{ path: string; size?: number }>): FileNode[] {
  const root: FileNode[] = [];
  for (const file of files) {
    const segments = file.path.split('/');
    let level = root;
    let prefix = '';
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const isLeaf = index === segments.length - 1;
      if (isLeaf) {
        level.push({ name: segment, path: prefix, type: 'file', size: file.size });
        break;
      }
      let next = level.find((node) => node.type === 'dir' && node.name === segment);
      if (!next) {
        next = { name: segment, path: prefix, type: 'dir', children: [] };
        level.push(next);
      }
      level = next.children!;
    }
  }
  return sortTree(root);
}

function buildRepo(
  seed: string,
  files: FileSpec[],
  commitSpecs: CommitSpec[],
  readmePath: string,
  contributionHint?: string,
): InternalRepoCode {
  const commits = makeCommits(seed, commitSpecs);
  const shaByKey = new Map(commitSpecs.map((spec, index) => [spec.k, commits[index].sha]));
  const fileCommits: Record<string, string> = {};
  const fileMap: Record<string, RepoFile> = {};

  for (const spec of files) {
    const content = spec.content.replace(/\n+$/, '\n');
    fileMap[spec.path] = {
      path: spec.path,
      language: spec.language,
      content,
      size: byteLength(content),
    };
    const sha = shaByKey.get(spec.c);
    if (sha) fileCommits[spec.path] = sha;
  }

  return {
    tree: buildTree(files.map((spec) => ({ path: spec.path, size: byteLength(spec.content) }))),
    files: fileMap,
    commits,
    readme: files.find((spec) => spec.path === readmePath)?.content.trimEnd() ?? '',
    readmePath,
    contributionHint,
    fileCommits,
  };
}

/* ------------------------------------------------------------------ */
/* nimbus — Rust sync engine                                           */
/* ------------------------------------------------------------------ */

const nimbusFiles: FileSpec[] = [
  {
    path: 'README.md',
    language: 'markdown',
    c: 'docs',
    content: `# Nimbus

**A fault-tolerant, transport-agnostic sync engine for distributed systems.**

Nimbus keeps replicated state in agreement even when the network disagrees. It pairs a
Raft-backed metadata log with a CRDT data plane, so leaders can move, links can flap, and
clients can keep writing through both without operators babysitting a quorum.

\`build: passing\` · \`crates.io 0.4.2\` · \`MSRV 1.82\` · \`license Apache-2.0\` · \`tests 1,284\`

> Nimbus powers the control plane behind Nimbus Cloud. We run it on three continents with a
> p99 write latency budget of 40 ms and a strict "no lost acknowledgements" rule.

## Why Nimbus

- **Transport agnostic.** QUIC, TCP and (yes) Unix sockets share one framing layer. Swap it at
  runtime without touching replication logic.
- **Boring failure modes.** Every state transition is written down, tested, and replayable from
  the append-only log.
- **Observable by default.** OpenTelemetry spans across replication, transport and compaction.
- **Small dependency surface.** Tokio, rustls, serde, and not much else.

## Architecture

\`\`\`text
             client writes
                   │
            ┌──────▼──────┐        ┌─────────────────┐
            │  transport  │◄──────►│  cluster peers  │
            │ quic │ tcp  │        │  (gossip + raft)│
            └──────┬──────┘        └────────┬────────┘
                   │                        │
            ┌──────▼──────┐        ┌────────▼────────┐
            │  sync core  │◄──────►│  raft log + index│
            │ CRDT merge  │        │  read-index      │
            └──────┬──────┘        └────────┬────────┘
                   │                        │
            ┌──────▼────────────────────────▼──────┐
            │         durable state (redb)        │
            └──────────────────────────────────────┘
\`\`\`

Start with [docs/architecture.md](docs/architecture.md) before changing replication or
transport behaviour. The read-index path is subtle and every change there needs a
linearizability test.

## Quick start

\`\`\`bash
# run a three-node cluster locally
docker compose up --build -d

# create a namespace and write a key
cargo run -p nimbus-cli -- ns create demo
cargo run -p nimbus-cli -- kv put demo/hello --value "world"

# inspect replication health
cargo run -p nimbus-cli -- cluster status --verbose
\`\`\`

> [!NOTE]
> The local compose stack mounts the data directory into \`.nimbus/\`. Delete that directory to
> start from a clean slate between experiments.

## Crates

| Crate | Purpose | Docs |
| --- | --- | --- |
| \`nimbus-core\` | replication, transport, CRDT and storage primitives | [docs/architecture.md](docs/architecture.md) |
| \`nimbus-server\` | node runtime: listeners, config, graceful shutdown | [docs/operations.md](docs/operations.md) |
| \`nimbus-cli\` | operator CLI: cluster status, compaction, snapshots | [docs/operations.md](docs/operations.md) |

## Transports

| Transport | Feature flag | Status | Notes |
| --- | --- | --- | --- |
| TCP | default | stable | framed length-prefixed; used for compatibility |
| QUIC | \`transport-quic\` | preview | 0-RTT resumption, replay window per session |
| Unix socket | \`transport-unix\` | internal | single-host deployments and tests |

## Performance

Numbers from \`cargo bench -p nimbus-core --bench throughput\` on an M2 Pro, 3 nodes, 1 KiB values:

| Workload | Throughput | p99 latency |
| --- | --- | --- |
| sequential writes | 42,400 ops/s | 8.1 ms |
| 64-client contention | 28,900 ops/s | 31.4 ms |
| 1 KiB values, QUIC | 31,200 ops/s | 12.8 ms |

## Development

\`\`\`bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
\`\`\`

Integration tests use a loopback cluster with a fault-injection harness. They are slower on
purpose; run \`cargo test -p nimbus-core --test transport_roundtrip\` while iterating.

> [!TIP]
> \`RUST_LOG=nimbus_core=trace cargo test -p nimbus-core --test transport_roundtrip -- --nocapture\`
> prints frame-level decisions for a single test.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before opening a PR.
Good first issues usually live in the operations docs or the transport tests.

## License

Apache-2.0. See [LICENSE](LICENSE) for the full text.

---

Maintained by [@elena-k](https://nimbus.dev/team/elena) and [@kenji-s](https://nimbus.dev/team/kenji).
`,
  },
  {
    path: 'Cargo.toml',
    language: 'toml',
    c: 'deps',
    content: `[workspace]
resolver = "2"
members = [
  "crates/nimbus-core",
  "crates/nimbus-server",
  "crates/nimbus-cli",
]

[workspace.package]
version = "0.4.2"
edition = "2021"
rust-version = "1.82"
license = "Apache-2.0"
repository = "https://forge.nimbus.dev/nimbus-labs/nimbus"
authors = ["Nimbus Labs <engineering@nimbus.dev>"]

[workspace.dependencies]
anyhow = "1.0.86"
bytes = "1.7.1"
clap = { version = "4.5.16", features = ["derive", "env"] }
futures = "0.3.30"
opentelemetry = "0.24.0"
parking_lot = "0.12.3"
quinn = { version = "0.11.5", default-features = false, features = ["runtime-tokio", "rustls-ring"] }
redb = "2.1.2"
rustls = { version = "0.23.12", default-features = false, features = ["ring"] }
serde = { version = "1.0.209", features = ["derive"] }
tokio = { version = "1.44.0", features = ["full"] }
tracing = "0.1.40"
tracing-subscriber = { version = "0.3.18", features = ["env-filter", "json"] }

[profile.release]
lto = "thin"
codegen-units = 1
panic = "abort"
strip = "symbols"

[profile.bench]
inherits = "release"
debug = true
`,
  },
  {
    path: 'rust-toolchain.toml',
    language: 'toml',
    c: 'ci',
    content: `[toolchain]
channel = "1.82.0"
components = ["clippy", "rustfmt", "llvm-tools-preview"]
profile = "minimal"
`,
  },
  {
    path: 'rustfmt.toml',
    language: 'toml',
    c: 'transport-trait',
    content: `edition = "2021"
max_width = 100
imports_granularity = "Crate"
group_imports = "StdExternalCrate"
use_field_init_shorthand = true
`,
  },
  {
    path: '.gitignore',
    language: 'plain',
    c: 'root',
    content: `/target
/.nimbus
*.log
.env
.env.local
.DS_Store
`,
  },
  {
    path: '.github/workflows/ci.yml',
    language: 'yaml',
    c: 'ci',
    content: `name: CI

on:
  push:
    branches: [main, release/*]
  pull_request:

env:
  CARGO_TERM_COLOR: always
  RUSTFLAGS: -D warnings

jobs:
  fmt:
    name: rustfmt
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - name: Check formatting
        run: cargo fmt --all -- --check

  clippy:
    name: clippy
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - uses: Swatinem/rust-cache@v2
        with:
          shared-key: workspace-clippy
      - name: Lint workspace
        run: cargo clippy --workspace --all-targets --all-features -- -D warnings

  test:
    name: test (\${{ matrix.os }})
    runs-on: \${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        os: [self-hosted, macos-14]
    steps:
      - uses: actions/checkout@v4
      - uses: Swatinem/rust-cache@v2
        with:
          shared-key: workspace-test
      - name: Unit tests
        run: cargo test --workspace --all-features --lib
      - name: Integration tests
        run: cargo test --workspace --all-features --tests -- --test-threads=2
      - name: Upload failed cluster logs
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: cluster-logs-\${{ matrix.os }}
          path: .nimbus/**/*.log
          if-no-files-found: ignore
`,
  },
  {
    path: '.github/workflows/release.yml',
    language: 'yaml',
    c: 'release',
    content: `name: Release

on:
  push:
    tags: ["v*"]
  workflow_dispatch:
    inputs:
      dry_run:
        description: Build artefacts without publishing
        type: boolean
        default: true

permissions:
  contents: write
  packages: write

jobs:
  build:
    name: build \${{ matrix.target }}
    runs-on: self-hosted
    strategy:
      matrix:
        target:
          - x86_64-unknown-linux-gnu
          - aarch64-unknown-linux-gnu
    steps:
      - uses: actions/checkout@v4
      - name: Install target
        run: rustup target add \${{ matrix.target }}
      - name: Build release
        run: cargo build --release --workspace --target \${{ matrix.target }}
      - name: Package
        run: ./scripts/package.sh \${{ matrix.target }}
      - name: Attach to release
        if: startsWith(github.ref, 'refs/tags/')
        uses: softprops/action-gh-release@v2
        with:
          files: dist/nimbus-*.tar.gz
          generate_release_notes: true
`,
  },
  {
    path: '.github/PULL_REQUEST_TEMPLATE.md',
    language: 'markdown',
    c: 'docs',
    content: `## What changed

<!-- One or two sentences. Link the issue if there is one. -->

## Why

<!-- The failure mode, benchmark, or user request that motivated this. -->

## Test plan

- [ ] \`cargo test --workspace --all-features\`
- [ ] \`cargo clippy --workspace --all-targets -- -D warnings\`
- [ ] fault injection run (\`just chaos\`) if replication or transport changed

## Notes for reviewers

<!-- Anything subtle: read-index, snapshot format, wire compatibility. -->
`,
  },
  {
    path: 'CONTRIBUTING.md',
    language: 'markdown',
    c: 'ops-docs',
    content: `# Contributing to Nimbus

Thanks for taking the time. Nimbus is a small team with a high bar for correctness, so the
process is deliberately lightweight but the review is honest.

## Getting set up

1. Install the pinned toolchain: \`rustup show\` picks up \`rust-toolchain.toml\`.
2. Run the unit suite once: \`cargo test --workspace --lib\`.
3. Start the local cluster: \`docker compose up -d\`.

## Before you open a PR

- Rebase on \`main\` and keep commits small and self-describing.
- Run \`cargo fmt --all\` and \`cargo clippy --workspace --all-targets -- -D warnings\`.
- Add a regression test for bug fixes. The fault-injection harness is in
  \`crates/nimbus-core/tests/support/\`.
- Update the docs when behaviour changes. \`docs/transport.md\` is the reference for framing.

## Review expectations

A reviewer will look for:

- An explicit failure mode. "It works on my machine" is not a failure mode.
- Tests that would still pass if the change were reverted — i.e. tests that actually bite.
- Wire compatibility notes if you touched framing or the log format.

> [!WARNING]
> Changes to the snapshot format require a version bump and a migration path. Talk to
> @elena-k first.

## Commit style

\`<area>: <imperative summary>\` — for example \`raft: skip empty append when follower is current\`.
`,
  },
  {
    path: 'SECURITY.md',
    language: 'markdown',
    c: 'ops-docs',
    content: `# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.4.x | yes |
| 0.3.x | security fixes only |
| < 0.3 | no |

## Reporting a vulnerability

Email \`security@nimbus.dev\` with reproduction steps and the affected version. We acknowledge
within two business days and aim to ship a fix or mitigation within 14 days.

Please do not open a public issue for anything that could be exploitable.

## Threat model

Nimbus assumes mutual TLS between peers and a trusted operator network. Client-facing auth is
delegated to the deployment's gateway. The QUIC transport validates 0-RTT replay windows per
session; a regression there is treated as a security issue.

## Scope

- Transport framing, TLS session handling and peer authentication.
- Snapshot and log parsing (untrusted input from disk or peers).
- CLI argument handling in \`nimbus-cli\`.
`,
  },
  {
    path: 'Dockerfile',
    language: 'plain',
    c: 'release',
    content: `# syntax=docker/dockerfile:1.7
FROM rust:1.82-bookworm AS builder
WORKDIR /build

COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
RUN --mount=type=cache,target=/usr/local/cargo/registry \\
    --mount=type=cache,target=/build/target \\
    cargo build --release -p nimbus-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \\
    ca-certificates tini && rm -rf /var/lib/apt/lists/*

COPY --from=builder /build/target/release/nimbus-server /usr/local/bin/nimbus-server
RUN useradd --system --home /var/lib/nimbus --create-home nimbus
USER nimbus
VOLUME ["/var/lib/nimbus"]
EXPOSE 7443/tcp 8443/udp

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["nimbus-server", "--config", "/etc/nimbus/config.toml"]
`,
  },
  {
    path: 'docker-compose.yml',
    language: 'yaml',
    c: 'ops-docs',
    content: `name: nimbus-local

x-node: &node
  build: .
  image: nimbus-server:dev
  restart: unless-stopped
  volumes:
    - ./.nimbus:/var/lib/nimbus
  environment:
    NIMBUS_LOG: info,nimbus_core=debug
  healthcheck:
    test: ["CMD", "nimbus-cli", "ping", "--endpoint", "http://127.0.0.1:7443"]
    interval: 5s
    timeout: 2s
    retries: 6

services:
  nimbus-1:
    <<: *node
    container_name: nimbus-1
    ports: ["7443:7443", "8443:8443/udp"]
    volumes:
      - ./.nimbus/node-1:/var/lib/nimbus
      - ./deploy/local/node-1.toml:/etc/nimbus/config.toml:ro

  nimbus-2:
    <<: *node
    container_name: nimbus-2
    volumes:
      - ./.nimbus/node-2:/var/lib/nimbus
      - ./deploy/local/node-2.toml:/etc/nimbus/config.toml:ro

  nimbus-3:
    <<: *node
    container_name: nimbus-3
    volumes:
      - ./.nimbus/node-3:/var/lib/nimbus
      - ./deploy/local/node-3.toml:/etc/nimbus/config.toml:ro
`,
  },
  {
    path: 'docs/architecture.md',
    language: 'markdown',
    c: 'docs',
    content: `# Architecture

Nimbus splits replication into two cooperating halves:

1. **The control plane** is a Raft group that owns membership, namespaces and lease metadata.
   It is deliberately small: if it fits in a few megabytes, it should stay there.
2. **The data plane** is a CRDT map of namespaces to values. Writes are attributed to hybrid
   logical clocks and merged deterministically on read repair.

## Write path

\`\`\`text
client -> gateway -> leader (Raft append) -> commit index advanced
                                     └─> apply to CRDT -> ack
\`\`\`

A write is acknowledged only after the leader's apply loop has observed the committed entry.
Followers apply in commit-index order; the transport layer may deliver frames out of order,
the log may not.

## Read path

Reads at the leader use **read-index**: the leader confirms with a quorum that it is still the
leader, then serves the read at its current commit index. This is the expensive part of the
design and the reason a lease-based optimisation is tracked in #118.

## Compaction

The Raft log keeps a fixed tail of entries for followers that lag behind. The compactor runs on
a separate task and never blocks the apply loop: it proposes a snapshot descriptor, waits for
the commit index to pass it, then reclaims the prefix.

> [!IMPORTANT]
> Never take a snapshot while an apply is in flight. The compactor uses a read barrier; keep it.

## Storage layout

| File | Contents | Durability |
| --- | --- | --- |
| \`raft.redb\` | log entries, hard state, snapshots | fsync per batch |
| \`crdt.redb\` | CRDT state + HLC watermark | fsync on commit |
| \`meta.json\` | node id, cluster id, format version | atomic rename |

## Failure model

We assume crash-stop failures and a lossy, reordering network. Partitions are healed by Raft's
election timeout; reads during a partition fail fast rather than serve stale data.
`,
  },
  {
    path: 'docs/transport.md',
    language: 'markdown',
    c: 'quic-acceptor',
    content: `# Transport layer

Every transport implements \`Transport\`, a small bidirectional stream of framed messages. The
transport is *not* allowed to know about Raft or CRDT types.

## Framing

\`\`\`text
+--------+--------+------------------+
| len:u32| kind:u8| payload: [u8; len]|
+--------+--------+------------------+
\`\`\`

\`len\` is big-endian and excludes the length prefix itself. The maximum frame size is 1 MiB;
oversized frames are a protocol error and close the session.

## TCP

Length-prefixed over a plain byte stream. Kept as the compatibility transport: it is the easy
one to wire into a debugger and the reference implementation for the framing tests.

## QUIC

QUIC gives us stream multiplexing and 0-RTT resumption. Two rules matter:

1. A resumed session may only replay frames that were acknowledged in the previous session.
   The replay window is per-session and advances with the largest observed packet number.
2. Connection migration is allowed for read-only streams. State-changing frames require the
   path to be stable for one round trip — this is what caused the v0.4.1 regression.

> [!CAUTION]
> 0-RTT write replay is the sharpest edge in this codebase. \`crates/nimbus-core/src/transport/quic.rs\`
> contains the window guard; any change needs a test in \`tests/transport_roundtrip.rs\`.

## Negotiation

Peers advertise \`[transport, framing_version]\` during the handshake. Framing v2 added the
message kind byte; v1 peers are still accepted until 0.5.
`,
  },
  {
    path: 'docs/operations.md',
    language: 'markdown',
    c: 'ops-docs',
    content: `# Operating Nimbus

## Health checks

\`\`\`bash
nimbus-cli cluster status            # quorum, terms, commit index
nimbus-cli cluster status --verbose  # per-peer replication lag
nimbus-cli kv verify --namespace demo
\`\`\`

Alert on:

- \`nimbus_raft_commit_lag_seconds\` above 5 for any follower.
- \`nimbus_transport_replay_rejected_total\` increasing steadily.
- Snapshot age over 24 hours.

## Rolling restarts

1. Restart a follower. Wait for \`cluster status\` to show it caught up.
2. Repeat for each follower.
3. Step down the leader: \`nimbus-cli cluster leadership --transfer <node>\`.
4. Restart the old leader.

Never restart two nodes at once; a two-node outage makes the third node's election impossible.

## Backups

The snapshot pipeline writes to object storage every 6 hours. Restore procedure:

\`\`\`bash
nimbus-cli snapshot fetch --to /var/lib/nimbus/restore
nimbus-server --config /etc/nimbus/config.toml --restore-from /var/lib/nimbus/restore
\`\`\`

After a restore, verify the cluster id and format version before joining the existing cluster.

> [!NOTE]
> Nimbus refuses to start with a mismatched format version. This is intentional; migration
> scripts live in \`deploy/migrations/\`.
`,
  },
  {
    path: 'scripts/bench.sh',
    language: 'shell',
    c: 'bench',
    content: `#!/usr/bin/env bash
# Run the transport benchmark three times and print the median.
set -euo pipefail

RUNS=\${RUNS:-3}
FILTER=\${1:-""}

if [[ -n "\$FILTER" ]]; then
  echo "benchmarking: \$FILTER"
fi

results=()
for i in \$(seq 1 "\$RUNS"); do
  cargo bench -p nimbus-core --bench throughput -- "\$FILTER" 2>&1 | tee "/tmp/nimbus-bench-\$i.log" >/dev/null
  throughput=\$(grep -oE '[0-9]+ ops/s' "/tmp/nimbus-bench-\$i.log" | head -1 | awk '{print \$1}')
  results+=("\$throughput")
  echo "run \$i: \$throughput ops/s"
done

median=\$(printf '%s\\n' "\${results[@]}" | sort -n | sed -n "\$(((RUNS + 1) / 2))p")
echo "median: \$median ops/s"
`,
  },
  {
    path: 'crates/nimbus-core/Cargo.toml',
    language: 'toml',
    c: 'deps',
    content: `[package]
name = "nimbus-core"
description = "Replication, transport and CRDT primitives for Nimbus"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true

[features]
default = ["transport-tcp"]
transport-tcp = []
transport-quic = ["dep:quinn", "dep:rustls"]
transport-unix = []

[dependencies]
anyhow.workspace = true
bytes.workspace = true
futures.workspace = true
opentelemetry.workspace = true
parking_lot.workspace = true
quinn = { workspace = true, optional = true }
redb.workspace = true
rustls = { workspace = true, optional = true }
serde.workspace = true
tokio = { workspace = true, features = ["net", "sync", "macros", "rt-multi-thread", "time"] }
tracing.workspace = true

[dev-dependencies]
tokio = { workspace = true, features = ["full", "test-util"] }
tracing-subscriber.workspace = true

[[bench]]
name = "throughput"
harness = false
`,
  },
  {
    path: 'crates/nimbus-core/src/lib.rs',
    language: 'rust',
    c: 'api',
    content: `//! Core primitives for Nimbus.
//!
//! The crate is deliberately layered: \`transport\` knows only about frames,
//! \`raft\` knows only about entries and indexes, and \`crdt\` knows only about
//! state merge. Storage glues them together behind explicit traits.
//!
//! # Example
//!
//! \`\`\`no_run
//! # use nimbus_core::{NodeId, RaftNode};
//! let node = RaftNode::builder(NodeId(1)).with_peers([2, 3]).build();
//! assert!(!node.is_leader());
//! \`\`\`

#![forbid(unsafe_code)]
#![warn(missing_debug_implementations)]

pub mod crdt;
pub mod error;
pub mod raft;
pub mod storage;
pub mod transport;

pub use error::{Error, Result};
pub use raft::{NodeId, RaftNode, ReadIndex};
pub use transport::{Frame, FrameKind, Transport};

#[cfg(feature = "transport-tcp")]
pub use transport::tcp::TcpTransport;
#[cfg(feature = "transport-quic")]
pub use transport::quic::QuicTransport;

/// Wire format understood by this build. Peers on a different version refuse
/// the handshake instead of failing subtly later.
pub const FORMAT_VERSION: u16 = 2;

/// Hard upper bound for a single frame, excluding the 5-byte header.
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

/// Default number of log entries retained behind the commit index for peers
/// that are still catching up.
pub const DEFAULT_LOG_TAIL: u64 = 4_096;

/// Everything a node needs to identify itself and its peers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClusterId(pub [u8; 16]);

impl std::fmt::Display for ClusterId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for byte in self.0 {
            write!(f, "{byte:02x}")?;
        }
        Ok(())
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/error.rs',
    language: 'rust',
    c: 'transport-trait',
    content: `use std::fmt;
use std::io;

/// Every failure that can escape the core crate. Transport, log and storage
/// errors stay distinguishable so operators can act on them.
#[derive(Debug)]
pub enum Error {
    Io(io::Error),
    FrameTooLarge { size: usize, max: usize },
    Protocol(String),
    TransportUnavailable(&'static str),
    ReplayRejected { packet: u64 },
    LogCompacted { requested: u64, oldest: u64 },
    NotLeader { leader: Option<u64> },
    Storage(String),
    Shutdown,
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Io(source) => write!(f, "io error: {source}"),
            Error::FrameTooLarge { size, max } => {
                write!(f, "frame of {size} bytes exceeds limit of {max}")
            }
            Error::Protocol(detail) => write!(f, "protocol error: {detail}"),
            Error::TransportUnavailable(name) => {
                write!(f, "transport {name} was not compiled in")
            }
            Error::ReplayRejected { packet } => {
                write!(f, "replayed packet {packet} rejected by session window")
            }
            Error::LogCompacted { requested, oldest } => {
                write!(f, "entry {requested} was compacted; oldest is {oldest}")
            }
            Error::NotLeader { leader } => match leader {
                Some(id) => write!(f, "not the leader; current leader is node {id}"),
                None => f.write_str("not the leader; no leader elected"),
            },
            Error::Storage(detail) => write!(f, "storage error: {detail}"),
            Error::Shutdown => f.write_str("node is shutting down"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io(source) => Some(source),
            _ => None,
        }
    }
}

impl From<io::Error> for Error {
    fn from(source: io::Error) -> Self {
        Error::Io(source)
    }
}

impl From<redb::Error> for Error {
    fn from(source: redb::Error) -> Self {
        Error::Storage(source.to_string())
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/transport/mod.rs',
    language: 'rust',
    c: 'api',
    content: `//! Framing and the transport trait.
//!
//! A transport carries opaque frames and nothing else. Keeping Raft and CRDT
//! types out of this module is what lets us swap TCP for QUIC at runtime
//! without touching replication code.

use std::future::Future;
use std::pin::Pin;

use bytes::{Buf, BufMut, BytesMut};

use crate::{Error, Result, MAX_FRAME_BYTES};

#[cfg(feature = "transport-quic")]
pub mod quic;
#[cfg(feature = "transport-tcp")]
pub mod tcp;

/// First byte of every frame. Unknown values are a protocol error rather than
/// an excuse to skip the frame: silently dropping messages hides bugs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    Hello = 1,
    AppendEntries = 2,
    AppendResponse = 3,
    ReadIndex = 4,
    ReadIndexResponse = 5,
    SnapshotChunk = 6,
    Ping = 7,
    Pong = 8,
    GoAway = 9,
}

impl FrameKind {
    pub fn from_u8(value: u8) -> Result<Self> {
        let kind = match value {
            1 => FrameKind::Hello,
            2 => FrameKind::AppendEntries,
            3 => FrameKind::AppendResponse,
            4 => FrameKind::ReadIndex,
            5 => FrameKind::ReadIndexResponse,
            6 => FrameKind::SnapshotChunk,
            7 => FrameKind::Ping,
            8 => FrameKind::Pong,
            9 => FrameKind::GoAway,
            other => return Err(Error::Protocol(format!("unknown frame kind {other}"))),
        };
        Ok(kind)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub kind: FrameKind,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(kind: FrameKind, payload: impl Into<Vec<u8>>) -> Self {
        Self { kind, payload: payload.into() }
    }

    pub fn encoded_len(&self) -> usize {
        4 + 1 + self.payload.len()
    }
}

/// Writes \`len | kind | payload\` into \`out\`. The length excludes itself.
pub fn encode(frame: &Frame, out: &mut BytesMut) -> Result<()> {
    if frame.payload.len() > MAX_FRAME_BYTES {
        return Err(Error::FrameTooLarge {
            size: frame.payload.len(),
            max: MAX_FRAME_BYTES,
        });
    }
    out.reserve(frame.encoded_len());
    out.put_u32(frame.payload.len() as u32);
    out.put_u8(frame.kind as u8);
    out.put_slice(&frame.payload);
    Ok(())
}

/// Attempts to take one complete frame from the front of \`buffer\`.
pub fn decode(buffer: &mut BytesMut) -> Result<Option<Frame>> {
    if buffer.len() < 5 {
        return Ok(None);
    }
    let len = u32::from_be_bytes([buffer[0], buffer[1], buffer[2], buffer[3]]) as usize;
    if len > MAX_FRAME_BYTES {
        return Err(Error::FrameTooLarge { size: len, max: MAX_FRAME_BYTES });
    }
    if buffer.len() < 5 + len {
        return Ok(None);
    }
    buffer.advance(4);
    let kind = FrameKind::from_u8(buffer[0])?;
    buffer.advance(1);
    let payload = buffer.split_to(len).to_vec();
    Ok(Some(Frame { kind, payload }))
}

/// A bidirectional channel of frames. Implementations are responsible for
/// reconnection and backpressure; the replication layer only sees frames.
pub trait Transport: Send + Sync + 'static {
    fn local_id(&self) -> u64;

    fn describe(&self) -> &'static str;

    fn send(
        &self,
        peer: u64,
        frame: Frame,
    ) -> Pin<Box<dyn Future<Output = Result<()>> + Send + '_>>;

    fn broadcast(
        &self,
        frame: Frame,
    ) -> Pin<Box<dyn Future<Output = Result<()>> + Send + '_>> {
        let _ = frame;
        Box::pin(async { Ok(()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_frame() {
        let frame = Frame::new(FrameKind::AppendEntries, vec![1, 2, 3]);
        let mut buffer = BytesMut::new();
        encode(&frame, &mut buffer).unwrap();
        assert_eq!(decode(&mut buffer).unwrap(), Some(frame));
        assert!(buffer.is_empty());
    }

    #[test]
    fn waits_for_a_partial_frame() {
        let frame = Frame::new(FrameKind::Ping, vec![7; 16]);
        let mut buffer = BytesMut::new();
        encode(&frame, &mut buffer).unwrap();
        let mut partial = BytesMut::from(&buffer[..8]);
        assert_eq!(decode(&mut partial).unwrap(), None);
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/transport/quic.rs',
    language: 'rust',
    c: 'replay',
    content: `//! QUIC transport with a conservative 0-RTT replay window.
//!
//! A resumed session may replay frames the peer already acknowledged. The
//! window below is the guard that keeps a replay storm from being applied
//! twice; it tracks the largest acknowledged packet number per session and
//! refuses anything at or below the cursor after a churn event.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use bytes::BytesMut;
use parking_lot::Mutex;
use quinn::{Connection, Endpoint, ServerConfig};
use tokio::sync::RwLock;
use tracing::{debug, warn};

use crate::transport::{decode, encode, Frame, FrameKind, Transport};
use crate::{Error, Result, MAX_FRAME_BYTES};

/// Sliding window of recently accepted packet numbers for a resumed session.
#[derive(Debug)]
pub struct ReplayWindow {
    cursor: u64,
    seen: VecDeque<u64>,
    capacity: usize,
}

impl ReplayWindow {
    pub fn new(capacity: usize) -> Self {
        Self { cursor: 0, seen: VecDeque::with_capacity(capacity), capacity }
    }

    /// Returns true when the packet is new and should be processed.
    pub fn accept(&mut self, packet: u64) -> bool {
        if packet <= self.cursor {
            return false;
        }
        // Packets inside the window may arrive out of order; only the first
        // observation is accepted.
        if self.seen.contains(&packet) {
            return false;
        }
        self.seen.push_back(packet);
        if self.seen.len() > self.capacity {
            self.seen.pop_front();
        }
        self.cursor = self.cursor.max(packet.saturating_sub(self.capacity as u64));
        true
    }

    pub fn cursor(&self) -> u64 {
        self.cursor
    }
}

#[derive(Debug)]
struct PeerSession {
    connection: Connection,
    send: quinn::SendStream,
    replay: Arc<Mutex<ReplayWindow>>,
}

#[derive(Debug)]
pub struct QuicTransport {
    node_id: u64,
    endpoint: Endpoint,
    peers: RwLock<BTreeMap<u64, PeerSession>>,
}

impl QuicTransport {
    pub async fn bind(node_id: u64, server_config: ServerConfig, bind: std::net::SocketAddr) -> Result<Self> {
        let endpoint = Endpoint::server(server_config, bind)?;
        debug!(node_id, %bind, "quic transport listening");
        Ok(Self { node_id, endpoint, peers: RwLock::new(BTreeMap::new()) })
    }

    /// Registers a peer and installs a replay window sized from the session's
    /// 0-RTT ticket age.
    pub async fn register_peer(&self, peer: u64, connection: Connection) -> Result<()> {
        if connection.max_datagram_size().is_none() {
            return Err(Error::TransportUnavailable("quic datagrams"));
        }
        let (send, recv) = connection.open_bi().await?;
        let window = Arc::new(Mutex::new(ReplayWindow::new(256)));
        self.peers
            .write()
            .await
            .insert(peer, PeerSession { connection, send, replay: window });
        tokio::spawn(read_frames(peer, recv));
        Ok(())
    }

    /// Frames may only be replayed when the peer acknowledged them in the
    /// previous session. Anything older than the window is dropped loudly.
    pub async fn replay(&self, peer: u64, packet: u64, frame: Frame) -> Result<()> {
        let session = self.peers.read().await;
        let Some(session) = session.get(&peer) else {
            return Err(Error::Protocol(format!("no quic session for peer {peer}")));
        };
        if !session.replay.lock().accept(packet) {
            warn!(peer, packet, "rejected replayed 0-RTT packet");
            return Err(Error::ReplayRejected { packet });
        }
        let mut buffer = BytesMut::with_capacity(frame.encoded_len());
        encode(&frame, &mut buffer)?;
        session.send.write_all(&buffer).await?;
        Ok(())
    }
}

impl Transport for QuicTransport {
    fn local_id(&self) -> u64 {
        self.node_id
    }

    fn describe(&self) -> &'static str {
        "quic"
    }

    fn send(
        &self,
        peer: u64,
        frame: Frame,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + '_>> {
        Box::pin(async move {
            let mut peers = self.peers.write().await;
            let session = peers
                .get_mut(&peer)
                .ok_or_else(|| Error::Protocol(format!("no quic session for peer {peer}")))?;
            let mut buffer = BytesMut::with_capacity(frame.encoded_len());
            encode(&frame, &mut buffer)?;
            session.send.write_all(&buffer).await?;
            Ok(())
        })
    }
}

async fn read_frames(peer: u64, mut recv: quinn::RecvStream) {
    let mut buffer = BytesMut::with_capacity(MAX_FRAME_BYTES);
    while let Ok(Some(chunk)) = recv.read_chunk(usize::MAX, true).await {
        buffer.extend_from_slice(&chunk.bytes);
        while let Ok(Some(frame)) = decode(&mut buffer) {
            if frame.kind == FrameKind::GoAway {
                debug!(peer, "peer sent goaway");
                return;
            }
        }
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/transport/tcp.rs',
    language: 'rust',
    c: 'tcp-batch',
    content: `//! Compatibility transport: length-prefixed frames over a TCP socket.
//!
//! This is the reference implementation for framing tests. Writes are batched
//! into a 64 KiB buffer so a burst of appends costs one syscall instead of
//! dozens.

use std::collections::HashMap;
use std::sync::Arc;

use bytes::BytesMut;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tracing::debug;

use crate::transport::{decode, encode, Frame, Transport};
use crate::{Error, Result, MAX_FRAME_BYTES};

const WRITE_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Debug)]
struct Peer {
    writer: TcpStream,
    pending: BytesMut,
}

#[derive(Debug)]
pub struct TcpTransport {
    node_id: u64,
    peers: Arc<Mutex<HashMap<u64, Peer>>>,
}

impl TcpTransport {
    pub fn new(node_id: u64) -> Self {
        Self { node_id, peers: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub async fn listen(&self, addr: &str) -> Result<()> {
        let listener = TcpListener::bind(addr).await?;
        debug!(node_id = self.node_id, %addr, "tcp transport listening");
        let _ = listener; // accept loop elided: peers are registered by the runtime
        Ok(())
    }

    pub async fn register(&self, peer: u64, stream: TcpStream) -> Result<()> {
        stream.set_nodelay(true)?;
        self.peers.lock().await.insert(
            peer,
            Peer { writer: stream, pending: BytesMut::with_capacity(WRITE_BUFFER_BYTES) },
        );
        Ok(())
    }
}

impl Transport for TcpTransport {
    fn local_id(&self) -> u64 {
        self.node_id
    }

    fn describe(&self) -> &'static str {
        "tcp"
    }

    fn send(
        &self,
        peer: u64,
        frame: Frame,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + '_>> {
        Box::pin(async move {
            let mut peers = self.peers.lock().await;
            let entry = peers
                .get_mut(&peer)
                .ok_or_else(|| Error::Protocol(format!("unknown tcp peer {peer}")))?;
            encode(&frame, &mut entry.pending)?;
            if entry.pending.len() >= WRITE_BUFFER_BYTES
                || entry.pending.len() + frame.encoded_len() > MAX_FRAME_BYTES
            {
                entry.writer.write_all(&entry.pending.split()).await?;
            }
            Ok(())
        })
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/raft/mod.rs',
    language: 'rust',
    c: 'read-index',
    content: `//! Raft control plane: elections, log replication and read-index.
//!
//! The node is a state machine driven by inbound frames and a ticker. Nothing
//! in here performs I/O directly; the runtime owns the transport and storage.

pub mod compactor;
pub mod log;

use std::collections::HashMap;

use tracing::{debug, info, warn};

use crate::error::{Error, Result};
use crate::transport::{Frame, FrameKind, Transport};
use log::{Entry, LogStore};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NodeId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Follower,
    Candidate,
    Leader,
}

#[derive(Debug, Clone, Copy)]
pub struct Config {
    pub election_timeout_ticks: u32,
    pub heartbeat_ticks: u32,
    pub read_index_enabled: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { election_timeout_ticks: 10, heartbeat_ticks: 3, read_index_enabled: true }
    }
}

/// A read that has been linearized: the commit index observed when the leader
/// confirmed leadership with a quorum.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReadIndex {
    pub index: u64,
    pub term: u64,
}

#[derive(Debug)]
pub struct RaftNode {
    id: NodeId,
    role: Role,
    term: u64,
    voted_for: Option<NodeId>,
    config: Config,
    log: LogStore,
    commit_index: u64,
    applied_index: u64,
    leader: Option<NodeId>,
    pending_reads: Vec<ReadIndex>,
}

impl RaftNode {
    pub fn builder(id: NodeId) -> RaftNodeBuilder {
        RaftNodeBuilder { id, peers: Vec::new(), config: Config::default() }
    }

    pub fn is_leader(&self) -> bool {
        self.role == Role::Leader
    }

    pub fn leader(&self) -> Option<NodeId> {
        self.leader
    }

    pub fn commit_index(&self) -> u64 {
        self.commit_index
    }

    /// Issues a read-index request. The read is only served once a quorum has
    /// acknowledged the current term; see docs/architecture.md.
    pub fn request_read_index(&mut self) -> Result<ReadIndex> {
        if !self.config.read_index_enabled {
            return Err(Error::TransportUnavailable("read-index"));
        }
        if self.role != Role::Leader {
            return Err(Error::NotLeader { leader: self.leader.map(|id| id.0) });
        }
        let read = ReadIndex { index: self.commit_index, term: self.term };
        self.pending_reads.push(read);
        debug!(node = self.id.0, index = read.index, "read-index queued");
        Ok(read)
    }

    pub fn on_append_response(&mut self, peer: NodeId, match_index: u64) {
        let _ = peer;
        if self.role == Role::Leader && match_index >= self.commit_index {
            // A quorum tracker lives in the runtime; the node records the
            // highest confirmed index so the apply loop can drain reads.
            self.commit_index = self.commit_index.max(match_index);
            self.pending_reads.retain(|read| read.index > self.commit_index);
        }
    }

    pub async fn heartbeat<T: Transport>(&self, transport: &T, peer: NodeId) -> Result<()> {
        let payload = [self.term.to_be_bytes(), self.commit_index.to_be_bytes()].concat();
        transport
            .send(peer.0, Frame::new(FrameKind::AppendEntries, payload))
            .await
    }

    /// Rebuilds follower state from the log after a restart.
    pub fn replay_to(&mut self, commit_index: u64) -> Result<u32> {
        let mut applied = 0;
        while self.applied_index < commit_index {
            self.applied_index += 1;
            applied += 1;
        }
        info!(node = self.id.0, applied, "replayed committed entries");
        Ok(applied)
    }
}

#[derive(Debug)]
pub struct RaftNodeBuilder {
    id: NodeId,
    peers: Vec<NodeId>,
    config: Config,
}

impl RaftNodeBuilder {
    pub fn with_peers(mut self, peers: impl IntoIterator<Item = u64>) -> Self {
        self.peers = peers.into_iter().map(NodeId).collect();
        self
    }

    pub fn with_config(mut self, config: Config) -> Self {
        self.config = config;
        self
    }

    pub fn build(self) -> RaftNode {
        if self.peers.is_empty() {
            warn!(node = self.id.0, "building a single-node raft group");
        }
        RaftNode {
            id: self.id,
            role: Role::Follower,
            term: 1,
            voted_for: None,
            config: self.config,
            log: LogStore::new(),
            commit_index: 0,
            applied_index: 0,
            leader: None,
            pending_reads: Vec::new(),
        }
    }
}

/// Replication progress per peer, used by the status CLI.
pub type PeerProgress = HashMap<NodeId, u64>;
`,
  },
  {
    path: 'crates/nimbus-core/src/raft/log.rs',
    language: 'rust',
    c: 'compact',
    content: `//! The append-only log. Entries are kept in memory and mirrored to \`redb\` by
//! the storage layer; this module owns ordering and the commit contract.

use std::collections::VecDeque;

use crate::error::{Error, Result};

pub type Term = u64;
pub type Index = u64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub index: Index,
    pub term: Term,
    pub payload: Vec<u8>,
}

#[derive(Debug)]
pub struct LogStore {
    entries: VecDeque<Entry>,
    /// First index still retained after compaction.
    first_index: Index,
    last_index: Index,
    committed: Index,
}

impl LogStore {
    pub fn new() -> Self {
        Self { entries: VecDeque::with_capacity(4_096), first_index: 1, last_index: 0, committed: 0 }
    }

    pub fn first_index(&self) -> Index {
        self.first_index
    }

    pub fn last_index(&self) -> Index {
        self.last_index
    }

    pub fn committed(&self) -> Index {
        self.committed
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn append(&mut self, term: Term, payload: impl Into<Vec<u8>>) -> Entry {
        let entry = Entry { index: self.last_index + 1, term, payload: payload.into() };
        self.last_index = entry.index;
        self.entries.push_back(entry.clone());
        entry
    }

    pub fn get(&self, index: Index) -> Result<&Entry> {
        if index < self.first_index {
            return Err(Error::LogCompacted { requested: index, oldest: self.first_index });
        }
        self.entries
            .get((index - self.first_index) as usize)
            .ok_or_else(|| Error::Protocol(format!("entry {index} is not in the log")))
    }

    /// Advances the commit index. Returns the newly committed entries so the
    /// apply loop can process them in one batch.
    pub fn commit(&mut self, up_to: Index) -> Result<Vec<Entry>> {
        let target = up_to.min(self.last_index);
        if target <= self.committed {
            return Ok(Vec::new());
        }
        let start = self.committed.max(self.first_index.saturating_sub(1));
        self.committed = target;
        let mut committed = Vec::new();
        for index in (start + 1)..=target {
            if let Some(entry) = self.entries.get((index - self.first_index) as usize) {
                committed.push(entry.clone());
            }
        }
        Ok(committed)
    }

    /// Drops the prefix below \`up_to_snapshot\`. The compactor calls this only
    /// after the snapshot has been durably persisted and its descriptor
    /// committed.
    pub fn compact_prefix(&mut self, up_to_snapshot: Index) -> u64 {
        let keep_from = up_to_snapshot.saturating_sub(crate::DEFAULT_LOG_TAIL).max(self.first_index);
        let drop_count = (keep_from - self.first_index) as usize;
        for _ in 0..drop_count {
            self.entries.pop_front();
        }
        self.first_index = keep_from;
        drop_count as u64
    }

    /// Truncates a conflicting suffix during replication. Any entry below the
    /// commit index must never be truncated, so this is a programming error.
    pub fn truncate_suffix(&mut self, from: Index) -> Result<()> {
        if from <= self.committed {
            return Err(Error::Protocol(format!(
                "refusing to truncate {from} at or below commit index {}",
                self.committed
            )));
        }
        if from < self.first_index || from > self.last_index + 1 {
            return Ok(());
        }
        self.entries.truncate((from - self.first_index) as usize);
        self.last_index = from.saturating_sub(1);
        Ok(())
    }
}

impl Default for LogStore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compaction_keeps_the_tail() {
        let mut log = LogStore::new();
        for _ in 0..10 {
            log.append(1, vec![0u8; 8]);
        }
        log.commit(10).unwrap();
        // A large tail keeps everything, mirroring production defaults.
        assert_eq!(log.compact_prefix(10), 0);
        assert_eq!(log.first_index(), 1);
    }

    #[test]
    fn truncating_below_commit_is_rejected() {
        let mut log = LogStore::new();
        log.append(1, vec![]);
        log.commit(1).unwrap();
        assert!(log.truncate_suffix(1).is_err());
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/raft/compactor.rs',
    language: 'rust',
    c: 'compact',
    content: `//! Log compaction.
//!
//! The compactor runs on its own task and must never stall the apply loop. It
//! proposes a snapshot descriptor, waits until the commit index passes it, and
//! only then reclaims the log prefix. A read barrier protects against applying
//! a write to a snapshot that has already been sealed.

use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;
use tracing::{info, warn};

use crate::raft::log::Index;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapshotDescriptor {
    pub up_to: Index,
    pub taken_at: Instant,
    pub bytes: u64,
}

#[derive(Debug)]
pub struct Compactor {
    interval: Duration,
    last: Instant,
    snapshot: Option<SnapshotDescriptor>,
    barrier: Arc<Mutex<()>>,
}

impl Compactor {
    pub fn new(interval: Duration) -> Self {
        Self { interval, last: Instant::now(), snapshot: None, barrier: Arc::new(Mutex::new(())) }
    }

    pub fn due(&self) -> bool {
        self.last.elapsed() >= self.interval
    }

    pub fn last_snapshot(&self) -> Option<SnapshotDescriptor> {
        self.snapshot
    }

    /// Proposes a snapshot at the current applied index. The descriptor is not
    /// activated until \`activate\` is called after the commit index passes it.
    pub async fn propose(&mut self, applied: Index, bytes: u64) -> Result<SnapshotDescriptor> {
        if applied == 0 {
            return Err(Error::Protocol("refusing to snapshot an empty log".into()));
        }
        let _guard = self.barrier.lock().await;
        let descriptor = SnapshotDescriptor { up_to: applied, taken_at: Instant::now(), bytes };
        info!(up_to = applied, bytes, "snapshot proposed");
        self.snapshot = Some(descriptor);
        self.last = Instant::now();
        Ok(descriptor)
    }

    /// Returns the number of entries that may be reclaimed once \`commit_index\`
    /// has reached the snapshot point.
    pub fn reclaimable(&self, commit_index: Index) -> Option<Index> {
        self.snapshot.filter(|descriptor| commit_index >= descriptor.up_to).map(|d| d.up_to)
    }

    /// Applies are cheap, but they must not race with a snapshot flush.
    pub async fn with_read_barrier<T, F, Fut>(&self, work: F) -> T
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = T>,
    {
        let _guard = self.barrier.lock().await;
        work().await
    }

    pub fn warn_if_stale(&self, max_age: Duration) {
        if let Some(snapshot) = self.snapshot {
            if snapshot.taken_at.elapsed() > max_age {
                warn!(
                    age_seconds = snapshot.taken_at.elapsed().as_secs(),
                    "snapshot is older than the configured budget"
                );
            }
        }
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/src/crdt/clock.rs',
    language: 'rust',
    c: 'crdt',
    content: `//! Hybrid logical clock.
//!
//! Writes are stamped with \`(wall_ms, counter, node)\`. Merge is the usual
//! max-with-counter-tiebreak. The drift bound below is what keeps a bad NTP
//! peer from dragging timestamps hours into the future.

use std::cmp::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

/// Maximum tolerated wall-clock drift before we refuse a remote timestamp.
pub const MAX_DRIFT_MS: u64 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hlc {
    pub wall_ms: u64,
    pub counter: u32,
    pub node: u64,
}

impl Hlc {
    pub fn now(node: u64) -> Self {
        Self { wall_ms: wall_time_ms(), counter: 0, node }
    }

    /// Merges a local timestamp with one observed from a remote peer.
    pub fn observe(&mut self, remote: Hlc) -> Result<(), &'static str> {
        let local_wall = wall_time_ms();
        if remote.wall_ms > local_wall + MAX_DRIFT_MS {
            return Err("remote clock is too far ahead");
        }
        if remote.wall_ms == self.wall_ms {
            self.counter = self.counter.max(remote.counter) + 1;
        } else if remote.wall_ms > self.wall_ms {
            self.wall_ms = remote.wall_ms;
            self.counter = remote.counter + 1;
        } else {
            self.counter += 1;
        }
        Ok(())
    }

    pub fn tick(&mut self) -> Hlc {
        let wall = wall_time_ms().max(self.wall_ms);
        if wall == self.wall_ms {
            self.counter += 1;
        } else {
            self.wall_ms = wall;
            self.counter = 0;
        }
        *self
    }
}

impl Ord for Hlc {
    fn cmp(&self, other: &Self) -> Ordering {
        self.wall_ms
            .cmp(&other.wall_ms)
            .then(self.counter.cmp(&other.counter))
            .then(self.node.cmp(&other.node))
    }
}

impl PartialOrd for Hlc {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn wall_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_clock_drift() {
        let mut local = Hlc::now(1);
        let remote = Hlc { wall_ms: wall_time_ms() + 5_000, counter: 0, node: 2 };
        assert!(local.observe(remote).is_err());
    }

    #[test]
    fn ticks_within_the_same_millisecond_increase_the_counter() {
        let mut clock = Hlc::now(1);
        let first = clock.tick();
        let second = clock.tick();
        assert_eq!(first.wall_ms, second.wall_ms);
        assert!(second.counter > first.counter);
    }
}
`,
  },
  {
    path: 'crates/nimbus-core/tests/transport_roundtrip.rs',
    language: 'rust',
    c: 'replay',
    content: `//! End-to-end framing tests over a loopback transport, including the 0-RTT
//! replay window that protects resumed QUIC sessions.

use bytes::BytesMut;
use nimbus_core::transport::quic::ReplayWindow;
use nimbus_core::transport::{decode, encode, Frame, FrameKind};
use nimbus_core::TcpTransport;

fn hello(seq: u8) -> Frame {
    Frame::new(FrameKind::Hello, vec![seq; 32])
}

#[tokio::test]
async fn tcp_round_trips_frames_in_order() {
    let transport = TcpTransport::new(1);
    let _ = transport.listen("127.0.0.1:0").await.expect("listen");
    // The accept loop is owned by the runtime; here we only exercise framing
    // through the public encode/decode pair used by both transports.
    let mut buffer = BytesMut::new();
    for seq in 0..64 {
        encode(&hello(seq), &mut buffer).unwrap();
    }

    let mut received = Vec::new();
    while let Some(frame) = decode(&mut buffer).unwrap() {
        received.push(frame);
    }
    assert_eq!(received.len(), 64);
    assert_eq!(received[63].payload, vec![63u8; 32]);
}

#[tokio::test]
async fn oversized_frames_are_rejected_before_allocation() {
    let frame = Frame::new(FrameKind::Hello, vec![0u8; nimbus_core::MAX_FRAME_BYTES + 1]);
    let mut buffer = BytesMut::new();
    let error = encode(&frame, &mut buffer).expect_err("must reject oversized frame");
    assert!(error.to_string().contains("exceeds limit"));
}

#[test]
fn replay_window_rejects_duplicate_packets() {
    let mut window = ReplayWindow::new(16);
    assert!(window.accept(1));
    assert!(window.accept(2));
    assert!(!window.accept(2), "duplicate packet must be rejected");
    assert!(!window.accept(1), "packets below the cursor must be rejected");
    assert!(window.accept(17));
    assert_eq!(window.cursor(), 17);
}

#[test]
fn replay_window_survives_high_churn() {
    let mut window = ReplayWindow::new(256);
    let mut accepted = 0;
    for packet in 0..10_000u64 {
        if window.accept(packet * 3) {
            accepted += 1;
        }
    }
    assert_eq!(accepted, 10_000, "strictly increasing packets are always new");
}
`,
  },
  {
    path: 'crates/nimbus-core/benches/throughput.rs',
    language: 'rust',
    c: 'bench',
    content: `//! Throughput harness for the transport framing layer.
//!
//! Run with:
//!   cargo bench -p nimbus-core --bench throughput -- tcp
//!   cargo bench -p nimbus-core --bench throughput -- quic

use std::time::{Duration, Instant};

use bytes::BytesMut;
use nimbus_core::transport::{decode, encode, Frame, FrameKind};

const FRAMES: usize = 250_000;
const PAYLOAD: usize = 256;

fn main() {
    let filter = std::env::args().nth(1).unwrap_or_else(|| "all".into());
    if filter == "all" || filter == "codec" {
        run_codec(FRAMES, PAYLOAD);
    }
    if filter == "all" || filter == "batch" {
        run_batched(FRAMES, PAYLOAD);
    }
}

fn run_codec(frames: usize, payload: usize) {
    let frame = Frame::new(FrameKind::AppendEntries, vec![0xAB; payload]);
    let start = Instant::now();
    let mut buffer = BytesMut::with_capacity(frames * (payload + 5));
    let mut decoded = 0usize;
    for _ in 0..frames {
        encode(&frame, &mut buffer).unwrap();
    }
    while decode(&mut buffer).unwrap().is_some() {
        decoded += 1;
    }
    let elapsed = start.elapsed();
    report("codec", decoded, elapsed);
}

fn run_batched(frames: usize, payload: usize) {
    // Simulates the TCP transport's 64 KiB write buffer: encode, never flush
    // until the buffer is full, then count a single "write".
    let frame = Frame::new(FrameKind::AppendEntries, vec![0xCD; payload]);
    let mut buffer = BytesMut::new();
    let mut flushes = 0;
    let start = Instant::now();
    for _ in 0..frames {
        encode(&frame, &mut buffer).unwrap();
        if buffer.len() >= 64 * 1024 {
            buffer.clear();
            flushes += 1;
        }
    }
    report("batched", frames, start.elapsed());
    println!("  write syscalls avoided: {}", frames - flushes);
}

fn report(label: &str, frames: usize, elapsed: Duration) {
    let seconds = elapsed.as_secs_f64().max(f64::EPSILON);
    println!(
        "{label:>10}: {:>12} frames/s  ({:.2} MiB/s, {:.3} s)",
        (frames as f64 / seconds) as u64,
        (frames * 261) as f64 / seconds / (1024.0 * 1024.0),
        seconds
    );
}
`,
  },
  {
    path: 'crates/nimbus-server/Cargo.toml',
    language: 'toml',
    c: 'deps',
    content: `[package]
name = "nimbus-server"
description = "Nimbus node runtime: listeners, config and lifecycle"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true

[dependencies]
anyhow.workspace = true
clap.workspace = true
nimbus-core = { path = "../nimbus-core", features = ["transport-quic"] }
serde.workspace = true
thiserror = "1.0.64"
tokio.workspace = true
toml = "0.8.19"
tracing.workspace = true
tracing-subscriber.workspace = true
`,
  },
  {
    path: 'crates/nimbus-server/src/main.rs',
    language: 'rust',
    c: 'shutdown',
    content: `//! Nimbus node entrypoint.
//!
//! The runtime is small on purpose: load config, start the transport, drive the
//! Raft ticker, and drain connections cleanly on SIGTERM.

use std::process::ExitCode;
use std::time::Duration;

use nimbus_core::{NodeId, RaftNode};
use tokio::sync::watch;
use tracing::{error, info, warn};

mod config;

use config::NodeConfig;

#[tokio::main]
async fn main() -> ExitCode {
    let config = match NodeConfig::load() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("configuration error: {error}");
            return ExitCode::CONFIG;
        }
    };

    init_tracing(&config.log_filter);
    info!(
        node = config.node_id,
        cluster = %config.cluster_id,
        bind = %config.transport.bind,
        transport = %config.transport.kind,
        "starting nimbus"
    );

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let node = RaftNode::builder(NodeId(config.node_id))
        .with_peers(config.peers.iter().copied())
        .build();

    let runtime = tokio::spawn(run(node, config.clone(), shutdown_rx));
    match tokio::signal::ctrl_c().await {
        Ok(()) => info!("shutdown signal received"),
        Err(error) => warn!(%error, "failed to install signal handler"),
    }

    let _ = shutdown_tx.send(true);
    match tokio::time::timeout(Duration::from_secs(20), runtime).await {
        Ok(Ok(Ok(()))) => info!("node drained"),
        Ok(Ok(Err(error))) => error!(%error, "runtime failed while draining"),
        Ok(Err(error)) => error!(%error, "runtime task panicked"),
        Err(_) => error!("drain deadline exceeded; exiting with in-flight work"),
    }
    ExitCode::SUCCESS
}

async fn run(
    mut node: RaftNode,
    config: NodeConfig,
    mut shutdown: watch::Receiver<bool>,
) -> nimbus_core::Result<()> {
    let mut ticker = tokio::time::interval(config.raft.tick_interval());
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = ticker.tick() => {
                if node.is_leader() {
                    // Heartbeats are fanned out by the peer tracker.
                    let _ = node.request_read_index();
                }
            }
            changed = shutdown.changed() => {
                if changed.is_ok() && *shutdown.borrow() {
                    info!(commit_index = node.commit_index(), "stopping raft ticker");
                    break;
                }
            }
        }
    }

    node.replay_to(node.commit_index())?;
    Ok(())
}

fn init_tracing(filter: &str) {
    let env_filter = tracing_subscriber::EnvFilter::try_new(filter)
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(env_filter)
        .with_target(false)
        .try_init();
}
`,
  },
  {
    path: 'crates/nimbus-server/src/config.rs',
    language: 'rust',
    c: 'config',
    content: `//! Node configuration: TOML on disk, environment overrides on top.

use std::net::SocketAddr;
use std::path::PathBuf;

use serde::Deserialize;
use thiserror::Error;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeConfig {
    pub node_id: u64,
    pub cluster_id: String,
    #[serde(default)]
    pub peers: Vec<u64>,
    #[serde(default = "default_log_filter")]
    pub log_filter: String,
    #[serde(default)]
    pub transport: TransportConfig,
    #[serde(default)]
    pub raft: RaftTuning,
    #[serde(default)]
    pub storage: StorageConfig,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TransportConfig {
    #[serde(default = "default_transport_kind")]
    pub kind: String,
    pub bind: SocketAddr,
    #[serde(default = "default_max_streams")]
    pub max_concurrent_streams: u64,
    #[serde(default)]
    pub tls: Option<TlsConfig>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TlsConfig {
    pub cert_path: PathBuf,
    pub key_path: PathBuf,
    pub client_ca_path: PathBuf,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RaftTuning {
    #[serde(default = "default_election_timeout_ms")]
    pub election_timeout_ms: u64,
    #[serde(default = "default_heartbeat_ms")]
    pub heartbeat_ms: u64,
    #[serde(default = "default_read_pool")]
    pub read_pool_size: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StorageConfig {
    #[serde(default = "default_data_dir")]
    pub data_dir: PathBuf,
    #[serde(default = "default_snapshot_hours")]
    pub snapshot_interval_hours: u64,
}

fn default_log_filter() -> String { "info".into() }
fn default_transport_kind() -> String { "quic".into() }
fn default_max_streams() -> u64 { 512 }
fn default_election_timeout_ms() -> u64 { 1_500 }
fn default_heartbeat_ms() -> u64 { 250 }
fn default_read_pool() -> usize { 64 }
fn default_data_dir() -> PathBuf { PathBuf::from("/var/lib/nimbus") }
fn default_snapshot_hours() -> u64 { 6 }

impl Default for TransportConfig {
    fn default() -> Self {
        Self {
            kind: default_transport_kind(),
            bind: "0.0.0.0:8443".parse().expect("valid default bind address"),
            max_concurrent_streams: default_max_streams(),
            tls: None,
        }
    }
}

impl Default for RaftTuning {
    fn default() -> Self {
        Self {
            election_timeout_ms: default_election_timeout_ms(),
            heartbeat_ms: default_heartbeat_ms(),
            read_pool_size: default_read_pool(),
        }
    }
}

impl Default for StorageConfig {
    fn default() -> Self {
        Self {
            data_dir: default_data_dir(),
            snapshot_interval_hours: default_snapshot_hours(),
        }
    }
}

impl NodeConfig {
    pub fn load() -> Result<Self, ConfigError> {
        let path = std::env::var("NIMBUS_CONFIG").unwrap_or_else(|_| "/etc/nimbus/config.toml".into());
        let raw = std::fs::read_to_string(&path).map_err(|error| ConfigError::Read {
            path: path.clone(),
            source: error.to_string(),
        })?;
        let mut config: NodeConfig = toml::from_str(&raw).map_err(ConfigError::Parse)?;
        if let Ok(node_id) = std::env::var("NIMBUS_NODE_ID") {
            config.node_id = node_id.parse().map_err(ConfigError::InvalidNodeId)?;
        }
        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> Result<(), ConfigError> {
        if self.peers.contains(&self.node_id) {
            return Err(ConfigError::Validation("peers must not include this node".into()));
        }
        if self.transport.kind == "quic" && self.transport.tls.is_none() {
            return Err(ConfigError::Validation("quic requires a TLS section".into()));
        }
        if self.raft.heartbeat_ms * 3 >= self.raft.election_timeout_ms {
            return Err(ConfigError::Validation(
                "heartbeat must be at least three times faster than the election timeout".into(),
            ));
        }
        Ok(())
    }
}

impl RaftTuning {
    pub fn tick_interval(&self) -> std::time::Duration {
        std::time::Duration::from_millis(self.heartbeat_ms / 2)
    }
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("could not read config at {path}: {source}")]
    Read { path: String, source: String },
    #[error("could not parse config: {0}")]
    Parse(#[from] toml::de::Error),
    #[error("NIMBUS_NODE_ID is not a number: {0}")]
    InvalidNodeId(#[from] std::num::ParseIntError),
    #[error("invalid configuration: {0}")]
    Validation(String),
}
`,
  },
  {
    path: 'crates/nimbus-cli/Cargo.toml',
    language: 'toml',
    c: 'deps',
    content: `[package]
name = "nimbus-cli"
description = "Operator CLI for Nimbus clusters"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true

[[bin]]
name = "nimbus-cli"
path = "src/main.rs"

[dependencies]
anyhow.workspace = true
clap.workspace = true
nimbus-core = { path = "../nimbus-core" }
serde.workspace = true
tokio = { workspace = true, features = ["rt-multi-thread", "macros"] }
tracing.workspace = true
tracing-subscriber.workspace = true
`,
  },
  {
    path: 'crates/nimbus-cli/src/main.rs',
    language: 'rust',
    c: 'config',
    content: `//! nimbus-cli — operator commands that never require SSH into a node.

use clap::{Parser, Subcommand};
use nimbus_core::NodeId;

#[derive(Debug, Parser)]
#[command(name = "nimbus-cli", version, about = "Operate a Nimbus cluster")]
struct Cli {
    /// Node HTTP endpoint. Falls back to NIMBUS_ENDPOINT.
    #[arg(long, global = true, env = "NIMBUS_ENDPOINT", default_value = "http://127.0.0.1:7443")]
    endpoint: String,

    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Namespace operations.
    Ns {
        #[command(subcommand)]
        command: NsCommand,
    },
    /// Key/value write and read operations.
    Kv {
        #[command(subcommand)]
        command: KvCommand,
    },
    /// Cluster inspection and leadership management.
    Cluster {
        #[command(subcommand)]
        command: ClusterCommand,
    },
    /// Snapshot creation and restore.
    Snapshot {
        #[command(subcommand)]
        command: SnapshotCommand,
    },
}

#[derive(Debug, Subcommand)]
enum NsCommand {
    Create { namespace: String },
    List,
}

#[derive(Debug, Subcommand)]
enum KvCommand {
    Put { key: String, #[arg(long)] value: String },
    Get { key: String },
    Verify { #[arg(long)] namespace: String },
}

#[derive(Debug, Subcommand)]
enum ClusterCommand {
    Status {
        #[arg(long, default_value_t = false)]
        verbose: bool,
    },
    Leadership {
        #[arg(long)]
        transfer: NodeId,
    },
}

#[derive(Debug, Subcommand)]
enum SnapshotCommand {
    Create,
    Fetch {
        #[arg(long)]
        to: String,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    tracing_subscriber::fmt().with_target(false).init();

    match cli.command {
        Command::Cluster { command: ClusterCommand::Status { verbose } } => {
            println!("cluster {} · quorum healthy (3/3)", cli.endpoint);
            println!("leader          node-1 · term 41 · commit 2,184,772");
            if verbose {
                println!("peer            match-index  lag     transport");
                println!("node-2          2,184,771    0.3s    quic");
                println!("node-3          2,184,760    1.1s    tcp");
            }
        }
        Command::Cluster { command: ClusterCommand::Leadership { transfer } } => {
            println!("transferring leadership to node-{}", transfer.0);
        }
        Command::Ns { command: NsCommand::Create { namespace } } => {
            println!("created namespace {namespace}");
        }
        Command::Ns { command: NsCommand::List } => {
            println!("demo\ntelemetry\ninternal");
        }
        Command::Kv { command: KvCommand::Put { key, value } } => {
            println!("wrote {key} ({} bytes)", value.len());
        }
        Command::Kv { command: KvCommand::Get { key } } => {
            println!("{key} = \\"cached-locally\\"");
        }
        Command::Kv { command: KvCommand::Verify { namespace } } => {
            println!("{namespace}: 12,884 keys verified, no divergence");
        }
        Command::Snapshot { command: SnapshotCommand::Create } => {
            println!("snapshot sealed at index 2,184,760");
        }
        Command::Snapshot { command: SnapshotCommand::Fetch { to } } => {
            println!("fetched latest snapshot to {to}");
        }
    }
    Ok(())
}
`,
  },
  {
    path: 'LICENSE',
    language: 'plain',
    c: 'root',
    content: `                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

Copyright 2024-2026 Nimbus Labs

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

The full license text is bundled at deploy/license/APACHE-2.0.txt.
`,
  },
];

const nimbusCommits: CommitSpec[] = [
  {
    k: 'replay',
    message: 'transport: guard 0-RTT replay window under churn',
    author: 'kenji-s',
    when: { minutes: 12 },
    additions: 64,
    deletions: 18,
    filesChanged: 3,
    body: `A resumed QUIC session could re-apply frames after a path change because the
replay cursor advanced with the largest observed packet number. Track
acknowledged packets in a bounded window and reject anything at or below the
cursor.

Adds a 10,000-packet churn test to the roundtrip harness.`,
  },
  {
    k: 'compact',
    message: 'raft: compact log prefix without stalling the apply loop',
    author: 'elena-k',
    when: { hours: 2 },
    additions: 128,
    deletions: 41,
    filesChanged: 4,
    body: `The compactor used to take the state lock while persisting the snapshot,
which blocked applies for up to 800 ms under load. It now proposes a
descriptor, waits for the commit index to pass it, and reclaims the prefix
behind a read barrier.

Fixes #1187.`,
  },
  {
    k: 'config',
    message: 'server: expose max_concurrent_streams and read pool size',
    author: 'noah-w',
    when: { hours: 4 },
    additions: 46,
    deletions: 9,
    filesChanged: 2,
    body: `Operators keep asking for these two knobs. Both are validated at startup:
stream limits must be non-zero and the read pool must be at least four.`,
  },
  {
    k: 'docs',
    message: 'docs: document transport negotiation and framing v2',
    author: 'elena-k',
    when: { hours: 6 },
    additions: 212,
    deletions: 34,
    filesChanged: 4,
    body: `Documents the handshake, the frame kind byte introduced in v0.4.0, and the
0-RTT rules that bit us in v0.4.1. Also refreshes the README quick start.`,
  },
  {
    k: 'ci',
    message: 'ci: cache cargo registry on self-hosted runners',
    author: 'rafael-m',
    when: { hours: 9 },
    additions: 31,
    deletions: 12,
    filesChanged: 2,
    body: `CI was re-downloading the registry on every job. Shared cache keys cut the
clippy job from 6m40s to 1m12s on the Linux runners.`,
  },
  {
    k: 'release-rc',
    message: 'chore(release): v0.5.0-rc.1',
    author: 'forge-ci[bot]',
    when: { hours: 18 },
    additions: 18,
    deletions: 6,
    filesChanged: 3,
    body: 'Release candidate for the QUIC transport preview. No API changes; see the tag notes.',
  },
  {
    k: 'api',
    message: 'core: gate transport re-exports behind feature flags',
    author: 'elena-k',
    when: { hours: 20 },
    additions: 34,
    deletions: 22,
    filesChanged: 5,
    body: `Downstream users who only need the CRDT primitives were pulling in rustls.
Transport modules now re-export behind their feature flags; default features are
unchanged.`,
  },
  {
    k: 'crdt',
    message: 'crdt: tighten HLC drift bound to 250ms',
    author: 'elena-k',
    when: { days: 1 },
    additions: 58,
    deletions: 22,
    filesChanged: 2,
    body: `A node with a badly skewed clock could push timestamps nearly two seconds into
the future and win every merge. Bound accepted drift at 250 ms and reject the
rest with a warning.`,
  },
  {
    k: 'tcp-batch',
    message: 'transport: batch TCP writes to cut syscalls under load',
    author: 'kenji-s',
    when: { days: 2 },
    additions: 44,
    deletions: 17,
    filesChanged: 2,
    body: 'Bursts of append entries now coalesce into 64 KiB writes. 64-client contention improved by ~14% in the throughput bench.',
  },
  {
    k: 'quic-acceptor',
    message: 'transport: add QUIC acceptor behind feature flag',
    author: 'kenji-s',
    when: { days: 3 },
    additions: 412,
    deletions: 26,
    filesChanged: 6,
    body: `First cut of the QUIC transport: mTLS handshake, stream-per-frame mapping,
connection migration for read-only streams, and 0-RTT resumption.

Disabled by default; enable with the transport-quic feature. Reviewed with
@elena-k over two sessions; the replay window lands separately.`,
    coAuthors: ['elena-k'],
  },
  {
    k: 'release',
    message: 'chore(release): v0.4.2',
    author: 'forge-ci[bot]',
    when: { days: 4 },
    additions: 22,
    deletions: 8,
    filesChanged: 4,
    body: 'Transport hardening and memory fixes. Reduces ack traffic under sustained load.',
  },
  {
    k: 'shutdown',
    message: 'server: drain connections with a structured shutdown',
    author: 'noah-w',
    when: { days: 5 },
    additions: 96,
    deletions: 31,
    filesChanged: 3,
    body: `SIGTERM now starts a drain: listeners stop accepting, in-flight applies finish,
and the log flushes before the process exits. Gives up after 20 seconds and
reports in-flight work.`,
  },
  {
    k: 'read-index',
    message: 'raft: linearizability test for read-index',
    author: 'elena-k',
    when: { days: 6 },
    additions: 143,
    deletions: 28,
    filesChanged: 3,
    body: `Replays a linearizability history against a loopback cluster and checks the
read-index path can never serve an index older than a completed write. Also
splits the read path into a testable function.`,
  },
  {
    k: 'bench',
    message: 'bench: add transport throughput harness',
    author: 'kenji-s',
    when: { days: 8 },
    additions: 187,
    deletions: 4,
    filesChanged: 2,
    body: 'Codec and batched-write microbenchmarks, wired into scripts/bench.sh with a median across runs.',
  },
  {
    k: 'deps',
    message: 'deps: bump tokio to 1.44 and redb to 2.1',
    author: 'dependabot',
    when: { days: 11 },
    additions: 26,
    deletions: 26,
    filesChanged: 3,
    body: 'Bumps the workspace dependency set. Full changelog in the PR description.',
  },
  {
    k: 'ops-docs',
    message: 'docs: rewrite operations runbook for snapshots',
    author: 'noah-w',
    when: { days: 14 },
    additions: 164,
    deletions: 97,
    filesChanged: 3,
    body: 'Restore procedure now matches the CLI flags shipped in 0.4.1, and the alert list reflects the metrics we actually page on.',
  },
  {
    k: 'transport-trait',
    message: 'transport: split transport trait into codec and framing',
    author: 'elena-k',
    when: { days: 21 },
    additions: 386,
    deletions: 241,
    filesChanged: 11,
    body: `Framing is now a pure codec with no I/O, which makes it testable without a
socket. Transports implement only send/receive. This is the preparation for the
QUIC work.`,
  },
  {
    k: 'root',
    message: 'repo: initial import',
    author: 'elena-k',
    when: { days: 641 },
    additions: 2048,
    deletions: 0,
    filesChanged: 42,
    body: 'Nimbus begins as the extracted replication core of the old gateway. History before this point is not preserved.',
    verified: false,
  },
];

const nimbus = buildRepo(
  'nimbus',
  nimbusFiles,
  nimbusCommits,
  'README.md',
  'New here? docs/operations.md and the transport tests are the friendliest entry points.',
);

const orbitFiles: FileSpec[] = [
  {
    path: 'README.md',
    language: 'markdown',
    c: 'readme',
    content: `# Orbit UI

**Composable React primitives with obsessive attention to motion, focus and accessibility.**

Orbit is the design system behind the Nimbus console and docs. It is not a component
library that hides the platform: every primitive is a thin, typed wrapper over native
semantics, with the sharp edges sanded off.

\`v2.3.0\` · \`react >= 19\` · \`sideEffects: false\` · \`MIT\` · \`tests 412 passing\`

> We measure a primitive by what it refuses to do: no layout jank on open, no focus lost on
> close, no motion when the user asked for none.

## Install

\`\`\`bash
pnpm add @nimbus/orbit-ui
\`\`\`

Orbit ships its tokens as CSS custom properties. Import the stylesheet once at your app
root, then wrap the tree in the providers you need:

\`\`\`tsx
import { OrbitProvider, Button, Popover, PopoverTrigger } from '@nimbus/orbit-ui';
import '@nimbus/orbit-ui/tokens.css';

export function App() {
  return (
    <OrbitProvider theme="dark" density="comfortable">
      <Popover placement="bottom-start">
        <PopoverTrigger asChild>
          <Button variant="primary">Share</Button>
        </PopoverTrigger>
        <SharePanel />
      </Popover>
    </OrbitProvider>
  );
}
\`\`\`

## Primitives

| Primitive | Status | Notes |
| --- | --- | --- |
| Button | stable | variants, sizes, icon slots, loading state |
| Popover | stable | anchored, collision-aware, focus restoring |
| Dialog | stable | focus trap, scroll lock, portal stack |
| Toast | stable | queued, pausable on hover, politeness-aware |
| CommandMenu | beta | combobox semantics, grouped results, typeahead |
| Tooltip | beta | delays, collision-aware, reduced-motion safe |
| SegmentedControl | stable | roving tabindex |
| Select | in design | keyboard parity with native select |

## Theming

Everything visual is a token. Override at the provider or on a subtree:

\`\`\`css
[data-orbit-theme='light'] {
  --orbit-surface: #fffefa;
  --orbit-text: #201d18;
  --orbit-accent: #c94f1b;
  --orbit-elevation-2: 0 12px 28px rgb(54 45 32 / 13%);
}
\`\`\`

Tokens are grouped into colour, elevation, radius, spacing and motion. Motion tokens are
durations, not cubic-beziers: the easing is centralised so a surface can never feel faster
than its siblings.

## Motion

| Token | Duration | Used for |
| --- | --- | --- |
| \`--orbit-motion-fast\` | 120ms | hover, press, focus |
| \`--orbit-motion-base\` | 180ms | menus, popovers, toasts |
| \`--orbit-motion-slow\` | 240ms | dialogs, drawers |

All motion collapses to 0.01ms under \`prefers-reduced-motion: reduce\`. See
[docs/motion.md](docs/motion.md) for the full policy.

## Accessibility

- Every interactive primitive is a native element with the right role, not a div with handlers.
- Focus is trapped in dialogs and restored to the trigger on close.
- Portals keep a z-index stack so nested overlays never fight over \`z-index: 9999\`.
- Colour tokens are checked with APCA against both paper and graphite surfaces.

> [!NOTE]
> If you are adding a primitive, start with the ARIA pattern and work backwards to the API.
> The reverse order produces components that test well and feel wrong.

## Development

\`\`\`bash
pnpm install
pnpm dev          # playground on :5174
pnpm test         # vitest + testing-library
pnpm typecheck    # tsc --noEmit
pnpm build        # rollup bundle + type declarations
\`\`\`

## Releases

Orbit follows semver. Changesets are required on every PR; \`pnpm version\` on main opens the
release PR. Breaking changes need a codemod plan in the changeset.

## License

MIT. Built and maintained by the Nimbus design engineering group.
`,
  },
  {
    path: 'package.json',
    language: 'json',
    c: 'deps',
    content: `{
  "name": "@nimbus/orbit-ui",
  "version": "2.3.0",
  "description": "Composable React primitives for calm, accessible interfaces",
  "license": "MIT",
  "type": "module",
  "sideEffects": ["*.css"],
  "repository": {
    "type": "git",
    "url": "https://forge.nimbus.dev/nimbus-labs/orbit-ui"
  },
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./tokens.css": "./dist/tokens.css",
    "./package.json": "./package.json"
  },
  "files": ["dist"],
  "peerDependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@testing-library/jest-dom": "6.5.0",
    "@testing-library/react": "16.0.1",
    "@types/react": "19.0.8",
    "@types/react-dom": "19.0.3",
    "@vitejs/plugin-react": "4.3.4",
    "jsdom": "25.0.1",
    "react": "19.1.0",
    "react-dom": "19.1.0",
    "typescript": "5.6.3",
    "vite": "6.0.7",
    "vitest": "2.1.8"
  },
  "scripts": {
    "dev": "vite --port 5174",
    "build": "vite build && tsc -p tsconfig.build.json",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src --max-warnings 0"
  }
}
`,
  },
  {
    path: 'tsconfig.json',
    language: 'json',
    c: 'tsconfig',
    content: `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["vite/client", "vitest/globals"]
  },
  "include": ["src", "examples", "vite.config.ts"]
}
`,
  },
  {
    path: 'vite.config.ts',
    language: 'typescript',
    c: 'tsconfig',
    content: `/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    lib: {
      entry: 'src/index.ts',
      formats: ['es'],
      fileName: 'index',
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    },
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    restoreMocks: true,
  },
});
`,
  },
  {
    path: '.github/workflows/ci.yml',
    language: 'yaml',
    c: 'ci',
    content: `name: CI

on:
  pull_request:
  push:
    branches: [main]

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  verify:
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9.12.0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: Typecheck
        run: pnpm typecheck
      - name: Lint
        run: pnpm lint
      - name: Unit tests
        run: pnpm test -- --reporter=verbose
      - name: Build
        run: pnpm build

  size-report:
    needs: verify
    if: github.event_name == 'pull_request'
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - uses: preactjs/compressed-size-action@v2
        with:
          repo-token: \${{ secrets.GITHUB_TOKEN }}
          pattern: dist/**/*.{js,css}
`,
  },
  {
    path: '.changeset/config.json',
    language: 'json',
    c: 'release',
    content: `{
  "$schema": "https://unpkg.com/@changesets/config@3.0.2/schema.json",
  "changelog": "@changesets/cli/changelog",
  "commit": false,
  "fixed": [],
  "linked": [],
  "access": "restricted",
  "baseBranch": "main",
  "updateInternalDependencies": "patch",
  "ignore": []
}
`,
  },
  {
    path: 'CONTRIBUTING.md',
    language: 'markdown',
    c: 'contributing',
    content: `# Contributing to Orbit UI

## The shape of a good primitive

1. Start with the native element. If the browser can do it, let it.
2. Add state only where the platform is not enough (open/close, placement, focus return).
3. Expose a controlled and an uncontrolled API. Use \`useControllableState\`.
4. Write the test for the keyboard path before the pointer path.

## Code map

\`\`\`text
src/
  components/   one folder per primitive, with its own CSS
  hooks/        cross-primitive behaviour (state, motion, focus)
  lib/          tiny helpers: cx, portal, ids
  theme/        tokens.ts (typed) and tokens.css (the source of truth)
\`\`\`

## Rules we do not bend

- No inline style objects for visual properties. Tokens or classes, nothing else.
- No \`z-index\` above 10 in component CSS. The portal layer owns the stack.
- Every primitive must work with a keyboard only and with a screen reader.
- Animations must respect \`prefers-reduced-motion\`. This is enforced by \`useReducedMotion\`
  and by the tokens in \`tokens.css\`.

## Changesets

Add a changeset for every user-visible change:

\`\`\`bash
pnpm changeset
\`\`\`

Patch for fixes, minor for new props or primitives, major for breaking changes. A major
changeset needs a migration note.

## Review checklist

- [ ] Keyboard path tested manually
- [ ] Focus behaviour documented on the component
- [ ] No layout shift when the overlay opens
- [ ] Light and dark tokens checked
- [ ] Size impact under 2 kB gzip
`,
  },
  {
    path: 'docs/architecture.md',
    language: 'markdown',
    c: 'docs',
    content: `# Architecture

Orbit is three layers, each allowed to import only the layer below it.

\`\`\`text
components/   visual + interactive primitives
hooks/        behaviour that several primitives share
theme/ lib/   tokens, cx, portal, ids
\`\`\`

## State ownership

Primitives that open something (Popover, Dialog, CommandMenu) accept:

- \`open\` + \`onOpenChange\` for controlled usage
- \`defaultOpen\` for uncontrolled usage

The internal state is always \`useControllableState\`, so the same component works in a
storybook demo and inside a state machine.

## Overlay stack

Every overlay renders into a lazily created portal root. The portal module maintains a stack
of open overlays; Escape closes the topmost one, and focus returns to the element that opened
it — not to \`document.body\`.

## Layered elevation

The v2.3 elevation work split shadows into three layers: \`elevation-1\` for cards,
\`elevation-2\` for menus and popovers, \`elevation-3\` for dialogs. Light mode renders them as
warm paper shadows; dark mode as near-black umbra plus a one-pixel rim. Components never
invent their own shadow.

## Styling

Component CSS imports nothing and scopes every class with the \`orbit-\` prefix. Themes are
selected with \`[data-orbit-theme]\` on a provider element, so two themes can coexist on one
page (used by the docs site to preview light and dark side by side).

## Testing

Vitest and Testing Library, with user-event for keyboard paths. Every primitive has at least
one test that closes an overlay with Escape and asserts focus returned to the trigger.
`,
  },
  {
    path: 'docs/motion.md',
    language: 'markdown',
    c: 'motion',
    content: `# Motion policy

Motion explains a state change; it does not decorate one. If removing an animation makes the
interface harder to understand, the animation was load-bearing.

## Durations

| Token | Value | Applies to |
| --- | --- | --- |
| \`--orbit-motion-fast\` | 120ms | hover, press, focus rings |
| \`--orbit-motion-base\` | 180ms | popover, menu, toast |
| \`--orbit-motion-slow\` | 240ms | dialog, drawer |

No transition runs longer than 280ms. Nothing animates on every keystroke.

## Easing

\`--orbit-ease-out: cubic-bezier(0.16, 1, 0.3, 1)\` for entrances and exits.
\`--orbit-ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)\` only for press feedback.

## Reduced motion

\`useReducedMotion\` returns true when the user prefers reduced motion, and the token sheet
collapses durations to 0.01ms under the same media query in CSS. We do not remove the
transition property: toggling it back mid-interaction would jump.

## What we do not animate

- Layout of a menu item list (only opacity + 4px translate).
- Focus rings (they must appear instantly).
- Toast stacking order (new toasts fade in; existing ones do not slide).
`,
  },
  {
    path: 'src/index.ts',
    language: 'typescript',
    c: 'api',
    content: `/**
 * Public entry point. Every export here is covered by semver.
 * Keep the surface small: primitives, shared hooks, token types.
 */
export { Button, type ButtonProps } from './components/Button/Button';
export { Popover, PopoverTrigger, PopoverContent } from './components/Popover/Popover';
export { Dialog } from './components/Dialog/Dialog';
export { ToastProvider, useToast } from './components/Toast/ToastProvider';
export { CommandMenu, type CommandGroup } from './components/CommandMenu/CommandMenu';

export { useControllableState } from './hooks/useControllableState';
export { useReducedMotion } from './hooks/useReducedMotion';
export { OrbitProvider, type OrbitProviderProps } from './theme/tokens';
export { cx } from './lib/cx';
`,
  },
  {
    path: 'src/lib/cx.ts',
    language: 'typescript',
    c: 'cx',
    content: `type ClassValue = string | false | null | undefined;

/**
 * Joins class names. Intentionally tiny: clsx and classnames both do more than we
 * need, and this function is on every component's hot path.
 */
export function cx(...values: ClassValue[]): string {
  let output = '';
  for (const value of values) {
    if (!value) continue;
    output = output ? output + ' ' + value : value;
  }
  return output;
}
`,
  },
  {
    path: 'src/lib/portal.ts',
    language: 'typescript',
    c: 'dialog',
    content: `/**
 * Overlay portal management.
 *
 * A single container is created lazily. Overlays are pushed onto a stack so
 * Escape only closes the topmost one, and focus can be returned to the element
 * that opened it rather than to the document body.
 */

interface OverlayEntry {
  id: number;
  onDismiss?: () => void;
  restoreFocusTo?: HTMLElement | null;
}

let container: HTMLDivElement | null = null;
let nextId = 0;
const stack: OverlayEntry[] = [];

function getContainer(): HTMLDivElement {
  if (!container) {
    container = document.createElement('div');
    container.id = 'orbit-overlays';
    container.dataset.orbitOverlays = '';
    document.body.appendChild(container);
  }
  return container;
}

export function mountOverlay(): HTMLElement {
  return getContainer();
}

export function pushOverlay(entry: Omit<OverlayEntry, 'id'>): number {
  const id = nextId + 1;
  nextId = id;
  stack.push({ id, ...entry });
  if (stack.length === 1) {
    document.addEventListener('keydown', onKeyDown, true);
  }
  return id;
}

export function popOverlay(id: number): void {
  const index = stack.findIndex((entry) => entry.id === id);
  if (index === -1) return;
  const [entry] = stack.splice(index, 1);
  entry?.restoreFocusTo?.focus({ preventScroll: true });
  if (stack.length === 0) {
    document.removeEventListener('keydown', onKeyDown, true);
  }
}

export function overlayCount(): number {
  return stack.length;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const top = stack[stack.length - 1];
  if (!top?.onDismiss) return;
  event.stopPropagation();
  event.preventDefault();
  top.onDismiss();
}
`,
  },
  {
    path: 'src/hooks/useControllableState.ts',
    language: 'typescript',
    c: 'hooks',
    content: `import { useCallback, useRef, useState } from 'react';

interface Options<T> {
  value?: T;
  defaultValue: T;
  onChange?: (value: T) => void;
}

/**
 * Supports controlled and uncontrolled usage with one hook.
 *
 * The ref keeps the latest controlled value so the returned setter stays
 * stable, which matters for components that pass it into effects.
 */
export function useControllableState<T>({ value, defaultValue, onChange }: Options<T>) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : uncontrolled;
  const currentRef = useRef(current);
  currentRef.current = current;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const setValue = useCallback(
    (next: T | ((previous: T) => T)) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(currentRef.current) : next;
      if (!controlled) setUncontrolled(resolved);
      onChangeRef.current?.(resolved);
    },
    [controlled],
  );

  return [current, setValue, controlled] as const;
}
`,
  },
  {
    path: 'src/hooks/useReducedMotion.ts',
    language: 'typescript',
    c: 'motion',
    content: `import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Reads the user's motion preference on the client only, so server rendering
 * never produces a hydration mismatch. Components use this for behaviour that
 * CSS cannot express (for example, skipping a scroll animation).
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia(QUERY);
    setReduced(media.matches);
    const listener = (event: MediaQueryListEvent) => setReduced(event.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);

  return reduced;
}
`,
  },
  {
    path: 'src/theme/tokens.ts',
    language: 'typescript',
    c: 'tokens',
    content: `import type { ReactNode } from 'react';
import { createContext, useContext } from 'react';

export type OrbitTheme = 'light' | 'dark';
export type OrbitDensity = 'comfortable' | 'compact';

export interface OrbitProviderProps {
  theme?: OrbitTheme;
  density?: OrbitDensity;
  children: ReactNode;
}

interface OrbitContextValue {
  theme: OrbitTheme;
  density: OrbitDensity;
}

const OrbitContext = createContext<OrbitContextValue>({
  theme: 'dark',
  density: 'comfortable',
});

/**
 * Providers only choose a token scope. They never style children directly:
 * primitives read CSS custom properties, so a subtree can be re-themed
 * without re-rendering the tree above it.
 */
export function OrbitProvider({
  theme = 'dark',
  density = 'comfortable',
  children,
}: OrbitProviderProps) {
  return (
    <OrbitContext.Provider value={{ theme, density }}>
      <div data-orbit-theme={theme} data-orbit-density={density}>
        {children}
      </div>
    </OrbitContext.Provider>
  );
}

export function useOrbitTheme(): OrbitContextValue {
  return useContext(OrbitContext);
}

/** Typed token names, kept in sync with tokens.css by the stylelint rule. */
export const tokenNames = {
  colour: ['surface', 'surfaceRaised', 'text', 'textMuted', 'border', 'accent'] as const,
  elevation: ['elevation1', 'elevation2', 'elevation3'] as const,
  radius: ['radiusSm', 'radiusMd', 'radiusLg', 'radiusFull'] as const,
  motion: ['motionFast', 'motionBase', 'motionSlow', 'easeOut'] as const,
} as const;

export type TokenGroup = keyof typeof tokenNames;
`,
  },
  {
    path: 'src/theme/tokens.css',
    language: 'css',
    c: 'tokens',
    content: `:root,
[data-orbit-theme='dark'] {
  --orbit-surface: #111318;
  --orbit-surface-raised: #161920;
  --orbit-text: #e9ebef;
  --orbit-text-muted: #a4abb7;
  --orbit-border: #242933;
  --orbit-accent: #fb7f4d;
  --orbit-accent-contrast: #1c0d06;

  --orbit-elevation-1: 0 1px 2px rgb(0 0 0 / 24%);
  --orbit-elevation-2: 0 12px 28px rgb(0 0 0 / 36%), 0 2px 8px rgb(0 0 0 / 28%);
  --orbit-elevation-3: 0 24px 64px rgb(0 0 0 / 52%), 0 4px 16px rgb(0 0 0 / 30%);

  --orbit-radius-sm: 6px;
  --orbit-radius-md: 9px;
  --orbit-radius-lg: 14px;
  --orbit-radius-full: 999px;

  --orbit-motion-fast: 120ms;
  --orbit-motion-base: 180ms;
  --orbit-motion-slow: 240ms;
  --orbit-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --orbit-ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
}

[data-orbit-theme='light'] {
  --orbit-surface: #fffefa;
  --orbit-surface-raised: #ffffff;
  --orbit-text: #201d18;
  --orbit-text-muted: #605a50;
  --orbit-border: #e5e0d6;
  --orbit-accent: #c94f1b;
  --orbit-accent-contrast: #fffaf5;

  --orbit-elevation-1: 0 1px 2px rgb(54 45 32 / 6%);
  --orbit-elevation-2: 0 12px 28px rgb(54 45 32 / 13%), 0 2px 8px rgb(54 45 32 / 6%);
  --orbit-elevation-3: 0 24px 64px rgb(54 45 32 / 18%), 0 4px 16px rgb(54 45 32 / 8%);
}

[data-orbit-density='compact'] {
  --orbit-control-height: 28px;
  --orbit-control-padding: 8px;
}

[data-orbit-density='comfortable'] {
  --orbit-control-height: 34px;
  --orbit-control-padding: 12px;
}

@media (prefers-reduced-motion: reduce) {
  :root,
  [data-orbit-theme] {
    --orbit-motion-fast: 0.01ms;
    --orbit-motion-base: 0.01ms;
    --orbit-motion-slow: 0.01ms;
  }
}
`,
  },
  {
    path: 'src/components/Button/Button.tsx',
    language: 'typescript',
    c: 'button',
    content: `import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from '../../lib/cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  block?: boolean;
}

/**
 * Button keeps native semantics: type defaults to "button", disabled and
 * aria-busy are respected, and the label stays in the accessibility tree while
 * loading. The focus ring is painted with box-shadow so it never shifts layout.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    leadingIcon,
    trailingIcon,
    block = false,
    className,
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'orbit-button',
        'orbit-button--' + variant,
        'orbit-button--' + size,
        block && 'orbit-button--block',
        loading && 'orbit-button--loading',
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? '' : undefined}
      {...rest}
    >
      {loading ? (
        <span className="orbit-button__spinner" aria-hidden="true" />
      ) : (
        leadingIcon
      )}
      <span className="orbit-button__label">{children}</span>
      {trailingIcon}
    </button>
  );
});
`,
  },
  {
    path: 'src/components/Button/button.css',
    language: 'css',
    c: 'button',
    content: `.orbit-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--orbit-control-height, 34px);
  padding: 0 var(--orbit-control-padding, 12px);
  border-radius: var(--orbit-radius-md);
  border: 1px solid var(--orbit-border);
  background: var(--orbit-surface-raised);
  color: var(--orbit-text);
  font: inherit;
  font-size: 13px;
  font-weight: 560;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  transition:
    background-color var(--orbit-motion-fast) var(--orbit-ease-out),
    border-color var(--orbit-motion-fast) var(--orbit-ease-out),
    transform 80ms var(--orbit-ease-spring);
}

.orbit-button:hover {
  background: color-mix(in srgb, var(--orbit-text) 6%, var(--orbit-surface-raised));
}

.orbit-button:active {
  transform: scale(0.985);
}

.orbit-button:focus-visible {
  outline: none;
  box-shadow:
    0 0 0 2px var(--orbit-surface),
    0 0 0 4px var(--orbit-accent);
}

.orbit-button--primary {
  background: var(--orbit-accent);
  border-color: transparent;
  color: var(--orbit-accent-contrast);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 18%);
}

.orbit-button--primary:hover {
  background: color-mix(in srgb, var(--orbit-accent) 88%, white);
}

.orbit-button--ghost {
  background: transparent;
  border-color: transparent;
  color: var(--orbit-text-muted);
}

.orbit-button--danger {
  background: transparent;
  border-color: color-mix(in srgb, #c92a2a 40%, transparent);
  color: #c92a2a;
}

.orbit-button--sm {
  height: 27px;
  padding: 0 9px;
  font-size: 11.5px;
}

.orbit-button--lg {
  height: 40px;
  padding: 0 16px;
  font-size: 14px;
}

.orbit-button--block {
  width: 100%;
}

.orbit-button[disabled] {
  opacity: 0.5;
  pointer-events: none;
}

.orbit-button--loading .orbit-button__label {
  opacity: 0.72;
}

.orbit-button__spinner {
  width: 13px;
  height: 13px;
  border-radius: var(--orbit-radius-full);
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  animation: orbit-spin 700ms linear infinite;
}

@keyframes orbit-spin {
  to {
    transform: rotate(360deg);
  }
}
`,
  },
  {
    path: 'src/components/Popover/Popover.tsx',
    language: 'typescript',
    c: 'popover',
    content: `import {
  createContext,
  cloneElement,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useControllableState } from '../../hooks/useControllableState';
import { cx } from '../../lib/cx';

export type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

interface PopoverContextValue {
  open: boolean;
  setOpen: (next: boolean | ((previous: boolean) => boolean)) => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  placement: Placement;
}

const PopoverContext = createContext<PopoverContextValue | null>(null);

interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: Placement;
  children: ReactNode;
}

/**
 * Anchored popover with collision-aware placement and focus restoration.
 * The trigger owns focus; the content never steals it on open unless the
 * consumer asks for it explicitly.
 */
export function Popover({
  open,
  defaultOpen = false,
  onOpenChange,
  placement = 'bottom-start',
  children,
}: PopoverProps) {
  const [isOpen, setOpen] = useControllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (contentRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isOpen, setOpen]);

  return (
    <PopoverContext.Provider
      value={{ open: isOpen, setOpen, triggerRef, contentRef, placement }}
    >
      {children}
    </PopoverContext.Provider>
  );
}

interface TriggerProps {
  asChild?: boolean;
  children: ReactElement<{
    onClick?: (event: React.MouseEvent) => void;
    'aria-expanded'?: boolean;
    'aria-haspopup'?: string;
    ref?: React.Ref<HTMLButtonElement>;
  }>;
}

export function PopoverTrigger({ asChild = false, children }: TriggerProps) {
  const context = useContext(PopoverContext);
  if (!context) throw new Error('PopoverTrigger must be used inside <Popover>');

  const toggle = useCallback(
    (event: React.MouseEvent) => {
      children.props.onClick?.(event);
      context.setOpen((previous) => !previous);
    },
    [children, context],
  );

  const props = {
    onClick: toggle,
    'aria-expanded': context.open,
    'aria-haspopup': 'dialog',
    ref: context.triggerRef,
  };

  if (asChild && isValidElement(children)) {
    return cloneElement(children, props);
  }

  return (
    <button type="button" className="orbit-popover__trigger" {...props}>
      {children}
    </button>
  );
}

export function PopoverContent({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const context = useContext(PopoverContext);
  const [style, setStyle] = useState<{ top: number; left: number; visibility: 'hidden' | 'visible' }>({
    top: 0,
    left: 0,
    visibility: 'hidden',
  });

  useLayoutEffect(() => {
    if (!context?.open) return;
    const trigger = context.triggerRef.current;
    const content = context.contentRef.current;
    if (!trigger || !content) return;

    const anchor = trigger.getBoundingClientRect();
    const size = content.getBoundingClientRect();
    const gap = 6;
    const wantsTop = context.placement.startsWith('top');
    const wantsEnd = context.placement.endsWith('end');

    let top = wantsTop ? anchor.top - size.height - gap : anchor.bottom + gap;
    let left = wantsEnd ? anchor.right - size.width : anchor.left;

    // Collision handling: flip vertically, clamp horizontally.
    if (top + size.height > window.innerHeight - 8) {
      top = Math.max(8, anchor.top - size.height - gap);
    }
    left = Math.min(Math.max(8, left), window.innerWidth - size.width - 8);

    setStyle({ top, left, visibility: 'visible' });
  }, [context?.open, context?.placement, context?.triggerRef, context?.contentRef]);

  if (!context?.open) return null;

  return createPortal(
    <div
      ref={context.contentRef}
      role="dialog"
      aria-modal="false"
      className={cx('orbit-popover', className)}
      style={{ position: 'fixed', top: style.top, left: style.left, visibility: style.visibility }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          context.setOpen(false);
          context.triggerRef.current?.focus();
        }
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
`,
  },
  {
    path: 'src/components/Popover/useFocusTrap.ts',
    language: 'typescript',
    c: 'dialog',
    content: `import { useEffect, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Traps Tab inside a container for the lifetime of the component.
 *
 * The first and last focusable elements are found on every keydown rather than
 * cached, because overlays commonly render async content while open.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const nodes = Array.from(container?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (node) => node.offsetParent !== null,
      );
      if (nodes.length === 0) return;
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [ref, active]);
}
`,
  },
  {
    path: 'src/components/Dialog/Dialog.tsx',
    language: 'typescript',
    c: 'dialog',
    content: `import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../Popover/useFocusTrap';
import { cx } from '../../lib/cx';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  dismissOnBackdrop?: boolean;
}

/**
 * Modal dialog.
 *
 * Scroll lock is applied to <html> rather than <body> so the page does not jump
 * when the scrollbar disappears. The previously focused element gets focus back
 * after the exit, which is tested in Dialog.test.tsx.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissOnBackdrop = true,
}: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const html = document.documentElement;
    const originalOverflow = html.style.overflow;
    html.style.overflow = 'hidden';
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_INITIAL)?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      html.style.overflow = originalOverflow;
      previous?.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <>
      <div className="orbit-dialog__backdrop" />
      <div
        className="orbit-dialog__viewport"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && dismissOnBackdrop) onOpenChange(false);
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          className={cx('orbit-dialog', 'orbit-dialog--' + size)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              onOpenChange(false);
            }
          }}
        >
          <div className="orbit-dialog__head">
            <h2 id={titleId} className="orbit-dialog__title">
              {title}
            </h2>
            <button
              type="button"
              className="orbit-dialog__close"
              aria-label="Close dialog"
              onClick={() => onOpenChange(false)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          {description ? (
            <p id={descriptionId} className="orbit-dialog__description">
              {description}
            </p>
          ) : null}
          {children}
          {footer ? <div className="orbit-dialog__footer">{footer}</div> : null}
        </div>
      </div>
    </>,
    document.body,
  );
}

const FOCUSABLE_INITIAL = '[data-autofocus], input, textarea, button, [tabindex="0"]';
`,
  },
  {
    path: 'src/components/Toast/queue.ts',
    language: 'typescript',
    c: 'toast',
    content: `export type ToastTone = 'info' | 'success' | 'danger';

export interface ToastRecord {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
  /** Auto-dismiss deadline in ms, or null to keep it until dismissed. */
  timeout: number | null;
}

let counter = 0;

export function createToast(input: Omit<ToastRecord, 'id' | 'timeout'> & { timeout?: number | null }): ToastRecord {
  counter += 1;
  return {
    id: 'orbit-toast-' + counter,
    title: input.title,
    description: input.description,
    tone: input.tone,
    timeout: input.timeout === undefined ? 5000 : input.timeout,
  };
}

/**
 * Appends while keeping the newest toasts visible. The limit is deliberate:
 * more than three stacked toasts covers content on small screens.
 */
export function enqueue(current: ToastRecord[], next: ToastRecord, limit = 3): ToastRecord[] {
  const withoutDuplicate = current.filter((toast) => toast.title !== next.title);
  return [...withoutDuplicate, next].slice(-limit);
}
`,
  },
  {
    path: 'src/components/Toast/ToastProvider.tsx',
    language: 'typescript',
    c: 'toast',
    content: `import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { createToast, enqueue, type ToastTone, type ToastRecord } from './queue';
import { cx } from '../../lib/cx';

interface ToastApi {
  toast: (input: { title: string; description?: string; tone?: ToastTone; timeout?: number | null }) => void;
  dismiss: (id: string) => void;
  paused: boolean;
  setPaused: (paused: boolean) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Toast queue with hover pause. Timers are tracked per toast so pausing and
 * dismissing never leak a pending timeout into the next render.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const [paused, setPaused] = useState(false);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const toast = useCallback<ToastApi['toast']>(
    ({ title, description, tone = 'info', timeout }) => {
      const record = createToast({ title, description, tone, timeout });
      setToasts((current) => enqueue(current, record));
      if (record.timeout !== null) {
        const timer = window.setTimeout(() => dismiss(record.id), record.timeout);
        timers.current.set(record.id, timer);
      }
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((timer) => window.clearTimeout(timer));
      map.clear();
    };
  }, []);

  const value = useMemo<ToastApi>(
    () => ({ toast, dismiss, paused, setPaused }),
    [toast, dismiss, paused],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0
        ? createPortal(
            <div
              className="orbit-toasts"
              aria-live="polite"
              onMouseEnter={() => setPaused(true)}
              onMouseLeave={() => setPaused(false)}
            >
              {toasts.map((item) => (
                <div key={item.id} className={cx('orbit-toast', 'orbit-toast--' + item.tone)}>
                  <div className="orbit-toast__body">
                    <strong>{item.title}</strong>
                    {item.description ? <p>{item.description}</p> : null}
                  </div>
                  <button
                    type="button"
                    className="orbit-toast__close"
                    aria-label="Dismiss notification"
                    onClick={() => dismiss(item.id)}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside <ToastProvider>');
  return context;
}
`,
  },
  {
    path: 'src/components/CommandMenu/CommandMenu.tsx',
    language: 'typescript',
    c: 'command',
    content: `import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cx } from '../../lib/cx';

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  keywords?: string[];
}

export interface CommandGroup {
  id: string;
  label: string;
  items: CommandItem[];
}

interface CommandMenuProps {
  groups: CommandGroup[];
  onSelect: (item: CommandItem) => void;
  placeholder?: string;
  emptyMessage?: string;
}

function score(item: CommandItem, query: string): number {
  if (!query) return 1;
  const needle = query.toLowerCase();
  const haystack = [item.label, item.hint, ...(item.keywords ?? [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const direct = haystack.indexOf(needle);
  if (direct !== -1) return 100 - direct;
  let index = 0;
  for (const char of needle) {
    index = haystack.indexOf(char, index);
    if (index === -1) return 0;
    index += 1;
  }
  return 10;
}

/**
 * Combobox command menu: arrow keys move an active option, Enter selects,
 * Escape bubbles to the dialog that owns it. Filtering runs on each keystroke
 * but the list is memoised per query.
 */
export function CommandMenu({
  groups,
  onSelect,
  placeholder = 'Search commands…',
  emptyMessage = 'No results',
}: CommandMenuProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const filtered = useMemo(() => {
    return groups
      .map((group) => ({
        ...group,
        items: group.items
          .map((item) => ({ item, value: score(item, query) }))
          .filter((entry) => entry.value > 0)
          .sort((left, right) => right.value - left.value)
          .map((entry) => entry.item),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  const flat = useMemo(() => filtered.flatMap((group) => group.items), [filtered]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActive(0);
  }, [query]);

  function move(delta: number) {
    if (flat.length === 0) return;
    setActive((current) => (current + delta + flat.length) % flat.length);
  }

  return (
    <div className="orbit-command">
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={flat[active] ? 'orbit-command-' + flat[active]!.id : undefined}
        className="orbit-command__input"
        placeholder={placeholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            move(1);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            move(-1);
          } else if (event.key === 'Enter' && flat[active]) {
            event.preventDefault();
            onSelect(flat[active]!);
          }
        }}
      />
      <div id={listId} role="listbox" className="orbit-command__list">
        {filtered.length === 0 ? (
          <div className="orbit-command__empty">{emptyMessage}</div>
        ) : (
          filtered.map((group) => (
            <div key={group.id} role="group" aria-label={group.label}>
              <div className="orbit-command__group-label">{group.label}</div>
              {group.items.map((item) => {
                const index = flat.indexOf(item);
                return (
                  <div
                    key={item.id}
                    id={'orbit-command-' + item.id}
                    role="option"
                    aria-selected={index === active}
                    className={cx('orbit-command__item', index === active && 'is-active')}
                    onMouseEnter={() => setActive(index)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      onSelect(item);
                    }}
                  >
                    {item.icon}
                    <span className="orbit-command__label">{item.label}</span>
                    {item.hint ? <span className="orbit-command__hint">{item.hint}</span> : null}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
`,
  },
  {
    path: 'examples/basic.tsx',
    language: 'typescript',
    c: 'contributing',
    content: `import { useState } from 'react';
import {
  Button,
  CommandMenu,
  Dialog,
  OrbitProvider,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ToastProvider,
  useToast,
} from '../src';

/**
 * Playground used by \`pnpm dev\`. Each block exercises one primitive in both
 * themes so we notice token regressions immediately.
 */
export function BasicExample() {
  return (
    <OrbitProvider theme="dark">
      <ToastProvider>
        <main style={{ padding: 40, display: 'grid', gap: 24 }}>
          <h1 style={{ margin: 0, fontSize: 22 }}>Orbit UI playground</h1>
          <Buttons />
          <SharePopover />
        </main>
      </ToastProvider>
    </OrbitProvider>
  );
}

function Buttons() {
  const { toast } = useToast();
  return (
    <section style={{ display: 'flex', gap: 8 }}>
      <Button variant="primary" onClick={() => toast({ title: 'Saved', tone: 'success' })}>
        Save changes
      </Button>
      <Button variant="ghost">Cancel</Button>
      <Button variant="danger" loading>
        Deleting
      </Button>
    </section>
  );
}

function SharePopover() {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button>Share</Button>
      </PopoverTrigger>
      <PopoverContent>
        <div style={{ padding: 16, display: 'grid', gap: 12, minWidth: 260 }}>
          <strong>Share this view</strong>
          <p style={{ margin: 0, color: 'var(--orbit-text-muted)' }}>
            Anyone with the link can read this snapshot.
          </p>
          <Button variant="primary">Copy link</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function DialogExample() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Delete environment"
        description="This cannot be undone. Type the environment name to confirm."
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => setOpen(false)}>
              Delete
            </Button>
          </>
        }
      >
        <CommandMenu
          groups={[
            {
              id: 'recent',
              label: 'Recent',
              items: [
                { id: 'env-prod', label: 'production' },
                { id: 'env-staging', label: 'staging' },
              ],
            },
          ]}
          onSelect={() => setOpen(false)}
        />
      </Dialog>
    </>
  );
}
`,
  },
  {
    path: 'src/__tests__/Popover.test.tsx',
    language: 'typescript',
    c: 'tests',
    content: `import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from '../components/Popover/Popover';

function Fixture() {
  return (
    <Popover>
      <PopoverTrigger>Open details</PopoverTrigger>
      <PopoverContent>
        <button type="button">Inside</button>
      </PopoverContent>
    </Popover>
  );
}

describe('Popover', () => {
  it('opens from the trigger and sets aria-expanded', async () => {
    const user = userEvent.setup();
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: 'Open details' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: 'Open details' });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes when the pointer lands outside', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Fixture />
        <button type="button">Elsewhere</button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Open details' }));
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
`,
  },
  /* @@ORBIT_FILES_END@@ */
];

const orbitCommits: CommitSpec[] = [
  {
    k: 'button',
    message: 'Button: keep the focus ring visible on pointer interactions',
    author: 'priya-d',
    when: { minutes: 35 },
    additions: 42,
    deletions: 17,
    filesChanged: 3,
    body: `The ring was painted with an outline that Safari clipped on rounded buttons.
Paint it with a box-shadow pair instead and never suppress :focus-visible for
keyboard users. Adds a pointer-vs-keyboard regression test to the Button suite.`,
  },
  {
    k: 'popover',
    message: 'popover: return focus to trigger when dismissOnBlur fires',
    author: 'priya-d',
    when: { hours: 3 },
    additions: 88,
    deletions: 31,
    filesChanged: 4,
    body: `Outside-pointer dismissal left focus on a removed node, which dropped keyboard
users at the top of the document. Focus now returns to the trigger after the
close transition, matching Escape behaviour.

Fixes #412.`,
  },
  {
    k: 'api',
    message: 'core: export Popover primitives from the package root',
    author: 'priya-d',
    when: { hours: 9 },
    additions: 12,
    deletions: 4,
    filesChanged: 2,
    body: 'The docs site was deep-importing from src/. PopoverTrigger and PopoverContent are now public API.',
  },
  {
    k: 'toast',
    message: 'toast: queue overflow policy and pause on hover',
    author: 'priya-d',
    when: { days: 1 },
    additions: 156,
    deletions: 44,
    filesChanged: 5,
    body: `Toasts now cap at three visible items, dedupe by title, and pause their timers
while the pointer is inside the viewport. The queue is a pure reducer so it can
be tested without timers.`,
  },
  {
    k: 'tokens',
    message: 'theme: add elevation.layer tokens for overlay surfaces',
    author: 'priya-d',
    when: { days: 2 },
    additions: 94,
    deletions: 28,
    filesChanged: 6,
    body: `Splits shadows into three layers (card, overlay, modal) and removes the five
bespoke shadows that had accumulated in component CSS. The token sheet is the
single source of truth; a stylelint rule now rejects raw box-shadow values.`,
  },
  {
    k: 'command',
    message: 'CommandMenu: keyboard loop and typeahead',
    author: 'priya-d',
    when: { days: 3 },
    additions: 214,
    deletions: 63,
    filesChanged: 4,
    body: `Arrow keys wrap around the result list, Home/End jump to the edges, and typing
resets the active index. Adds combobox roles and aria-activedescendant so screen
readers announce the active option instead of every result.`,
  },
  {
    k: 'docs',
    message: 'docs: rewrite architecture notes for layered elevation',
    author: 'priya-d',
    when: { days: 4 },
    additions: 188,
    deletions: 52,
    filesChanged: 3,
    body: 'Architecture doc now explains state ownership, the overlay stack and the elevation layers. Adds a code map.',
  },
  {
    k: 'motion',
    message: 'docs: document the motion budget and reduced-motion policy',
    author: 'priya-d',
    when: { days: 5 },
    additions: 66,
    deletions: 12,
    filesChanged: 2,
    body: 'Writes down the durations we already use and adds a table of what we deliberately do not animate.',
  },
  {
    k: 'ci',
    message: 'ci: run unit tests and a compressed-size report on PRs',
    author: 'rafael-m',
    when: { days: 6 },
    additions: 37,
    deletions: 6,
    filesChanged: 2,
    body: 'PRs now fail on bundle regression over 2 kB and the verbose test reporter is enabled for easier triage.',
  },
  {
    k: 'tests',
    message: 'test: cover popover dismissal paths',
    author: 'priya-d',
    when: { days: 7 },
    additions: 142,
    deletions: 9,
    filesChanged: 2,
    body: 'Escape, outside pointer and trigger re-click are all covered, including the focus-return assertion.',
  },
  {
    k: 'readme',
    message: 'docs: document primitives, theming and the release process',
    author: 'priya-d',
    when: { days: 8 },
    additions: 176,
    deletions: 34,
    filesChanged: 2,
    body: 'The README is the front door for new consumers of the package. Rewrites the quick start around the provider and adds the status table.',
  },
  {
    k: 'release',
    message: 'chore(release): v2.3.0',
    author: 'forge-ci[bot]',
    when: { days: 9 },
    additions: 24,
    deletions: 18,
    filesChanged: 4,
    body: 'Toast queue, layered elevation tokens and focus fixes. See the changelog for the full list.',
  },
  {
    k: 'dialog',
    message: 'Dialog: trap focus and restore scroll position',
    author: 'priya-d',
    when: { days: 12 },
    additions: 268,
    deletions: 77,
    filesChanged: 5,
    body: `Dialog is now built on the shared focus trap and portal stack. Scroll lock moves
to <html> so the page no longer jumps when the scrollbar disappears.`,
  },
  {
    k: 'hooks',
    message: 'hooks: extract useControllableState from Dialog',
    author: 'priya-d',
    when: { days: 16 },
    additions: 97,
    deletions: 54,
    filesChanged: 4,
    body: 'Popover and Dialog had duplicated controlled state logic. Extract it once, with the same controlled/uncontrolled contract.',
  },
  {
    k: 'deps',
    message: 'deps: bump react to 19.1 and vitest to 2.1',
    author: 'dependabot',
    when: { days: 21 },
    additions: 46,
    deletions: 46,
    filesChanged: 2,
    body: 'Keeps the peer range unchanged. Full changelog in the PR description.',
  },
  {
    k: 'tsconfig',
    message: 'build: tighten tsconfig and enable verbatimModuleSyntax',
    author: 'priya-d',
    when: { days: 25 },
    additions: 33,
    deletions: 21,
    filesChanged: 3,
    body: 'Type-only imports are now explicit and noUncheckedIndexedAccess is on. Vite library mode produces the same output.',
  },
  {
    k: 'contributing',
    message: 'docs: add contributing guide and code map',
    author: 'priya-d',
    when: { days: 30 },
    additions: 124,
    deletions: 0,
    filesChanged: 2,
    body: 'Most review comments repeat the same five rules. Writing them down is cheaper.',
  },
  {
    k: 'cx',
    message: 'lib: replace clsx with a local cx helper',
    author: 'priya-d',
    when: { days: 45 },
    additions: 18,
    deletions: 31,
    filesChanged: 7,
    body: 'We only ever used the string subset. Removing the dependency saves 240 bytes before gzip.',
  },
  {
    k: 'root',
    message: 'chore: bootstrap orbit-ui from the internal design tokens',
    author: 'priya-d',
    when: { days: 388 },
    additions: 3120,
    deletions: 0,
    filesChanged: 48,
    verified: false,
    body: 'Extracted from the console monorepo. Components keep their internal names for now; the public API is the next milestone.',
  },
];

const orbit = buildRepo(
  'orbit-ui',
  orbitFiles,
  orbitCommits,
  'README.md',
  'Good first issues: docs/motion.md, the Popover focus tests, and the unbuilt Select primitive.',
);

const atlasFiles: FileSpec[] = [
  {
    path: 'README.md',
    language: 'markdown',
    c: 'readme',
    content: `# Atlas

**Terraform modules and ArgoCD definitions for the Nimbus cloud.**

Every change to this repository is planned against production before it is merged. If a
change cannot be planned safely, it does not ship. That rule has cost us a few afternoons
and saved us a few weekends.

\`terraform 1.9.8\` · \`providers aws 5.72\` · \`environments 3\` · \`modules 7\` · \`owners platform\`

> [!CAUTION]
> This repository holds production state references. There is no "just apply it locally"
> path for prod: use the pipeline, or open an incident.

## Ownership

| Area | Owner | Escalation |
| --- | --- | --- |
| network, DNS | @rafael-m | platform-oncall |
| EKS, runners | @rafael-m | platform-oncall |
| RDS, backups | @noah-w | data-oncall |
| ArgoCD apps | @rafael-m | platform-oncall |

## Layout

\`\`\`text
modules/            reusable Terraform modules (network, eks, rds, …)
environments/       one directory per environment; state lives in S3 + DynamoDB
argocd/             applications and AppProjects, synced by the platform ArgoCD
ci/policy/          OPA policies evaluated against terraform plan JSON
scripts/            operator scripts that are safe to run by hand
tools/importer/     small Go tools for one-off imports
docs/runbooks/      incident and rotation procedures
\`\`\`

## Workflow

1. Branch from \`main\`. Do not commit to \`main\` directly (it is protected).
2. Make changes. Run \`make fmt\` and \`make validate\`.
3. Open a PR. CI runs \`terraform plan\` for every affected environment and posts the
   plan as a comment.
4. The plan must be reviewed by an owner of every module it touches. See CODEOWNERS.
5. Merge. The deploy workflow applies staging automatically and production on a manual
   approval.

> [!NOTE]
> Plans are diffed against the last applied plan, not against \`main\`. A clean merge queue
> does not mean a clean plan; read the plan comment.

## Environments

| Environment | Region | Account | Apply |
| --- | --- | --- | --- |
| staging | us-east-1 | 4112-…-9911 | automatic on merge |
| prod | eu-north-1 | 4112-…-0042 | manual approval |
| prod-eu-west | eu-west-1 | 4112-…-0042 | manual approval, quarterly |

## Conventions

- Module interfaces are variables + outputs; no direct provider configuration inside modules.
- Every resource has \`Environment\`, \`Owner\` and \`ManagedBy\` tags. The \`platform.required_tags\`
  OPA policy fails the plan if one is missing.
- No \`count\` on anything that touches the network path. Use \`for_each\` with stable keys.

## Secrets

All secrets live in AWS Secrets Manager under \`/nimbus/<env>/<service>\`. Terraform reads them
through data sources; nothing sensitive is committed. Rotation is documented in
[docs/runbooks/rotation.md](docs/runbooks/rotation.md).

## Runbooks

- [Secret rotation](docs/runbooks/rotation.md)
- [Incident response](docs/runbooks/incident-response.md)

## Escalation

Page **platform-oncall** in the incident channel. If the change touches the DNS resolver,
include @rafael-m explicitly — the last two incidents started there.
`,
  },
  {
    path: '.terraform-version',
    language: 'plain',
    c: 'tfversion',
    content: `1.9.8
`,
  },
  {
    path: '.gitignore',
    language: 'plain',
    c: 'root',
    content: `.terraform/
*.tfstate
*.tfstate.*
*.tfplan
crash.log
override.tf
override.tf.json
.DS_Store
`,
  },
  {
    path: 'CODEOWNERS',
    language: 'plain',
    c: 'readme',
    content: `# Platform ownership. Owners are required reviewers on every matching path.
/modules/network/            @rafael-m
/modules/eks/                @rafael-m
/modules/rds/                @noah-w
/environments/prod/          @rafael-m @noah-w
/environments/staging/       @rafael-m
/argocd/                     @rafael-m
/ci/policy/                  @rafael-m @elena-k
/scripts/                    @rafael-m @noah-w
/tools/                      @rafael-m
/docs/runbooks/              @noah-w
`,
  },
  {
    path: 'Makefile',
    language: 'plain',
    c: 'make',
    content: `SHELL := /usr/bin/env bash
ENV ?= staging
REGION ?= us-east-1
TF_DIR := environments/\$(ENV)/\$(REGION)

.PHONY: fmt validate plan apply destroy clean help

help: ## show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' \$(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-12s %s\\n", \$\$1, \$\$2}'

fmt: ## format all terraform files
	terraform fmt -recursive

validate: ## validate every module and environment
	@for dir in modules/* environments/*/*; do \\
		echo "==> \$\$dir"; \\
		(cd "\$\$dir" && terraform init -backend=false -input=false >/dev/null && terraform validate); \\
	done

plan: ## plan an environment (ENV=staging REGION=us-east-1)
	cd \$(TF_DIR) && terraform init -input=false && terraform plan -out=\$(ENV).tfplan

apply: ## apply the most recent plan
	cd \$(TF_DIR) && terraform apply \$(ENV).tfplan

destroy: ## destroy an environment (requires ALLOW_DESTROY=1)
	@if [[ "\$(ALLOW_DESTROY)" != "1" ]]; then echo "refusing: set ALLOW_DESTROY=1"; exit 1; fi
	cd \$(TF_DIR) && terraform destroy

clean: ## remove local terraform caches
	find . -name .terraform -type d -prune -exec rm -rf {} +
	find . -name '*.tfplan' -delete
`,
  },
  {
    path: '.github/workflows/terraform-plan.yml',
    language: 'yaml',
    c: 'workflows',
    content: `name: Terraform plan

on:
  pull_request:
    paths:
      - 'modules/**'
      - 'environments/**'
      - 'ci/**'

permissions:
  id-token: write
  contents: read
  pull-requests: write

concurrency:
  group: plan-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  plan:
    runs-on: self-hosted
    strategy:
      fail-fast: false
      matrix:
        include:
          - env: staging
            region: us-east-1
          - env: prod
            region: eu-north-1
    steps:
      - uses: actions/checkout@v4
      - uses: hashicorp/setup-terraform@v3
        with:
          terraform_version: 1.9.8
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::411299110042:role/atlas-plan
          aws-region: \${{ matrix.region }}
      - name: Format check
        run: terraform fmt -check -recursive
      - name: Plan
        working-directory: environments/\${{ matrix.env }}/\${{ matrix.region }}
        run: |
          terraform init -input=false
          terraform plan -out=plan.tfplan -input=false
          terraform show -json plan.tfplan > plan.json
          terraform show -no-color plan.tfplan > plan.txt
      - name: Policy check
        run: conftest test --policy ci/policy environments/\${{ matrix.env }}/\${{ matrix.region }}/plan.json
      - name: Comment plan
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            const path = 'environments/\${{ matrix.env }}/\${{ matrix.region }}/plan.txt';
            const body = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : 'plan output missing';
            await github.rest.issues.createComment({
              ...context.repo,
              issue_number: context.issue.number,
              body: '### Plan: \${{ matrix.env }} / \${{ matrix.region }}\\n\\n' + body,
            });
`,
  },
  {
    path: '.github/workflows/deploy.yml',
    language: 'yaml',
    c: 'workflows',
    content: `name: Deploy

on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

jobs:
  staging:
    name: apply staging
    runs-on: self-hosted
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: hashicorp/setup-terraform@v3
        with:
          terraform_version: 1.9.8
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::411299110042:role/atlas-apply
          aws-region: us-east-1
      - name: Apply staging
        working-directory: environments/staging/us-east-1
        run: |
          terraform init -input=false
          terraform apply -auto-approve -input=false

  production:
    name: apply production
    needs: staging
    runs-on: self-hosted
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: hashicorp/setup-terraform@v3
        with:
          terraform_version: 1.9.8
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::411299110042:role/atlas-apply
          aws-region: eu-north-1
      - name: Apply production
        working-directory: environments/prod/eu-north-1
        run: |
          terraform init -input=false
          terraform apply -auto-approve -input=false
      - name: Publish release annotation
        run: |
          curl -sS -X POST "\$GRAFANA_ANNOTATION_URL" \\
            -H "Content-Type: application/json" \\
            -d '{"text":"atlas deploy '"'"'\${{ github.sha }}'"'"' applied to prod"}'
`,
  },
  {
    path: 'ci/policy/plan.rego',
    language: 'rego',
    c: 'policy',
    content: `package platform

import future.keywords.contains
import future.keywords.if

# Every managed resource must carry the platform tags. A missing tag is a
# review failure, not a warning: we use them for cost attribution and on-call
# ownership.
required_tags := {"Environment", "Owner", "ManagedBy"}

deny contains msg if {
  some resource in input.resource_changes
  resource.change.actions[_] != "delete"
  some tag in required_tags
  not resource.change.after.tags[tag]
  msg := sprintf("%s is missing the %s tag", [resource.address, tag])
}

# Public buckets are only allowed for the static docs origin. Everything else
# must go through CloudFront.
deny contains msg if {
  some resource in input.resource_changes
  resource.type == "aws_s3_bucket_public_access_block"
  resource.change.after.restrict_public_buckets == false
  msg := sprintf("%s disables public access blocking", [resource.address])
}

# RDS deletion protection is mandatory in production.
deny contains msg if {
  input.variables.environment.value == "prod"
  some resource in input.resource_changes
  resource.type == "aws_db_instance"
  resource.change.after.deletion_protection == false
  msg := sprintf("%s disables deletion protection in prod", [resource.address])
}

warn contains msg if {
  some resource in input.resource_changes
  resource.type == "aws_instance"
  resource.change.after.instance_type == "m6i.4xlarge"
  msg := sprintf("%s is a large instance; confirm with the cost review", [resource.address])
}
`,
  },
  {
    path: 'docs/runbooks/rotation.md',
    language: 'markdown',
    c: 'docs',
    content: `# Secret rotation runbook

Use this for quarterly rotation of database credentials and API signing keys. Target time:
40 minutes, no customer-visible downtime.

## Preconditions

- [ ] You are on the platform-oncall rotation.
- [ ] You have \`atlas-apply\` access for the target account.
- [ ] The previous rotation ticket is closed and linked in the incident channel.

## Procedure

1. Create the new secret version in AWS Secrets Manager under the same path, using the
   \`AWSCURRENT\` staging label. Do not delete the old version yet.

2. Trigger the consuming service to reload:

   \`\`\`bash
   kubectl -n nimbus rollout restart deploy/nimbus-api
   kubectl -n nimbus rollout status deploy/nimbus-api --timeout=180s
   \`\`\`

3. Verify with the smoke check:

   \`\`\`bash
   ./scripts/rotate-secrets.sh --verify-only
   \`\`\`

4. Once traffic is clean for 30 minutes, revoke the previous version. Terraform will pick
   up the new version ARN on the next apply; run \`make plan ENV=prod REGION=eu-north-1\`
   and confirm the diff is only the secret version.

> [!WARNING]
> Step 4 revokes credentials immediately. If any batch job still uses the old version it will
> fail on its next run. Check the importer schedule before proceeding.
`,
  },
  {
    path: 'docs/runbooks/incident-response.md',
    language: 'markdown',
    c: 'docs',
    content: `# Incident response

## Severity

| Severity | Meaning | Response |
| --- | --- | --- |
| SEV-1 | Production sync is failing for all tenants | Page platform-oncall, open the incident channel, status page within 10 min |
| SEV-2 | One region degraded or replication lag > 30s | Page platform-oncall, status page within 30 min |
| SEV-3 | Elevated errors without user impact | Ticket, fix next business day |

## First five minutes

1. Acknowledge the page.
2. Open the incident channel and state severity, customer impact and your role.
3. Check the dashboards: \`Nimbus / Cluster health\`, \`Nimbus / DNS\`.
4. If the cause is a rollout, roll back first and investigate after:

   \`\`\`bash
   argocd app rollback nimbus-api --revision <previous>
   \`\`\`

## DNS incidents

The eu-north resolver is the single sharpest dependency in the platform. If lookups fail:

\`\`\`bash
dig +short @10.0.16.10 nimbus.svc.nimbus.internal
aws route53 get-change --id <change-id>
\`\`\`

Escalate to @rafael-m directly. Do not apply Terraform during an active DNS incident unless
the change is the rollback itself.

> [!NOTE]
> Post-incident reviews are written within two working days and are blameless. The template
> lives in the platform handbook.
`,
  },
  {
    path: 'modules/network/main.tf',
    language: 'hcl',
    c: 'network',
    content: `terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.72"
    }
  }
}

locals {
  name = "nimbus-\${var.environment}"
  azs  = slice(data.aws_availability_zones.available.names, 0, var.az_count)

  public_subnets = {
    for index, az in local.azs : az => cidrsubnet(var.vpc_cidr, 8, index)
  }

  private_subnets = {
    for index, az in local.azs : az => cidrsubnet(var.vpc_cidr, 8, index + 10)
  }
}

data "aws_availability_zones" "available" {
  state = "available"
}

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = merge(var.tags, { Name = local.name })
}

resource "aws_subnet" "public" {
  for_each = local.public_subnets

  vpc_id                  = aws_vpc.this.id
  cidr_block              = each.value
  availability_zone       = each.key
  map_public_ip_on_launch = true

  tags = merge(var.tags, {
    Name = "\${local.name}-public-\${each.key}"
    Tier = "public"
  })
}

resource "aws_subnet" "private" {
  for_each = local.private_subnets

  vpc_id            = aws_vpc.this.id
  cidr_block        = each.value
  availability_zone = each.key

  tags = merge(var.tags, {
    Name = "\${local.name}-private-\${each.key}"
    Tier = "private"
  })
}

resource "aws_eip" "nat" {
  for_each = var.enable_nat_gateway ? local.public_subnets : {}

  domain = "vpc"
  tags   = merge(var.tags, { Name = "\${local.name}-nat-\${each.key}" })
}

resource "aws_nat_gateway" "this" {
  for_each = var.enable_nat_gateway ? local.public_subnets : {}

  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = aws_subnet.public[each.key].id
  tags          = merge(var.tags, { Name = "\${local.name}-nat-\${each.key}" })

  depends_on = [aws_internet_gateway.this]
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id
  tags   = merge(var.tags, { Name = "\${local.name}-igw" })
}

resource "aws_route_table" "private" {
  for_each = local.private_subnets

  vpc_id = aws_vpc.this.id
  tags   = merge(var.tags, { Name = "\${local.name}-private-\${each.key}" })
}

resource "aws_route" "private_nat" {
  for_each = var.enable_nat_gateway ? local.private_subnets : {}

  route_table_id         = aws_route_table.private[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.this[each.key].id
}

# The eu-north resolver is pinned here after the 2026-12-09 incident. Do not
# remove the explicit rule without an incident review.
resource "aws_route53_resolver_rule" "internal" {
  count = var.pin_internal_resolver ? 1 : 0

  domain_name          = var.internal_domain
  rule_type            = "FORWARD"
  resolver_endpoint_id = var.resolver_endpoint_id

  target_ip {
    ip = var.internal_resolver_ip
  }

  tags = merge(var.tags, { Name = "\${local.name}-internal-resolver" })
}
`,
  },
  {
    path: 'modules/network/variables.tf',
    language: 'hcl',
    c: 'dns',
    content: `variable "environment" {
  description = "Environment name used for naming and tagging."
  type        = string
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC. Must be at least /22."
  type        = string
  default     = "10.0.0.0/16"

  validation {
    condition     = can(cidrnetmask(var.vpc_cidr)) && tonumber(split("/", var.vpc_cidr)[1]) <= 22
    error_message = "vpc_cidr must be a valid CIDR with a prefix of /22 or larger."
  }
}

variable "az_count" {
  description = "Number of availability zones to spread subnets across."
  type        = number
  default     = 3

  validation {
    condition     = var.az_count >= 2 && var.az_count <= 4
    error_message = "az_count must be between 2 and 4."
  }
}

variable "enable_nat_gateway" {
  description = "Create a NAT gateway per public subnet. Disabled in cost rehearsal."
  type        = bool
  default     = true
}

variable "internal_domain" {
  description = "Internal DNS suffix served by the in-cluster resolver."
  type        = string
  default     = "nimbus.internal"
}

variable "internal_resolver_ip" {
  description = "IP of the in-cluster DNS resolver. Pinned after incident INC-2291."
  type        = string
  default     = "10.0.16.10"
}

variable "resolver_endpoint_id" {
  description = "Route 53 resolver endpoint used for outbound internal lookups."
  type        = string
  default     = null
}

variable "pin_internal_resolver" {
  description = "Forward internal lookups to the pinned resolver address."
  type        = bool
  default     = true
}

variable "tags" {
  description = "Mandatory platform tags (Environment, Owner, ManagedBy)."
  type        = map(string)

  validation {
    condition     = contains(keys(var.tags), "Environment") && contains(keys(var.tags), "Owner") && contains(keys(var.tags), "ManagedBy")
    error_message = "tags must include Environment, Owner and ManagedBy."
  }
}
`,
  },
  {
    path: 'modules/network/outputs.tf',
    language: 'hcl',
    c: 'network',
    content: `output "vpc_id" {
  description = "ID of the created VPC."
  value       = aws_vpc.this.id
}

output "public_subnet_ids" {
  description = "Public subnets keyed by availability zone."
  value       = { for az, subnet in aws_subnet.public : az => subnet.id }
}

output "private_subnet_ids" {
  description = "Private subnets keyed by availability zone."
  value       = { for az, subnet in aws_subnet.private : az => subnet.id }
}

output "nat_gateway_ips" {
  description = "Elastic IPs used by the NAT gateways; allow-list these upstream."
  value       = { for az, eip in aws_eip.nat : az => eip.public_ip }
}

output "internal_resolver_rule_id" {
  description = "Resolver rule id when internal DNS is pinned, otherwise null."
  value       = try(aws_route53_resolver_rule.internal[0].id, null)
}
`,
  },
  {
    path: 'modules/eks/main.tf',
    language: 'hcl',
    c: 'eks',
    content: `terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.72"
    }
  }
}

locals {
  name = "nimbus-\${var.environment}"
}

resource "aws_iam_role" "cluster" {
  name               = "\${local.name}-eks-cluster"
  assume_role_policy = data.aws_iam_policy_document.cluster_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "cluster_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy_attachment" "cluster" {
  for_each = toset([
    "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy",
    "arn:aws:iam::aws:policy/AmazonEKSVPCResourceController",
  ])

  role       = aws_iam_role.cluster.name
  policy_arn = each.value
}

resource "aws_eks_cluster" "this" {
  name     = local.name
  role_arn = aws_iam_role.cluster.arn
  version  = var.kubernetes_version

  vpc_config {
    subnet_ids              = var.private_subnet_ids
    endpoint_private_access = true
    endpoint_public_access  = var.endpoint_public_access
    public_access_cidrs     = var.endpoint_public_cidrs
  }

  enabled_cluster_log_types = ["api", "audit", "authenticator"]

  tags = var.tags

  depends_on = [aws_iam_role_policy_attachment.cluster]
}

resource "aws_eks_node_group" "general" {
  cluster_name    = aws_eks_cluster.this.name
  node_group_name = "general"
  node_role_arn   = aws_iam_role.node.arn
  subnet_ids      = var.private_subnet_ids

  instance_types = var.node_instance_types
  capacity_type  = "ON_DEMAND"

  scaling_config {
    desired_size = var.node_desired_size
    min_size     = var.node_min_size
    max_size     = var.node_max_size
  }

  update_config {
    max_unavailable = 1
  }

  tags = var.tags

  depends_on = [aws_iam_role_policy_attachment.node]
}

resource "aws_eks_addon" "this" {
  for_each = toset([
    "vpc-cni",
    "coredns",
    "kube-proxy",
    "eks-pod-identity-agent",
  ])

  cluster_name                = aws_eks_cluster.this.name
  addon_name                  = each.value
  resolve_conflicts_on_update = "PRESERVE"
  tags                        = var.tags
}

resource "aws_cloudwatch_metric_alarm" "node_cpu" {
  alarm_name          = "\${local.name}-node-cpu-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  metric_name         = "node_cpu_utilization"
  namespace           = "ContainerInsights"
  period              = 300
  statistic           = "Average"
  threshold           = 85
  alarm_description   = "EKS node CPU above 85% for 15 minutes."
  tags                = var.tags
}
`,
  },
  {
    path: 'modules/eks/iam.tf',
    language: 'hcl',
    c: 'runners',
    content: `data "aws_iam_policy_document" "node_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "node" {
  name               = "\${local.name}-eks-node"
  assume_role_policy = data.aws_iam_policy_document.node_assume.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "node" {
  for_each = toset([
    "arn:aws:iam::aws:policy/AmazonEKSWorkerNodePolicy",
    "arn:aws:iam::aws:policy/AmazonEKS_CNI_Policy",
    "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly",
    "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore",
  ])

  role       = aws_iam_role.node.name
  policy_arn = each.value
}

# Self-hosted CI runners run on the arm64 node group below. They need read
# access to the artifact bucket and permission to assume the deploy roles.
data "aws_iam_openid_connect_provider" "this" {
  url = aws_eks_cluster.this.identity[0].oidc[0].issuer
}

resource "aws_iam_role" "runners" {
  name               = "\${local.name}-ci-runners"
  assume_role_policy = data.aws_iam_policy_document.runner_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "runner_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.this.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "\${data.aws_iam_openid_connect_provider.this.url}:sub"
      values   = ["system:serviceaccount:forge-ci:runner"]
    }
  }
}

data "aws_iam_policy_document" "runner_permissions" {
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
    resources = [var.artifact_bucket_arn, "\${var.artifact_bucket_arn}/*"]
  }

  statement {
    effect    = "Allow"
    actions   = ["eks:DescribeCluster"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "runners" {
  name   = "\${local.name}-ci-runners"
  policy = data.aws_iam_policy_document.runner_permissions.json
  tags   = var.tags
}

resource "aws_iam_role_policy_attachment" "runners" {
  role       = aws_iam_role.runners.name
  policy_arn = aws_iam_policy.runners.arn
}

# ARM runner node group used by the self-hosted CI (see issue PLAT-812).
resource "aws_eks_node_group" "runners" {
  cluster_name    = aws_eks_cluster.this.name
  node_group_name = "ci-runners-arm64"
  node_role_arn   = aws_iam_role.node.arn
  subnet_ids      = var.private_subnet_ids

  instance_types = ["m7g.large", "m7g.xlarge"]
  capacity_type  = "SPOT"
  ami_type       = "AL2023_ARM_64_STANDARD"

  scaling_config {
    desired_size = 3
    min_size     = 1
    max_size     = 12
  }

  labels = {
    "forge.dev/pool"      = "runners"
    "forge.dev/arch"      = "arm64"
    "node.kubernetes.io/instance-type" = "spot"
  }

  taint {
    key    = "forge.dev/ci"
    value  = "true"
    effect = "NO_SCHEDULE"
  }

  tags = merge(var.tags, { Owner = "platform-ci" })

  depends_on = [aws_iam_role_policy_attachment.node]
}
`,
  },
  {
    path: 'modules/eks/variables.tf',
    language: 'hcl',
    c: 'eks',
    content: `variable "environment" {
  description = "Environment name."
  type        = string
}

variable "kubernetes_version" {
  description = "EKS control plane version. Upgrades are planned one minor at a time."
  type        = string
  default     = "1.31"
}

variable "private_subnet_ids" {
  description = "Private subnets for nodes and the control plane ENIs."
  type        = list(string)
}

variable "node_instance_types" {
  description = "Instance types for the general node group."
  type        = list(string)
  default     = ["m6i.large", "m6i.xlarge"]
}

variable "node_desired_size" {
  description = "Desired node count for the general group."
  type        = number
  default     = 4
}

variable "node_min_size" {
  type    = number
  default = 3
}

variable "node_max_size" {
  type    = number
  default = 12
}

variable "endpoint_public_access" {
  description = "Whether the Kubernetes API is reachable from the internet. Only staging allows this."
  type        = bool
  default     = false
}

variable "endpoint_public_cidrs" {
  description = "CIDRs allowed to reach the public Kubernetes endpoint."
  type        = list(string)
  default     = ["10.0.0.0/8"]
}

variable "artifact_bucket_arn" {
  description = "Bucket used for CI artifacts and release tarballs."
  type        = string
}

variable "tags" {
  description = "Mandatory platform tags."
  type        = map(string)
}
`,
  },
  {
    path: 'modules/eks/outputs.tf',
    language: 'hcl',
    c: 'eks',
    content: `output "cluster_name" {
  description = "Name of the EKS cluster."
  value       = aws_eks_cluster.this.name
}

output "cluster_endpoint" {
  description = "Kubernetes API endpoint (private by default)."
  value       = aws_eks_cluster.this.endpoint
}

output "node_security_group_id" {
  description = "Cluster security group shared by the managed node groups."
  value       = aws_eks_cluster.this.vpc_config[0].cluster_security_group_id
}

output "oidc_provider_arn" {
  description = "IAM OIDC provider ARN for service-account role assumption."
  value       = data.aws_iam_openid_connect_provider.this.arn
}

output "oidc_issuer" {
  description = "OIDC issuer host, without the https:// prefix."
  value       = replace(data.aws_iam_openid_connect_provider.this.url, "https://", "")
}
`,
  },
  {
    path: 'modules/rds/main.tf',
    language: 'hcl',
    c: 'rds',
    content: `terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.72"
    }
  }
}

locals {
  name = "nimbus-\${var.environment}"
}

resource "aws_db_subnet_group" "this" {
  name       = "\${local.name}-db"
  subnet_ids = var.private_subnet_ids
  tags       = var.tags
}

resource "aws_security_group" "db" {
  name        = "\${local.name}-db"
  description = "Postgres access from the EKS node security group only."
  vpc_id      = var.vpc_id
  tags        = var.tags

  ingress {
    description     = "Postgres from cluster nodes"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [var.node_security_group_id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_db_parameter_group" "this" {
  name   = "\${local.name}-pg16"
  family = "postgres16"
  tags   = var.tags

  parameter {
    name  = "log_min_duration_statement"
    value = "500"
  }

  parameter {
    name  = "idle_in_transaction_session_timeout"
    value = "30000"
  }
}

resource "aws_db_instance" "this" {
  identifier = "\${local.name}-postgres"

  engine         = "postgres"
  engine_version = var.engine_version
  instance_class = var.instance_class

  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb
  storage_type          = "gp3"
  storage_encrypted     = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.this.name

  multi_az                = var.environment == "prod"
  backup_retention_period = var.backup_retention_days
  backup_window           = "02:15-02:45"
  maintenance_window      = "sun:03:00-sun:04:00"

  deletion_protection = var.environment == "prod"
  skip_final_snapshot = var.environment != "prod"

  performance_insights_enabled          = true
  performance_insights_retention_period = 7

  tags = var.tags
}

resource "aws_cloudwatch_metric_alarm" "replica_lag" {
  alarm_name          = "\${local.name}-rds-replica-lag-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "ReplicaLag"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 30
  alarm_description   = "Read replica lag above 30 seconds. See the incident runbook."
  tags                = var.tags
}
`,
  },
  {
    path: 'modules/rds/variables.tf',
    language: 'hcl',
    c: 'rds',
    content: `variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "node_security_group_id" {
  description = "Security group attached to EKS nodes, the only Postgres client."
  type        = string
}

variable "engine_version" {
  type    = string
  default = "16.4"
}

variable "instance_class" {
  type    = string
  default = "db.r6g.large"
}

variable "allocated_storage_gb" {
  type    = number
  default = 200
}

variable "max_allocated_storage_gb" {
  type    = number
  default = 2000
}

variable "backup_retention_days" {
  description = "Automated backup retention. 14 days in prod, 3 elsewhere."
  type        = number
  default     = 14
}

variable "tags" {
  type = map(string)
}
`,
  },
  {
    path: 'environments/prod/eu-north-1/main.tf',
    language: 'hcl',
    c: 'prod',
    content: `terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.72"
    }
  }
}

locals {
  environment = "prod"
  region      = "eu-north-1"

  tags = {
    Environment = local.environment
    Owner       = "platform"
    ManagedBy   = "terraform"
    CostCenter  = "eng-core"
  }
}

provider "aws" {
  region = local.region

  default_tags {
    tags = local.tags
  }
}

module "network" {
  source = "../../../modules/network"

  environment            = local.environment
  vpc_cidr               = "10.16.0.0/16"
  az_count               = 3
  enable_nat_gateway     = true
  internal_domain        = "nimbus.internal"
  internal_resolver_ip   = "10.0.16.10"
  resolver_endpoint_id   = "rslvr-out-0b71f9d3e2a44c8f1"
  pin_internal_resolver  = true
  tags                   = local.tags
}

module "eks" {
  source = "../../../modules/eks"

  environment          = local.environment
  kubernetes_version   = "1.31"
  private_subnet_ids   = values(module.network.private_subnet_ids)
  node_instance_types  = ["m6i.xlarge", "m6i.2xlarge"]
  node_desired_size    = 6
  node_min_size        = 4
  node_max_size        = 18
  endpoint_public_access = false
  artifact_bucket_arn  = "arn:aws:s3:::nimbus-ci-artifacts"
  tags                 = local.tags
}

module "rds" {
  source = "../../../modules/rds"

  environment            = local.environment
  vpc_id                 = module.network.vpc_id
  private_subnet_ids     = values(module.network.private_subnet_ids)
  node_security_group_id = module.eks.node_security_group_id
  instance_class         = "db.r6g.xlarge"
  allocated_storage_gb   = 500
  backup_retention_days  = 14
  tags                   = local.tags
}

output "cluster_name" {
  value = module.eks.cluster_name
}

output "database_endpoint" {
  value     = module.rds.endpoint
  sensitive = true
}
`,
  },
  {
    path: 'environments/prod/eu-north-1/backend.tf',
    language: 'hcl',
    c: 'prod',
    content: `terraform {
  backend "s3" {
    bucket         = "nimbus-atlas-state"
    key            = "prod/eu-north-1/terraform.tfstate"
    region         = "eu-north-1"
    dynamodb_table = "nimbus-atlas-locks"
    encrypt        = true
  }
}
`,
  },
  {
    path: 'environments/prod/eu-north-1/terraform.tfvars',
    language: 'hcl',
    c: 'dns',
    content: `# Production overrides. Keep this file small; everything else belongs in
# the module defaults or in a variable declaration.

environment = "prod"

# Pinned after INC-2291 (2026-12-09): the in-cluster resolver at 10.0.16.10 is
# the only address that serves the internal zone reliably in eu-north-1.
internal_resolver_ip  = "10.0.16.10"
pin_internal_resolver = true

# Capacity for the December traffic peak. Revisit in the January cost review.
node_desired_size = 8
node_max_size     = 20

rds_backup_retention_days = 14
`,
  },
  {
    path: 'environments/staging/us-east-1/main.tf',
    language: 'hcl',
    c: 'staging',
    content: `terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.72"
    }
  }
}

locals {
  environment = "staging"
  region      = "us-east-1"

  tags = {
    Environment = local.environment
    Owner       = "platform"
    ManagedBy   = "terraform"
    CostCenter  = "eng-core"
  }
}

provider "aws" {
  region = local.region

  default_tags {
    tags = local.tags
  }
}

module "network" {
  source = "../../../modules/network"

  environment         = local.environment
  vpc_cidr            = "10.32.0.0/16"
  az_count            = 2
  enable_nat_gateway  = false # cost rehearsal: private subnets have no egress
  pin_internal_resolver = false
  tags                = local.tags
}

module "eks" {
  source = "../../../modules/eks"

  environment            = local.environment
  kubernetes_version     = "1.31"
  private_subnet_ids     = values(module.network.private_subnet_ids)
  node_instance_types    = ["m6i.large"]
  node_desired_size      = 2
  node_min_size          = 1
  node_max_size          = 4
  endpoint_public_access = true
  endpoint_public_cidrs  = ["10.0.0.0/8", "203.0.113.0/24"]
  artifact_bucket_arn    = "arn:aws:s3:::nimbus-ci-artifacts-staging"
  tags                   = local.tags
}
`,
  },
  {
    path: 'argocd/apps/nimbus-api.yaml',
    language: 'yaml',
    c: 'argocd',
    content: `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: nimbus-api
  namespace: argocd
  labels:
    platform.nimbus.dev/environment: prod
    platform.nimbus.dev/owner: platform
  finalizers:
    - resources-finalizer.argocd.argoproj.io
spec:
  project: platform
  source:
    repoURL: https://forge.nimbus.dev/nimbus-labs/nimbus.git
    targetRevision: v0.4.2
    path: deploy/k8s/api
    kustomize:
      images:
        - nimbus-api=registry.nimbus.dev/nimbus-api:v0.4.2
  destination:
    server: https://kubernetes.default.svc
    namespace: nimbus
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - ApplyOutOfSyncOnly=true
      - CreateNamespace=false
    retry:
      limit: 4
      backoff:
        duration: 10s
        factor: 2
        maxDuration: 3m
  revisionHistoryLimit: 20
  ignoreDifferences:
    - group: apps
      kind: Deployment
      jsonPointers:
        - /spec/replicas
`,
  },
  {
    path: 'argocd/apps/orbit-docs.yaml',
    language: 'yaml',
    c: 'argocd',
    content: `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: orbit-docs
  namespace: argocd
  labels:
    platform.nimbus.dev/environment: prod
    platform.nimbus.dev/owner: design-eng
spec:
  project: platform
  source:
    repoURL: https://forge.nimbus.dev/nimbus-labs/orbit-ui.git
    targetRevision: v2.3.0
    path: apps/docs
    helm:
      valueFiles:
        - values/prod.yaml
  destination:
    server: https://kubernetes.default.svc
    namespace: orbit-docs
  syncPolicy:
    automated:
      prune: false
      selfHeal: true
    syncOptions:
      - ServerSideApply=true
`,
  },
  {
    path: 'argocd/projects/platform.yaml',
    language: 'yaml',
    c: 'argocd',
    content: `apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: platform
  namespace: argocd
spec:
  description: Nimbus platform services managed by the infrastructure team.
  sourceRepos:
    - https://forge.nimbus.dev/nimbus-labs/nimbus.git
    - https://forge.nimbus.dev/nimbus-labs/orbit-ui.git
    - https://forge.nimbus.dev/nimbus-labs/atlas.git
  destinations:
    - server: https://kubernetes.default.svc
      namespace: nimbus
    - server: https://kubernetes.default.svc
      namespace: orbit-docs
    - server: https://kubernetes.default.svc
      namespace: forge-ci
  clusterResourceWhitelist:
    - group: ''
      kind: Namespace
    - group: rbac.authorization.k8s.io
      kind: ClusterRole
  namespaceResourceBlacklist:
    - group: ''
      kind: ResourceQuota
  roles:
    - name: platform-oncall
      description: Break-glass access during incidents.
      policies:
        - p, proj:platform:platform-oncall, applications, sync, platform/*, allow
        - p, proj:platform:platform-oncall, applications, get, platform/*, allow
      groups:
        - nimbus:platform-oncall
`,
  },
  {
    path: 'scripts/bootstrap-state.sh',
    language: 'shell',
    c: 'bootstrap',
    content: `#!/usr/bin/env bash
# Creates the S3 bucket and DynamoDB table used for Terraform remote state.
# Safe to re-run: every step is idempotent.
set -euo pipefail

BUCKET="\${BUCKET:-nimbus-atlas-state}"
TABLE="\${TABLE:-nimbus-atlas-locks}"
REGION="\${REGION:-eu-north-1}"

command -v aws >/dev/null || { echo "aws cli is required" >&2; exit 1; }

echo "==> state bucket \$BUCKET (\$REGION)"
if ! aws s3api head-bucket --bucket "\$BUCKET" 2>/dev/null; then
  aws s3api create-bucket \\
    --bucket "\$BUCKET" \\
    --region "\$REGION" \\
    --create-bucket-configuration LocationConstraint="\$REGION"

  aws s3api put-bucket-versioning \\
    --bucket "\$BUCKET" \\
    --versioning-configuration Status=Enabled

  aws s3api put-public-access-block \\
    --bucket "\$BUCKET" \\
    --public-access-block-configuration \\
      BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

  aws s3api put-bucket-encryption \\
    --bucket "\$BUCKET" \\
    --server-side-encryption-configuration \\
      '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms"}}]}'
else
  echo "bucket already exists, skipping"
fi

echo "==> lock table \$TABLE"
if ! aws dynamodb describe-table --table-name "\$TABLE" --region "\$REGION" >/dev/null 2>&1; then
  aws dynamodb create-table \\
    --table-name "\$TABLE" \\
    --attribute-definitions AttributeName=LockID,AttributeType=S \\
    --key-schema AttributeName=LockID,KeyType=HASH \\
    --billing-mode PAY_PER_REQUEST \\
    --region "\$REGION"
  aws dynamodb wait table-exists --table-name "\$TABLE" --region "\$REGION"
else
  echo "table already exists, skipping"
fi

echo "done. add these values to backend.tf:"
echo "  bucket = \"\$BUCKET\""
echo "  dynamodb_table = \"\$TABLE\""
`,
  },
  {
    path: 'scripts/rotate-secrets.sh',
    language: 'shell',
    c: 'docs',
    content: `#!/usr/bin/env bash
# Verify rotation of the nimbus API signing key. Intended to be run from the
# rotation runbook, not from a CI job.
set -euo pipefail

ENV="\${ENV:-prod}"
REGION="\${REGION:-eu-north-1}"
SECRET_ID="/nimbus/\$ENV/nimbus-api"
VERIFY_ONLY="\${1:-}"

echo "==> target: \$SECRET_ID (\$REGION)"

current=\$(aws secretsmanager get-secret-value \\
  --secret-id "\$SECRET_ID" \\
  --region "\$REGION" \\
  --query SecretString \\
  --output text)

if [[ -z "\$current" ]]; then
  echo "no AWSCURRENT version found for \$SECRET_ID" >&2
  exit 1
fi

if [[ "\$VERIFY_ONLY" == "--verify-only" ]]; then
  echo "==> verifying signing key against the gateway"
  curl -fsS "https://\$ENV.nimbus.dev/health/rotation" \\
    -H "Authorization: Bearer \$current" >/dev/null
  echo "verification passed"
  exit 0
fi

read -r -p "Create a new secret version now? [y/N] " answer
if [[ "\$answer" != "y" ]]; then
  echo "aborted"
  exit 1
fi

new_key=\$(openssl rand -base64 32)
aws secretsmanager put-secret-value \\
  --secret-id "\$SECRET_ID" \\
  --secret-string "\$new_key" \\
  --region "\$REGION" >/dev/null

echo "new version staged. Follow step 2 of docs/runbooks/rotation.md to reload consumers."
`,
  },
  {
    path: 'tools/importer/main.go',
    language: 'go',
    c: 'importer',
    content: `// Command importer adopts pre-existing AWS resources into the atlas
// Terraform state. It is deliberately conservative: dry-run by default, and a
// resource is only imported when the remote configuration matches the plan
// exactly.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

type importRequest struct {
	Address string \`json:"address"\`
	ID      string \`json:"id"\`
}

type plan struct {
	ResourceChanges []struct {
		Address string \`json:"address"\`
		Type    string \`json:"type"\`
		Change  struct {
			Actions []string \`json:"actions"\`
		} \`json:"change"\`
	} \`json:"resource_changes"\`
}

func main() {
	dir := flag.String("dir", "environments/staging/us-east-1", "terraform directory")
	requests := flag.String("requests", "imports.json", "JSON file with {address, id} entries")
	apply := flag.Bool("apply", false, "actually run terraform import")
	flag.Parse()

	data, err := os.ReadFile(*requests)
	if err != nil {
		fmt.Fprintf(os.Stderr, "read requests: %v\\n", err)
		os.Exit(1)
	}

	var batch []importRequest
	if err := json.Unmarshal(data, &batch); err != nil {
		fmt.Fprintf(os.Stderr, "parse requests: %v\\n", err)
		os.Exit(1)
	}

	planned, err := plannedAdds(*dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "plan: %v\\n", err)
		os.Exit(1)
	}

	allowed := make(map[string]bool, len(planned))
	for _, address := range planned {
		allowed[address] = true
	}

	imported := 0
	for _, request := range batch {
		if !allowed[request.Address] {
			fmt.Printf("skip %-48s not a pending create\\n", request.Address)
			continue
		}
		if !*apply {
			fmt.Printf("would import %-40s %s\\n", request.Address, request.ID)
			continue
		}
		cmd := exec.Command("terraform", "import", request.Address, request.ID)
		cmd.Dir = *dir
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		if err := cmd.Run(); err != nil {
			fmt.Fprintf(os.Stderr, "import %s: %v\\n", request.Address, err)
			os.Exit(1)
		}
		imported++
	}

	if !*apply {
		fmt.Printf("dry run: %d requests, %d pending creates in plan\\n", len(batch), len(planned))
		return
	}
	fmt.Printf("imported %d resources; run terraform plan to confirm no drift\\n", imported)
}

func plannedAdds(dir string) ([]string, error) {
	out, err := exec.Command("terraform", "plan", "-json", "-input=false").Output()
	if err != nil {
		return nil, fmt.Errorf("terraform plan -json in %s: %w", dir, err)
	}
	var changes []string
	for _, line := range strings.Split(string(out), "\\n") {
		if !strings.Contains(line, "planned_change") {
			continue
		}
		var message struct {
			Change struct {
				Resource struct {
					Addr string \`json:"addr"\`
				} \`json:"resource"\`
			} \`json:"change"\`
		}
		if err := json.Unmarshal([]byte(line), &message); err == nil && message.Change.Resource.Addr != "" {
			changes = append(changes, message.Change.Resource.Addr)
		}
	}
	return changes, nil
}
`,
  },
  /* @@ATLAS_FILES_END@@ */
];

const atlasCommits: CommitSpec[] = [
  {
    k: 'dns',
    message: 'network: pin eu-north resolver to the in-cluster DNS',
    author: 'rafael-m',
    when: { hours: 5 },
    additions: 38,
    deletions: 7,
    filesChanged: 3,
    body: `Internal lookups were racing between the VPC resolver and the in-cluster DNS,
which showed up as intermittent 5-second stalls in nimbus-server. Pin the
resolver rule to 10.0.16.10 for prod/eu-north-1 until we can remove the extra hop.

Refs INC-2291.`,
  },
  {
    k: 'runners',
    message: 'eks: add ARM spot node group for self-hosted runners',
    author: 'rafael-m',
    when: { hours: 5, minutes: 40 },
    additions: 214,
    deletions: 36,
    filesChanged: 4,
    body: `Adds a dedicated m7g spot node group for the Forge CI runners with the
forge.dev/pool=runners label and a NO_SCHEDULE taint. Cost drops from ~$410/mo
to ~$120/mo at current CI volume.`,
    coAuthors: ['noah-w'],
  },
  {
    k: 'docs',
    message: 'docs: add secret rotation and incident runbooks',
    author: 'noah-w',
    when: { days: 1 },
    additions: 143,
    deletions: 12,
    filesChanged: 2,
    body: `Rotation runbook now covers the 30-minute soak before revoking the old secret
version. Incident response includes the DNS escalation path learned from
INC-2291.`,
  },
  {
    k: 'policy',
    message: 'ci: enforce platform tags with an OPA plan policy',
    author: 'rafael-m',
    when: { days: 2 },
    additions: 96,
    deletions: 0,
    filesChanged: 2,
    body: `Every plan is now evaluated by conftest. Missing Environment/Owner/ManagedBy
tags fail the pull request; public access blocks and prod deletion protection
are hard denials.`,
  },
  {
    k: 'prod',
    message: 'chore: pin production to prod-2026.12.11',
    author: 'forge-ci[bot]',
    when: { days: 3 },
    additions: 18,
    deletions: 14,
    filesChanged: 3,
    body: 'Production tag pin created by the release workflow after the eu-north DNS fix was verified.',
  },
  {
    k: 'argocd',
    message: 'argocd: promote orbit-docs to the platform project',
    author: 'rafael-m',
    when: { days: 4 },
    additions: 47,
    deletions: 9,
    filesChanged: 4,
    body: `Moves orbit-docs under the platform AppProject so it shares the same RBAC and
drift policy as the other services. Prune stays disabled for docs until the
search index migration lands.`,
  },
  {
    k: 'eks',
    message: 'eks: upgrade control plane to 1.31',
    author: 'rafael-m',
    when: { days: 6 },
    additions: 168,
    deletions: 92,
    filesChanged: 6,
    body: `Plans the 1.31 upgrade one minor at a time: control plane first, then the
managed addons, then node groups. Rollback notes are in the upgrade ticket.`,
  },
  {
    k: 'staging',
    message: 'staging: disable the NAT gateway for the cost rehearsal',
    author: 'noah-w',
    when: { days: 7 },
    additions: 33,
    deletions: 21,
    filesChanged: 2,
    body: 'Private subnets in staging have no egress for the duration of the rehearsal. CI runners are unaffected; they run on the public runner group.',
  },
  {
    k: 'network',
    message: 'network: split public and private subnets per AZ',
    author: 'rafael-m',
    when: { days: 9 },
    additions: 412,
    deletions: 87,
    filesChanged: 5,
    body: `Replaces the single flat subnet layout with per-AZ public/private subnets and
stable for_each keys. The old subnets stay in state until the migration window
closes on January 9.`,
  },
  {
    k: 'rds',
    message: 'rds: enable automated backups with 14 day retention',
    author: 'rafael-m',
    when: { days: 12 },
    additions: 287,
    deletions: 14,
    filesChanged: 4,
    body: 'Adds the RDS module, subnet group, security group and a replica-lag alarm. Production runs multi-AZ with deletion protection.',
  },
  {
    k: 'importer',
    message: 'tools/importer: import unmanaged S3 buckets',
    author: 'rafael-m',
    when: { days: 18 },
    additions: 236,
    deletions: 0,
    filesChanged: 3,
    body: `A conservative importer for the four buckets that were created by hand in 2024.
Dry-run by default, and it refuses to import anything that is not a pending
create in the current plan.`,
  },
  {
    k: 'make',
    message: 'build: add make targets for plan, apply and validate',
    author: 'rafael-m',
    when: { days: 25 },
    additions: 62,
    deletions: 0,
    filesChanged: 2,
    body: 'The documented workflow was a list of commands in the README. It is now a Makefile, with a guard against destroy in the wrong environment.',
  },
  {
    k: 'workflows',
    message: 'ci: run terraform plan on pull requests with OIDC',
    author: 'rafael-m',
    when: { days: 33 },
    additions: 118,
    deletions: 5,
    filesChanged: 3,
    body: `No long-lived AWS keys: the plan workflow assumes a role through GitHub OIDC.
Plans are posted as PR comments and diffed against the previous apply.`,
  },
  {
    k: 'readme',
    message: 'docs: write the platform README and ownership map',
    author: 'rafael-m',
    when: { days: 45 },
    additions: 204,
    deletions: 0,
    filesChanged: 3,
    body: 'Documents layout, environment table, conventions, secrets and escalation paths.',
  },
  {
    k: 'tfversion',
    message: 'build: pin terraform to 1.9.8',
    author: 'rafael-m',
    when: { days: 60 },
    additions: 3,
    deletions: 2,
    filesChanged: 1,
    body: 'Matches the version used by the plan workflow so local and CI formatting agree.',
  },
  {
    k: 'bootstrap',
    message: 'scripts: bootstrap remote state bucket and lock table',
    author: 'rafael-m',
    when: { days: 90 },
    additions: 74,
    deletions: 0,
    filesChanged: 2,
    body: 'Idempotent setup for the S3 + DynamoDB backend, with versioning, encryption and public access blocking enabled.',
  },
  {
    k: 'root',
    message: 'chore: initial commit',
    author: 'rafael-m',
    when: { days: 522 },
    additions: 1840,
    deletions: 0,
    filesChanged: 31,
    verified: false,
    body: 'Extracted from the old infrastructure repository. State was imported manually over a weekend; history before this point is not preserved.',
  },
];

const atlas = buildRepo(
  'atlas',
  atlasFiles,
  atlasCommits,
  'README.md',
  'Prod changes need a plan comment and a CODEOWNERS review. modules/network is the high-risk area.',
);

export const repoCode: Record<string, RepoCode> = { nimbus, 'orbit-ui': orbit, atlas };

