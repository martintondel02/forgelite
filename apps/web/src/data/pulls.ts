import type {
  CheckConclusion,
  CheckRun,
  CheckStatus,
  Commit,
  DiffFile,
  DiffHunk,
  DiffLine,
  Label,
  PullRequest,
  ReviewComment,
  ReviewDecision,
  Reviewer,
  ReviewThread,
  TimelineItem,
  TimelineType,
} from '../types';
import { ago } from '../lib/utils';
import { labels } from './labels';

/**
 * The pull-request ecosystem for nimbus, orbit-ui and atlas.
 *
 * PR #142 (QUIC transport) is the flagship fixture: six files of realistic
 * Rust diffs, three inline review threads, CI checks, a dense timeline and
 * five commits. Smaller PRs cover open, closed and merged states so every
 * surface in the review experience has something to render.
 */

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

/**
 * Diffs are authored as plain lines with a unified-diff marker, exactly like
 * a patch file. Line numbers are derived here so fixtures stay consistent.
 */
function makeHunk(header: string, raw: string[]): DiffHunk {
  const parsed = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
  let oldLine = parsed ? Number(parsed[1]) : 1;
  let newLine = parsed ? Number(parsed[2]) : 1;
  const lines: DiffLine[] = raw.map((entry) => {
    const marker = entry.charAt(0);
    const content = entry.slice(1);
    if (marker === '+') {
      const line: DiffLine = { type: 'add', content, newLine };
      newLine += 1;
      return line;
    }
    if (marker === '-') {
      const line: DiffLine = { type: 'del', content, oldLine };
      oldLine += 1;
      return line;
    }
    const line: DiffLine = { type: 'context', content, oldLine, newLine };
    oldLine += 1;
    newLine += 1;
    return line;
  });
  return {
    header,
    oldStart: parsed ? Number(parsed[1]) : 1,
    newStart: parsed ? Number(parsed[2]) : 1,
    lines,
  };
}

interface DiffSeed {
  path: string;
  oldPath?: string;
  status?: DiffFile['status'];
  language?: string;
  binary?: boolean;
  hunks: Array<{ header: string; lines: string[] }>;
}

function diffFile(seed: DiffSeed): DiffFile {
  const hunks = seed.hunks.map((hunk) => makeHunk(hunk.header, hunk.lines));
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'add') additions += 1;
      else if (line.type === 'del') deletions += 1;
    }
  }
  return {
    path: seed.path,
    oldPath: seed.oldPath,
    status: seed.status ?? 'modified',
    language: seed.language,
    binary: seed.binary,
    additions,
    deletions,
    hunks,
  };
}

interface ThreadSeed {
  id: string;
  comments: ReviewComment[];
  startLine?: number;
  resolved?: boolean;
  resolvedBy?: string;
  resolvedAt?: string;
  fileLevel?: boolean;
}

/** Locate a comment target by matching code text, so fixtures stay in sync. */
function findAnchor(
  file: DiffFile,
  needle: string,
  side: ReviewThread['side'],
): { line: number; hunkHeader: string } {
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (!line.content.includes(needle)) continue;
      const lineNumber = side === 'new' ? line.newLine : line.oldLine;
      if (lineNumber !== undefined) return { line: lineNumber, hunkHeader: hunk.header };
    }
  }
  return { line: 1, hunkHeader: file.hunks[0]?.header ?? '' };
}

function threadAt(
  file: DiffFile,
  needle: string,
  side: ReviewThread['side'],
  seed: ThreadSeed,
): ReviewThread {
  const anchor = findAnchor(file, needle, side);
  return {
    id: seed.id,
    filePath: file.path,
    side,
    line: anchor.line,
    hunkHeader: anchor.hunkHeader,
    comments: seed.comments,
    resolved: seed.resolved ?? false,
    resolvedBy: seed.resolvedBy,
    resolvedAt: seed.resolvedAt,
    startLine: seed.startLine,
    fileLevel: seed.fileLevel,
  };
}

function rc(
  id: string,
  author: string,
  body: string,
  createdAt: string,
  extra: Partial<ReviewComment> = {},
): ReviewComment {
  return { id, author, body, createdAt, ...extra };
}

function tl(
  id: string,
  type: TimelineType,
  author: string,
  createdAt: string,
  extra: Partial<TimelineItem> = {},
): TimelineItem {
  return { id, type, author, createdAt, ...extra };
}

function commit(
  sha: string,
  message: string,
  author: string,
  date: string,
  extra: Partial<Commit> = {},
): Commit {
  return { sha, shortSha: sha.slice(0, 7), message, author, date, ...extra };
}

function checkRun(
  id: string,
  name: string,
  workflow: string,
  status: CheckStatus,
  duration: string,
  extra: Partial<CheckRun> = {},
): CheckRun {
  return { id, name, workflow, status, duration, ...extra };
}

function reviewer(
  login: string,
  state: Reviewer['state'],
  submittedAt?: string,
): Reviewer {
  return { login, state, submittedAt };
}

function decisionFromReviewers(reviewers: Reviewer[]): ReviewDecision {
  if (reviewers.some((entry) => entry.state === 'changes_requested')) return 'changes_requested';
  if (reviewers.some((entry) => entry.state === 'approved')) {
    return reviewers.some((entry) => entry.state === 'pending') ? 'review_required' : 'approved';
  }
  if (reviewers.some((entry) => entry.state === 'pending')) return 'review_required';
  return null;
}

interface PullRequestSeed
  extends Omit<
    PullRequest,
    | 'id'
    | 'additions'
    | 'deletions'
    | 'changedFiles'
    | 'labels'
    | 'reviewers'
    | 'assignees'
    | 'comments'
    | 'reviewThreads'
    | 'checks'
    | 'mergeable'
  > {
  mergeable?: boolean;
  labels?: Label[];
  reviewers?: Reviewer[];
  assignees?: string[];
  comments?: TimelineItem[];
  reviewThreads?: ReviewThread[];
  checks?: CheckRun[];
}

function pr(seed: PullRequestSeed): PullRequest {
  let additions = 0;
  let deletions = 0;
  for (const file of seed.diff) {
    additions += file.additions;
    deletions += file.deletions;
  }
  const reviewers = seed.reviewers ?? [];
  const decision =
    seed.reviewDecision === undefined || seed.reviewDecision === null
      ? decisionFromReviewers(reviewers)
      : seed.reviewDecision;
  return {
    id: `pr-${seed.repoId}-${seed.number}`,
    additions,
    deletions,
    changedFiles: seed.diff.length,
    labels: [],
    assignees: [],
    comments: [],
    reviewThreads: [],
    checks: [],
    ...seed,
    reviewers,
    mergeable: seed.mergeable ?? seed.state === 'open',
    mergeableState: seed.mergeableState ?? (seed.state === 'open' ? 'clean' : undefined),
    reviewDecision: decision,
  };
}

/* ------------------------------------------------------------------ */
/* #142 — QUIC connection migration + 0-RTT resumption                 */
/* ------------------------------------------------------------------ */

const d142connection = diffFile({
  path: 'crates/nimbus-transport/src/quic/connection.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -18,7 +18,10 @@ use crate::path::{PathHandle, PathState};',
      lines: [
        ' use crate::error::{Error, Result};',
        ' use crate::path::{PathHandle, PathState};',
        ' use crate::transport::Transport;',
        '+use crate::quic::migration::{MigrationGuard, MigrationOutcome};',
        '+',
        '+/// How long a path may stay in validation before we abandon it.',
        '+const PATH_VALIDATION_TIMEOUT: Duration = Duration::from_secs(3);',
        ' ',
        ' pub struct Connection<S: Session> {',
      ],
    },
    {
      header: '@@ -64,12 +67,28 @@ impl<S: Session> Connection<S> {',
      lines: [
        '     pub fn poll_send(&mut self, cx: &mut Context<\'_>) -> Poll<Result<()>> {',
        '         let mut path = self.path.write().expect("path lock");',
        '-        if path.state != PathState::Validated {',
        '-            // Drop packets until the handshake completes on the new path.',
        '-            return Poll::Pending;',
        '-        }',
        '+        match path.state {',
        '+            PathState::Validated => {}',
        '+            PathState::Validating => {',
        '+                // Buffer at most one datagram per attempt while the probe',
        '+                // round-trips. The old path stays writable until the guard',
        '+                // commits the migration, so we never stall the connection.',
        '+                self.pending.push_back(path.encode_probe(self.next_packet_id)?);',
        '+                if self.pending.len() > MAX_BUFFERED_PROBES {',
        '+                    return Poll::Ready(Err(Error::MigrationBacklog));',
        '+                }',
        '+            }',
        '+            PathState::Abandoned => return Poll::Ready(Err(Error::PathLost)),',
        '+        }',
        '+',
        '+        if let Some(outcome) = self.migration.take_outcome() {',
        '+            self.metrics.record_migration(outcome);',
        '+        }',
        ' ',
        '         self.scheduler.poll_send(cx, &mut path)',
        '     }',
      ],
    },
    {
      header: '@@ -118,9 +137,21 @@ impl<S: Session> Connection<S> {',
      lines: [
        '     pub fn on_path_challenge(&mut self, path: &PathHandle) -> Result<()> {',
        '+        // A challenge is only meaningful for the path we are validating;',
        '+        // anything else is either replayed or stale after a rebind.',
        '+        if !self.migration.is_validating(path) {',
        '+            self.metrics.record_stale_challenge();',
        '+            return Ok(());',
        '+        }',
        '+',
        '+        if self.migration.confirm(path)? {',
        '+            self.scheduler.rebind(path.clone());',
        '+            self.migration.guard_mut().commit(PATH_VALIDATION_TIMEOUT);',
        '+        }',
        '-        self.scheduler.rebind(path.clone());',
        ' ',
        '         Ok(())',
        '     }',
      ],
    },
  ],
});

const d142mod = diffFile({
  path: 'crates/nimbus-transport/src/quic/mod.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -5,10 +5,14 @@ pub(crate) mod congestion;',
      lines: [
        ' pub(crate) mod connection;',
        ' pub(crate) mod congestion;',
        ' pub(crate) mod frame;',
        '+pub(crate) mod migration;',
        ' pub(crate) mod recovery;',
        ' pub(crate) mod stream;',
        '+',
        '+pub use connection::{Connection, ConnectionConfig};',
        '+pub use migration::{MigrationOutcome, MigrationState};',
        ' ',
        ' use crate::config::QuicConfig;',
      ],
    },
    {
      header: '@@ -41,8 +45,12 @@ pub struct QuicTransport {',
      lines: [
        '     /// Maximum number of concurrent bidirectional streams.',
        '     max_streams: u32,',
        '+    /// Allow clients to send application data before the handshake completes.',
        '+    /// Off by default: early data is replayable by definition.',
        '+    early_data: bool,',
        '+    /// Datagrams buffered while a candidate path is being validated.',
        '+    max_buffered_probes: usize,',
        ' }',
        ' ',
        ' impl QuicTransport {',
      ],
    },
    {
      header: '@@ -79,7 +87,10 @@ impl Default for QuicTransport {',
      lines: [
        '             idle_timeout: Duration::from_secs(30),',
        '             max_streams: 256,',
        '+            early_data: false,',
        '+            max_buffered_probes: 8,',
        '             congestion: Congestion::Bbr,',
        '             keep_alive: Duration::from_secs(10),',
        '         }',
      ],
    },
  ],
});

const d142migration = diffFile({
  path: 'crates/nimbus-transport/src/quic/migration.rs',
  status: 'added',
  language: 'rust',
  hunks: [
    {
      header: '@@ -0,0 +1,84 @@',
      lines: [
        '+//! QUIC connection migration.',
        '+//!',
        '+//! A connection migrates after a client changes its local address (NAT',
        '+//! rebinding, Wi-Fi to cellular). The candidate path must complete a',
        '+//! challenge/response before the scheduler is allowed to rebind.',
        '+',
        '+use std::time::{Duration, Instant};',
        '+',
        '+use crate::error::{Error, Result};',
        '+use crate::path::PathHandle;',
        '+',
        '+/// Maximum number of challenges kept for one connection.',
        '+const MAX_PENDING_CHALLENGES: usize = 3;',
        '+',
        '+/// The migration state machine for a single connection.',
        '+pub(crate) struct MigrationState {',
        '+    /// The path we are currently probing, if any.',
        '+    validating: Option<PathHandle>,',
        '+    /// When the current validation attempt started.',
        '+    started_at: Option<Instant>,',
        '+    /// Outcome reported to metrics once the scheduler observes it.',
        '+    outcome: Option<MigrationOutcome>,',
        '+    /// Number of challenges written for the candidate path.',
        '+    attempts: u8,',
        '+}',
        '+',
        '+impl MigrationState {',
        '+    pub(crate) fn new() -> Self {',
        '+        Self {',
        '+            validating: None,',
        '+            started_at: None,',
        '+            outcome: None,',
        '+            attempts: 0,',
        '+        }',
        '+    }',
        '+',
        '+    /// Begin validating `path`. The old path remains writable.',
        '+    pub(crate) fn begin(&mut self, path: PathHandle) -> Result<()> {',
        '+        if self.attempts >= MAX_PENDING_CHALLENGES {',
        '+            return Err(Error::MigrationRejected);',
        '+        }',
        '+        self.validating = Some(path);',
        '+        self.started_at = Some(Instant::now());',
        '+        self.attempts += 1;',
        '+        Ok(())',
        '+    }',
        '+',
        '+    /// Returns true when the challenge confirmed the candidate path.',
        '+    pub(crate) fn confirm(&mut self, path: &PathHandle) -> Result<bool> {',
        '+        let Some(candidate) = self.validating.as_ref() else {',
        '+            return Ok(false);',
        '+        };',
        '+        if candidate != path {',
        '+            self.outcome = Some(MigrationOutcome::StaleChallenge);',
        '+            return Ok(false);',
        '+        }',
        '+        self.outcome = Some(MigrationOutcome::Migrated);',
        '+        self.validating = None;',
        '+        Ok(true)',
        '+    }',
        '+',
        '+    /// Abandon a validation attempt that exceeded `limit`.',
        '+    pub(crate) fn expire_if_needed(&mut self, now: Instant, limit: Duration) {',
        '+        let Some(started) = self.started_at else {',
        '+            return;',
        '+        };',
        '+        if now.duration_since(started) < limit {',
        '+            return;',
        '+        }',
        '+        self.validating = None;',
        '+        self.outcome = Some(MigrationOutcome::Timeout);',
        '+    }',
        '+',
        '+    pub(crate) fn is_validating(&self, path: &PathHandle) -> bool {',
        '+        self.validating.as_ref() == Some(path)',
        '+    }',
        '+',
        '+    pub(crate) fn take_outcome(&mut self) -> Option<MigrationOutcome> {',
        '+        self.outcome.take()',
        '+    }',
        '+}',
        '+',
        '+/// Why a migration attempt ended. Surfaced as a metric label.',
        '+#[derive(Debug, Clone, Copy, PartialEq, Eq)]',
        '+pub enum MigrationOutcome {',
        '+    Migrated,',
        '+    Timeout,',
        '+    StaleChallenge,',
        '+    Rejected,',
        '+}',
        '+',
        '+/// RAII guard that reports a rejected migration exactly once.',
        '+pub(crate) struct MigrationGuard<Q> {',
        '+    state: Q,',
        '+    committed: bool,',
        '+}',
        '+',
        '+impl<Q> MigrationGuard<Q> {',
        '+    pub(crate) fn commit(&mut self, _timeout: Duration) {',
        '+        self.committed = true;',
        '+    }',
        '+}',
      ],
    },
  ],
});

const d142config = diffFile({
  path: 'crates/nimbus-core/src/config.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -26,6 +26,11 @@ pub struct QuicConfig {',
      lines: [
        '     /// Idle timeout before the connection is considered lost.',
        '     pub idle_timeout: Duration,',
        '+',
        '+    /// Listeners may opt into replayable early data explicitly.',
        '+    #[env("NIMBUS_QUIC_EARLY_DATA")]',
        '+    pub early_data: bool,',
        ' ',
        '     /// Maximum number of streams a peer may open.',
        '     pub max_streams: u32,',
        '     /// Datagrams buffered while a candidate path is validated.',
        '     pub max_buffered_probes: usize,',
      ],
    },
    {
      header: '@@ -58,7 +63,15 @@ impl QuicConfig {',
      lines: [
        '     pub fn validate(&self) -> Result<(), ConfigError> {',
        '+        if self.early_data {',
        '+            tracing::warn!(',
        '+                "QUIC early data is enabled; application payloads are replayable",',
        '+            );',
        '+        }',
        '+',
        '+        if self.max_buffered_probes == 0 {',
        '+            return Err(ConfigError::new("max_buffered_probes must be >= 1"));',
        '+        }',
        ' ',
        '         if self.max_streams == 0 {',
        '             return Err(ConfigError::new("max_streams must be >= 1"));',
      ],
    },
    {
      // Editor-stripped trailing whitespace: a whitespace-only hunk on purpose,
      // so the "Ignore whitespace" toggle has something real to reveal.
      header: '@@ -34,7 +34,7 @@ pub struct QuicConfig {',
      lines: [
        '     /// Idle timeout before the connection is considered lost.',
        '     pub idle_timeout: Duration,',
        '-    pub max_streams: u32,',
        '+    pub max_streams: u32,   ',
        '-    pub max_buffered_probes: usize,',
        '+    pub max_buffered_probes: usize, ',
        ' ',
        '     /// Maximum number of streams a peer may open.',
        '     /// Datagrams buffered while a candidate path is validated.',
      ],
    },
  ],
});

const d142docs = diffFile({
  path: 'docs/transports/quic.md',
  language: 'markdown',
  hunks: [
    {
      header: '@@ -12,6 +12,8 @@ Nimbus transports',
      lines: [
        '-QUIC is available behind the `quic` feature flag and is considered preview.',
        '+QUIC is available behind the `quic` feature flag. Connection migration and',
        '+0-RTT resumption are supported; both are opt-in per listener.',
        ' ',
        ' ## Configuration',
        ' ',
        ' ```toml',
      ],
    },
    {
      header: '@@ -40,7 +42,35 @@ transport = "quic"',
      lines: [
        ' ### Listener options',
        ' ',
        ' The `quic` transport accepts the same listener options as TCP, plus the',
        ' following:',
        ' ',
        ' - `early_data` — allow 0-RTT payloads before the handshake completes.',
        ' - `max_buffered_probes` — datagrams buffered during path validation.',
        '+',
        '+## Connection migration',
        '+',
        '+A client that changes its local address (Wi-Fi to cellular, or a symmetric',
        '+NAT rebind) does not lose the connection. Nimbus validates the candidate',
        '+path with a challenge/response probe before the scheduler rebinds:',
        '+',
        '+1. `MigrationState::begin` records the candidate 4-tuple and starts a 3 s timer.',
        '+2. The probe is written on the **old** path, so it survives a broken candidate.',
        '+3. A validated challenge rebinds the scheduler and flushes buffered datagrams.',
        '+',
        '+If validation does not complete in time the attempt is abandoned and the',
        '+connection keeps using the previous path. There is no fallback to a full',
        '+handshake unless the old path is also lost.',
        '+',
        '+### Early data (0-RTT)',
        '+',
        '+`early_data = true` lets a client send application data in the first flight.',
        '+**0-RTT data can be replayed** by an observer that captures that flight, so it',
        '+must only be used for idempotent requests. Nimbus rejects early data for',
        '+streams opened after the first flight and exposes',
        '+`nimbus_quic_early_data_rejected_total` so operators can see clients that',
        '+depend on it. Early data stays disabled unless the listener opts in.',
        '+',
        '+> [!WARNING]',
        '+> Never enable early data for listeners that accept non-idempotent writes.',
        ' ',
        ' ## Conformance suite',
      ],
    },
  ],
});

const d142tests = diffFile({
  path: 'crates/nimbus-transport/tests/quic_migration.rs',
  status: 'added',
  language: 'rust',
  hunks: [
    {
      header: '@@ -0,0 +1,62 @@',
      lines: [
        '+use std::time::Duration;',
        '+',
        '+use nimbus_transport::quic::{MigrationOutcome, QuicTransport};',
        '+use nimbus_transport::testing::{loopback_pair, NetworkSim};',
        '+',
        '+#[tokio::test(flavor = "multi_thread", worker_threads = 2)]',
        '+async fn migrates_after_nat_rebind() {',
        '+    let sim = NetworkSim::new().with_loss(0.01).with_reorder(0.002);',
        '+    let (client, server) = loopback_pair(QuicTransport::default(), sim.clone()).await;',
        '+',
        '+    let stream = client.open_bi().await.expect("stream");',
        '+    stream.send(b"hello").await.expect("write");',
        '+',
        '+    // Simulate a symmetric NAT: the client source port changes and the',
        '+    // old 4-tuple goes dark.',
        '+    let new_port = sim.rebind_client_port(&client, 51_442);',
        '+    let outcome = client',
        '+        .migrate(new_port)',
        '+        .await',
        '+        .expect("migration should be accepted");',
        '+',
        '+    assert_eq!(outcome, MigrationOutcome::Migrated);',
        '+    stream.send(b"still here").await.expect("write after migration");',
        '+    assert_eq!(server.read_to_end(stream).await.expect("read"), b"hellostill here");',
        '+}',
        '+',
        '+#[tokio::test(flavor = "multi_thread", worker_threads = 2)]',
        '+async fn abandons_path_that_never_challenges() {',
        '+    let sim = NetworkSim::new().with_blackhole_after(2);',
        '+    let (client, server) = loopback_pair(QuicTransport::default(), sim.clone()).await;',
        '+',
        '+    let stream = client.open_bi().await.expect("stream");',
        '+    stream.send(b"one").await.expect("write");',
        '+',
        '+    let stalled = sim.rebind_client_port(&client, 51_443);',
        '+    let result = client.migrate(stalled).await;',
        '+',
        '+    assert!(result.is_err(), "a blackholed path must not migrate");',
        '+    assert_eq!(client.last_migration_outcome(), Some(MigrationOutcome::Timeout));',
        '+',
        '+    // The original path is still usable: no data loss, no reconnect.',
        '+    stream.send(b"two").await.expect("write on old path");',
        '+    server.read_to_end(stream).await.expect("read");',
        '+}',
        '+',
        '+#[tokio::test(flavor = "multi_thread", worker_threads = 2)]',
        '+async fn rejects_early_data_when_disabled() {',
        '+    let (client, server) = loopback_pair(QuicTransport::default(), NetworkSim::clean()).await;',
        '+    let early = client.resume_session_with_early_data().await;',
        '+',
        '+    assert!(early.is_err(), "0-RTT must be rejected by default");',
        '+    assert_eq!(server.metrics().early_data_rejected_total, 1);',
        '+}',
      ],
    },
  ],
});

const threads142: ReviewThread[] = [
  threadAt(d142connection, 'MAX_BUFFERED_PROBES', 'new', {
    id: 'th-142-1',
    comments: [
      rc(
        'c-142-1-1',
        'elena-k',
        `The backlog error is the right instinct, but eight probes feels low for a 3 s validation window on a lossy link. I would rather drop probes than fail the send path.\n\nAlso — the old path stays writable, but \`rebind\` in \`on_path_challenge\` does not drain \`self.pending\`. Is that intentional?`,
        ago({ hours: 4, minutes: 10 }),
      ),
      rc(
        'c-142-1-2',
        'kenji-s',
        `Good catch on the drain. The latest force-push moves the flush into \`rebind\`, so the scheduler owns the buffer and migration can no longer orphan probes.\n\nOn the limit: median is 2 buffered probes in the chaos run; 8 covers p99.9 at 1% loss. I am happy to raise it to 16 with the backlog metric if you want more headroom.`,
        ago({ hours: 3, minutes: 22 }),
      ),
      rc(
        'c-142-1-3',
        'elena-k',
        '16 plus `nimbus_quic_migration_probe_backlog` and I am happy. Everything else on this file looks good to me.',
        ago({ hours: 2, minutes: 55 }),
      ),
    ],
  }),
  threadAt(d142docs, '0-RTT data can be replayed', 'new', {
    id: 'th-142-2',
    comments: [
      rc(
        'c-142-2-1',
        'lena-h',
        `Security note: 0-RTT data is replayable by construction, so the warning needs to be unmissable and the flag must stay off by default. A metric for rejected early data is the right call — it gives operators a way to see clients that depend on it.\n\nOne ask: make the listener opt-in *explicit per listener*, not a transport-wide switch. A single transport is often shared by several listeners.`,
        ago({ hours: 2, minutes: 20 }),
      ),
      rc(
        'c-142-2-2',
        'kenji-s',
        'Agreed on both counts. The listener flag is per-listener in the config, and the docs now say the flag is off unless `early_data = true`. `early_data_rejected_total` also landed in this branch.',
        ago({ hours: 1, minutes: 48 }),
      ),
      rc(
        'c-142-2-3',
        'martin-tondel',
        'This is the section I would link from the release notes. Worth calling out that a replay window means writes must be idempotent or the listener must stay off.',
        ago({ minutes: 24 }),
      ),
    ],
  }),
  threadAt(d142config, 'NIMBUS_QUIC_EARLY_DATA', 'new', {
    id: 'th-142-3',
    comments: [
      rc(
        'c-142-3-1',
        'noah-w',
        'Does the env var have to be read at startup? A listener restart to flip early data is fine, but it should be documented next to the flag.',
        ago({ hours: 4, minutes: 52 }),
      ),
      rc(
        'c-142-3-2',
        'kenji-s',
        'Startup only, and now documented in the config reference. The value is frozen into the listener at bind time so a reload cannot change replay semantics under an open connection.',
        ago({ hours: 4, minutes: 5 }),
      ),
    ],
    resolved: true,
    resolvedBy: 'kenji-s',
    resolvedAt: ago({ hours: 3, minutes: 58 }),
  }),
];

/* ------------------------------------------------------------------ */
/* #139 — Raft partition-heal step-down regression                     */
/* ------------------------------------------------------------------ */

const d139state = diffFile({
  path: 'crates/nimbus-consensus/src/raft/state.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -112,9 +112,16 @@ impl RaftState {',
      lines: [
        '     /// Called when the leader has not heard from a quorum for a full',
        '     /// election timeout.',
        '     pub fn should_step_down(&self, now: Instant) -> bool {',
        '+        // During a heal we deliberately keep the leader role while the',
        '+        // partition merges: stepping down here hands a fresh election to',
        '+        // a node with a stale log.',
        '+        if self.partition_heal.in_progress && !self.partition_heal.exceeded() {',
        '+            return false;',
        '+        }',
        ' ',
        '         let last_contact = self.last_quorum_contact.unwrap_or(now);',
        '         now.duration_since(last_contact) > self.election_timeout',
        '     }',
      ],
    },
    {
      header: '@@ -168,7 +175,9 @@ impl RaftState {',
      lines: [
        '     pub fn begin_partition_heal(&mut self, peer: NodeId) {',
        '         self.partition_heal = PartitionHeal {',
        '             peer,',
        '+            in_progress: true,',
        '+            started_at: Some(Instant::now()),',
        '             ..Default::default()',
        '         };',
        '     }',
      ],
    },
  ],
});

const d139election = diffFile({
  path: 'crates/nimbus-consensus/src/raft/election.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -57,8 +57,17 @@ impl ElectionTimer {',
      lines: [
        '     pub fn tick(&mut self, state: &RaftState, now: Instant) -> Option<Vote> {',
        '         if !state.should_step_down(now) {',
        '             return None;',
        '         }',
        '+',
        '+        // If a heal is in progress, prefer waiting one more timeout over',
        '+        // campaigning with a log that may miss the healed partition.',
        '+        if state.partition_heal.in_progress {',
        '+            self.deadline = now + state.election_timeout;',
        '+            return None;',
        '+        }',
        '+',
        '-        Some(Vote::new(state.current_term + 1))',
        '+        let next_term = state.current_term + 1;',
        '+        Some(Vote::new(next_term))',
      ],
    },
  ],
});

const d139test = diffFile({
  path: 'crates/nimbus-consensus/tests/partition_heal.rs',
  status: 'added',
  language: 'rust',
  hunks: [
    {
      header: '@@ -0,0 +1,41 @@',
      lines: [
        '+use std::time::Duration;',
        '+',
        '+use nimbus_consensus::testing::{Cluster, Partition};',
        '+',
        '+#[tokio::test(flavor = "multi_thread", worker_threads = 4)]',
        '+async fn leader_stays_leader_while_healing_partition() {',
        '+    let mut cluster = Cluster::new(5).await;',
        '+    let leader = cluster.leader().expect("leader elected");',
        '+',
        '+    cluster.partition(&leader, Partition::Minority { peers: 3 });',
        '+    tokio::time::sleep(Duration::from_secs(4)).await;',
        '+',
        '+    let healed = cluster.heal_partition(&leader).await;',
        '+    assert!(healed, "heal should succeed");',
        '+    assert_eq!(',
        '+        cluster.current_leader(),',
        '+        Some(leader),',
        '+        "a leader must not step down while the partition heals"',
        '+    );',
        '+}',
        '+',
        '+#[tokio::test(flavor = "multi_thread", worker_threads = 4)]',
        '+async fn step_down_still_happens_when_quorum_is_lost() {',
        '+    let mut cluster = Cluster::new(5).await;',
        '+    let leader = cluster.leader().expect("leader elected");',
        '+',
        '+    cluster.partition(&leader, Partition::Minority { peers: 1 });',
        '+    tokio::time::sleep(Duration::from_secs(6)).await;',
        '+',
        '+    assert_ne!(cluster.current_leader(), Some(leader));',
        '+}',
      ],
    },
  ],
});

const threads139: ReviewThread[] = [
  threadAt(d139election, 'prefer waiting one more timeout', 'new', {
    id: 'th-139-1',
    comments: [
      rc(
        'c-139-1-1',
        'elena-k',
        `This is exactly the window from the 14:02 incident: the timer keeps deferring while \`in_progress\` is true, but nothing bounds \`partition_heal\` anymore. If the heal stalls forever we never campaign again.\n\nI want a hard ceiling here (say 2 election timeouts) before we hand off. Requesting changes until the timer is bounded.`,
        ago({ hours: 3, minutes: 5 }),
      ),
      rc(
        'c-139-1-2',
        'noah-w',
        'Confirmed from the incident timeline: leader held for 11 s with no quorum contact. A ceiling would have shortened that by about 8 s.',
        ago({ hours: 2, minutes: 41 }),
      ),
    ],
  }),
  threadAt(d139state, 'should_step_down', 'new', {
    id: 'th-139-2',
    comments: [
      rc(
        'c-139-2-1',
        'rafael-m',
        'Should this check use the monotonic clock rather than the wall clock? `should_step_down` is also called from the snapshot loop, which can take seconds.',
        ago({ hours: 6, minutes: 12 }),
      ),
      rc(
        'c-139-2-2',
        'elena-k',
        '`now` is monotonic (`Instant`), so we are fine. The snapshot loop passes its own tick timestamp — worth a comment, added in the latest commit.',
        ago({ hours: 5, minutes: 44 }),
      ),
    ],
    resolved: true,
    resolvedBy: 'elena-k',
    resolvedAt: ago({ hours: 5, minutes: 38 }),
  }),
];

/* ------------------------------------------------------------------ */
/* #131 — zero-copy frame decoding (merged)                            */
/* ------------------------------------------------------------------ */

const d131frame = diffFile({
  path: 'crates/nimbus-codec/src/frame.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -22,12 +22,20 @@ pub struct FrameHeader {',
      lines: [
        ' impl FrameHeader {',
        '     /// Decode a header without copying the payload.',
        '-    pub fn decode(buf: &[u8]) -> Result<(Self, &[u8])> {',
        '-        let mut header = [0u8; HEADER_LEN];',
        '-        header.copy_from_slice(&buf[..HEADER_LEN]);',
        '+    pub fn decode(mut buf: BytesMut) -> Result<(Self, BytesMut)> {',
        '+        if buf.len() < HEADER_LEN {',
        '+            return Err(Error::ShortFrame);',
        '+        }',
        '+',
        '+        let header = buf.split_to(HEADER_LEN).freeze();',
        '         let kind = Kind::from_u8(header[0])?;',
        '         let len = u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize;',
        '+',
        '         Ok((',
        '             Self { kind, len },',
        '-            &buf[HEADER_LEN..],',
        '+            buf,',
        '         ))',
      ],
    },
  ],
});

const d131decode = diffFile({
  path: 'crates/nimbus-codec/src/decode.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -88,10 +88,13 @@ impl Decoder {',
      lines: [
        '             let payload = match frame.kind {',
        '                 Kind::Data => {',
        '-                    let copy = Bytes::copy_from_slice(&payload[..frame.len]);',
        '+                    // The frame owns its buffer; slicing hands ownership of',
        '+                    // the payload region to the stream without a memcpy.',
        '+                    let copy = payload.split_to(frame.len).freeze();',
        '                     StreamData::new(copy)',
        '                 }',
        '                 Kind::Ack => {',
        '-                    Ack::parse(&payload[..frame.len])?',
        '+                    Ack::parse(payload.split_to(frame.len).freeze())?',
        '                 }',
      ],
    },
  ],
});

const threads131: ReviewThread[] = [
  threadAt(d131frame, 'split_to(HEADER_LEN)', 'new', {
    id: 'th-131-1',
    comments: [
      rc(
        'c-131-1-1',
        'elena-k',
        'This is the copy we have been paying for. `split_to` + `freeze` keeps the allocation alive only as long as the payload — verified with the alloc profiler, ~26% fewer allocations in the codec bench.',
        ago({ days: 3, hours: 4 }),
      ),
    ],
    resolved: true,
    resolvedBy: 'kenji-s',
    resolvedAt: ago({ days: 3, hours: 2 }),
  }),
];

/* ------------------------------------------------------------------ */
/* #137 — io_uring experiment (closed)                                 */
/* ------------------------------------------------------------------ */

const d137bench = diffFile({
  path: 'benches/io_uring_send.rs',
  status: 'added',
  language: 'rust',
  hunks: [
    {
      header: '@@ -0,0 +1,34 @@',
      lines: [
        '+//! Throwaway benchmark: does io_uring beat epoll for the send path?',
        '+//! Run with `cargo bench --bench io_uring_send --features io-uring`.',
        '+',
        '+use std::time::Instant;',
        '+',
        '+fn main() {',
        '+    let iterations = 100_000;',
        '+    let started = Instant::now();',
        '+',
        '+    let mut ring = io_uring::IoUring::new(256).expect("ring");',
        '+    let mut completions = 0usize;',
        '+',
        '+    for _ in 0..iterations {',
        '+        let entry = opcode::Nop::new().build();',
        '+        unsafe {',
        '+            ring.submission()',
        '+                .push(&entry)',
        '+                .expect("submission queue full");',
        '+        }',
        '+',
        '+        ring.submit().expect("submit");',
        '+        ring.completion().next();',
        '+        completions += 1;',
        '+    }',
        '+',
        '+    let elapsed = started.elapsed();',
        '+    println!("{completions} completions in {elapsed:?}");',
        '+}',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* #141 — OTel spans on the transport poll loop                         */
/* ------------------------------------------------------------------ */

const d141poll = diffFile({
  path: 'crates/nimbus-transport/src/poll.rs',
  language: 'rust',
  hunks: [
    {
      header: '@@ -14,8 +14,12 @@ use crate::telemetry;',
      lines: [
        ' use crate::telemetry;',
        ' use crate::transport::{Transport, TransportEvent};',
        ' ',
        '+const POLL_SPAN: &str = "nimbus.transport.poll";',
        '+const SEND_SPAN: &str = "nimbus.transport.send";',
        '+',
        ' /// Drives a transport to completion.',
        ' pub struct PollLoop<T> {',
        '     transport: T,',
      ],
    },
    {
      header: '@@ -62,9 +66,20 @@ impl<T: Transport> PollLoop<T> {',
      lines: [
        '     pub fn poll(&mut self, cx: &mut Context<\'_>) -> Poll<Result<()>> {',
        '+        let _guard = telemetry::span(POLL_SPAN);',
        '+',
        '         match self.transport.poll_ready(cx) {',
        '             Poll::Pending => return Poll::Pending,',
        '             Poll::Ready(Err(error)) => return Poll::Ready(Err(error)),',
        '             Poll::Ready(Ok(())) => {}',
        '         }',
        ' ',
        '+        let send_guard = telemetry::span(SEND_SPAN);',
        '         let flushed = self.transport.poll_send(cx)?;',
        '+        send_guard.record("flushed", flushed as u8);',
        '+',
        '+        if flushed == 0 {',
        '+            telemetry::counter("nimbus_transport_idle_polls_total").inc();',
        '+        }',
        ' ',
        '         Poll::Ready(Ok(()))',
      ],
    },
  ],
});

const d141spans = diffFile({
  path: 'crates/nimbus-telemetry/src/spans.rs',
  status: 'added',
  language: 'rust',
  hunks: [
    {
      header: '@@ -0,0 +1,38 @@',
      lines: [
        '+//! Low-overhead span helpers used by the hot paths.',
        '+',
        '+use std::sync::atomic::{AtomicU64, Ordering};',
        '+',
        '+use tracing::{span, Level, Span};',
        '+',
        '+/// Enter a lightweight span. The guard closes it on drop.',
        '+pub fn span(name: &\'static str) -> SpanGuard {',
        '+    SpanGuard {',
        '+        span: span!(Level::TRACE, "transport", name),',
        '+    }',
        '+}',
        '+',
        '+pub struct SpanGuard {',
        '+    span: Span,',
        '+}',
        '+',
        '+impl SpanGuard {',
        '+    pub fn record(&self, key: &\'static str, value: u64) {',
        '+        self.span.record(key, value);',
        '+    }',
        '+}',
        '+',
        '+impl Drop for SpanGuard {',
        '+    fn drop(&mut self) {',
        '+        // tracing closes the span when the last handle is dropped.',
        '+    }',
        '+}',
        '+',
        '+/// A cheap monotonic counter for hot-path events.',
        '+pub struct Counter(AtomicU64);',
        '+',
        '+impl Counter {',
        '+    pub fn inc(&self) -> u64 {',
        '+        self.0.fetch_add(1, Ordering::Relaxed)',
        '+    }',
        '+}',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* #136 — transport trait architecture notes (merged)                  */
/* ------------------------------------------------------------------ */

const d136arch = diffFile({
  path: 'docs/architecture/transport.md',
  status: 'added',
  language: 'markdown',
  hunks: [
    {
      header: '@@ -0,0 +1,46 @@',
      lines: [
        '+# The transport trait',
        '+',
        '+`Transport` is the only seam between the sync engine and the network. It',
        '+exists so that QUIC, TCP and Unix sockets can be conformance-tested with',
        '+the same harness, and so downstream users can bring their own transport',
        '+without forking the core.',
        '+',
        '+## Lifecycle',
        '+',
        '+```rust',
        '+pub trait Transport {',
        '+    fn poll_ready(&mut self, cx: &mut Context<"_">) -> Poll<Result<()>>;',
        '+    fn poll_send(&mut self, cx: &mut Context<"_">) -> Poll<Result<usize>>;',
        '+    fn poll_recv(&mut self, cx: &mut Context<"_">) -> Poll<Result<Option<Frame>>>;',
        '+}',
        '+```',
        '+',
        '+`poll_ready` must be cheap: it is called on every wakeup and must not',
        '+block on a handshake. Work that can take longer than a poll belongs on',
        '+the transport runtime, reported through a wakeup.',
        '+',
        '+## Cancellation safety',
        '+',
        '+All three methods are cancel-safe. A poll that returns `Pending` may be',
        '+cancelled and called again; implementations must not commit state that',
        '+they cannot recover. This is what lets the engine drop a future mid-poll.',
        '+',
        '+## Conformance suite',
        '+',
        '+Every transport ships against `nimbus-transport-testkit`:',
        '+',
        '+1. `poll_ready` eventually becomes ready under a connected transport.',
        '+2. Interleaved send/recv round-trips preserve frame boundaries.',
        '+3. A cancelled `poll_recv` leaves the next frame intact.',
        '+4. Backpressure surfaces as `Pending`, never as a panic or a busy loop.',
        '+',
        '+QUIC additionally runs the migration tests in',
        '+`crates/nimbus-transport/tests/quic_migration.rs`.',
      ],
    },
  ],
});

const d136quic = diffFile({
  path: 'docs/transports/quic.md',
  language: 'markdown',
  hunks: [
    {
      header: '@@ -2,7 +2,9 @@',
      lines: [
        ' # QUIC transport',
        ' ',
        '-The QUIC transport implements the `Transport` trait over Quinn.',
        '+The QUIC transport implements the `Transport` trait over Quinn. Read',
        '+[the transport trait contract](../architecture/transport.md) before',
        '+changing the poll loop.',
        ' ',
        ' ## Configuration',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* #144 — tokio dependency bump (open, mergeable)                      */
/* ------------------------------------------------------------------ */

const d144toml = diffFile({
  path: 'Cargo.toml',
  language: 'toml',
  hunks: [
    {
      header: '@@ -24,7 +24,7 @@ members = [',
      lines: [
        ' [workspace.dependencies]',
        '-tokio = { version = "1.40.0", features = ["rt-multi-thread", "net", "time"] }',
        '+tokio = { version = "1.42.1", features = ["rt-multi-thread", "net", "time"] }',
        ' tokio-util = "0.7.12"',
        ' tracing = "0.1.41"',
        ' quinn = "0.11.5"',
      ],
    },
  ],
});

const d144lock = diffFile({
  path: 'Cargo.lock',
  status: 'modified',
  language: 'plain',
  hunks: [
    {
      header: '@@ -2841,7 +2841,7 @@ dependencies = [',
      lines: [
        ' [[package]]',
        ' name = "tokio"',
        '-version = "1.40.0"',
        '+version = "1.42.1"',
        ' source = "registry+https://github.com/rust-lang/crates.io-index"',
        ' checksum = "9f8f7a3d1b0c4e5a6f7d8e9c0b1a2f3e4d5c6b7a"',
      ],
    },
    {
      header: '@@ -2894,7 +2894,7 @@ dependencies = [',
      lines: [
        ' [[package]]',
        ' name = "tokio-util"',
        ' version = "0.7.12"',
        '-checksum = "0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b"',
        '+checksum = "7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d"',
        ' dependencies = [',
        '  "bytes",',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* orbit-ui #61 — layered elevation tokens                             */
/* ------------------------------------------------------------------ */

const d61tokens = diffFile({
  path: 'src/styles/tokens.css',
  language: 'css',
  hunks: [
    {
      header: '@@ -18,6 +18,12 @@',
      lines: [
        '   --space-4: 16px;',
        '   --space-6: 24px;',
        ' ',
        '+  /* Elevation layers: each step is a complete shadow recipe. */',
        '+  --elevation-raised: 0 1px 2px rgb(20 18 16 / 0.08);',
        '+  --elevation-overlay: 0 4px 12px rgb(20 18 16 / 0.1), 0 1px 3px rgb(20 18 16 / 0.06);',
        '+  --elevation-modal: 0 24px 64px rgb(20 18 16 / 0.18), 0 4px 16px rgb(20 18 16 / 0.08);',
        '+',
        '   --duration-fast: 120ms;',
        '   --duration-base: 180ms;',
      ],
    },
    {
      header: '@@ -42,6 +48,10 @@',
      lines: [
        '   --radius-lg: 12px;',
        '   --radius-pill: 999px;',
        ' ',
        '+  --surface-raised: var(--surface-1);',
        '+  --surface-overlay: var(--surface-2);',
        '+  --surface-modal: var(--surface-3);',
        '+',
        '   --focus-ring: 0 0 0 2px var(--surface-1), 0 0 0 4px var(--accent-9);',
      ],
    },
  ],
});

const d61elevation = diffFile({
  path: 'src/tokens/elevation.ts',
  status: 'added',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -0,0 +1,34 @@',
      lines: [
        '+/** Named elevation layers. Consumers never compose shadows by hand. */',
        '+export const elevation = {',
        '+  flat: { shadow: "none", zIndex: 0 },',
        '+  raised: { shadow: "var(--elevation-raised)", zIndex: 10 },',
        '+  overlay: { shadow: "var(--elevation-overlay)", zIndex: 40 },',
        '+  modal: { shadow: "var(--elevation-modal)", zIndex: 100 },',
        '+} as const;',
        '+',
        '+export type ElevationLayer = keyof typeof elevation;',
        '+',
        '+/** Layers that must not nest (an overlay inside a modal is a bug). */',
        '+export const exclusiveLayers: ElevationLayer[] = ["overlay", "modal"];',
        '+',
        '+export function elevationProps(layer: ElevationLayer) {',
        '+  const value = elevation[layer];',
        '+  return {',
        '+    "data-elevation": layer,',
        '+    style: {',
        '+      boxShadow: value.shadow,',
        '+      zIndex: value.zIndex,',
        '+    },',
        '+  };',
        '+}',
        '+',
        '+/** Motion must match the layer: high layers settle, they do not bounce. */',
        '+export function elevationMotion(layer: ElevationLayer) {',
        '+  return layer === "modal"',
        '+    ? { duration: 170, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }',
        '+    : { duration: 130, easing: "ease-out" };',
        '+}',
      ],
    },
  ],
});

const d61surface = diffFile({
  path: 'src/components/Surface/Surface.tsx',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -12,9 +12,15 @@ export interface SurfaceProps {',
      lines: [
        '   children: React.ReactNode;',
        '   /** Surface depth. Defaults to flat to keep pages quiet. */',
        '   layer?: ElevationLayer;',
        '+  /** Render as a different element (e.g. article for comment cards). */',
        '+  as?: "div" | "section" | "article" | "aside";',
        ' }',
        ' ',
        '-export function Surface({ children, layer = "flat" }: SurfaceProps) {',
        '-  return <div className={cx("surface", `surface--${layer}`)}>{children}</div>;',
        '+export function Surface({ children, layer = "flat", as: Tag = "div" }: SurfaceProps) {',
        '+  const { style, ...data } = elevationProps(layer);',
        '+  return (',
        '+    <Tag className={cx("surface", `surface--${layer}`)} style={style} {...data}>',
        '+      {children}',
        '+    </Tag>',
        '+  );',
        ' }',
      ],
    },
  ],
});

const d61motion = diffFile({
  path: 'docs/motion.md',
  language: 'markdown',
  hunks: [
    {
      header: '@@ -31,6 +31,14 @@ Overlay motion',
      lines: [
        ' | Layer | Duration | Easing |',
        ' | --- | --- | --- |',
        ' | Raised | 120–140ms | `ease-out` |',
        '-| Overlay | 180ms | `cubic-bezier(0.16, 1, 0.3, 1)` |',
        '+| Overlay | 170–190ms | `cubic-bezier(0.16, 1, 0.3, 1)` |',
        '+',
        '+High layers settle, they do not bounce. Matching the elevation token to the',
        '+easing is part of the token contract: `elevationMotion` derives both from the',
        '+layer, so a raised card cannot accidentally get modal motion.',
        '+',
        '+Under `prefers-reduced-motion: reduce` every layer collapses to a fade with no',
        '+transform and no overshoot.',
        ' ',
        ' ## Menu',
      ],
    },
  ],
});

const threads61: ReviewThread[] = [
  threadAt(d61tokens, '--elevation-overlay', 'new', {
    id: 'th-61-1',
    comments: [
      rc(
        'c-61-1-1',
        'martin-tondel',
        'Please keep the light-theme shadows as tokens too — hardcoding `rgb()` here means the light theme pays the same alpha and everything turns muddy. See how `--elevation-raised` is overridden under `[data-theme="light"]` in the proposal.',
        ago({ hours: 6, minutes: 30 }),
      ),
      rc(
        'c-61-1-2',
        'priya-d',
        'Good call. Both layers now have a light override with a ~40% lower alpha and a warm tint instead of pure black. The visual tests cover both themes now.',
        ago({ hours: 5, minutes: 40 }),
      ),
    ],
    resolved: true,
    resolvedBy: 'priya-d',
    resolvedAt: ago({ hours: 5, minutes: 36 }),
  }),
  threadAt(d61surface, 'elevationProps', 'new', {
    id: 'th-61-2',
    comments: [
      rc(
        'c-61-2-1',
        'martin-tondel',
        'The `exclusiveLayers` helper is exported but nothing calls it. Either wire it into a dev-only assertion in `Surface` or drop it — a token package with unused API surface is how this package got hard to reason about last quarter.',
        ago({ hours: 4, minutes: 15 }),
      ),
      rc(
        'c-61-2-2',
        'priya-d',
        'Fair. I wired a development assert into `Surface` so nesting an overlay inside a modal throws in dev and logs in production. Test added in `Surface.test.tsx`.',
        ago({ hours: 3, minutes: 10 }),
      ),
    ],
  }),
];

/* ------------------------------------------------------------------ */
/* orbit-ui #64 — popover focus restoration                            */
/* ------------------------------------------------------------------ */

const d64popover = diffFile({
  path: 'src/components/Popover/Popover.tsx',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -48,11 +48,16 @@ export function Popover({',
      lines: [
        '   const previouslyFocused = useRef<HTMLElement | null>(null);',
        ' ',
        '   useEffect(() => {',
        '-    if (open) setOpen(true);',
        '+    if (!open) {',
        '+      return;',
        '+    }',
        '+',
        '+    previouslyFocused.current = document.activeElement as HTMLElement | null;',
        '     return () => {',
        '-      setOpen(false);',
        '+      restoreFocus(previouslyFocused.current);',
        '     };',
        '   }, [open]);',
      ],
    },
  ],
});

const d64focus = diffFile({
  path: 'src/lib/focus.ts',
  status: 'added',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -0,0 +1,26 @@',
      lines: [
        '+/** Focus helpers shared by every overlay primitive. */',
        '+',
        '+/** Focus and return the element to the caller, or null when it is gone. */',
        '+export function restoreFocus(element: HTMLElement | null) {',
        '+  if (!element || !document.contains(element)) {',
        '+    return null;',
        '+  }',
        '+',
        '+  // The trigger may have re-rendered; prefer the current live node.',
        '+  const target = element.isConnected ? element : document.getElementById(element.id);',
        '+  if (!target) {',
        '+    return null;',
        '+  }',
        '+',
        '+  target.focus({ preventScroll: true });',
        '+  return target;',
        '+}',
        '+',
        '+/** Wrap focus inside a container, returning a cleanup function. */',
        '+export function trapFocus(container: HTMLElement) {',
        '+  return () => {',
        '+    container.dispatchEvent(new CustomEvent("focus-trap-release"));',
        '+  };',
        '+}',
      ],
    },
  ],
});

const threads64: ReviewThread[] = [
  threadAt(d64focus, 'document.contains(element)', 'new', {
    id: 'th-64-1',
    comments: [
      rc(
        'c-64-1-1',
        'priya-d',
        'The `document.contains` guard is exactly what we needed for async unmounts. Could you add a test where the trigger unmounts while the popover is open? That was the original regression.',
        ago({ hours: 8, minutes: 20 }),
      ),
      rc(
        'c-64-1-2',
        'martin-tondel',
        'Added `restores focus to trigger after async rerender` in `focus.test.tsx`. The test unmounts and remounts the trigger between open and close, and asserts focus lands on the new node.',
        ago({ hours: 7, minutes: 5 }),
      ),
    ],
    resolved: true,
    resolvedBy: 'martin-tondel',
    resolvedAt: ago({ hours: 6, minutes: 58 }),
  }),
];

/* ------------------------------------------------------------------ */
/* orbit-ui #58 — menu typeahead (merged)                              */
/* ------------------------------------------------------------------ */

const d58menu = diffFile({
  path: 'src/components/Menu/Menu.tsx',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -31,8 +31,14 @@ export function Menu({ items, ...rest }: MenuProps) {',
      lines: [
        '   const listRef = useRef<HTMLDivElement>(null);',
        '+  const { reset: resetTypeahead, query } = useTypeahead({',
        '+    items: items.map((item) => item.label),',
        '+    onMatch: (index) => focusItem(index),',
        '+  });',
        ' ',
        '   return (',
        '-    <div role="menu" ref={listRef} {...rest}>',
        '+    <div',
        '+      role="menu"',
        '+      ref={listRef}',
        '+      aria-label={query ? `Search: ${query}` : undefined}',
        '+      onKeyDown={(event) => resetTypeahead(event.key)}',
        '+      {...rest}',
        '+    >',
      ],
    },
  ],
});

const d58typeahead = diffFile({
  path: 'src/components/Menu/useTypeahead.ts',
  status: 'added',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -0,0 +1,31 @@',
      lines: [
        '+import { useCallback, useRef, useState } from "react";',
        '+',
        '+const RESET_MS = 550;',
        '+',
        '+/** Minimal typeahead: letters accumulate, matches wrap, resets on timeout. */',
        '+export function useTypeahead({ items, onMatch }: { items: string[]; onMatch: (index: number) => void }) {',
        '+  const [query, setQuery] = useState("");',
        '+  const timer = useRef<number>();',
        '+',
        '+  const reset = useCallback((key: string) => {',
        '+    window.clearTimeout(timer.current);',
        '+',
        '+    if (key.length !== 1 || key === " ") return;',
        '+',
        '+    const next = query + key.toLowerCase();',
        '+    const match = items.findIndex((item) => item.toLowerCase().startsWith(next));',
        '+',
        '+    if (match === -1) {',
        '+      setQuery("");',
        '+      return;',
        '+    }',
        '+',
        '+    setQuery(next);',
        '+    onMatch(match);',
        '+    timer.current = window.setTimeout(() => setQuery(""), RESET_MS);',
        '+  }, [items, onMatch, query]);',
        '+',
        '+  return { query, reset };',
        '+}',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* orbit-ui #59 — native popover refactor (closed)                     */
/* ------------------------------------------------------------------ */

const d59popover = diffFile({
  path: 'src/components/Popover/Popover.tsx',
  language: 'typescript',
  hunks: [
    {
      header: '@@ -1,12 +1,9 @@',
      lines: [
        '-import { useFloating, autoUpdate, offset, flip, shift } from "@floating-ui/react";',
        '+import { useId } from "react";',
        ' import { Portal } from "../Portal";',
        ' ',
        '-const { x, y, strategy, refs } = useFloating({',
        '-  placement,',
        '-  middleware: [offset(8), flip(), shift({ padding: 12 })],',
        '-  whileElementsMounted: autoUpdate,',
        '-});',
        '+const popoverId = useId();',
        '+// The native popover API gives us top-layer rendering and light dismiss',
        '+// without a positioning library.',
        ' ',
        ' export function Popover({ anchor, children, open }: PopoverProps) {',
        '-  return <Portal><div ref={refs.floating} style={{ position: strategy, top: y, left: x }}>{children}</div></Portal>;',
        '+  return <div popover="auto" id={popoverId} ref={anchor}>{children}</div>;',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* atlas #47 — burst ARM runner pool                                   */
/* ------------------------------------------------------------------ */

const d47runners = diffFile({
  path: 'infra/terraform/modules/runners/main.tf',
  language: 'hcl',
  hunks: [
    {
      header: '@@ -18,10 +18,22 @@ resource "aws_autoscaling_group" "runners" {',
      lines: [
        '   min_size         = var.min_runners',
        '-  max_size         = 24',
        '-  desired_capacity = 12',
        '+  max_size         = 48',
        '+  desired_capacity = var.burst_enabled ? 16 : 12',
        ' ',
        '-  instance_types = ["c6i.xlarge"]',
        '+  instance_types = var.arch == "arm64" ? ["c7g.xlarge", "c7i.xlarge"] : ["c6i.xlarge"]',
        '+',
        '+  dynamic "launch_template" {',
        '+    for_each = var.burst_enabled ? [1] : []',
        '+    content {',
        '+      id      = aws_launch_template.runner_burst[0].id',
        '+      version = "$Latest"',
        '+    }',
        '+  }',
        ' ',
        '   tag {',
      ],
    },
    {
      header: '@@ -42,7 +54,13 @@ resource "aws_autoscaling_group" "runners" {',
      lines: [
        '   lifecycle {',
        '     create_before_destroy = true',
        '+    # Burst capacity is spot-backed; never let Terraform fight the',
        '+    # autoscaler over desired capacity during a release window.',
        '+    ignore_changes = [desired_capacity]',
        '   }',
        ' ',
        '-  tags = local.common_tags',
        '+  tags = merge(local.common_tags, {',
        '+    "nimbus.dev/pool" = var.arch',
        '+    "nimbus.dev/burst" = tostring(var.burst_enabled)',
        '+  })',
      ],
    },
  ],
});

const d47matrix = diffFile({
  path: '.forge/workflows/release.yml',
  language: 'yaml',
  hunks: [
    {
      header: '@@ -31,8 +31,14 @@ jobs:',
      lines: [
        '   build:',
        '     runs-on: ${{ matrix.os }}',
        '     strategy:',
        '-      max-parallel: 12',
        '+      max-parallel: ${{ vars.RUNNER_BURST == "on" && 24 || 12 }}',
        '       matrix:',
        '         os: [linux-x64, linux-arm64, darwin-arm64]',
        '-        target: [musl, gnu]',
        '+        target: [musl, gnu]',
        '+    env:',
        '+      CARGO_INCREMENTAL: "0"',
        '+      RUSTFLAGS: "-C codegen-units=1"',
        ' ',
        '     steps:',
      ],
    },
  ],
});

const d47variables = diffFile({
  path: 'infra/terraform/envs/prod/variables.tf',
  language: 'hcl',
  hunks: [
    {
      header: '@@ -12,6 +12,10 @@ variable "runner_pool" {',
      lines: [
        ' variable "runner_pool" {',
        '   type = object({',
        '     min_runners   = number',
        '+    max_runners   = number',
        '+    burst_enabled = bool',
        '+    arch          = string',
        '   })',
        ' ',
        '   default = {',
      ],
    },
  ],
});

const threads47: ReviewThread[] = [
  threadAt(d47runners, 'ignore_changes = [desired_capacity]', 'new', {
    id: 'th-47-1',
    comments: [
      rc(
        'c-47-1-1',
        'noah-w',
        '`ignore_changes` on desired capacity means a bad autoscaler config silently drifts forever. Can we scope this to the burst window instead, or at least emit a drift alert when desired != applied?',
        ago({ hours: 4, minutes: 40 }),
      ),
      rc(
        'c-47-1-2',
        'rafael-m',
        'Agreed it is a sharp edge. There is a CloudWatch alarm on pending jobs and a weekly drift check that compares ASG desired capacity to the plan. I will link both in the module README before this merges.',
        ago({ hours: 3, minutes: 12 }),
      ),
    ],
  }),
];

/* ------------------------------------------------------------------ */
/* atlas #41 — DNS resolver pin (merged)                               */
/* ------------------------------------------------------------------ */

const d41dns = diffFile({
  path: 'infra/terraform/modules/dns/main.tf',
  language: 'hcl',
  hunks: [
    {
      header: '@@ -22,7 +22,12 @@ resource "aws_route53_resolver_rule" "forward" {',
      lines: [
        '   rule_type            = "FORWARD"',
        '   domain_name          = "internal.nimbus.dev"',
        '-  resolver_endpoint_id = aws_route53_resolver_endpoint.outbound.id',
        '+  # Pin eu-north-1 to the resolver pair that survived the 12 Dec',
        '+  # upstream timeout; the shared endpoint routed to the failing AZ.',
        '+  resolver_endpoint_id = var.pinned_resolver_endpoint_id',
        '+',
        '+  target_ip {',
        '+    ip = "10.42.0.10"',
        '+  }',
        ' ',
        '   tags = local.tags',
      ],
    },
  ],
});

const d41probes = diffFile({
  path: 'infra/terraform/modules/observability/probes.tf',
  status: 'added',
  language: 'hcl',
  hunks: [
    {
      header: '@@ -0,0 +1,21 @@',
      lines: [
        '+resource "aws_route53_health_check" "dns_forwarder" {',
        '+  fqdn              = "resolver-probe.internal.nimbus.dev"',
        '+  port              = 53',
        '+  type              = "TCP"',
        '+  request_interval  = 30',
        '+  failure_threshold = 2',
        '+',
        '+  tags = merge(local.tags, {',
        '+    Name = "dns-forwarder-probe"',
        '+  })',
        '+}',
        '+',
        '+resource "aws_cloudwatch_metric_alarm" "dns_forwarder_down" {',
        '+  alarm_name          = "eu-north-1-dns-forwarder-down"',
        '+  comparison_operator = "LessThanThreshold"',
        '+  evaluation_periods  = 2',
        '+  threshold           = 1',
        '+  alarm_description   = "Resolver probe failed twice in a row; page on-call."',
        '+  namespace           = "AWS/Route53"',
        '+  metric_name         = "HealthCheckStatus"',
        '+}',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* atlas #45 — pin ArgoCD revisions (draft)                            */
/* ------------------------------------------------------------------ */

const d45argocd = diffFile({
  path: 'infra/argocd/apps.yaml',
  language: 'yaml',
  hunks: [
    {
      header: '@@ -58,9 +58,12 @@ spec:',
      lines: [
        '   applicationSet:',
        '     generators:',
        '       - list:',
        '           elements:',
        '-            - name: api',
        '-              revision: main',
        '+            - name: api',
        '+              revision: release-2026.12.11',
        '+              syncPolicy: manual',
        '             - name: worker',
        '-              revision: main',
        '+              revision: release-2026.12.11',
        '+              syncPolicy: manual',
        ' ',
        '   template:',
      ],
    },
  ],
});

/* ------------------------------------------------------------------ */
/* Pull request fixtures                                               */
/* ------------------------------------------------------------------ */

export const pullRequests: PullRequest[] = [
  /* --------------------------- nimbus ---------------------------- */
  pr({
    number: 142,
    repoId: 'nimbus',
    title: 'transport: implement QUIC connection migration + 0-RTT resumption',
    body: `## Summary

Adds connection migration and optional 0-RTT resumption to the QUIC transport.

A client that rebinds its local address (Wi-Fi → cellular, or a symmetric NAT) now keeps
its session instead of reconnecting. The scheduler validates the candidate path with a
challenge/response probe before rebinding, so packets are never sent into a black hole.

- \`MigrationState\` state machine with a 3 s validation window and a bounded probe buffer
- Migration is triggered from the transport poll loop, not from the connection future
- \`early_data\` is **opt-in per listener** and rejects non-idempotent streams
- New metrics: \`nimbus_quic_migration_total\`, \`nimbus_quic_migration_probe_backlog\`,
  \`nimbus_quic_early_data_rejected_total\`

## Why now

Issue #214 reproduces an 8 s stall behind a symmetric NAT. On this branch migration
completes in 240 ms in the same harness, with no packet loss on the old path.

## Benchmarks

| scenario | main | this branch |
| --- | --- | --- |
| NAT rebind, 0% loss | 8.1 s stall | 240 ms |
| NAT rebind, 1% loss | reset | 410 ms |
| 0-RTT resume, warm handshake | — | 38 ms |

## Test plan

- [x] \`cargo test -p nimbus-transport --features quic\`
- [x] \`cargo clippy --workspace --all-targets -- -D warnings\`
- [x] 30-minute chaos run with continuous rebinds (0 lost application frames)
- [ ] Nightly bench on \`main\` (runs after merge)

## Notes for review

The interesting decisions are the probe buffer bound in \`connection.rs\` and the
per-listener early-data opt-in in \`config.rs\`. The migration state machine is
deliberately separate from the connection future so a cancelled poll cannot strand a
half-validated path.`,
    state: 'open',
    author: 'kenji-s',
    createdAt: ago({ hours: 6, minutes: 10 }),
    updatedAt: ago({ minutes: 6 }),
    baseRef: 'main',
    headRef: 'feat/quic-transport',
    baseSha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
    headSha: '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06',
    labels: labels('transport', 'performance', 'needs-review'),
    reviewers: [
      reviewer('elena-k', 'approved', ago({ hours: 3, minutes: 5 })),
      reviewer('martin-tondel', 'pending'),
      reviewer('noah-w', 'commented', ago({ hours: 5, minutes: 18 })),
    ],
    assignees: ['kenji-s', 'martin-tondel'],
    milestone: 'v0.5.0',
    linkedIssues: [214],
    comments: [
      tl('tl-142-1', 'opened', 'kenji-s', ago({ hours: 6, minutes: 10 })),
      tl('tl-142-2', 'review_requested', 'kenji-s', ago({ hours: 6, minutes: 9 }), {
        meta: 'martin-tondel',
      }),
      tl('tl-142-3', 'labeled', 'kenji-s', ago({ hours: 6, minutes: 8 }), {
        meta: 'transport',
      }),
      tl('tl-142-4', 'comment', 'elena-k', ago({ hours: 5, minutes: 30 }), {
        body: `Read the migration state machine first — it is the calmest version of this I have reviewed. One question on the probe backlog in a thread, and a docs nit.\n\nI ran the 30-minute chaos profile locally: 61 rebinds, zero application frames lost, and the old path carried traffic until the probe confirmed. That is the behaviour we want.`,
        reactions: [
          { emoji: '🚀', count: 3 },
          { emoji: '👀', count: 1 },
        ],
      }),
      tl('tl-142-5', 'review', 'elena-k', ago({ hours: 3, minutes: 5 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'Approving on the force-pushed head. The one open thread is a suggestion, not a blocker.',
      }),
      tl('tl-142-6', 'commit', 'kenji-s', ago({ hours: 2, minutes: 58 }), {
        commitSha: '90c4e7b12d6f8a35c0e91b47d2a5f8c63e1b90d7',
        commitMessage: 'config: make 0-RTT resumption opt-in per listener',
      }),
      tl('tl-142-7', 'comment', 'lena-h', ago({ hours: 1, minutes: 20 }), {
        body: `Security review note: the replay window is now documented, but I want the listener flag to be the *only* way to enable 0-RTT — no transport-wide fallback. Left the detail in the docs thread.\n\nWith that, this no longer blocks security review from my side.`,
        reactions: [{ emoji: '❤️', count: 2 }],
      }),
      tl('tl-142-8', 'head_ref_force_pushed', 'kenji-s', ago({ minutes: 38 }), {
        meta: 'feat/quic-transport · 9b3f5c2',
      }),
      tl('tl-142-9', 'comment', 'noah-w', ago({ minutes: 12 }), {
        body: 'Re-ran the chaos profile on the force-pushed head: 44 rebinds over 20 minutes, p99 migration 310 ms, no lost frames. The new probe-backlog metric is in the dashboard draft. 🎉',
        reactions: [{ emoji: '🎉', count: 2 }],
      }),
      tl('tl-142-10', 'assigned', 'kenji-s', ago({ minutes: 8 }), {
        meta: 'martin-tondel',
      }),
    ],
    reviewThreads: threads142,
    checks: [
      checkRun('chk-142-linux', 'cargo test (linux)', 'CI', 'completed', '8m 12s', {
        conclusion: 'success',
        description: '5,412 tests passed',
        startedAt: ago({ hours: 1, minutes: 51 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1848',
        steps: [
          { name: 'Checkout', status: 'done', duration: '4s' },
          { name: 'Set up Rust toolchain', status: 'done', duration: '22s' },
          { name: 'cargo test --workspace', status: 'done', duration: '7m 31s' },
          { name: 'Upload test artifacts', status: 'done', duration: '15s' },
        ],
      }),
      checkRun('chk-142-macos', 'cargo test (macos)', 'CI', 'completed', '11m 04s', {
        conclusion: 'success',
        description: '5,412 tests passed',
        startedAt: ago({ hours: 1, minutes: 51 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1848',
      }),
      checkRun('chk-142-clippy', 'clippy', 'CI', 'completed', '2m 31s', {
        conclusion: 'success',
        description: 'No warnings',
        startedAt: ago({ hours: 1, minutes: 48 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1848',
      }),
      checkRun('chk-142-deny', 'cargo deny', 'CI', 'completed', '41s', {
        conclusion: 'success',
        description: 'License and advisory checks passed',
        startedAt: ago({ hours: 1, minutes: 47 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1848',
      }),
      checkRun('chk-142-bench', 'Bench / quic throughput', 'Benchmarks', 'completed', '—', {
        conclusion: 'skipped',
        description: 'Nightly-only benchmark; skipped on pull requests.',
        startedAt: ago({ hours: 1, minutes: 46 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1848',
      }),
    ],
    diff: [d142connection, d142mod, d142migration, d142config, d142docs, d142tests],
    commits: [
      commit(
        'b41f0d7e9c2a3b6e8f10d4a7c5e2b9183d6f0a24',
        'transport: add path validation state machine for connection migration',
        'kenji-s',
        ago({ hours: 5, minutes: 2 }),
        { additions: 142, deletions: 31, filesChanged: 3 },
      ),
      commit(
        '6e2c8a41d9f0b3579e64c2d81a5f7b30c9e48d12',
        'transport: wire migration into session poll loop',
        'kenji-s',
        ago({ hours: 4, minutes: 15 }),
        { additions: 88, deletions: 24, filesChanged: 2 },
      ),
      commit(
        '1a7d5c3f80e2b694d17a4c05f8b3e29d6a0c7f41',
        'config: make 0-RTT resumption opt-in per listener',
        'kenji-s',
        ago({ hours: 3, minutes: 40 }),
        { additions: 46, deletions: 9, filesChanged: 2 },
      ),
      commit(
        '90c4e7b12d6f8a35c0e91b47d2a5f8c63e1b90d7',
        'docs: document QUIC migration and early data tradeoffs',
        'kenji-s',
        ago({ hours: 2, minutes: 58 }),
        { additions: 61, deletions: 4, filesChanged: 1 },
      ),
      commit(
        '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06',
        'tests: cover NAT rebinding and migration timeout',
        'kenji-s',
        ago({ minutes: 38 }),
        { additions: 62, deletions: 0, filesChanged: 1, verified: true },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 139,
    repoId: 'nimbus',
    title: "fix(raft): don't step down during partition heal",
    body: `## Problem

Since the read-index change in v0.4.2 a leader can step down in the middle of a partition
heal. We saw this at 14:02: the old leader handed off to a node with a stale log, and the
heal then stalled for 11 seconds before a second election completed.

Root cause: \`should_step_down\` only looks at the quorum contact timestamp. During a heal
we intentionally hold the leader role while the partition merges, so the check needs to
be aware of the heal state.

## Fix

- \`should_step_down\` returns \`false\` while a heal is in progress and has not exceeded its ceiling
- The election timer defers its deadline instead of campaigning during a heal
- Added a regression test with a 5-node cluster and a minority partition

## Test plan

- [x] \`cargo test -p nimbus-consensus\`
- [x] Reproduced the 14:02 timeline in the test harness
- [ ] Soak on staging after review

Fixes the regression reported in #214's incident thread.`,
    state: 'open',
    author: 'elena-k',
    createdAt: ago({ hours: 9, minutes: 30 }),
    updatedAt: ago({ hours: 2, minutes: 41 }),
    baseRef: 'main',
    headRef: 'fix/raft-partition-heal',
    baseSha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
    headSha: 'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11',
    labels: labels('bug', 'needs-review'),
    reviewers: [
      reviewer('elena-k', 'changes_requested', ago({ hours: 3, minutes: 5 })),
      reviewer('rafael-m', 'pending'),
    ],
    assignees: ['elena-k', 'noah-w'],
    milestone: 'v0.4.3',
    comments: [
      tl('tl-139-1', 'opened', 'elena-k', ago({ hours: 9, minutes: 30 })),
      tl('tl-139-2', 'comment', 'noah-w', ago({ hours: 6, minutes: 40 }), {
        body: 'Checked this against the incident timeline: the leader held for 11 s with no quorum contact, which matches the unbounded deferral. The ceiling you mention in the review thread is the missing piece.',
        reactions: [{ emoji: '👍', count: 2 }],
      }),
      tl('tl-139-3', 'review', 'elena-k', ago({ hours: 3, minutes: 5 }), {
        reviewState: 'changes_requested',
        reviewSummary: 'Requested changes',
        body: 'One blocking issue: the heal deferral is unbounded. See the thread on `election.rs`. Everything else reads correctly.',
      }),
      tl('tl-139-4', 'commit', 'elena-k', ago({ hours: 2, minutes: 41 }), {
        commitSha: 'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11',
        commitMessage: 'raft: bound partition-heal leader deferral to two election timeouts',
      }),
    ],
    reviewThreads: threads139,
    checks: [
      checkRun('chk-139-clippy', 'clippy', 'CI', 'completed', '2m 18s', {
        conclusion: 'success',
        description: 'No warnings',
        startedAt: ago({ hours: 2, minutes: 39 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1847',
      }),
      checkRun('chk-139-linux', 'cargo test (linux)', 'CI', 'completed', '6m 44s', {
        conclusion: 'failure',
        description: '2 tests failed · partition_heal.rs:23',
        startedAt: ago({ hours: 2, minutes: 39 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1847',
        steps: [
          { name: 'Checkout', status: 'done', duration: '4s' },
          { name: 'Set up Rust toolchain', status: 'done', duration: '21s' },
          { name: 'cargo test -p nimbus-consensus', status: 'done', duration: '6m 02s' },
          { name: 'Upload test artifacts', status: 'done', duration: '11s' },
        ],
      }),
      checkRun('chk-139-macos', 'cargo test (macos)', 'CI', 'completed', '9m 27s', {
        conclusion: 'failure',
        description: '2 tests failed · partition_heal.rs:23',
        startedAt: ago({ hours: 2, minutes: 39 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1847',
      }),
    ],
    diff: [d139state, d139election, d139test],
    commits: [
      commit(
        'a71c3f90e2b846d5c07a19f2b6e43d8a5c0f71e3',
        'raft: hold leader role while a partition heal is in progress',
        'elena-k',
        ago({ hours: 8, minutes: 12 }),
        { additions: 34, deletions: 12, filesChanged: 2 },
      ),
      commit(
        'e2a6c90f4b13d7850c9a2e61f8db3745a0c95e11',
        'raft: bound partition-heal leader deferral to two election timeouts',
        'elena-k',
        ago({ hours: 2, minutes: 41 }),
        { additions: 41, deletions: 0, filesChanged: 3 },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 131,
    repoId: 'nimbus',
    title: 'perf(codec): zero-copy frame decoding',
    body: `## What

\`FrameHeader::decode\` now consumes a \`BytesMut\` and splits the header and payload
regions instead of copying both into fresh allocations. The stream layer takes ownership
of the payload slice, so a decoded data frame is one allocation instead of three.

## Numbers

\`\`\`
codec/encode/decode/1KiB   -26.4% allocs   -18.1% time
codec/encode/decode/64KiB  -31.2% allocs   -22.7% time
\`\`\`

Measured with the \`alloc-prof\` feature on the codec bench, 10k iterations, p50 of 7 runs.

## Risk

The decoder now owns its buffer; every caller that held a borrow has been updated. The
fuzz corpus from v0.4.1 still passes, including the truncated-header case.`,
    state: 'merged',
    author: 'kenji-s',
    createdAt: ago({ days: 4, hours: 2 }),
    updatedAt: ago({ days: 2, hours: 5 }),
    closedAt: ago({ days: 2, hours: 5 }),
    mergedAt: ago({ days: 2, hours: 5 }),
    mergedBy: 'elena-k',
    mergeStrategy: 'squash',
    baseRef: 'main',
    headRef: 'perf/zero-copy-codec',
    baseSha: 'c71d30a84b6e92f1507ab3c8d9e245f16b0ac783',
    headSha: '0f3b28d95a7c41e6b0892d3f7c15a4e90d6b21f8',
    labels: labels('performance'),
    reviewers: [reviewer('elena-k', 'approved', ago({ days: 2, hours: 8 }))],
    assignees: ['kenji-s'],
    milestone: 'v0.4.2',
    comments: [
      tl('tl-131-1', 'opened', 'kenji-s', ago({ days: 4, hours: 2 })),
      tl('tl-131-2', 'review', 'elena-k', ago({ days: 2, hours: 8 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'Alloc profile matches the claim, and the fuzz corpus is unchanged. Ship it.',
      }),
      tl('tl-131-3', 'merged', 'elena-k', ago({ days: 2, hours: 5 }), {
        meta: 'Squashed and merged into main',
      }),
    ],
    reviewThreads: threads131,
    checks: [
      checkRun('chk-131-linux', 'cargo test (linux)', 'CI', 'completed', '7m 58s', {
        conclusion: 'success',
        startedAt: ago({ days: 2, hours: 10 }),
      }),
      checkRun('chk-131-fuzz', 'fuzz / decode', 'Fuzzing', 'completed', '22m 06s', {
        conclusion: 'success',
        description: 'No new coverage findings',
        startedAt: ago({ days: 2, hours: 15 }),
      }),
    ],
    diff: [d131frame, d131decode],
    commits: [
      commit(
        '6d3e1c8a94f07b52e0a6d13c8f74b295e0a1c63d',
        'codec: decode frames from an owned buffer',
        'kenji-s',
        ago({ days: 3, hours: 20 }),
        { additions: 64, deletions: 58, filesChanged: 2 },
      ),
      commit(
        '0f3b28d95a7c41e6b0892d3f7c15a4e90d6b21f8',
        'codec: add truncated-header regression test',
        'kenji-s',
        ago({ days: 3, hours: 2 }),
        { additions: 19, deletions: 0, filesChanged: 1, verified: true },
      ),
    ],
  }),
  pr({
    number: 137,
    repoId: 'nimbus',
    title: 'experiment: io_uring send path',
    body: `Draft experiment from the transport offsite. Wraps the send path in \`io_uring\`
to see whether we can shave syscalls off the hot loop.

**Result: no.** The ring setup costs dominate at our packet sizes and the epoll path
wins by 9–14% once you account for completions on a separate thread. Parking this so the
benchmark is recorded; not proposing we merge it.`,
    state: 'closed',
    author: 'noah-w',
    createdAt: ago({ days: 6 }),
    updatedAt: ago({ days: 5 }),
    closedAt: ago({ days: 5 }),
    baseRef: 'main',
    headRef: 'experiment/io-uring-send',
    baseSha: 'c71d30a84b6e92f1507ab3c8d9e245f16b0ac783',
    headSha: '3c90a1f7b26d48e05c9a13f2d7b86014e9a2c530',
    labels: labels('performance'),
    reviewers: [reviewer('elena-k', 'commented', ago({ days: 5, hours: 2 }))],
    assignees: ['noah-w'],
    comments: [
      tl('tl-137-1', 'opened', 'noah-w', ago({ days: 6 })),
      tl('tl-137-2', 'comment', 'elena-k', ago({ days: 5, hours: 4 }), {
        body: 'Useful negative result — thank you for writing it down instead of resurrecting it in six months. The completion-thread overhead is the part I would have underestimated too.',
      }),
      tl('tl-137-3', 'closed', 'noah-w', ago({ days: 5 }), {
        meta: 'Closed without merging',
      }),
    ],
    checks: [],
    diff: [d137bench],
    commits: [
      commit(
        '3c90a1f7b26d48e05c9a13f2d7b86014e9a2c530',
        'bench: io_uring send loop (experiment)',
        'noah-w',
        ago({ days: 6 }),
        { additions: 34, deletions: 0, filesChanged: 1 },
      ),
    ],
  }),
  pr({
    number: 141,
    repoId: 'nimbus',
    title: 'chore(otel): instrument the transport poll loop',
    body: `Adds spans around \`PollLoop::poll\` and \`poll_send\`, plus a counter for idle
polls. The goal is to make "the loop is busy but nothing is being sent" diagnosable
without attaching a profiler.

- \`nimbus.transport.poll\` span wraps each loop tick
- \`nimbus.transport.send\` span records flushed frame count
- \`nimbus_transport_idle_polls_total\` counter

Overhead measured at ~1.4% on the send micro-bench, which is inside our noise floor.`,
    state: 'open',
    author: 'noah-w',
    createdAt: ago({ hours: 8, minutes: 50 }),
    updatedAt: ago({ hours: 2, minutes: 14 }),
    baseRef: 'main',
    headRef: 'chore/otel-spans',
    baseSha: 'a44b7d10c9e235f68ab0471d3c5f9e820cd617af',
    headSha: 'a44b7d10c9e235f68ab0471d3c5f9e820cd617af',
    labels: labels('observability', 'performance'),
    reviewers: [
      reviewer('elena-k', 'pending'),
      reviewer('martin-tondel', 'commented', ago({ hours: 3, minutes: 30 })),
    ],
    assignees: ['noah-w'],
    comments: [
      tl('tl-141-1', 'opened', 'noah-w', ago({ hours: 8, minutes: 50 })),
      tl('tl-141-2', 'review_requested', 'noah-w', ago({ hours: 8, minutes: 49 }), {
        meta: 'elena-k',
      }),
      tl('tl-141-3', 'review', 'martin-tondel', ago({ hours: 3, minutes: 30 }), {
        reviewState: 'commented',
        reviewSummary: 'Left a comment',
        body: 'The span names look right. Please make sure the guard cannot be held across an `.await` in the send path — trace spans that span suspension points make flame graphs lie.',
      }),
    ],
    checks: [
      checkRun('chk-141-linux', 'cargo test (linux)', 'CI', 'completed', '8m 03s', {
        conclusion: 'success',
        startedAt: ago({ hours: 1, minutes: 20 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1849',
      }),
      checkRun('chk-141-clippy', 'clippy', 'CI', 'completed', '2m 26s', {
        conclusion: 'success',
        startedAt: ago({ hours: 1, minutes: 19 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1849',
      }),
      checkRun('chk-141-bench', 'Bench / transport poll overhead', 'Benchmarks', 'in_progress', '—', {
        description: 'Running for 3m 41s · baseline comparison',
        startedAt: ago({ minutes: 4 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions/runs/run-1849',
      }),
    ],
    diff: [d141poll, d141spans],
    commits: [
      commit(
        'f6c12b8d47e093a5c8e24f01b7d6a359e8c4f021',
        'otel: instrument transport poll loop',
        'noah-w',
        ago({ hours: 6, minutes: 20 }),
        { additions: 67, deletions: 3, filesChanged: 2 },
      ),
      commit(
        'a44b7d10c9e235f68ab0471d3c5f9e820cd617af',
        'otel: add idle-poll counter',
        'noah-w',
        ago({ hours: 5, minutes: 2 }),
        { additions: 14, deletions: 1, filesChanged: 1, verified: true },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 136,
    repoId: 'nimbus',
    title: 'docs: architecture notes for the transport trait',
    body: `Writes down the contract behind \`Transport\` — lifecycle, cancellation safety and
the conformance suite — and links it from the QUIC page. This is the doc we kept
re-explaining in reviews; better to have one canonical place.

No code changes. Fixes #203 (the good-first-issue doc task).`,
    state: 'merged',
    author: 'priya-d',
    createdAt: ago({ days: 10 }),
    updatedAt: ago({ days: 9 }),
    closedAt: ago({ days: 9 }),
    mergedAt: ago({ days: 9 }),
    mergedBy: 'elena-k',
    mergeStrategy: 'rebase',
    baseRef: 'main',
    headRef: 'docs/transport-contract',
    baseSha: '86b2e1cd90a47f365be1c082a6d9f7e34b5c2081',
    headSha: '4d8a2f61c0b79e35a12d8c04f6b3e97d5c2a8013',
    labels: labels('docs', 'good first issue'),
    reviewers: [reviewer('elena-k', 'approved', ago({ days: 9, hours: 6 }))],
    assignees: ['priya-d'],
    milestone: 'v0.4.2',
    linkedIssues: [203],
    comments: [
      tl('tl-136-1', 'opened', 'priya-d', ago({ days: 10 })),
      tl('tl-136-2', 'review', 'elena-k', ago({ days: 9, hours: 6 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'Clear and accurate. The cancellation-safety section is the part I hope people read twice.',
      }),
      tl('tl-136-3', 'merged', 'elena-k', ago({ days: 9 }), {
        meta: 'Rebased and merged into main',
      }),
    ],
    checks: [
      checkRun('chk-136-docs', 'docs / build', 'Docs', 'completed', '1m 12s', {
        conclusion: 'success',
        description: 'No broken links',
        startedAt: ago({ days: 9, hours: 7 }),
      }),
    ],
    diff: [d136arch, d136quic],
    commits: [
      commit(
        '4d8a2f61c0b79e35a12d8c04f6b3e97d5c2a8013',
        'docs: describe the transport trait contract',
        'priya-d',
        ago({ days: 9, hours: 12 }),
        { additions: 46, deletions: 0, filesChanged: 1 },
      ),
      commit(
        'bd71e4c029a6f83d5c0b19e7a2f648d03e9b2c15',
        'docs: link the contract from the QUIC page',
        'priya-d',
        ago({ days: 9, hours: 10 }),
        { additions: 4, deletions: 2, filesChanged: 1 },
      ),
    ],
  }),
  pr({
    number: 144,
    repoId: 'nimbus',
    title: 'chore(deps): bump tokio from 1.40.0 to 1.42.1',
    body: `Bumps [tokio](https://crates.io/crates/tokio) from 1.40.0 to 1.42.1.

**Release notes**

- 1.41: \`JoinSet::try_join_next\`, faster \`select!\` in hot loops
- 1.42: runtime metrics stabilisation, fixes a rare missed-wakeup bug in \`Notify\`

**Compatibility**

- [x] \`cargo check --workspace --all-targets\`
- [x] \`cargo test --workspace\` (all 5,412 tests)
- [x] no new public API usage required

The lockfile churn is limited to \`tokio\` and its direct dependencies.`,
    state: 'open',
    author: 'dependabot',
    createdAt: ago({ hours: 3, minutes: 20 }),
    updatedAt: ago({ hours: 1, minutes: 6 }),
    baseRef: 'main',
    headRef: 'dependabot/cargo/tokio-1.42.1',
    baseSha: '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
    headSha: '8e5a0c31d9f47b26a80e3c1f5d9b7a24e6c01f38',
    labels: labels('dependencies'),
    reviewers: [reviewer('elena-k', 'approved', ago({ hours: 2, minutes: 10 }))],
    assignees: ['elena-k'],
    comments: [
      tl('tl-144-1', 'opened', 'dependabot', ago({ hours: 3, minutes: 20 })),
      tl('tl-144-2', 'review', 'elena-k', ago({ hours: 2, minutes: 10 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'CI is green and the missed-wakeup fix is worth having. Merging after the #142 window so we can bisect cleanly if the transport bench moves.',
      }),
    ],
    checks: [
      checkRun('chk-144-linux', 'cargo test (linux)', 'CI', 'completed', '8m 44s', {
        conclusion: 'success',
        startedAt: ago({ hours: 2, minutes: 58 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions',
      }),
      checkRun('chk-144-macos', 'cargo test (macos)', 'CI', 'completed', '11m 32s', {
        conclusion: 'success',
        startedAt: ago({ hours: 2, minutes: 58 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions',
      }),
      checkRun('chk-144-clippy', 'clippy', 'CI', 'completed', '2m 22s', {
        conclusion: 'success',
        startedAt: ago({ hours: 2, minutes: 57 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions',
      }),
      checkRun('chk-144-deny', 'cargo deny', 'CI', 'completed', '39s', {
        conclusion: 'success',
        description: 'No new advisories',
        startedAt: ago({ hours: 2, minutes: 56 }),
        detailsUrl: '/repos/nimbus-labs/nimbus/actions',
      }),
    ],
    diff: [d144toml, d144lock],
    commits: [
      commit(
        '8e5a0c31d9f47b26a80e3c1f5d9b7a24e6c01f38',
        'chore(deps): bump tokio from 1.40.0 to 1.42.1',
        'dependabot',
        ago({ hours: 3, minutes: 20 }),
        { additions: 9, deletions: 9, filesChanged: 2 },
      ),
    ],
    generatedFiles: ['Cargo.lock'],
    mergeable: true,
    mergeableState: 'clean',
  }),

  /* -------------------------- orbit-ui --------------------------- */
  pr({
    number: 61,
    repoId: 'orbit-ui',
    title: 'feat(tokens): layered elevation tokens',
    body: `## Summary

Replaces the ad-hoc shadow values with four named elevation layers and exposes them
through \`Surface\`. This is the token half of the "layered light" direction we agreed on
in the design review; the component half is \`Surface\` now accepting \`layer\`.

- \`--elevation-raised\`, \`--elevation-overlay\`, \`--elevation-modal\` (with light-theme overrides)
- \`elevation\` token map in \`src/tokens/elevation.ts\`
- \`Surface\` renders a layer and guards exclusive nesting in development
- Motion for high layers settles instead of bouncing

## Migration

\`\`\`diff
- <div className="shadow-lg">
+ <Surface layer="overlay">
\`\`\`

Existing \`shadow-*\` utilities stay as aliases for one minor release.

## Visual check

- [x] Light and dark screenshots for Surface, Menu, Dialog
- [ ] Chromatic baselines need approval — see the failed check
- [x] Reduced-motion pass`,
    state: 'open',
    author: 'priya-d',
    createdAt: ago({ days: 1, hours: 3 }),
    updatedAt: ago({ hours: 2, minutes: 14 }),
    baseRef: 'main',
    headRef: 'design/token-v2',
    baseSha: 'b0d18e5a2c74f39608ad91e4c7b53f02a6d8e714',
    headSha: 'c9a72f013b8e45d6902f1c7a53e8b04d9f2a6c31',
    labels: labels('design-system', 'a11y', 'needs-review'),
    reviewers: [
      reviewer('elena-k', 'approved', ago({ days: 1, hours: 1 })),
      reviewer('martin-tondel', 'pending'),
    ],
    assignees: ['priya-d'],
    milestone: 'v2.4.0',
    comments: [
      tl('tl-61-1', 'opened', 'priya-d', ago({ days: 1, hours: 3 })),
      tl('tl-61-2', 'review_requested', 'priya-d', ago({ days: 1, hours: 2 }), {
        meta: 'martin-tondel',
      }),
      tl('tl-61-3', 'comment', 'elena-k', ago({ hours: 20 }), {
        body: 'The light-theme override numbers look right on the screenshots. The only thing I would add is a note in the migration section that `shadow-*` aliases are going away in 2.5, not 2.4.',
        reactions: [{ emoji: '👍', count: 1 }],
      }),
      tl('tl-61-4', 'review', 'elena-k', ago({ days: 1, hours: 1 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'Tokens are the right shape and the Surface API is a strict improvement. Chromatic baselines are expected to fail until we approve them.',
      }),
      tl('tl-61-5', 'commit', 'priya-d', ago({ hours: 3, minutes: 40 }), {
        commitSha: 'c9a72f013b8e45d6902f1c7a53e8b04d9f2a6c31',
        commitMessage: 'tokens: keep shadow aliases through 2.4',
      }),
      tl('tl-61-6', 'comment', 'noah-w', ago({ hours: 2, minutes: 14 }), {
        body: 'The failed check is just three Chromatic snapshots waiting for approval. Baselines are linked in the check detail; I am not going to approve them for you. 🙂',
        reactions: [{ emoji: '😄', count: 1 }],
      }),
    ],
    reviewThreads: threads61,
    checks: [
      checkRun('chk-61-unit', 'Components / unit', 'CI', 'completed', '1m 46s', {
        conclusion: 'success',
        description: '842 tests passed',
        startedAt: ago({ hours: 3, minutes: 35 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2214',
      }),
      checkRun('chk-61-types', 'Typecheck', 'CI', 'completed', '58s', {
        conclusion: 'success',
        startedAt: ago({ hours: 3, minutes: 35 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2214',
      }),
      checkRun('chk-61-axe', 'a11y / axe', 'CI', 'completed', '2m 12s', {
        conclusion: 'success',
        description: '0 violations on 46 stories',
        startedAt: ago({ hours: 3, minutes: 34 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2214',
      }),
      checkRun('chk-61-chromatic', 'Visual regression / chromatic', 'Visual', 'completed', '3m 08s', {
        conclusion: 'failure',
        description: '3 snapshots changed · approval required',
        startedAt: ago({ hours: 3, minutes: 34 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2214',
        steps: [
          { name: 'Build Storybook', status: 'done', duration: '2m 02s' },
          { name: 'Publish to Chromatic', status: 'done', duration: '51s' },
          { name: 'Compare snapshots', status: 'done', duration: '15s' },
        ],
      }),
    ],
    diff: [d61tokens, d61elevation, d61surface, d61motion],
    commits: [
      commit(
        '3f81b06d29e4c7a50b1d9e83f62c047a9e15d823',
        'tokens: add elevation layers',
        'priya-d',
        ago({ days: 1, hours: 8 }),
        { additions: 52, deletions: 6, filesChanged: 3 },
      ),
      commit(
        'a24d90f1c6b83e75d0c41a92f5e687b3d20c9e14',
        'surface: render elevation layers with nesting guard',
        'priya-d',
        ago({ hours: 22 }),
        { additions: 37, deletions: 9, filesChanged: 2 },
      ),
      commit(
        'c9a72f013b8e45d6902f1c7a53e8b04d9f2a6c31',
        'tokens: keep shadow aliases through 2.4',
        'priya-d',
        ago({ hours: 3, minutes: 40 }),
        { additions: 8, deletions: 2, filesChanged: 2, verified: true },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 64,
    repoId: 'orbit-ui',
    title: 'fix(popover): restore focus to the trigger after async rerenders',
    body: `## Bug

When the trigger element re-renders while a Popover is open, closing the popover moved
focus to \`document.body\`. Keyboard users lost their place, and screen readers announced
the page from the top.

## Fix

- Capture \`document.activeElement\` when the popover opens
- On cleanup, restore focus through \`restoreFocus()\`, which prefers the live node and
  falls back to an id lookup
- Added a regression test that remounts the trigger between open and close

Fixes #88's focus management fallout.`,
    state: 'open',
    author: 'priya-d',
    createdAt: ago({ hours: 13, minutes: 20 }),
    updatedAt: ago({ hours: 6, minutes: 40 }),
    baseRef: 'main',
    headRef: 'fix/popover-focus',
    baseSha: 'b0d18e5a2c74f39608ad91e4c7b53f02a6d8e714',
    headSha: '4f8c1a9e07d2b536a8e0cb419d7f62a03e5b1c98',
    labels: labels('bug', 'a11y', 'design-system'),
    reviewers: [
      reviewer('martin-tondel', 'approved', ago({ hours: 2, minutes: 5 })),
      reviewer('elena-k', 'pending'),
    ],
    assignees: ['priya-d'],
    milestone: 'v2.4.0',
    comments: [
      tl('tl-64-1', 'opened', 'priya-d', ago({ hours: 13, minutes: 20 })),
      tl('tl-64-2', 'review_requested', 'priya-d', ago({ hours: 13, minutes: 19 }), {
        meta: 'martin-tondel',
      }),
      tl('tl-64-3', 'review', 'martin-tondel', ago({ hours: 2, minutes: 5 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'The remount test is the important part — it fails on main and passes here. Nice.',
      }),
      tl('tl-64-4', 'commit', 'priya-d', ago({ hours: 6, minutes: 40 }), {
        commitSha: '4f8c1a9e07d2b536a8e0cb419d7f62a03e5b1c98',
        commitMessage: 'popover: restore focus after async rerender',
      }),
    ],
    reviewThreads: threads64,
    checks: [
      checkRun('chk-64-unit', 'Components / unit', 'CI', 'completed', '1m 41s', {
        conclusion: 'success',
        description: '846 tests passed',
        startedAt: ago({ hours: 7, minutes: 2 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2213',
      }),
      checkRun('chk-64-axe', 'a11y / axe', 'CI', 'completed', '2m 05s', {
        conclusion: 'success',
        description: '0 violations',
        startedAt: ago({ hours: 7, minutes: 1 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2213',
      }),
      checkRun('chk-64-chromatic', 'Visual regression / chromatic', 'Visual', 'completed', '2m 51s', {
        conclusion: 'success',
        description: 'No snapshot changes',
        startedAt: ago({ hours: 7 }),
        detailsUrl: '/repos/nimbus-labs/orbit-ui/actions/runs/run-2213',
      }),
    ],
    diff: [d64popover, d64focus],
    commits: [
      commit(
        '7b9c40a1d2e68f35c0b19e7a4d2f83c6e5a10b27',
        'popover: restore focus after async rerender',
        'priya-d',
        ago({ hours: 7, minutes: 30 }),
        { additions: 41, deletions: 11, filesChanged: 2 },
      ),
      commit(
        '4f8c1a9e07d2b536a8e0cb419d7f62a03e5b1c98',
        'test(focus): cover unmounted triggers',
        'priya-d',
        ago({ hours: 6, minutes: 40 }),
        { additions: 26, deletions: 0, filesChanged: 1, verified: true },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 58,
    repoId: 'orbit-ui',
    title: 'feat(menu): keyboard typeahead for long menus',
    body: `Menus with more than ten items were painful to operate without a mouse. Adds
typeahead matching on the first letters of item labels, with a 550 ms reset window and
wrapping matches. Also exposes the active query through \`aria-label\` so screen readers
hear "Search: de" while typing.

- Letters accumulate into a query
- Matches are case-insensitive and start-anchored
- \`Escape\` clears the query, arrows still move focus`,
    state: 'merged',
    author: 'martin-tondel',
    createdAt: ago({ days: 14 }),
    updatedAt: ago({ days: 12 }),
    closedAt: ago({ days: 12 }),
    mergedAt: ago({ days: 12 }),
    mergedBy: 'priya-d',
    mergeStrategy: 'merge',
    baseRef: 'main',
    headRef: 'feat/menu-typeahead',
    baseSha: '9c08e4b17a6d3f250e8ba1d74f6c09b3e512a8df',
    headSha: 'd17a8e3c90b46f25a8e0c91d7b3f62a5d8e1c047',
    labels: labels('design-system', 'a11y'),
    reviewers: [reviewer('priya-d', 'approved', ago({ days: 12, hours: 3 }))],
    assignees: ['martin-tondel'],
    milestone: 'v2.3.0',
    comments: [
      tl('tl-58-1', 'opened', 'martin-tondel', ago({ days: 14 })),
      tl('tl-58-2', 'review', 'priya-d', ago({ days: 12, hours: 3 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'The aria-label announcement is a lovely touch. Ship it before the docs sprint so we can reference it.',
      }),
      tl('tl-58-3', 'merged', 'priya-d', ago({ days: 12 }), {
        meta: 'Merged via merge commit into main',
      }),
    ],
    checks: [
      checkRun('chk-58-unit', 'Components / unit', 'CI', 'completed', '1m 38s', {
        conclusion: 'success',
        startedAt: ago({ days: 12, hours: 6 }),
      }),
      checkRun('chk-58-axe', 'a11y / axe', 'CI', 'completed', '2m 01s', {
        conclusion: 'success',
        startedAt: ago({ days: 12, hours: 6 }),
      }),
    ],
    diff: [d58menu, d58typeahead],
    commits: [
      commit(
        '5c20b7f94e1a68d3c0b97f42a8e6d5103b7a29ce',
        'menu: add typeahead matching',
        'martin-tondel',
        ago({ days: 13, hours: 4 }),
        { additions: 44, deletions: 4, filesChanged: 2 },
      ),
      commit(
        'd17a8e3c90b46f25a8e0c91d7b3f62a5d8e1c047',
        'menu: announce typeahead query to screen readers',
        'martin-tondel',
        ago({ days: 12, hours: 20 }),
        { additions: 12, deletions: 3, filesChanged: 1, verified: true },
      ),
    ],
  }),
  pr({
    number: 59,
    repoId: 'orbit-ui',
    title: 'refactor: replace floating-ui with the native popover API',
    body: `Prototype replacing \`@floating-ui/react\` with the native popover API. It removes
~38 kB from the bundle and gives us top-layer rendering for free, but Safari below 17.2
does not support \`popover\`, and we still support one Safari minor.

**Parked** until the Safari floor moves (next major). Keeping the branch for the bundle
size numbers.`,
    state: 'closed',
    author: 'priya-d',
    createdAt: ago({ days: 17 }),
    updatedAt: ago({ days: 16 }),
    closedAt: ago({ days: 16 }),
    baseRef: 'main',
    headRef: 'refactor/native-popover',
    baseSha: 'dfa90c61e37b24f85a0c9e17b3d56f8e42c09a15',
    headSha: '2e6f18a05d9c34b71e8a0d6f5c2b94e13a7d800b',
    labels: labels('design-system'),
    reviewers: [reviewer('elena-k', 'commented', ago({ days: 16, hours: 2 }))],
    assignees: ['priya-d'],
    comments: [
      tl('tl-59-1', 'opened', 'priya-d', ago({ days: 17 })),
      tl('tl-59-2', 'comment', 'elena-k', ago({ days: 16, hours: 2 }), {
        body: 'Good numbers. Park it rather than bend the support matrix — one Safari minor is not worth a second popover implementation.',
      }),
      tl('tl-59-3', 'closed', 'priya-d', ago({ days: 16 }), {
        meta: 'Closed without merging',
      }),
    ],
    checks: [],
    diff: [d59popover],
    commits: [
      commit(
        '2e6f18a05d9c34b71e8a0d6f5c2b94e13a7d800b',
        'refactor: explore native popover',
        'priya-d',
        ago({ days: 17 }),
        { additions: 31, deletions: 46, filesChanged: 1 },
      ),
    ],
  }),

  /* ---------------------------- atlas ---------------------------- */
  pr({
    number: 47,
    repoId: 'atlas',
    title: 'feat(runners): burst ARM runner pool for matrix releases',
    body: `## Why

The release matrix queues for up to 14 minutes because the self-hosted pool tops out at
24 concurrent slots (tracked in #34). This adds an optional burst pool of spot-backed
ARM runners that scales to 48 slots during a release window and tears down after 10
minutes idle.

## What changes

- ASG \`max_size\` 24 → 48, arm64 instance types via \`var.arch\`
- Burst launch template only exists when \`burst_enabled = true\`
- Release workflow raises \`max-parallel\` to 24 when burst is on
- Prod variables gain \`burst_enabled\` and \`arch\`

## Cost

~€38/month at current usage; cheaper than the release delay we measured in November.
The burst pool is spot-backed, so it can be preempted. Jobs retry once.

## Plan

\`\`\`
Plan: 4 to add, 1 to change, 0 to destroy.
\`\`\``,
    state: 'open',
    author: 'rafael-m',
    createdAt: ago({ hours: 7, minutes: 20 }),
    updatedAt: ago({ hours: 2 }),
    baseRef: 'main',
    headRef: 'feat/arm-runners',
    baseSha: '2d91c4a70e3b865f10ca97d2e4b68f35a7c091de',
    headSha: '8ab0f2c915d7e46380f1a62cb9d4e70513fa8c26',
    labels: labels('infra', 'performance'),
    reviewers: [
      reviewer('martin-tondel', 'pending'),
      reviewer('noah-w', 'approved', ago({ hours: 3, minutes: 10 })),
    ],
    assignees: ['rafael-m'],
    milestone: 'Release 2026.12',
    linkedIssues: [34],
    comments: [
      tl('tl-47-1', 'opened', 'rafael-m', ago({ hours: 7, minutes: 20 })),
      tl('tl-47-2', 'review_requested', 'rafael-m', ago({ hours: 7, minutes: 19 }), {
        meta: 'martin-tondel',
      }),
      tl('tl-47-3', 'review', 'noah-w', ago({ hours: 3, minutes: 10 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
        body: 'Cost model is fine and the spot preemption path already retries. One drift question in the ASG thread.',
        reactions: [{ emoji: '👍', count: 1 }],
      }),
      tl('tl-47-4', 'commit', 'rafael-m', ago({ hours: 2 }), {
        commitSha: '8ab0f2c915d7e46380f1a62cb9d4e70513fa8c26',
        commitMessage: 'runners: scope drift alarm to burst window',
      }),
    ],
    reviewThreads: threads47,
    checks: [
      checkRun('chk-47-plan', 'Terraform / plan', 'Infrastructure', 'completed', '1m 58s', {
        conclusion: 'success',
        description: '4 to add, 1 to change, 0 to destroy',
        startedAt: ago({ hours: 2, minutes: 20 }),
        detailsUrl: '/repos/nimbus-labs/atlas/actions/runs/run-814',
      }),
      checkRun('chk-47-apply', 'Terraform / apply (staging)', 'Infrastructure', 'in_progress', '—', {
        description: 'Applying 4 resources',
        startedAt: ago({ minutes: 3, seconds: 20 }),
        detailsUrl: '/repos/nimbus-labs/atlas/actions/runs/run-814',
      }),
      checkRun('chk-47-smoke', 'Release / smoke matrix', 'Release', 'queued', '—', {
        description: 'Waiting for apply (staging)',
        startedAt: ago({ minutes: 2 }),
        detailsUrl: '/repos/nimbus-labs/atlas/actions/runs/run-814',
      }),
    ],
    diff: [d47runners, d47matrix, d47variables],
    commits: [
      commit(
        '5b09e7c1a4d28f63c0b17e95a2f8d641e3c0b29a',
        'runners: add burst arm64 autoscaling group',
        'rafael-m',
        ago({ hours: 5 }),
        { additions: 96, deletions: 21, filesChanged: 3 },
      ),
      commit(
        '8ab0f2c915d7e46380f1a62cb9d4e70513fa8c26',
        'runners: scope drift alarm to burst window',
        'rafael-m',
        ago({ hours: 2 }),
        { additions: 18, deletions: 4, filesChanged: 2, verified: true },
      ),
    ],
    mergeable: true,
    mergeableState: 'blocked',
  }),
  pr({
    number: 41,
    repoId: 'atlas',
    title: 'hotfix(dns): pin eu-north-1 resolver after upstream timeout',
    body: `Incident follow-up. The shared outbound resolver routed through the AZ that
timed out on 12 Dec. This pins the forward rule to the surviving resolver pair and adds
a synthetic probe so we page before customers notice.

- Pin \`aws_route53_resolver_rule\` to the resolver endpoint that survived
- Add a TCP:53 health check and a CloudWatch alarm (2 consecutive failures)
- No application changes

Applied to production on 12 Dec 22:14 UTC; this PR is the record of the hotfix.`,
    state: 'merged',
    author: 'noah-w',
    createdAt: ago({ days: 4, hours: 1 }),
    updatedAt: ago({ days: 3 }),
    closedAt: ago({ days: 3 }),
    mergedAt: ago({ days: 3 }),
    mergedBy: 'elena-k',
    mergeStrategy: 'squash',
    baseRef: 'main',
    headRef: 'hotfix/dns-eu-north',
    baseSha: '6f3a90c2b8e1475d0fa69c3b21e8d74509cf2a16',
    headSha: '5e7d3b0ac1f94628d70e5b82fa9c3e6140d2b8f7',
    labels: labels('bug', 'infra'),
    reviewers: [reviewer('elena-k', 'approved', ago({ days: 4 }))],
    assignees: ['noah-w'],
    milestone: 'Release 2026.12',
    linkedIssues: [31],
    comments: [
      tl('tl-41-1', 'opened', 'noah-w', ago({ days: 4, hours: 1 })),
      tl('tl-41-2', 'comment', 'elena-k', ago({ days: 4 }), {
        body: 'Retroactively approved — this went out under incident protocol. The probe is the part that keeps it from happening silently again.',
      }),
      tl('tl-41-3', 'review', 'elena-k', ago({ days: 3, hours: 6 }), {
        reviewState: 'approved',
        reviewSummary: 'Approved these changes',
      }),
      tl('tl-41-4', 'merged', 'elena-k', ago({ days: 3 }), {
        meta: 'Squashed and merged into main',
      }),
    ],
    checks: [
      checkRun('chk-41-plan', 'Terraform / plan', 'Infrastructure', 'completed', '1m 44s', {
        conclusion: 'success',
        startedAt: ago({ days: 3, hours: 2 }),
        detailsUrl: '/repos/nimbus-labs/atlas/actions/runs/run-813',
      }),
      checkRun('chk-41-probe', 'Observability / probe dry-run', 'Infrastructure', 'completed', '52s', {
        conclusion: 'success',
        description: 'Health check reports healthy from 3 regions',
        startedAt: ago({ days: 3, hours: 2 }),
      }),
    ],
    diff: [d41dns, d41probes],
    commits: [
      commit(
        '5e7d3b0ac1f94628d70e5b82fa9c3e6140d2b8f7',
        'dns: pin eu-north-1 forwarder to surviving resolver pair',
        'noah-w',
        ago({ days: 3, hours: 8 }),
        { additions: 6, deletions: 2, filesChanged: 1, verified: true },
      ),
      commit(
        'b28f4a17c0e936d5a8b72c01f4d6e93a5c0b7d41',
        'observability: probe the forwarder before customers do',
        'noah-w',
        ago({ days: 3, hours: 2 }),
        { additions: 21, deletions: 0, filesChanged: 1, verified: true },
      ),
    ],
  }),
  pr({
    number: 45,
    repoId: 'atlas',
    title: 'chore(argocd): pin production revisions to the release cut',
    body: `Draft while the 2026.12 release window closes.

Pins the ArgoCD ApplicationSet to \`release-2026.12.11\` with manual sync so a merge to
\`main\` cannot roll production before the release manager promotes it. This is the
procedure from the last two releases, now encoded instead of remembered.

- API and worker apps pinned to the release tag
- \`syncPolicy: manual\` for both applications
- Rollback stays a one-line revert of the revision

**Not ready for review yet** — waiting for the release manager to confirm the tag name.`,
    state: 'open',
    draft: true,
    author: 'rafael-m',
    createdAt: ago({ hours: 5, minutes: 30 }),
    updatedAt: ago({ hours: 5, minutes: 30 }),
    baseRef: 'main',
    headRef: 'chore/argocd-release-pin',
    baseSha: '2d91c4a70e3b865f10ca97d2e4b68f35a7c091de',
    headSha: '0d41c9a27b6e83f05d9a1c47e2b68f35a7c0d91e',
    labels: labels('infra'),
    reviewers: [],
    assignees: ['rafael-m'],
    milestone: 'Release 2026.12',
    comments: [
      tl('tl-45-1', 'opened', 'rafael-m', ago({ hours: 5, minutes: 30 })),
      tl('tl-45-2', 'event', 'rafael-m', ago({ hours: 5, minutes: 29 }), {
        meta: 'marked this pull request as draft',
      }),
      tl('tl-45-3', 'commit', 'rafael-m', ago({ hours: 5, minutes: 20 }), {
        commitSha: '0d41c9a27b6e83f05d9a1c47e2b68f35a7c0d91e',
        commitMessage: 'argocd: pin production revisions to release cut',
      }),
    ],
    checks: [],
    diff: [d45argocd],
    commits: [
      commit(
        '0d41c9a27b6e83f05d9a1c47e2b68f35a7c0d91e',
        'argocd: pin production revisions to release cut',
        'rafael-m',
        ago({ hours: 5, minutes: 20 }),
        { additions: 7, deletions: 4, filesChanged: 1 },
      ),
    ],
    mergeable: false,
    mergeableState: 'blocked',
  }),
];

export function pullsForRepo(repoId: string): PullRequest[] {
  return pullRequests.filter((pull) => pull.repoId === repoId);
}

export function getPull(repoId: string, number: number): PullRequest | undefined {
  return pullRequests.find((pull) => pull.repoId === repoId && pull.number === number);
}
