import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDashed,
  Clock3,
  Download,
  Ellipsis,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  ListChecks,
  LoaderCircle,
  Info,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  SquareTerminal,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useApp } from '../app-context';
import { getRepoById } from '../data/repos';
import { getRunById, rerunSuccessLogs, workflowRuns } from '../data/actions';
import type {
  Repo,
  RunConclusion,
  RunStatus,
  WorkflowJob,
  WorkflowRun,
  WorkflowStep,
} from '../types';
import type { ActionsViewProps } from './contracts';
import {
  Avatar,
  Badge,
  Button,
  CircleX,
  CopyButton,
  Dropdown,
  EmptyState,
  IconButton,
  Kbd,
  Modal,
  RelativeTime,
  Skeleton,
  Spinner,
  Tabs,
  Tip,
  UserLink,
  statusMeta,
} from '../components/ui';
import { LogTerminal, stripAnsi } from '../components/ops/AnsiLog';
import { PageHeader, Switch, useDelayedReady, useStoredState } from '../components/ops/primitives';
import {
  cn,
  formatDate,
  isTypingTarget,
  plural,
  timeAgo,
  uid,
} from '../lib/utils';
import '../styles/ops.css';

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

function repoPath(repo: Repo): string {
  return `/repos/${repo.owner}/${repo.name}`;
}

function actionsPath(repo: Repo): string {
  return `${repoPath(repo)}/actions`;
}

function runPath(repo: Repo, runId: string): string {
  return `${actionsPath(repo)}/runs/${runId}`;
}

const EVENT_META: Record<string, { label: string; icon: LucideIcon }> = {
  push: { label: 'push', icon: GitCommitHorizontal },
  pull_request: { label: 'pull_request', icon: GitPullRequest },
  schedule: { label: 'schedule', icon: Clock3 },
  workflow_dispatch: { label: 'workflow_dispatch', icon: Play },
  release: { label: 'release', icon: Rocket },
};

function eventMeta(event: string): { label: string; icon: LucideIcon } {
  return EVENT_META[event] ?? { label: event, icon: Activity };
}

function isFailedRun(run: WorkflowRun): boolean {
  return (
    run.status === 'completed' &&
    (run.conclusion === 'failure' ||
      run.conclusion === 'timed_out' ||
      run.conclusion === 'action_required')
  );
}

function isActiveRun(run: WorkflowRun): boolean {
  return run.status === 'in_progress' || run.status === 'queued' || run.status === 'waiting';
}

function statusBadge(run: WorkflowRun): { variant: 'success' | 'danger' | 'warning' | 'info' | 'muted'; label: string } {
  if (run.status === 'in_progress') return { variant: 'info', label: 'In progress' };
  if (run.status === 'queued') return { variant: 'muted', label: 'Queued' };
  if (run.status === 'waiting') return { variant: 'muted', label: 'Waiting' };
  switch (run.conclusion) {
    case 'success':
      return { variant: 'success', label: 'Success' };
    case 'failure':
      return { variant: 'danger', label: 'Failure' };
    case 'cancelled':
      return { variant: 'warning', label: 'Cancelled' };
    case 'timed_out':
      return { variant: 'danger', label: 'Timed out' };
    case 'action_required':
      return { variant: 'warning', label: 'Action required' };
    case 'skipped':
      return { variant: 'muted', label: 'Skipped' };
    default:
      return { variant: 'muted', label: 'Unknown' };
  }
}

function jobBadgeVariant(job: WorkflowJob): 'success' | 'danger' | 'warning' | 'muted' | 'info' {
  if (job.status === 'in_progress') return 'info';
  if (job.status === 'waiting' || job.status === 'queued') return 'muted';
  if (job.conclusion === 'failure' || job.conclusion === 'timed_out') return 'danger';
  if (job.conclusion === 'cancelled') return 'warning';
  if (job.conclusion === 'skipped') return 'muted';
  return 'success';
}

function jobStatusBadge(job: WorkflowJob): { variant: 'success' | 'danger' | 'warning' | 'muted' | 'info'; label: string } {
  if (job.status === 'in_progress') return { variant: 'info', label: 'In progress' };
  if (job.status === 'waiting') return { variant: 'muted', label: 'Waiting' };
  if (job.status === 'queued') return { variant: 'muted', label: 'Queued' };
  if (job.status === 'cancelled') return { variant: 'warning', label: 'Cancelled' };
  switch (job.conclusion) {
    case 'success':
      return { variant: 'success', label: 'Success' };
    case 'failure':
      return { variant: 'danger', label: 'Failure' };
    case 'cancelled':
      return { variant: 'warning', label: 'Cancelled' };
    case 'timed_out':
      return { variant: 'danger', label: 'Timed out' };
    case 'skipped':
      return { variant: 'muted', label: 'Skipped' };
    default:
      return { variant: 'muted', label: 'Unknown' };
  }
}

function isRerunnableJob(job: WorkflowJob): boolean {
  return (
    job.conclusion === 'failure' ||
    job.conclusion === 'cancelled' ||
    job.status === 'cancelled'
  );
}

function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const todayKey = dayKey(now.toISOString());
  const yesterday = new Date(now.getTime() - 86_400_000);
  const key = dayKey(iso);
  if (key === todayKey) return 'Today';
  if (key === dayKey(yesterday.toISOString())) return 'Yesterday';
  return formatDate(iso);
}

function bumpDuration(duration: string): string {
  const match = /^(\d+)m (\d+)s$/.exec(duration);
  if (!match) return '2m 14s';
  const total = Number(match[1]) * 60 + Number(match[2]);
  const next = Math.max(34, Math.round(total * 0.89));
  return `${Math.floor(next / 60)}m ${String(next % 60).padStart(2, '0')}s`;
}

/** Replace a step's log after a successful re-run, keeping original success output. */
function successLogFor(step: WorkflowStep, captured: Map<string, string[]>): string[] {
  return rerunSuccessLogs[step.id] ?? captured.get(step.id) ?? step.log;
}

function stepSuccessDuration(index: number): string {
  return `${7 + index * 6}s`;
}

type SimulationScope = 'failed' | 'all';

interface ActiveSimulation {
  scope: SimulationScope;
  attempt: number;
  startedAt: number;
}

/* ================================================================== *
 *  Root view
 * ================================================================== */

export function ActionsView({ repoId, runId }: ActionsViewProps) {
  const { repos } = useApp();
  const repo = repos.find((item) => item.id === repoId) ?? getRepoById(repoId);

  if (!repo) {
    return (
      <div className="page-wrap ops-page">
        <EmptyState
          icon={Workflow}
          title="Repository not found"
          body="This workflow surface points at a repository that no longer exists in the instance."
          actions={
            <a className="btn" href="/" data-internal>
              Back to dashboard
            </a>
          }
        />
      </div>
    );
  }

  return runId ? <RunDetail repo={repo} runId={runId} /> : <RunList repo={repo} />;
}

/* ================================================================== *
 *  List
 * ================================================================== */

type RunTab = 'all' | 'active' | 'failed';

function RunList({ repo }: { repo: Repo }) {
  const { runs, setRuns, navigate, pushToast, currentUser } = useApp();
  const [tab, setTab] = useState<RunTab>('all');
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState('all');
  const [workflow, setWorkflow] = useState('all');
  const [runModalOpen, setRunModalOpen] = useState(false);
  const [starterOpen, setStarterOpen] = useState(false);
  const [runForm, setRunForm] = useState({ workflow: 'CI', branch: repo.defaultBranch, reason: '' });
  const searchRef = useRef<HTMLInputElement>(null);
  const ready = useDelayedReady(repo.id, 260);

  const repoRuns = useMemo(
    () =>
      runs
        .filter((run) => run.repoId === repo.id)
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [runs, repo.id],
  );

  const branches = useMemo(() => {
    const names = new Set<string>(repo.branches.map((item) => item.name));
    repoRuns.forEach((run) => names.add(run.branch));
    return Array.from(names).sort();
  }, [repo.branches, repoRuns]);

  const workflows = useMemo(() => {
    const names = new Set<string>(repoRuns.map((run) => run.workflow));
    if (names.size === 0) names.add('CI');
    return Array.from(names).sort();
  }, [repoRuns]);

  const counts = useMemo(
    () => ({
      all: repoRuns.length,
      active: repoRuns.filter(isActiveRun).length,
      failed: repoRuns.filter(isFailedRun).length,
    }),
    [repoRuns],
  );

  const visibleRuns = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return repoRuns.filter((run) => {
      if (tab === 'active' && !isActiveRun(run)) return false;
      if (tab === 'failed' && !isFailedRun(run)) return false;
      if (branch !== 'all' && run.branch !== branch) return false;
      if (workflow !== 'all' && run.workflow !== workflow) return false;
      if (!needle) return true;
      return (
        run.title.toLowerCase().includes(needle) ||
        run.workflow.toLowerCase().includes(needle) ||
        run.sha.toLowerCase().includes(needle) ||
        run.actor.toLowerCase().includes(needle) ||
        run.branch.toLowerCase().includes(needle) ||
        String(run.number).includes(needle)
      );
    });
  }, [repoRuns, tab, branch, workflow, search]);

  const filtersActive = search.trim().length > 0 || branch !== 'all' || workflow !== 'all' || tab !== 'all';
  const queuedRuns = useMemo(
    () => repoRuns.filter((run) => run.status === 'queued' || run.status === 'waiting'),
    [repoRuns],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; runs: WorkflowRun[] }>();
    visibleRuns.forEach((run) => {
      const key = dayKey(run.createdAt);
      const existing = map.get(key);
      if (existing) existing.runs.push(run);
      else map.set(key, { label: dayLabel(run.createdAt), runs: [run] });
    });
    return Array.from(map.values());
  }, [visibleRuns]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) return;
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    setRunForm((previous) => ({
      ...previous,
      workflow: workflows.includes(previous.workflow) ? previous.workflow : workflows[0] ?? 'CI',
      branch: branches.includes(previous.branch) ? previous.branch : repo.defaultBranch,
    }));
  }, [workflows, branches, repo.defaultBranch]);

  function clearFilters() {
    setTab('all');
    setSearch('');
    setBranch('all');
    setWorkflow('all');
  }

  function startManualRun() {
    const selectedWorkflow = runForm.workflow;
    const selectedBranch = runForm.branch;
    const sha =
      repo.branches.find((item) => item.name === selectedBranch)?.sha ??
      '0000000000000000000000000000000000000000';
    const number = Math.max(0, ...repoRuns.map((run) => run.number)) + 1;
    const run: WorkflowRun = {
      id: uid('run'),
      number,
      repoId: repo.id,
      workflow: selectedWorkflow,
      title:
        runForm.reason.trim() ||
        `Manual run of ${selectedWorkflow} on ${selectedBranch}`,
      branch: selectedBranch,
      sha,
      shortSha: sha.slice(0, 7),
      event: 'workflow_dispatch',
      actor: currentUser.login,
      status: 'queued',
      conclusion: null,
      createdAt: new Date().toISOString(),
      duration: '—',
      attempt: 1,
      isLatest: true,
      jobs: [
        {
          id: uid('job'),
          name: 'prepare',
          status: 'queued',
          duration: '—',
          runner: '—',
          needs: [],
          log: [],
          steps: [
            { id: uid('step'), name: 'Set up job', status: 'queued', duration: '—', log: [] },
            { id: uid('step'), name: 'Resolve workflow inputs', status: 'queued', duration: '—', log: [] },
          ],
        },
        {
          id: uid('job'),
          name: selectedWorkflow === 'CI' ? 'test (integration)' : 'execute workflow',
          status: 'waiting',
          duration: '—',
          runner: '—',
          needs: [],
          log: [],
          steps: [
            { id: uid('step'), name: 'Set up job', status: 'queued', duration: '—', log: [] },
            { id: uid('step'), name: 'Run workflow steps', status: 'queued', duration: '—', log: [] },
          ],
        },
      ],
    };
    // Wire the dependency after the ids exist.
    run.jobs[1].needs = [run.jobs[0].id];
    setRuns((previous) => [run, ...previous]);
    setRunModalOpen(false);
    pushToast({
      title: `Queued “${selectedWorkflow}” on ${selectedBranch}`,
      description: `Run #${number} is waiting for a runner.`,
      variant: 'success',
    });
    navigate(runPath(repo, run.id));
  }

  return (
    <div className="page-wrap ops-page">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <Workflow /> Actions
          </span>
        }
        title="Workflow runs"
        description={
          <>
            Every push, pull request and schedule executes through the self-hosted runner pool. Logs are
            retained for 90 days.
          </>
        }
        actions={
          <>
            <Button onClick={() => setStarterOpen(true)}>
              <SquareTerminal /> Workflow syntax
            </Button>
            <Button variant="primary" onClick={() => setRunModalOpen(true)}>
              <Play /> Run workflow
            </Button>
          </>
        }
      />

      {!ready ? (
        <RunListSkeleton />
      ) : repoRuns.length === 0 ? (
        <div className="card ops-empty-card">
          <EmptyState
            icon={Workflow}
            title="No workflow runs on this repository yet"
            body="ForgeLite discovers workflow files in .forgelite/workflows/ on every push. Add a starter pipeline and the next push will appear here with live logs."
            actions={
              <>
                <Button variant="primary" onClick={() => setStarterOpen(true)}>
                  <Plus /> Add a starter workflow
                </Button>
                <a className="btn" href={repoPath(repo)} data-internal>
                  Open repository
                </a>
              </>
            }
          />
        </div>
      ) : (
        <>
          <div className="ops-toolbar card">
            <Tabs
              ariaLabel="Filter workflow runs by status"
              value={tab}
              onChange={(value) => setTab(value as RunTab)}
              items={[
                { id: 'all', label: 'All runs', count: counts.all },
                { id: 'active', label: 'In progress', count: counts.active, icon: LoaderCircle },
                { id: 'failed', label: 'Failed', count: counts.failed, icon: CircleX },
              ]}
            />
            <div className="ops-toolbar__filters">
              <div className="search-shell ops-search">
                <Search />
                <input
                  ref={searchRef}
                  className="input"
                  type="search"
                  placeholder="Filter by title, branch, SHA or actor…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label="Filter workflow runs"
                />
                <span className="ops-search__kbd"><Kbd>/</Kbd></span>
              </div>
              <label className="ops-select">
                <GitBranch />
                <select
                  className="select"
                  value={branch}
                  onChange={(event) => setBranch(event.target.value)}
                  aria-label="Filter by branch"
                >
                  <option value="all">All branches</option>
                  {branches.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="ops-select__chev" />
              </label>
              <label className="ops-select">
                <Workflow />
                <select
                  className="select"
                  value={workflow}
                  onChange={(event) => setWorkflow(event.target.value)}
                  aria-label="Filter by workflow"
                >
                  <option value="all">All workflows</option>
                  {workflows.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="ops-select__chev" />
              </label>
              {filtersActive && (
                <Button size="sm" variant="ghost" onClick={clearFilters}>
                  <X /> Clear
                </Button>
              )}
            </div>
          </div>

          <div className="ops-result-bar">
            <span>
              {visibleRuns.length} of {repoRuns.length} {plural(repoRuns.length, 'run')}
            </span>
            <span className="ops-result-bar__hint">
              <Clock3 />
              {queuedRuns.length > 0
                ? `${queuedRuns.length} queued · oldest ${timeAgo(queuedRuns[queuedRuns.length - 1].createdAt)}`
                : 'Runner pool healthy · no jobs queued'}
            </span>
          </div>

          {visibleRuns.length === 0 ? (
            <div className="card ops-empty-card">
              <EmptyState
                icon={Search}
                title="No runs match these filters"
                body="Try a different branch, workflow or search term. Filters stay active while you navigate between runs."
                actions={<Button onClick={clearFilters}>Clear filters</Button>}
              />
            </div>
          ) : (
            <div className="ops-run-groups">
              {groups.map((group) => (
                <section className="ops-run-group" key={group.label} aria-label={`Runs from ${group.label}`}>
                  <div className="ops-run-group__label">
                    <span>{group.label}</span>
                    <span className="ops-run-group__count">{group.runs.length}</span>
                  </div>
                  <div className="card ops-run-list">
                    {group.runs.map((run) => (
                      <RunRow key={run.id} run={run} repo={repo} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        open={runModalOpen}
        onClose={() => setRunModalOpen(false)}
        title="Run a workflow"
        description="Dispatch a workflow on a branch. The run is queued on the self-hosted runner pool and appears at the top of the list."
        footer={
          <>
            <span className="modal-footer__hint">workflow_dispatch · signed by {currentUser.login}</span>
            <Button onClick={() => setRunModalOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={startManualRun}>
              <Play /> Run workflow
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <label className="field">
            <span className="field-label">Workflow</span>
            <select
              className="select"
              value={runForm.workflow}
              onChange={(event) => setRunForm((previous) => ({ ...previous, workflow: event.target.value }))}
            >
              {workflows.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Branch</span>
            <select
              className="select"
              value={runForm.branch}
              onChange={(event) => setRunForm((previous) => ({ ...previous, branch: event.target.value }))}
            >
              {branches.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <span className="field-hint">
              Branch head SHA is resolved when the runner picks up the job.
            </span>
          </label>
          <label className="field">
            <span className="field-label">
              Run title <span className="ops-muted">(optional)</span>
            </span>
            <input
              className="input"
              value={runForm.reason}
              placeholder={`Manual run of ${runForm.workflow} on ${runForm.branch}`}
              onChange={(event) => setRunForm((previous) => ({ ...previous, reason: event.target.value }))}
            />
          </label>
          <div className="ops-callout">
            <InfoIcon />
            <div>
              <strong>Runners are shared with the rest of nimbus-labs.</strong>
              <span>
                A manual dispatch does not skip concurrency limits — if all runners are busy, this run waits
                in the queue.
              </span>
            </div>
          </div>
        </div>
      </Modal>

      <StarterWorkflowModal open={starterOpen} onClose={() => setStarterOpen(false)} repo={repo} />
    </div>
  );
}

function InfoIcon() {
  return <Info size={14} />;
}

function RunRow({ run, repo }: { run: WorkflowRun; repo: Repo }) {
  const badge = statusBadge(run);
  const event = eventMeta(run.event);
  const EventIcon = event.icon;
  return (
    <a className="ops-run" href={runPath(repo, run.id)} data-internal>
      <span className="ops-run__status">
        <RunStatusIcon run={run} />
      </span>
      <span className="ops-run__main">
        <span className="ops-run__title">{run.title}</span>
        <span className="ops-run__meta">
          <span className="ops-run__workflow">
            <Workflow /> {run.workflow} <span className="ops-run__number">#{run.number}</span>
          </span>
          <span className="ops-run__meta-item">
            <GitBranch /> {run.branch}
          </span>
          <span className="ops-run__meta-item mono">{run.shortSha}</span>
          <span className="ops-run__meta-item">
            <EventIcon /> {event.label}
          </span>
          <span className="ops-run__attempt">
            attempt {run.attempt}
            {run.attempt > 1 && <span className="ops-run__attempt-dot" aria-hidden="true" />}
          </span>
        </span>
      </span>
      <span className="ops-run__side">
        <span className="ops-run__actor">
          <Avatar login={run.actor} size="xs" />
          <span className="truncate">{run.actor}</span>
        </span>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        <span className="ops-run__duration">
          <Clock3 /> {run.duration === '—' ? 'waiting' : run.duration}
        </span>
        <RelativeTime value={run.createdAt} className="ops-run__age" />
        <ChevronRight className="ops-run__chevron" />
      </span>
    </a>
  );
}

function RunStatusIcon({ run }: { run: WorkflowRun }) {
  const meta = statusMeta(run.status as RunStatus, run.conclusion as RunConclusion);
  const Icon = meta.icon;
  return <Icon className={cn(meta.className, meta.spin && 'spin')} size={17} aria-label={meta.label} />;
}

function RunListSkeleton() {
  return (
    <div className="ops-skeleton" aria-busy="true" aria-label="Loading workflow runs">
      <div className="ops-skeleton__toolbar card">
        <div className="row gap-8">
          <Skeleton width={80} height={26} />
          <Skeleton width={104} height={26} />
          <Skeleton width={72} height={26} />
        </div>
        <div className="row gap-8">
          <Skeleton width={220} height={30} />
          <Skeleton width={130} height={30} />
        </div>
      </div>
      {[0, 1, 2, 3, 4].map((index) => (
        <div className="ops-skeleton__run" key={index}>
          <Skeleton width={18} height={18} circle />
          <div className="grow stack gap-6">
            <Skeleton width={`${58 - index * 5}%`} height={12} />
            <Skeleton width={`${38 - index * 3}%`} height={9} />
          </div>
          <Skeleton width={78} height={20} />
          <Skeleton width={108} height={10} />
        </div>
      ))}
    </div>
  );
}

const STARTER_WORKFLOW = `name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  build:
    runs-on: [self-hosted, linux, x64]
    steps:
      - uses: actions/checkout@v4
      - name: Install toolchain
        run: rustup toolchain install 1.85.1 --profile minimal
      - name: Build
        run: cargo build --workspace --locked
      - name: Test
        run: cargo test --workspace --locked
`;

function StarterWorkflowModal({ open, onClose, repo }: { open: boolean; onClose: () => void; repo: Repo }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Starter workflow for ForgeLite Actions"
      description="Commit this file to .forgelite/workflows/ci.yml. ForgeLite validates the schema on push and queues the first run automatically."
      footer={
        <>
          <span className="modal-footer__hint">.forgelite/workflows/ci.yml</span>
          <CopyButton value={STARTER_WORKFLOW} label="Copy starter workflow" copiedLabel="Workflow copied" showLabel />
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="ops-yaml">
        <div className="ops-yaml__bar">
          <span className="mono">ci.yml</span>
          <Badge variant="muted">YAML</Badge>
        </div>
        <pre className="mono">{STARTER_WORKFLOW}</pre>
      </div>
      <div className="ops-callout">
        <InfoIcon />
        <div>
          <strong>Runs on your own hardware.</strong>
          <span>
            The <code>runs-on</code> selector matches self-hosted runner labels. {repo.owner}/{repo.name} has{' '}
            {repo.branches.length} active {plural(repo.branches.length, 'branch', 'branches')}.
          </span>
        </div>
      </div>
      <p className="ops-footnote">
        Workflow files are plain YAML — no proprietary DSL. Secrets are scoped to {repo.owner} and never appear
        in logs.
      </p>
    </Modal>
  );
}

/* ================================================================== *
 *  Run detail
 * ================================================================== */

function RunDetail({ repo, runId }: { repo: Repo; runId: string }) {
  const { runs, setRuns, navigate, pushToast } = useApp();
  const [openJobs, setOpenJobs] = useState<Set<string>>(() => new Set());
  const [openSteps, setOpenSteps] = useState<Set<string>>(() => new Set());
  const [autoFollow, setAutoFollow] = useStoredState('forgelite.ops.autoFollowLogs', true);
  const [simulation, setSimulation] = useState<ActiveSimulation | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const simulatingRef = useRef(false);
  const timers = useRef<number[]>([]);
  const ready = useDelayedReady(runId, 280);

  const run = useMemo(
    () => runs.find((item) => item.id === runId) ?? getRunById(runId),
    [runs, runId],
  );

  useEffect(() => {
    if (!run) return;
    setOpenJobs((previous) => {
      if (previous.size > 0) return previous;
      const failed = run.jobs.find((job) => job.conclusion === 'failure');
      return new Set([failed?.id ?? run.jobs[0]?.id].filter(Boolean) as string[]);
    });
    setOpenSteps(new Set());
    // Only reset expansion when a different run is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id]);

  const updateJob = useCallback(
    (jobId: string, updater: (job: WorkflowJob) => WorkflowJob) => {
      setRuns((previous) =>
        previous.map((item) =>
          item.id !== runId
            ? item
            : { ...item, jobs: item.jobs.map((job) => (job.id === jobId ? updater(job) : job)) },
        ),
      );
    },
    [runId, setRuns],
  );

  const finishRun = useCallback(
    (duration: string, attempt: number) => {
      setRuns((previous) =>
        previous.map((item) =>
          item.id !== runId
            ? item
            : {
                ...item,
                status: 'completed',
                conclusion: 'success',
                duration,
                attempt,
                isLatest: true,
                jobs: item.jobs.map((job) => ({
                  ...job,
                  status: job.status === 'completed' ? job.status : 'completed',
                  conclusion: job.conclusion === 'skipped' ? 'skipped' : 'success',
                  duration: job.duration === '—' ? '14s' : job.duration,
                })),
              },
        ),
      );
      pushToast({
        title: `Re-run succeeded on attempt ${attempt}`,
        description: `All jobs passed in ${duration}. The new logs are attached to this run.`,
        variant: 'success',
      });
    },
    [pushToast, runId, setRuns],
  );

  function startRerun(scope: SimulationScope) {
    if (!run || simulatingRef.current) return;
    if (run.status !== 'completed') return;
    const targets = scope === 'failed' ? run.jobs.filter(isRerunnableJob) : run.jobs.filter((job) => job.conclusion !== 'skipped');
    if (targets.length === 0) {
      pushToast({ title: 'Nothing to re-run', description: 'This run has no failed jobs.', variant: 'info' });
      return;
    }

    simulatingRef.current = true;
    const attempt = run.attempt + 1;
    const captured = new Map<string, string[]>();
    run.jobs.forEach((job) => job.steps.forEach((step) => captured.set(step.id, step.log)));
    setSimulation({ scope, attempt, startedAt: Date.now() });

    pushToast({
      title: scope === 'failed' ? 'Re-running failed jobs' : 'Re-running all jobs',
      description: `${targets.length} ${plural(targets.length, 'job')} queued · attempt ${attempt}`,
      variant: 'info',
    });

    setRuns((previous) =>
      previous.map((item) =>
        item.id !== runId
          ? item
          : {
              ...item,
              status: 'in_progress',
              conclusion: null,
              duration: '—',
              attempt,
              jobs: item.jobs.map((job) =>
                targets.some((target) => target.id === job.id)
                  ? {
                      ...job,
                      status: 'queued',
                      conclusion: undefined,
                      duration: '—',
                      steps: job.steps.map((step) => ({
                        ...step,
                        status: 'queued',
                        conclusion: undefined,
                        duration: '—',
                        log: [],
                      })),
                    }
                  : job,
              ),
            },
      ),
    );

    const tick = 260;
    let cursor = 420;

    targets.forEach((job) => {
      const steps = job.steps;
      const phaseCount = steps.length + 2;
      for (let phase = 0; phase < phaseCount; phase += 1) {
        const phaseLocal = phase;
        timers.current.push(
          window.setTimeout(() => {
            updateJob(job.id, (current) => {
              if (phaseLocal >= steps.length) {
                return {
                  ...current,
                  status: 'completed',
                  conclusion: 'success',
                  duration: `${12 + steps.length * 9}s`,
                  steps: current.steps.map((step, index) => ({
                    ...step,
                    status: 'completed',
                    conclusion: 'success',
                    duration: step.duration === '—' ? stepSuccessDuration(index) : step.duration,
                    log: successLogFor(step, captured),
                  })),
                };
              }
              return {
                ...current,
                status: 'in_progress',
                conclusion: undefined,
                duration: `${phaseLocal * 13}s`,
                steps: current.steps.map((step, index) => {
                  if (index < phaseLocal) {
                    return {
                      ...step,
                      status: 'completed',
                      conclusion: 'success',
                      duration: step.duration === '—' ? stepSuccessDuration(index) : step.duration,
                      log: successLogFor(step, captured),
                    };
                  }
                  if (index === phaseLocal) {
                    return {
                      ...step,
                      status: 'in_progress',
                      conclusion: undefined,
                      duration: '—',
                      log: successLogFor(step, captured),
                    };
                  }
                  return { ...step, status: 'queued', conclusion: undefined, duration: '—', log: [] };
                }),
              };
            });
          }, cursor + phase * tick),
        );
      }
      cursor += phaseCount * tick + 180;
    });

    timers.current.push(
      window.setTimeout(() => {
        finishRun(bumpDuration(run.duration), attempt);
        setSimulation(null);
        simulatingRef.current = false;
        timers.current = [];
      }, cursor + 120),
    );
  }

  function cancelRun() {
    if (!run) return;
    setRuns((previous) =>
      previous.map((item) =>
        item.id !== runId
          ? item
          : {
              ...item,
              status: 'completed',
              conclusion: 'cancelled',
              duration: item.duration === '—' ? '34s' : item.duration,
              jobs: item.jobs.map((job) => ({
                ...job,
                status: 'completed',
                conclusion: job.status === 'completed' ? job.conclusion : 'cancelled',
                steps: job.steps.map((step) =>
                  step.status === 'completed'
                    ? step
                    : { ...step, status: 'completed', conclusion: 'cancelled', duration: '0s' },
                ),
              })),
            },
      ),
    );
    setCancelOpen(false);
    pushToast({
      title: `Run #${run.number} cancelled`,
      description: 'In-flight jobs were stopped and the workflow reported a cancelled conclusion.',
      variant: 'danger',
    });
  }

  function downloadLogBundle() {
    if (!run) return;
    const content = run.jobs
      .map(
        (job) =>
          `## Job: ${job.name} · ${job.status}${job.conclusion ? ` (${job.conclusion})` : ''}\n` +
          job.steps
            .map(
              (step) =>
                `### Step: ${step.name} · ${step.duration}\n${step.log.map(stripAnsi).join('\n') || '(no output)'}`,
            )
            .join('\n\n'),
      )
      .join('\n\n');
    const body = `ForgeLite run #${run.number} — ${run.title}\n${repo.owner}/${repo.name} · ${run.branch} · ${run.shortSha} · attempt ${run.attempt}\n\n${content}\n`;
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${repo.name}-run-${run.number}-logs.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
    pushToast({ title: 'Log bundle downloaded', description: `${run.jobs.length} jobs · plain text`, variant: 'success' });
  }

  const levels = useMemo(() => {
    if (!run) return [] as WorkflowJob[][];
    const byId = new Map(run.jobs.map((job) => [job.id, job]));
    const depthCache = new Map<string, number>();
    const depthOf = (job: WorkflowJob, trail: Set<string>): number => {
      const cached = depthCache.get(job.id);
      if (cached !== undefined) return cached;
      if (trail.has(job.id)) return 0;
      trail.add(job.id);
      let depth = 0;
      job.needs.forEach((needId) => {
        const parent = byId.get(needId);
        if (parent) depth = Math.max(depth, depthOf(parent, trail) + 1);
      });
      trail.delete(job.id);
      depthCache.set(job.id, depth);
      return depth;
    };
    const grouped = new Map<number, WorkflowJob[]>();
    run.jobs.forEach((job) => {
      const depth = depthOf(job, new Set());
      const list = grouped.get(depth);
      if (list) list.push(job);
      else grouped.set(depth, [job]);
    });
    return Array.from(grouped.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, jobs]) => jobs);
  }, [run]);

  const failedJobs = run ? run.jobs.filter(isRerunnableJob) : [];
  const hasSkippedOnly = run ? failedJobs.length === 0 : true;
  const rerunDisabledReason = simulation
    ? 'A re-run is already in progress.'
    : run && run.status !== 'completed'
      ? 'This run is still in progress. Wait for it to finish or cancel it first.'
      : hasSkippedOnly
        ? 'This run has no failed jobs to re-run.'
        : undefined;

  if (!ready) {
    return (
      <div className="page-wrap ops-page">
        <RunDetailSkeleton />
      </div>
    );
  }

  if (!run) {
    return (
      <div className="page-wrap ops-page">
        <EmptyState
          icon={Search}
          title="Workflow run not found"
          body={`Run ${runId} is not attached to ${repo.owner}/${repo.name}. It may have expired from the retention window.`}
          actions={
            <a className="btn" href={actionsPath(repo)} data-internal>
              <ArrowLeft /> Back to workflow runs
            </a>
          }
        />
      </div>
    );
  }

  const badge = statusBadge(run);
  const event = eventMeta(run.event);
  const EventIcon = event.icon;
  const isLive = isActiveRun(run);

  function toggleJob(jobId: string) {
    setOpenJobs((previous) => {
      const next = new Set(previous);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  }

  function toggleStep(stepId: string) {
    setOpenSteps((previous) => {
      const next = new Set(previous);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  }

  function focusJob(jobId: string) {
    setOpenJobs((previous) => new Set(previous).add(jobId));
    const node = document.getElementById(`ops-job-${jobId}`);
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <div className="page-wrap ops-page">
      <a className="ops-back" href={actionsPath(repo)} data-internal>
        <ArrowLeft /> All workflow runs
      </a>

      <section className="card ops-runhead">
        <div className="ops-runhead__main">
          <div className="ops-runhead__status">
            <RunStatusIcon run={run} />
          </div>
          <div className="grow">
            <div className="ops-runhead__titles">
              <h1 className="ops-runhead__title">{run.title}</h1>
              <Badge variant={badge.variant}>{badge.label}</Badge>
              {run.attempt > 1 && <Badge variant="muted">attempt {run.attempt}</Badge>}
              {run.isLatest && <Badge variant="accent">latest</Badge>}
            </div>
            <div className="ops-runhead__meta">
              <span className="ops-runhead__workflow">
                <Workflow /> {run.workflow} <span className="text-tertiary">#{run.number}</span>
              </span>
              <a className="ops-runhead__meta-item ops-link" href={`${repoPath(repo)}/tree/${run.branch}`} data-internal>
                <GitBranch /> {run.branch}
              </a>
              <span className="ops-runhead__meta-item mono ops-runhead__sha">
                {run.shortSha}
                <CopyButton value={run.sha} label="Copy full SHA" />
              </span>
              <span className="ops-runhead__meta-item">
                <EventIcon /> {event.label}
              </span>
              <span className="ops-runhead__meta-item">
                <Avatar login={run.actor} size="xs" />
                <UserLink login={run.actor} />
                <span className="text-tertiary">triggered</span>
              </span>
              <RelativeTime value={run.createdAt} prefix="started " />
              <span className="ops-runhead__meta-item">
                <Clock3 />{' '}
                {run.duration === '—'
                  ? run.status === 'queued' || run.status === 'waiting'
                    ? 'waiting for runner'
                    : 'running'
                  : run.duration}
              </span>
            </div>
          </div>
        </div>
        <div className="ops-runhead__actions">
          <Tip label={rerunDisabledReason ?? 'Re-run the failed jobs on a new attempt'}>
            <Button
              variant={rerunDisabledReason ? 'default' : 'primary'}
              disabled={Boolean(rerunDisabledReason) || simulation !== null}
              aria-disabled={Boolean(rerunDisabledReason) || simulation !== null}
              loading={simulation?.scope === 'failed'}
              onClick={() => startRerun('failed')}
            >
              <RotateCcw /> Re-run failed jobs
            </Button>
          </Tip>
          <Tip label={rerunDisabledReason ?? 'Re-run every job in this workflow'}>
            <Button
              disabled={Boolean(rerunDisabledReason) || simulation !== null}
              aria-disabled={Boolean(rerunDisabledReason) || simulation !== null}
              loading={simulation?.scope === 'all'}
              onClick={() => startRerun('all')}
            >
              <RefreshCw /> Re-run all jobs
            </Button>
          </Tip>
          {isLive && !simulation && (
            <Button variant="ghost" className="ops-danger-ghost" onClick={() => setCancelOpen(true)}>
              <X /> Cancel run
            </Button>
          )}
          <Dropdown
            align="end"
            trigger={({ toggle }) => (
              <IconButton label="More run actions" icon={Ellipsis} onClick={toggle} />
            )}
          >
            <button type="button" className="menu-item" onClick={downloadLogBundle}>
              <Download /> Download all logs
            </button>
            <div className="menu-item menu-item--static mono ops-menu-meta">Run id · {run.id}</div>
            <a className="menu-item" href={`${repoPath(repo)}/actions`} data-internal>
              <ListChecks /> View all runs
            </a>
          </Dropdown>
        </div>
      </section>

      {simulation && (
        <div className="ops-sim-strip" role="status" aria-live="polite">
          <Spinner />
          <span>
            Attempt {simulation.attempt} is running on the runner pool — streaming logs below as jobs report
            in.
          </span>
        </div>
      )}

      {run.status === 'completed' && run.attempt > 1 && (
        <div className="ops-note">
          <AlertTriangle />
          <div>
            <strong>This is attempt {run.attempt}.</strong> Earlier logs are retained for 90 days; the
            re-run keeps the original commits and branch head.
          </div>
        </div>
      )}

      <section className="card ops-pipeline">
        <div className="ops-pipeline__head">
          <div>
            <h2 className="ops-section-title">Pipeline</h2>
            <p className="ops-section-sub">
              {run.jobs.length} {plural(run.jobs.length, 'job')} · dependency graph resolved by the runner
              controller
            </p>
          </div>
          <div className="ops-pipeline__legend">
            <span><span className="status-dot status-dot--success" /> success</span>
            <span><span className="status-dot status-dot--danger" /> failed</span>
            <span><span className="status-dot" /> waiting</span>
          </div>
        </div>
        <div className="ops-pipeline__graph">
          {levels.map((levelJobs, levelIndex) => (
            <div className="ops-pipeline__level" key={levelIndex}>
              <div className="ops-pipeline__level-label">
                {levelIndex === 0 ? 'start' : `stage ${levelIndex}`}
              </div>
              <div className="ops-pipeline__nodes">
                {levelJobs.map((job) => (
                  <button
                    type="button"
                    key={job.id}
                    className={cn('ops-node', `ops-node--${jobBadgeVariant(job)}`)}
                    onClick={() => focusJob(job.id)}
                    title={`Jump to ${job.name}`}
                  >
                    <span className="ops-node__status">
                      <CheckStatusIconJob job={job} />
                    </span>
                    <span className="ops-node__name">{job.name}</span>
                    <span className="ops-node__duration">{job.duration === '—' ? 'waiting' : job.duration}</span>
                    {job.needs.length > 0 && (
                      <span className="ops-node__needs">after {job.needs.length} {plural(job.needs.length, 'job')}</span>
                    )}
                  </button>
                ))}
              </div>
              {levelIndex < levels.length - 1 && (
                <div className="ops-pipeline__arrow" aria-hidden="true">
                  <ArrowRight />
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <div className="ops-jobs-head">
        <h2 className="ops-section-title">Jobs</h2>
        <div className="ops-jobs-head__right">
          <span className="ops-muted">Auto-follow logs</span>
          <Switch
            checked={autoFollow}
            onChange={(next) => setAutoFollow(next)}
            label="Auto-follow logs"
          />
        </div>
      </div>

      <div className="ops-jobs">
        {run.jobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            open={openJobs.has(job.id)}
            openSteps={openSteps}
            autoFollow={autoFollow}
            onToggleJob={() => toggleJob(job.id)}
            onToggleStep={toggleStep}
            onExpandAllSteps={() =>
              setOpenSteps((previous) => {
                const next = new Set(previous);
                job.steps.forEach((step) => next.add(step.id));
                return next;
              })
            }
          />
        ))}
      </div>

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title={`Cancel run #${run.number}?`}
        description="Queued jobs will not start and in-flight steps are asked to stop. This cannot be undone, but you can re-run the workflow afterwards."
        footer={
          <>
            <Button onClick={() => setCancelOpen(false)}>Keep running</Button>
            <Button variant="danger" onClick={cancelRun}>
              <X /> Cancel run
            </Button>
          </>
        }
      >
        <div className="ops-callout ops-callout--warning">
          <AlertTriangle />
          <div>
            <strong>{run.jobs.filter((job) => job.status === 'in_progress').length || 1} job is still executing.</strong>
            <span>Cleanup hooks get 30 seconds to finish before the runner is released back to the pool.</span>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function CheckStatusIconJob({ job }: { job: WorkflowJob }) {
  const meta = statusMeta(job.status as RunStatus, job.conclusion as RunConclusion);
  const Icon = meta.icon;
  return <Icon className={cn(meta.className, meta.spin && 'spin')} size={14} aria-label={meta.label} />;
}

function JobCard({
  job,
  open,
  openSteps,
  autoFollow,
  onToggleJob,
  onToggleStep,
  onExpandAllSteps,
}: {
  job: WorkflowJob;
  open: boolean;
  openSteps: Set<string>;
  autoFollow: boolean;
  onToggleJob: () => void;
  onToggleStep: (stepId: string) => void;
  onExpandAllSteps: () => void;
}) {
  const badge = jobStatusBadge(job);
  const completedSteps = job.steps.filter((step) => step.status === 'completed').length;
  return (
    <section className={cn('card ops-job', open && 'is-open', job.conclusion === 'failure' && 'is-failed')} id={`ops-job-${job.id}`}>
      <button type="button" className="ops-job__head" onClick={onToggleJob} aria-expanded={open}>
        <span className="ops-job__chevron">
          {open ? <ChevronDown /> : <ChevronRight />}
        </span>
        <span className="ops-job__status">
          <CheckStatusIconJob job={job} />
        </span>
        <span className="ops-job__name">{job.name}</span>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        {job.needs.length > 0 && (
          <span className="ops-job__needs">
            needs {job.needs.length} {plural(job.needs.length, 'job')}
          </span>
        )}
        <span className="ops-job__spacer" />
        <span className="ops-job__runner mono">{job.runner}</span>
        <span className="ops-job__steps-count">
          {completedSteps}/{job.steps.length} steps
        </span>
        <span className="ops-job__duration">
          <Clock3 /> {job.duration === '—' ? 'waiting' : job.duration}
        </span>
      </button>

      {open && (
        <div className="ops-job__body">
          <div className="ops-job__toolbar">
            <div className="ops-job__preamble">
              {job.preamble?.map((line, index) => (
                <span key={index} className="mono">{stripAnsi(line)}</span>
              ))}
            </div>
            <Button size="sm" variant="ghost" onClick={onExpandAllSteps}>
              <ListChecks /> Expand all logs
            </Button>
          </div>
          <ol className="ops-steps">
            {job.steps.map((step, index) => {
              const logOpen = openSteps.has(step.id);
              const stepMeta = statusMeta(step.status as RunStatus, step.conclusion as RunConclusion);
              const StepIcon = stepMeta.icon;
              return (
                <li className={cn('ops-step', logOpen && 'is-open')} key={step.id}>
                  <div className="ops-step__row">
                    <span className="ops-step__index mono">{(index + 1).toString().padStart(2, '0')}</span>
                    <span className={cn('ops-step__icon', stepMeta.className)}>
                      <StepIcon className={cn(stepMeta.spin && 'spin')} size={14} aria-label={stepMeta.label} />
                    </span>
                    <span className="ops-step__name">{step.name}</span>
                    <span className="ops-step__duration">{step.duration}</span>
                    <button
                      type="button"
                      className="ops-step__log-toggle"
                      aria-expanded={logOpen}
                      aria-label={`${logOpen ? 'Hide' : 'Show'} log for ${step.name}`}
                      onClick={() => onToggleStep(step.id)}
                    >
                      <SquareTerminal />
                      {logOpen ? 'Hide log' : 'View log'}
                    </button>
                  </div>
                  {logOpen && (
                    <div className="ops-step__log">
                      <LogTerminal
                        name={step.name}
                        lines={step.log}
                        autoFollow={autoFollow}
                        emptyLabel="This step produced no output (skipped or queued)."
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

function RunDetailSkeleton() {
  return (
    <div className="ops-skeleton" aria-busy="true" aria-label="Loading workflow run">
      <Skeleton width={120} height={10} />
      <div className="card ops-runhead ops-skeleton__head">
        <Skeleton width={22} height={22} circle />
        <div className="grow stack gap-8">
          <Skeleton width="46%" height={16} />
          <Skeleton width="72%" height={10} />
        </div>
        <Skeleton width={132} height={30} />
      </div>
      <div className="card ops-pipeline">
        <Skeleton width={90} height={13} />
        <div className="row gap-12" style={{ marginTop: 18 }}>
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} width={146} height={64} />
          ))}
        </div>
      </div>
      {[0, 1, 2].map((index) => (
        <div className="card ops-skeleton__job" key={index}>
          <Skeleton width={240} height={14} />
          <Skeleton width="100%" height={38} />
        </div>
      ))}
    </div>
  );
}

/* Keep the fixture import referenced for environments where the shell has not
 * yet seeded context state (e.g. isolated view previews). */
export const defaultWorkflowRuns = workflowRuns;
