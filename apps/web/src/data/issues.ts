import type { Issue } from '../types';
import { labels } from './labels';
import { ago } from '../lib/utils';

export const issues: Issue[] = [
  {
    id: 'i-214',
    number: 214,
    repoId: 'nimbus',
    title: 'Connection migration fails behind NAT with symmetric mapping',
    body: `## What happened?

When a peer migrates from a cellular interface to Wi‑Fi, the server continues writing to the old socket. With a symmetric NAT, the new path has a different 4-tuple and packets are silently dropped.

**Expected:** after path validation, \`Connection::migrate\` re-binds the ack scheduler to the new path within one RTT.

**Actual:** the connection stalls for ~8s, then resets.

### Reproduce
\`\`\`bash
cargo run --example migration -- --nat symmetric --loss 1%
\`\`\`

### Notes
- Reproduces on \`main\` (7c1e4a9) and \`v0.4.2\`
- QUIC feature branch seems to improve this to ~1.2s
- \`RUST_LOG=nimbus::transport=trace\` attached below`,
    state: 'open',
    author: 'elena-k',
    assignees: ['kenji-s', 'martin-tondel'],
    labels: labels('bug', 'transport', 'needs-review'),
    comments: [
      {
        id: 'ic-1',
        type: 'comment',
        author: 'kenji-s',
        body: `I can reproduce this. The path manager validates the new 4-tuple but the send scheduler still holds a \`Arc<Socket>\` captured at construction.\n\nOn \`feat/quic-transport\` I moved the socket behind a \`RwLock<PathHandle>\`, and migration drops to 240 ms in my bench. It needs a careful review around backpressure though.`,
        createdAt: ago({ hours: 4, minutes: 12 }),
      },
      {
        id: 'ic-2',
        type: 'comment',
        author: 'martin-tondel',
        body: `Nice find. Let's not fix this twice — can we land #142 first, then cut a patch release? I'll add it to the v0.4.3 milestone.`,
        createdAt: ago({ hours: 1, minutes: 6 }),
        reactions: [{ emoji: '👍', count: 2 }],
      },
      {
        id: 'ic-3',
        type: 'comment',
        author: 'elena-k',
        body: `Agreed. I’ll write the regression test as a follow-up so the fix can't silently break again.`,
        createdAt: ago({ minutes: 44 }),
      },
    ],
    createdAt: ago({ days: 1, hours: 5 }),
    updatedAt: ago({ minutes: 44 }),
    milestone: 'v0.4.3',
  },
  {
    id: 'i-209',
    number: 209,
    repoId: 'nimbus',
    title: 'Expose ack latency histogram on the admin metrics endpoint',
    body: `The Prometheus endpoint exposes a counter for ack batches, but we have no visibility into tail latency. Operators currently guess whether a cluster is healthy.

\`\`\`rust
// src/metrics.rs
histogram!(
    "nimbus_ack_latency_seconds",
    "endpoint" => endpoint.kind(),
    "transport" => transport.name(),
)
\`\`\`

Would someone from observability own this? I can do the Rust change if someone helps with the dashboard JSON.`,
    state: 'open',
    author: 'noah-w',
    assignees: ['noah-w'],
    labels: labels('enhancement', 'observability'),
    comments: [
      {
        id: 'i-2-1',
        type: 'comment',
        author: 'martin-tondel',
        body: 'Good idea. Please bucket with exponential buckets tuned for 100µs–2s. I’ll wire the dashboard once the metric is on staging.',
        createdAt: ago({ days: 2, hours: 3 }),
      },
    ],
    createdAt: ago({ days: 3 }),
    updatedAt: ago({ days: 2, hours: 2 }),
    milestone: 'v0.5.0',
  },
  {
    id: 'i-203',
    number: 203,
    repoId: 'nimbus',
    title: 'Document the transport trait extension points',
    body: `The new \`Transport\` trait is the primary integration seam for downstream users, but the docs only cover QUIC and Unix sockets.

We should document:
- the lifecycle contract for \`poll_ready\` / \`poll_send\`
- what implementations are allowed to do off the runtime
- cancellation safety requirements
- how to add a transport to the conformance suite

Happy to pair with whoever wrote the original design.`,
    state: 'open',
    author: 'priya-d',
    assignees: [],
    labels: labels('docs', 'good first issue'),
    comments: [],
    createdAt: ago({ days: 6 }),
    updatedAt: ago({ days: 6 }),
  },
  {
    id: 'i-88',
    number: 88,
    repoId: 'orbit-ui',
    title: 'Focus ring clipped inside Dialog overlay',
    body: `When focusing the first focusable element in a \`<Dialog>\`, the focus ring is clipped by the overlay's \`overflow: hidden\` on Safari.

Screenshot attached. \`outline-offset\` pushes the ring outside the element bounding box.

> Expected: the focus ring is fully visible.
> Actual: left and top edges are cut off.`,
    state: 'open',
    author: 'priya-d',
    assignees: ['priya-d'],
    labels: labels('bug', 'a11y', 'design-system'),
    comments: [
      {
        id: 'i-88-1',
        type: 'comment',
        author: 'martin-tondel',
        body: 'Could we switch to a two-layer box-shadow ring? It follows border-radius and avoids the overflow clip without changing the overlay.',
        createdAt: ago({ days: 2 }),
      },
      {
        id: 'i-88-2',
        type: 'comment',
        author: 'priya-d',
        body: 'That works in the test harness. I’ll ship it with the popover focus fix so the focus vocabulary stays consistent.',
        createdAt: ago({ days: 1, hours: 4 }),
      },
    ],
    createdAt: ago({ days: 4 }),
    updatedAt: ago({ days: 1, hours: 4 }),
  },
  {
    id: 'i-34',
    number: 34,
    repoId: 'atlas',
    title: 'Runner pool saturates when matrix builds exceed 24 jobs',
    body: `During the last release cut, the matrix build (12 targets × 2 architectures) queued for 14 minutes because the self-hosted pool only has 24 concurrent slots.

We should either:
1. add a burst pool (spot instances, 8 vCPU) that scales down after 10 minutes idle, or
2. split the workflow into a smaller matrix and build docs separately.

This is now on the critical path for releases.`,
    state: 'open',
    author: 'rafael-m',
    assignees: ['martin-tondel', 'rafael-m'],
    labels: labels('infra', 'performance', 'release-blocker'),
    comments: [
      {
        id: 'i-34-1',
        type: 'comment',
        author: 'noah-w',
        body: 'The cost of a burst pool is roughly €38/month at current usage. Cheaper than the release delay. +1 for option 1.',
        createdAt: ago({ hours: 3, minutes: 15 }),
      },
    ],
    createdAt: ago({ days: 2, hours: 9 }),
    updatedAt: ago({ hours: 3, minutes: 2 }),
    milestone: 'Release 2026.12',
  },
  {
    id: 'i-31',
    number: 31,
    repoId: 'atlas',
    title: 'Pin DNS resolver in eu-north-1 after upstream timeout',
    body: 'Incident follow-up. Add a resolver pin and a synthetic probe before the next deploy window.',
    state: 'closed',
    stateReason: 'completed',
    author: 'noah-w',
    assignees: ['noah-w'],
    labels: labels('bug', 'infra'),
    comments: [],
    createdAt: ago({ days: 7 }),
    updatedAt: ago({ days: 3 }),
    closedAt: ago({ days: 3 }),
  },
];

export const issueById = Object.fromEntries(issues.map((issue) => [issue.id, issue]));

export function issuesForRepo(repoId: string): Issue[] {
  return issues.filter((issue) => issue.repoId === repoId);
}
