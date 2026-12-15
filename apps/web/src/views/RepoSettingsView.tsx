import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  KeyRound,
  LifeBuoy,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Users,
  Webhook as WebhookIcon,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useApp } from '../app-context';
import { getRepoById } from '../data/repos';
import { webhookEventCatalog } from '../data/admin';
import type { Repo, Webhook, WebhookDelivery } from '../types';
import { user } from '../data/users';
import type { RepoSettingsViewProps } from './contracts';
import {
  Avatar,
  Badge,
  Button,
  CopyButton,
  Drawer,
  EmptyState,
  IconButton,
  Modal,
  RelativeTime,
  SegmentedControl,
  Tabs,
  UserLink,
} from '../components/ui';
import {
  SettingsCard,
  Switch,
  ToggleRow,
  useStoredState,
} from '../components/ops/primitives';
import { ago, cn, formatDateTime, isTypingTarget, plural, timeAgo, uid } from '../lib/utils';
import '../styles/ops.css';

/* ------------------------------------------------------------------ *
 * Types + persistence helpers
 * ------------------------------------------------------------------ */

const SECTIONS = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'webhooks', label: 'Webhooks', icon: WebhookIcon },
  { id: 'access', label: 'Access', icon: Users },
  { id: 'integrations', label: 'Integrations', icon: Zap },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

interface RepoGeneralState {
  displayName: string;
  description: string;
  topics: string[];
  defaultBranch: string;
  visibility: Repo['visibility'];
  homepage: string;
  features: { issues: boolean; projects: boolean; wiki: boolean; discussions: boolean };
  merge: { squash: boolean; rebase: boolean; deleteBranch: boolean; approvals: boolean };
  savedAt: string;
}

type MemberRole = 'owner' | 'admin' | 'write' | 'read';

interface Member {
  login: string;
  role: MemberRole;
}

interface Invite {
  id: string;
  email: string;
  role: MemberRole;
  invitedAt: string;
}

interface DeployKey {
  id: string;
  title: string;
  key: string;
  fingerprint: string;
  readOnly: boolean;
  createdAt: string;
}

interface IntegrationState {
  id: string;
  connected: boolean;
  config: { channel: string; events: string[] };
}

const ROLE_LABEL: Record<MemberRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  write: 'Write',
  read: 'Read',
};

const seedMembers: Record<string, Member[]> = {
  nimbus: [
    { login: 'elena-k', role: 'owner' },
    { login: 'martin-tondel', role: 'admin' },
    { login: 'priya-d', role: 'write' },
    { login: 'noah-w', role: 'write' },
    { login: 'lena-h', role: 'read' },
  ],
  'orbit-ui': [
    { login: 'priya-d', role: 'owner' },
    { login: 'martin-tondel', role: 'admin' },
    { login: 'elena-k', role: 'read' },
  ],
  atlas: [
    { login: 'rafael-m', role: 'owner' },
    { login: 'noah-w', role: 'admin' },
    { login: 'elena-k', role: 'write' },
  ],
  'telemetry-playground': [{ login: 'martin-tondel', role: 'owner' }],
};

const seedInvites: Record<string, Invite[]> = {
  nimbus: [{ id: 'inv-jules', email: 'jules-b@nimbus.dev', role: 'write', invitedAt: ago({ days: 2, hours: 4 }) }],
  atlas: [],
  'orbit-ui': [],
  'telemetry-playground': [],
};

const seedDeployKeys: Record<string, DeployKey[]> = {
  nimbus: [
    {
      id: 'dk-ci-read',
      title: 'ci-runner checkout (read-only)',
      key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILb7cQ4mZ0nFh2rJ4xY9pWvK6sT8uE3aB5cD7fG9hJ2 forge-ci@nimbus-runner',
      fingerprint: 'SHA256:4kP1x8dR2mQ6vT9wY3nB7cF5jL8sH1aZ',
      readOnly: true,
      createdAt: ago({ days: 188 }),
    },
    {
      id: 'dk-release',
      title: 'release signing host',
      key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM1qA8sX4nV6bR2tY7pE9cK3jF5wH1dG8sB4aZ0xQ7w release@nimbus-build',
      fingerprint: 'SHA256:9vM3cQ6bZ1nX4tR8yF2kW5pL7dH0sJ3aE6uC9gB',
      readOnly: false,
      createdAt: ago({ days: 96 }),
    },
  ],
  atlas: [
    {
      id: 'dk-argocd',
      title: 'argocd repo poller',
      key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH2cN8xQ1vT4mR7yK0pL5bJ3fW6sD9aG1uE4zB7nC0q argocd@nimbus-forge',
      fingerprint: 'SHA256:2bN7yH4dQ1wV8mK5pR3tX9cF6jL0sZ2aB5gE8uD',
      readOnly: true,
      createdAt: ago({ days: 340 }),
    },
  ],
  'orbit-ui': [],
  'telemetry-playground': [],
};

const INTEGRATION_CATALOG: Array<{
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  channelLabel: string;
  defaultChannel: string;
  events: string[];
  connectedBy?: string;
}> = [
  {
    id: 'slack',
    name: 'Slack',
    description: 'Post pull requests, failed runs and releases into release and ops channels.',
    icon: MessageSquare,
    channelLabel: 'Default channel',
    defaultChannel: '#nimbus-ci',
    events: ['workflow_run', 'pull_request', 'release'],
    connectedBy: 'priya-d',
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Link pull requests to Linear issues and move them on merge.',
    icon: Workflow,
    channelLabel: 'Team key',
    defaultChannel: 'NIM',
    events: ['pull_request', 'issue_comment'],
    connectedBy: 'elena-k',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description: 'Create release markers and annotate errors with the deployed commit.',
    icon: ShieldAlert,
    channelLabel: 'Project slug',
    defaultChannel: 'nimbus-transport',
    events: ['release', 'workflow_run'],
  },
  {
    id: 'pagerduty',
    name: 'PagerDuty',
    description: 'Page the on-call engineer when a production workflow fails.',
    icon: Bell,
    channelLabel: 'Escalation service',
    defaultChannel: 'nimbus-prod-oncall',
    events: ['workflow_run'],
    connectedBy: 'noah-w',
  },
];

function generalSeed(repo: Repo): RepoGeneralState {
  return {
    displayName: repo.name,
    description: repo.description,
    topics: repo.topics,
    defaultBranch: repo.defaultBranch,
    visibility: repo.visibility,
    homepage: repo.homepage ?? '',
    features: { issues: true, projects: false, wiki: true, discussions: false },
    merge: { squash: true, rebase: false, deleteBranch: true, approvals: true },
    savedAt: ago({ days: 26 }),
  };
}

function fingerprintFor(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  let state = hash || 1;
  for (let index = 0; index < 32; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    result += alphabet[state % alphabet.length];
  }
  return `SHA256:${result.slice(0, 28)}`;
}

function generateSecret(): string {
  const alphabet = 'abcdef0123456789';
  let result = 'whsec_';
  const cryptoApi = typeof crypto !== 'undefined' ? crypto : undefined;
  if (cryptoApi?.getRandomValues) {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(18));
    bytes.forEach((byte) => {
      result += alphabet[byte % alphabet.length];
    });
  } else {
    for (let index = 0; index < 18; index += 1) {
      result += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }
  return result;
}

function buildTestDelivery(webhook: Webhook, repo: Repo): WebhookDelivery {
  const event = webhook.events[0] ?? 'push';
  const id = `del_${uid('test').slice(0, 8)}`;
  const payloads: Record<string, unknown> = {
    push: {
      ref: `refs/heads/${repo.defaultBranch}`,
      before: '3ad9c71e5f0b2468a91d7c3e20bb458f6c1e9a07',
      after: repo.branches[0]?.sha ?? '7c1e4a9d2b6f803a5e91cc4d27bb18f0c3a1d9e2',
      repository: { full_name: `${repo.owner}/${repo.name}`, default_branch: repo.defaultBranch },
      sender: { login: 'martin-tondel', type: 'User' },
    },
    pull_request: {
      action: 'opened',
      number: 148,
      pull_request: {
        title: 'transport: batch ack scheduler wakeups under load',
        state: 'open',
        head: { ref: 'perf/ack-batching', sha: '9b3f5c2a1e8d46709fb0c21a6d5e73a82c4f1b06' },
        additions: 214,
        deletions: 38,
        changed_files: 4,
      },
      repository: { full_name: `${repo.owner}/${repo.name}` },
    },
    workflow_run: {
      action: 'completed',
      workflow_run: {
        id: 'run-1847',
        name: 'CI',
        conclusion: 'failure',
        head_branch: 'fix/raft-partition-heal',
        run_attempt: 1,
      },
      repository: { full_name: `${repo.owner}/${repo.name}` },
    },
    release: {
      action: 'published',
      release: { tag_name: 'v0.4.2', prerelease: false, draft: false },
      repository: { full_name: `${repo.owner}/${repo.name}` },
    },
    issues: { action: 'opened', issue: { number: 219, title: 'Document ACK batching limits' } },
    issue_comment: { action: 'created', comment: { body: 'Re-ran the benchmarks on ARM — 14% better p99.' } },
    pull_request_review: { action: 'submitted', review: { state: 'approved' } },
    create: { ref: 'feat/quic-transport', ref_type: 'branch' },
  };
  const body = JSON.stringify(
    { ...(payloads[event] as Record<string, unknown>), hook: { id: webhook.id, test: true, delivery: id } },
    null,
    2,
  );
  const duration = 92 + (webhook.url.length % 7) * 24;
  return {
    id,
    event,
    status: 200,
    duration,
    deliveredAt: new Date().toISOString(),
    requestHeaders: {
      'User-Agent': 'ForgeLite-Hookshot/1.8.3',
      'Content-Type': webhook.contentType,
      'X-ForgeLite-Event': event,
      'X-ForgeLite-Delivery': id,
      'X-ForgeLite-Hook-Id': webhook.id,
      'X-ForgeLite-Hook-Repo': `${repo.owner}/${repo.name}`,
      'X-Hub-Signature-256': `sha256=${fingerprintFor(id).slice(7).toLowerCase()}`,
      'X-ForgeLite-Test': 'true',
    },
    requestBody: body,
    responseHeaders: {
      'content-type': 'application/json; charset=utf-8',
      'x-request-id': `req_${id.slice(4, 14)}`,
      server: 'webhook-receiver/1.8.3',
      'cache-control': 'no-store',
    },
    responseBody: JSON.stringify(
      { ok: true, test: true, event, delivery: id, received_at: new Date().toISOString() },
      null,
      2,
    ),
    ok: true,
  };
}

/* ------------------------------------------------------------------ *
 * Root view
 * ------------------------------------------------------------------ */

export function RepoSettingsView({ repoId, section }: RepoSettingsViewProps) {
  const { repos } = useApp();
  const repo = repos.find((item) => item.id === repoId) ?? getRepoById(repoId);
  const sectionId: SectionId = (SECTIONS.find((item) => item.id === section)?.id ?? 'general') as SectionId;

  if (!repo) {
    return (
      <div className="page-wrap ops-page">
        <EmptyState
          icon={Settings}
          title="Repository not found"
          body="These settings belong to a repository that is not part of the instance."
          actions={
            <a className="btn" href="/" data-internal>
              Back to dashboard
            </a>
          }
        />
      </div>
    );
  }

  return <RepoSettingsLayout repo={repo} sectionId={sectionId} />;
}

function RepoSettingsLayout({ repo, sectionId }: { repo: Repo; sectionId: SectionId }) {
  const { webhooks, tokens } = useApp();
  const webhookCount = webhooks.filter((hook) => hook.repoId === repo.id).length;
  const activeTokenCount = tokens.filter((token) => !token.revoked).length;
  const connectedCount = INTEGRATION_CATALOG.filter((item) => item.connectedBy).length;

  return (
    <div className="page-wrap ops-page">
      <div className="ops-settings-layout">
        <aside className="ops-settings-side">
          <div className="ops-repo-id">
            <span
              className="avatar avatar--square avatar--lg"
              style={{ '--avatar-hue': repo.socialPreviewHue ?? 210 } as CSSProperties}
              aria-hidden="true"
            >
              {repo.name.slice(0, 2).toUpperCase()}
            </span>
            <div className="grow">
              <div className="ops-repo-id__name">{repo.name}</div>
              <div className="ops-repo-id__owner">
                {repo.owner} · {repo.visibility}
              </div>
            </div>
          </div>
          <div className="ops-settings-side__label">Repository settings</div>
          <nav className="ops-settings-nav" aria-label="Repository settings sections">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              const count =
                item.id === 'webhooks' ? webhookCount : item.id === 'access' ? undefined : undefined;
              return (
                <a
                  key={item.id}
                  className={cn('ops-settings-nav__item', sectionId === item.id && 'is-active')}
                  href={`/repos/${repo.owner}/${repo.name}/settings/${item.id}`}
                  data-internal
                  aria-current={sectionId === item.id ? 'page' : undefined}
                >
                  <Icon />
                  <span>{item.label}</span>
                  {count !== undefined && <span className="ops-settings-nav__count">{count}</span>}
                  <ChevronRight className="ops-settings-nav__chev" />
                </a>
              );
            })}
          </nav>
          <div className="ops-settings-side__note">
            <Shield />
            <span>
              Repo settings are audited. Changes are attributed to the actor in the instance audit log.
            </span>
          </div>
          <div className="ops-settings-side__note">
            <LinkIcon />
            <span>
              {activeTokenCount} active personal access {plural(activeTokenCount, 'token')} can reach this
              repository.
            </span>
          </div>
        </aside>

        <main className="ops-settings-main">
          {sectionId === 'general' && <GeneralSection key={repo.id} repo={repo} />}
          {sectionId === 'webhooks' && <WebhooksSection key={repo.id} repo={repo} />}
          {sectionId === 'access' && <AccessSection key={repo.id} repo={repo} />}
          {sectionId === 'integrations' && (
            <IntegrationsSection key={repo.id} repo={repo} connectedCount={connectedCount} />
          )}
        </main>
      </div>
    </div>
  );
}

function LinkIcon() {
  return <KeyRound />;
}

/* ------------------------------------------------------------------ *
 * General
 * ------------------------------------------------------------------ */

function GeneralSection({ repo }: { repo: Repo }) {
  const { navigate, pushToast } = useApp();
  const [stored, setStored] = useStoredState<RepoGeneralState>(
    `forgelite.repoSettings.${repo.id}`,
    generalSeed(repo),
  );
  const [draft, setDraft] = useState<RepoGeneralState>(stored);
  const [topicInput, setTopicInput] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');

  useEffect(() => {
    setDraft(stored);
  }, [stored]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(stored), [draft, stored]);
  const nameValid = /^[A-Za-z0-9._-]{2,80}$/.test(draft.displayName.trim());
  const descriptionValid = draft.description.length <= 320;

  function update<K extends keyof RepoGeneralState>(key: K, value: RepoGeneralState[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  function addTopic() {
    const value = topicInput.trim().toLowerCase().replace(/\s+/g, '-');
    if (!value) return;
    if (draft.topics.includes(value)) {
      setTopicInput('');
      return;
    }
    if (draft.topics.length >= 10) {
      pushToast({ title: 'Topic limit reached', description: 'A repository can carry up to 10 topics.', variant: 'info' });
      return;
    }
    update('topics', [...draft.topics, value]);
    setTopicInput('');
  }

  function save() {
    if (!nameValid || !descriptionValid) return;
    setStored({ ...draft, savedAt: new Date().toISOString() });
    pushToast({
      title: 'Repository settings saved',
      description: `${draft.topics.length} topics · default branch ${draft.defaultBranch} · ${draft.visibility}`,
      variant: 'success',
    });
  }

  function reset() {
    setDraft(stored);
    pushToast({ title: 'Unsaved changes discarded', variant: 'info' });
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">General</h1>
          <p className="ops-settings-head__desc">
            Rename the repository, set its default branch and control the features available to
            collaborators.
          </p>
        </div>
        <div className="ops-settings-head__meta">
          Last saved <RelativeTime value={stored.savedAt} />
        </div>
      </header>

      <SettingsCard
        title="Repository details"
        description="Shown in repository lists, search results and the instance directory."
      >
        <div className="ops-form-grid">
          <label className="field">
            <span className="field-label">Repository name</span>
            <input
              className={cn('input', !nameValid && 'is-invalid')}
              value={draft.displayName}
              onChange={(event) => update('displayName', event.target.value)}
              spellCheck={false}
            />
            <span className="field-hint">
              {nameValid
                ? 'Renaming keeps a redirect for 30 days. The current URL updates on the next navigation.'
                : 'Use 2–80 letters, numbers, dots, hyphens or underscores.'}
            </span>
          </label>

          <label className="field">
            <span className="field-label">Default branch</span>
            <select
              className="select"
              value={draft.defaultBranch}
              onChange={(event) => update('defaultBranch', event.target.value)}
            >
              {(repo.branches.length > 0 ? repo.branches.map((branch) => branch.name) : [repo.defaultBranch]).map(
                (name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ),
              )}
            </select>
            <span className="field-hint">Pull requests and clones target this branch by default.</span>
          </label>

          <label className="field ops-form-grid__wide">
            <span className="field-label">Description</span>
            <textarea
              className={cn('textarea', !descriptionValid && 'is-invalid')}
              value={draft.description}
              maxLength={320}
              onChange={(event) => update('description', event.target.value)}
              rows={3}
            />
            <span className="field-hint">
              {draft.description.length}/320 characters · used by search and the organisation repo list.
            </span>
          </label>

          <label className="field">
            <span className="field-label">Website</span>
            <input
              className="input"
              value={draft.homepage}
              placeholder="nimbus.dev"
              onChange={(event) => update('homepage', event.target.value)}
              spellCheck={false}
            />
            <span className="field-hint">Rendered in the repository sidebar.</span>
          </label>

          <div className="field">
            <span className="field-label">Visibility</span>
            <SegmentedControl
              value={draft.visibility}
              onChange={(value) => update('visibility', value)}
              ariaLabel="Repository visibility"
              options={[
                { value: 'public', label: 'Public' },
                { value: 'internal', label: 'Internal' },
                { value: 'private', label: 'Private' },
              ]}
            />
            <span className="field-hint">
              {draft.visibility === 'public'
                ? 'Anyone on the internet can see this repository.'
                : draft.visibility === 'internal'
                  ? 'Any signed-in member of nimbus-labs can see this repository.'
                  : 'Only people and teams with explicit access can see this repository.'}
            </span>
          </div>

          <div className="field ops-form-grid__wide">
            <span className="field-label">Topics</span>
            <div className="ops-topic-input">
              <input
                className="input"
                value={topicInput}
                placeholder="Add a topic and press Enter"
                onChange={(event) => setTopicInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addTopic();
                  }
                }}
              />
              <Button size="sm" onClick={addTopic} disabled={!topicInput.trim()}>
                <Plus /> Add
              </Button>
            </div>
            {draft.topics.length > 0 ? (
              <div className="ops-topics">
                {draft.topics.map((topic) => (
                  <span className="label-pill" key={topic} style={{ '--label-color': 'var(--accent)' } as CSSProperties}>
                    {topic}
                    <button
                      type="button"
                      className="ops-topic__remove"
                      aria-label={`Remove topic ${topic}`}
                      onClick={() => update('topics', draft.topics.filter((item) => item !== topic))}
                    >
                      <X />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <span className="field-hint">No topics yet — topics help teammates find this repository.</span>
            )}
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Features"
        description="Toggle the repository surfaces available in the ForgeLite shell."
      >
        <div className="ops-toggle-list">
          <ToggleRow
            title="Issues"
            description="Lightweight task tracking with labels and milestones."
            checked={draft.features.issues}
            onChange={(value) => update('features', { ...draft.features, issues: value })}
          />
          <ToggleRow
            title="Projects"
            description="Boards and table views that aggregate issues across the organisation."
            checked={draft.features.projects}
            onChange={(value) => update('features', { ...draft.features, projects: value })}
          />
          <ToggleRow
            title="Wiki"
            description={`Long-form documentation rendered from the ${repo.name}-wiki repository.`}
            checked={draft.features.wiki}
            onChange={(value) => update('features', { ...draft.features, wiki: value })}
          />
          <ToggleRow
            title="Discussions"
            description="Threaded conversations that don't need to become issues."
            checked={draft.features.discussions}
            onChange={(value) => update('features', { ...draft.features, discussions: value })}
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title="Merge settings"
        description="Defaults applied to every pull request targeting this repository."
      >
        <div className="ops-toggle-list">
          <ToggleRow
            title="Allow squash merging"
            description="Combine all commits from a pull request into a single commit on the base branch."
            checked={draft.merge.squash}
            onChange={(value) => update('merge', { ...draft.merge, squash: value })}
          />
          <ToggleRow
            title="Allow rebase merging"
            description="Replay pull request commits on top of the base branch without a merge commit."
            checked={draft.merge.rebase}
            onChange={(value) => update('merge', { ...draft.merge, rebase: value })}
          />
          <ToggleRow
            title="Delete head branches automatically"
            description="Branches are removed after a pull request is merged."
            checked={draft.merge.deleteBranch}
            onChange={(value) => update('merge', { ...draft.merge, deleteBranch: value })}
          />
          <ToggleRow
            title="Require approvals before merging"
            description="At least one approving review is required on every pull request."
            checked={draft.merge.approvals}
            onChange={(value) => update('merge', { ...draft.merge, approvals: value })}
          />
        </div>
      </SettingsCard>

      <div className="ops-savebar">
        <div className={cn('ops-savebar__state', dirty ? 'is-dirty' : 'is-clean')}>
          {dirty ? (
            <>
              <CircleAlert /> You have unsaved changes
            </>
          ) : (
            <>
              <Check /> All changes saved
            </>
          )}
        </div>
        <Button onClick={reset} disabled={!dirty}>
          Discard
        </Button>
        <Button variant="primary" onClick={save} disabled={!dirty || !nameValid || !descriptionValid}>
          Save changes
        </Button>
      </div>

      <SettingsCard
        title="Danger zone"
        description="Destructive actions on this repository. Deletion requires typing the full name."
        className="ops-danger-zone"
      >
        <div className="ops-danger-row">
          <div>
            <div className="ops-danger-row__title">Delete this repository</div>
            <div className="ops-danger-row__desc">
              Removes {repo.owner}/{repo.name}, all {repo.branches.length}{' '}
              {plural(repo.branches.length, 'branch', 'branches')}, workflow history and {repo.sizeKb >= 1024 ? `${(repo.sizeKb / 1024).toFixed(1)} GB` : `${repo.sizeKb} KB`} of Git data.
              Artifacts are garbage collected after 90 days.
            </div>
          </div>
          <Button variant="danger" onClick={() => setDeleteOpen(true)}>
            <Trash2 /> Delete repository
          </Button>
        </div>
      </SettingsCard>

      <Modal
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
          setDeleteConfirm('');
        }}
        title={`Delete ${repo.owner}/${repo.name}?`}
        description="This action cannot be undone. All branches, tags, pull requests, workflow runs and webhooks are destroyed."
        footer={
          <>
            <span className="modal-footer__hint">Requires instance admin approval for private repositories.</span>
            <Button
              variant="danger"
              disabled={deleteConfirm !== `${repo.owner}/${repo.name}`}
              onClick={() => {
                setDeleteOpen(false);
                setDeleteConfirm('');
                pushToast({
                  title: `${repo.owner}/${repo.name} scheduled for deletion`,
                  description: 'Data is retained for 30 days in the recovery bucket before permanent removal.',
                  variant: 'danger',
                });
                navigate('/');
              }}
            >
              Permanently delete
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <label className="field">
            <span className="field-label">
              Type <code className="mono">{repo.owner}/{repo.name}</code> to confirm
            </span>
            <input
              className="input"
              value={deleteConfirm}
              onChange={(event) => setDeleteConfirm(event.target.value)}
              placeholder={`${repo.owner}/${repo.name}`}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="ops-callout ops-callout--danger">
            <Trash2 />
            <div>
              <strong>Last chance to export.</strong>
              <span>Clone the repository or download workflow artifacts before deleting.</span>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Webhooks
 * ------------------------------------------------------------------ */

function WebhooksSection({ repo }: { repo: Repo }) {
  const { webhooks, setWebhooks, pushToast } = useApp();
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Webhook | null>(null);
  const [inspector, setInspector] = useState<{ webhook: Webhook; delivery: WebhookDelivery } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const timers = useRef<number[]>([]);
  const repoWebhooks = webhooks.filter((webhook) => webhook.repoId === repo.id);

  useEffect(() => {
    return () => timers.current.forEach((timer) => window.clearTimeout(timer));
  }, []);

  function toggleWebhook(id: string, active: boolean) {
    setWebhooks((previous) => previous.map((webhook) => (webhook.id === id ? { ...webhook, active } : webhook)));
    pushToast({
      title: active ? 'Webhook enabled' : 'Webhook disabled',
      description: active
        ? 'New events will be delivered on the next matching activity.'
        : 'The endpoint will no longer receive deliveries until it is enabled again.',
      variant: active ? 'success' : 'info',
    });
  }

  function runTest(webhook: Webhook) {
    if (!webhook.active || testingId) return;
    setTestingId(webhook.id);
    const timer = window.setTimeout(() => {
      const delivery = buildTestDelivery(webhook, repo);
      setWebhooks((previous) =>
        previous.map((item) =>
          item.id !== webhook.id
            ? item
            : {
                ...item,
                deliveries: [delivery, ...item.deliveries],
                lastStatus: delivery.status,
                lastDeliveredAt: delivery.deliveredAt,
              },
        ),
      );
      setTestingId(null);
      setInspector({ webhook, delivery });
      pushToast({
        title: 'Test delivery sent',
        description: `${delivery.status} OK · ${delivery.duration} ms · ${webhook.url.replace(/^https:\/\//, '')}`,
        variant: 'success',
      });
    }, 700);
    timers.current.push(timer);
  }

  function removeWebhook() {
    if (!deleteTarget) return;
    setWebhooks((previous) => previous.filter((webhook) => webhook.id !== deleteTarget.id));
    setInspector((current) => (current?.webhook.id === deleteTarget.id ? null : current));
    pushToast({
      title: 'Webhook deleted',
      description: `${deleteTarget.url.replace(/^https:\/\//, '')} will no longer receive events.`,
      variant: 'danger',
    });
    setDeleteTarget(null);
  }

  function toggleSecret(id: string) {
    setRevealed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Webhooks</h1>
          <p className="ops-settings-head__desc">
            ForgeLite signs every delivery with the webhook secret. Build receivers that verify{' '}
            <code className="mono">X-Hub-Signature-256</code> before trusting a payload.
          </p>
        </div>
        <Button variant="primary" onClick={() => setAddOpen(true)}>
          <Plus /> Add webhook
        </Button>
      </header>

      <div className="ops-hook-summary">
        <span>
          <WebhookIcon /> {repoWebhooks.length} {plural(repoWebhooks.length, 'endpoint')} configured
        </span>
        <span>
          <Check /> {repoWebhooks.filter((webhook) => webhook.active).length} enabled
        </span>
        <span>
          <RefreshCw /> Retries use exponential backoff for 24 hours
        </span>
      </div>

      {repoWebhooks.length === 0 ? (
        <div className="card ops-empty-card">
          <EmptyState
            icon={WebhookIcon}
            title="No webhooks on this repository"
            body={`Send a signed payload to Slack, CI, or your own service whenever something happens in ${repo.owner}/${repo.name}.`}
            actions={
              <Button variant="primary" onClick={() => setAddOpen(true)}>
                <Plus /> Add webhook
              </Button>
            }
          />
        </div>
      ) : (
        <div className="ops-hook-list">
          {repoWebhooks.map((webhook) => {
            const lastDelivery = webhook.deliveries[0];
            const isRevealed = revealed.has(webhook.id);
            return (
              <section className={cn('card ops-hook', !webhook.active && 'is-disabled')} key={webhook.id}>
                <div className="ops-hook__head">
                  <span className={cn('ops-hook__pulse', webhook.active ? 'is-active' : 'is-paused')} aria-hidden="true" />
                  <div className="grow">
                    <div className="ops-hook__url mono">{webhook.url}</div>
                    <div className="ops-hook__sub">
                      <Badge variant={webhook.active ? 'success' : 'muted'}>
                        {webhook.active ? 'Active' : 'Disabled'}
                      </Badge>
                      <Badge variant="muted">{webhook.contentType === 'application/json' ? 'JSON' : 'form-encoded'}</Badge>
                      {webhook.lastStatus !== undefined && lastDelivery ? (
                        <Badge variant={webhook.lastStatus < 300 ? 'success' : 'danger'}>
                          last {webhook.lastStatus}
                        </Badge>
                      ) : (
                        <Badge variant="muted">no deliveries</Badge>
                      )}
                      {webhook.lastDeliveredAt && (
                        <span className="ops-muted">
                          <RelativeTime value={webhook.lastDeliveredAt} prefix="last delivery " />
                        </span>
                      )}
                    </div>
                  </div>
                  <Switch
                    checked={webhook.active}
                    onChange={(active) => toggleWebhook(webhook.id, active)}
                    label={`Enable webhook ${webhook.url}`}
                  />
                </div>

                <div className="ops-hook__body">
                  <div className="ops-event-chips" aria-label="Subscribed events">
                    {webhook.events.map((event) => (
                      <span className="ops-event-chip mono" key={event}>
                        {event}
                      </span>
                    ))}
                  </div>

                  <div className="ops-hook__secret">
                    <KeyRound />
                    <span className="ops-hook__secret-label">Signing secret</span>
                    <code className="mono">{isRevealed ? webhook.secret : '••••••••••••••••'}</code>
                    <button type="button" className="ops-link-button" onClick={() => toggleSecret(webhook.id)}>
                      {isRevealed ? <EyeOff /> : <Eye />}
                      {isRevealed ? 'Hide' : 'Reveal'}
                    </button>
                    <CopyButton value={webhook.secret} label="Copy webhook secret" />
                  </div>

                  {webhook.deliveries.length > 0 && (
                    <div className="ops-deliveries">
                      <div className="ops-deliveries__head">
                        <span>Recent deliveries</span>
                        <span className="ops-muted">{webhook.deliveries.length} in the last 7 days</span>
                      </div>
                      {webhook.deliveries.slice(0, 4).map((delivery) => (
                        <button
                          type="button"
                          className="ops-delivery-row"
                          key={delivery.id}
                          onClick={() => setInspector({ webhook, delivery })}
                        >
                          <span className={cn('ops-delivery-row__code', delivery.ok ? 'is-ok' : 'is-error')}>
                            {delivery.status}
                          </span>
                          <span className="ops-delivery-row__event mono">{delivery.event}</span>
                          <span className="ops-delivery-row__id mono">{delivery.id}</span>
                          <span className="ops-delivery-row__duration">{delivery.duration} ms</span>
                          <RelativeTime value={delivery.deliveredAt} className="ops-delivery-row__age" />
                          <ChevronRight className="ops-delivery-row__chev" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="ops-hook__actions">
                  <Button
                    size="sm"
                    onClick={() => runTest(webhook)}
                    loading={testingId === webhook.id}
                    disabled={!webhook.active || (testingId !== null && testingId !== webhook.id)}
                    title={!webhook.active ? 'Enable this webhook to send test deliveries.' : undefined}
                  >
                    <Send /> Test delivery
                  </Button>
                  {testingId === webhook.id && <span className="ops-muted">POST → awaiting response…</span>}
                  <div className="spacer" />
                  <Button size="sm" variant="ghost" onClick={() => setInspector(webhook.deliveries[0] ? { webhook, delivery: webhook.deliveries[0] } : null)} disabled={!webhook.deliveries[0]}>
                    <SlidersHorizontal /> Inspect last
                  </Button>
                  <Button size="sm" variant="ghost" className="ops-danger-ghost" onClick={() => setDeleteTarget(webhook)}>
                    <Trash2 /> Delete
                  </Button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className="ops-callout ops-callout--info">
        <LifeBuoy />
        <div>
          <strong>Receiving deliveries</strong>
          <span>
            Respond with a 2xx within 10 seconds to acknowledge a delivery. Anything else is retried with
            backoff (10s, 1m, 5m, 30m, 2h) for up to 24 hours.
          </span>
        </div>
      </div>

      <AddWebhookModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        repo={repo}
        onCreated={(webhook) => {
          setWebhooks((previous) => [webhook, ...previous]);
          setAddOpen(false);
          pushToast({
            title: 'Webhook created',
            description: `${webhook.events.length} events subscribed · ${webhook.url.replace(/^https:\/\//, '')}`,
            variant: 'success',
          });
        }}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete webhook?"
        description={deleteTarget ? `Deliveries to ${deleteTarget.url} will stop immediately. Delivery history is retained in the audit log.` : undefined}
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" onClick={removeWebhook}>
              <Trash2 /> Delete webhook
            </Button>
          </>
        }
      >
        <div className="ops-callout ops-callout--danger">
          <CircleAlert />
          <div>
            <strong>This cannot be undone.</strong>
            <span>The endpoint stops receiving events and the signing secret is invalidated.</span>
          </div>
        </div>
      </Modal>

      <DeliveryDrawer
        open={Boolean(inspector)}
        onClose={() => setInspector(null)}
        delivery={inspector?.delivery ?? null}
        webhook={inspector?.webhook ?? null}
        repo={repo}
        onRetest={() => {
          const current = inspector?.webhook;
          setInspector(null);
          if (current) runTest({ ...current, active: true });
        }}
        canRetest={Boolean(inspector?.webhook.active)}
      />
    </div>
  );
}

function AddWebhookModal({
  open,
  onClose,
  repo,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  repo: Repo;
  onCreated: (webhook: Webhook) => void;
}) {
  const [url, setUrl] = useState(`https://ci.${repo.owner}.dev/hooks/forgelite`);
  const [events, setEvents] = useState<string[]>(['push', 'pull_request']);
  const [contentType, setContentType] = useState<Webhook['contentType']>('application/json');
  const [secret, setSecret] = useState(generateSecret());
  const [active, setActive] = useState(true);
  const urlValid = /^https:\/\/[^\s]+\.[^\s]+/.test(url.trim());
  const secretValid = secret.trim().length >= 8;

  useEffect(() => {
    if (!open) return;
    setUrl(`https://ci.${repo.owner}.dev/hooks/forgelite`);
    setEvents(['push', 'pull_request']);
    setContentType('application/json');
    setSecret(generateSecret());
    setActive(true);
  }, [open, repo.owner]);

  function toggleEvent(event: string) {
    setEvents((previous) =>
      previous.includes(event) ? previous.filter((item) => item !== event) : [...previous, event],
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Add webhook"
      description="ForgeLite sends a POST request to this endpoint with a JSON (or form-encoded) payload for each selected event."
      footer={
        <>
          <span className="modal-footer__hint">
            {events.length} {plural(events.length, 'event')} selected · {active ? 'active' : 'disabled'}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!urlValid || !secretValid || events.length === 0}
            onClick={() => {
              const webhook: Webhook = {
                id: uid('wh'),
                repoId: repo.id,
                url: url.trim(),
                events,
                active,
                contentType,
                secret: secret.trim(),
                createdAt: new Date().toISOString(),
                deliveries: [],
              };
              onCreated(webhook);
            }}
          >
            <Plus /> Add webhook
          </Button>
        </>
      }
    >
      <div className="ops-form">
        <label className="field">
          <span className="field-label">Payload URL</span>
          <input
            className={cn('input', !urlValid && 'is-invalid')}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            spellCheck={false}
          />
          <span className="field-hint">
            {urlValid ? 'ForgeLite sends the X-Hub-Signature-256 header with every delivery.' : 'Enter a full https:// URL.'}
          </span>
        </label>

        <div className="field">
          <span className="field-label">Content type</span>
          <SegmentedControl
            value={contentType}
            onChange={(value) => setContentType(value)}
            ariaLabel="Webhook content type"
            options={[
              { value: 'application/json', label: 'application/json' },
              { value: 'application/x-www-form-urlencoded', label: 'form-encoded' },
            ]}
          />
        </div>

        <div className="field">
          <span className="field-label">Events</span>
          <div className="ops-event-grid">
            {webhookEventCatalog.map((event) => (
              <label
                className={cn('ops-event-option', events.includes(event.id) && 'is-selected')}
                key={event.id}
                title={event.description}
              >
                <input
                  type="checkbox"
                  checked={events.includes(event.id)}
                  onChange={() => toggleEvent(event.id)}
                />
                <span className="ops-event-option__copy">
                  <span className="mono">{event.label}</span>
                  <span>{event.description}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">Secret</span>
          <div className="ops-inline-field">
            <input
              className={cn('input input--mono', !secretValid && 'is-invalid')}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              spellCheck={false}
            />
            <Button size="sm" onClick={() => setSecret(generateSecret())}>
              <RefreshCw /> Generate
            </Button>
            <CopyButton value={secret} label="Copy secret" />
          </div>
          <span className="field-hint">
            At least 8 characters. Used to compute the HMAC hex digest in X-Hub-Signature-256.
          </span>
        </div>

        <ToggleRow
          title="Active"
          description="Deliver events immediately. Disabled webhooks keep their configuration and history."
          checked={active}
          onChange={setActive}
        />
      </div>
    </Modal>
  );
}

function DeliveryDrawer({
  open,
  onClose,
  delivery,
  webhook,
  repo,
  onRetest,
  canRetest,
}: {
  open: boolean;
  onClose: () => void;
  delivery: WebhookDelivery | null;
  webhook: Webhook | null;
  repo: Repo;
  onRetest: () => void;
  canRetest: boolean;
}) {
  const [tab, setTab] = useState<'request' | 'response'>('request');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) setTab('request');
  }, [open, delivery?.id]);

  if (!delivery || !webhook) return null;

  const headerRows = (headers: Record<string, string>) =>
    Object.entries(headers).map(([key, value]) => (
      <div className="ops-header-row" key={key}>
        <span className="ops-header-row__key mono">{key}</span>
        <span className="ops-header-row__value mono">{value}</span>
      </div>
    ));

  return (
    <Drawer
      open={open}
      onClose={onClose}
      wide
      title={
        <span className="ops-drawer-title">
          Delivery <code className="mono">{delivery.id}</code>
        </span>
      }
      headerExtra={
        <Badge variant={delivery.ok ? 'success' : 'danger'}>
          {delivery.status} {delivery.status < 300 ? 'OK' : 'error'}
        </Badge>
      }
      footer={
        <>
          <span className="modal-footer__hint">
            {timeAgo(delivery.deliveredAt)} · {delivery.duration} ms round trip
          </span>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={onRetest} disabled={!canRetest} title={!canRetest ? 'Enable the webhook to send another test.' : undefined}>
            <Send /> Send another test
          </Button>
        </>
      }
    >
      <div className="ops-delivery-summary">
        <div className="ops-delivery-summary__item">
          <span>Endpoint</span>
          <code className="mono">{webhook.url}</code>
        </div>
        <div className="ops-delivery-summary__item">
          <span>Event</span>
          <span className="mono">{delivery.event}</span>
        </div>
        <div className="ops-delivery-summary__item">
          <span>Delivered</span>
          <span>{formatDateTime(delivery.deliveredAt)}</span>
        </div>
        <div className="ops-delivery-summary__item">
          <span>Repository</span>
          <span className="mono">{repo.owner}/{repo.name}</span>
        </div>
      </div>

      <Tabs
        ariaLabel="Inspect delivery request or response"
        value={tab}
        onChange={(value) => setTab(value as 'request' | 'response')}
        items={[
          { id: 'request', label: 'Request' },
          { id: 'response', label: 'Response' },
        ]}
      />

      {tab === 'request' ? (
        <div className="ops-delivery-panel">
          <div className="ops-delivery-panel__head">
            <span className="ops-method mono">POST</span>
            <code className="mono grow truncate">{webhook.url}</code>
            <CopyButton
              value={`curl -X POST ${webhook.url} -H 'X-ForgeLite-Event: ${delivery.event}' -d '${delivery.requestBody.replace(/'/g, "'\\''")}'`}
              label="Copy as cURL"
            />
          </div>
          <h3 className="ops-drawer-subtitle">Headers</h3>
          <div className="ops-headers">{headerRows(delivery.requestHeaders)}</div>
          <h3 className="ops-drawer-subtitle">
            Body <span className="ops-muted">· {delivery.requestBody.length} bytes</span>
          </h3>
          <div className="ops-codeblock">
            <pre className="mono">{delivery.requestBody}</pre>
            <CopyButton value={delivery.requestBody} label="Copy request body" />
          </div>
        </div>
      ) : (
        <div className="ops-delivery-panel">
          <div className="ops-delivery-panel__head">
            <Badge variant={delivery.ok ? 'success' : 'danger'}>{delivery.status}</Badge>
            <span className="ops-muted">responded in {delivery.duration} ms</span>
            <div className="spacer" />
            <CopyButton value={delivery.responseBody} label="Copy response body" />
          </div>
          <h3 className="ops-drawer-subtitle">Headers</h3>
          <div className="ops-headers">{headerRows(delivery.responseHeaders)}</div>
          <h3 className="ops-drawer-subtitle">
            Body <span className="ops-muted">· {delivery.responseBody.length} bytes</span>
          </h3>
          <div className="ops-codeblock">
            <pre className="mono">{delivery.responseBody}</pre>
          </div>
          <div className="ops-delivery-verdict">
            {delivery.ok ? (
              <span className="text-success">
                <Check /> 2xx acknowledged — the delivery is considered complete and will not be retried.
              </span>
            ) : (
              <span className="text-danger">
                <CircleAlert /> The receiver did not acknowledge. ForgeLite retried this delivery with backoff.
              </span>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

/* ------------------------------------------------------------------ *
 * Access
 * ------------------------------------------------------------------ */

function AccessSection({ repo }: { repo: Repo }) {
  const { pushToast } = useApp();
  const [members, setMembers] = useStoredState<Member[]>(
    `forgelite.repoMembers.${repo.id}`,
    seedMembers[repo.id] ?? seedMembers.nimbus,
  );
  const [invites, setInvites] = useStoredState<Invite[]>(
    `forgelite.repoInvites.${repo.id}`,
    seedInvites[repo.id] ?? [],
  );
  const [keys, setKeys] = useStoredState<DeployKey[]>(
    `forgelite.repoDeployKeys.${repo.id}`,
    seedDeployKeys[repo.id] ?? [],
  );
  const [inviteOpen, setInviteOpen] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [removeMember, setRemoveMember] = useState<Member | null>(null);
  const [removeKey, setRemoveKey] = useState<DeployKey | null>(null);
  const [inviteForm, setInviteForm] = useState({ login: '', role: 'write' as MemberRole });
  const [keyForm, setKeyForm] = useState({ title: '', key: '', readOnly: true });

  const loginValid = inviteForm.login.trim().length >= 2 && !members.some((member) => member.login === inviteForm.login.trim());
  const keyValid = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)\s+[A-Za-z0-9+/=]+/.test(keyForm.key.trim());

  function changeRole(login: string, role: MemberRole) {
    setMembers((previous) => previous.map((member) => (member.login === login ? { ...member, role } : member)));
    pushToast({ title: `${login} is now ${ROLE_LABEL[role].toLowerCase()}`, description: 'Access is applied immediately across clones and API requests.', variant: 'success' });
  }

  function confirmRemoveMember() {
    if (!removeMember) return;
    setMembers((previous) => previous.filter((member) => member.login !== removeMember.login));
    pushToast({ title: `${removeMember.login} removed from the repository`, variant: 'danger' });
    setRemoveMember(null);
  }

  function addInvite() {
    if (!loginValid) return;
    const login = inviteForm.login.trim();
    const invite: Invite = {
      id: uid('inv'),
      email: login.includes('@') ? login : `${login}@${repo.owner.replace('-labs', '')}.dev`,
      role: inviteForm.role,
      invitedAt: new Date().toISOString(),
    };
    setInvites((previous) => [invite, ...previous]);
    setInviteOpen(false);
    setInviteForm({ login: '', role: 'write' });
    pushToast({ title: 'Invitation sent', description: `${invite.email} · ${ROLE_LABEL[invite.role]} access`, variant: 'success' });
  }

  function addDeployKey() {
    if (!keyValid || !keyForm.title.trim()) return;
    const key: DeployKey = {
      id: uid('dk'),
      title: keyForm.title.trim(),
      key: keyForm.key.trim(),
      fingerprint: fingerprintFor(keyForm.key.trim()),
      readOnly: keyForm.readOnly,
      createdAt: new Date().toISOString(),
    };
    setKeys((previous) => [key, ...previous]);
    setKeyOpen(false);
    setKeyForm({ title: '', key: '', readOnly: true });
    pushToast({ title: 'Deploy key added', description: `${key.title} · ${key.readOnly ? 'read-only' : 'read-write'}`, variant: 'success' });
  }

  function confirmRemoveKey() {
    if (!removeKey) return;
    setKeys((previous) => previous.filter((key) => key.id !== removeKey.id));
    pushToast({ title: 'Deploy key removed', description: 'The holder can no longer clone this repository.', variant: 'danger' });
    setRemoveKey(null);
  }

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Access</h1>
          <p className="ops-settings-head__desc">
            People and deploy keys with access to {repo.owner}/{repo.name}. Members inherit access through{' '}
            <span className="ops-link-text">nimbus-labs</span> teams.
          </p>
        </div>
        <Button variant="primary" onClick={() => setInviteOpen(true)}>
          <Plus /> Invite people
        </Button>
      </header>

      <SettingsCard
        title="Collaborators"
        description={`${members.length} ${plural(members.length, 'person', 'people')} with direct access.`}
        aside={<Badge variant="muted">Direct access</Badge>}
      >
        <div className="ops-people">
          {members.map((member) => {
            const info = user(member.login);
            return (
              <div className="ops-person" key={member.login}>
                <Avatar login={member.login} size="md" />
                <div className="ops-person__identity">
                  <div className="ops-person__name">
                    {info.name} <span className="ops-person__login">@{member.login}</span>
                  </div>
                  <div className="ops-person__meta">
                    {info.role ?? 'Engineer'} · {info.location ?? 'Remote'}
                  </div>
                </div>
                <select
                  className="select ops-person__role"
                  value={member.role}
                  onChange={(event) => changeRole(member.login, event.target.value as MemberRole)}
                  aria-label={`Role for ${member.login}`}
                  disabled={member.role === 'owner'}
                  title={member.role === 'owner' ? 'The repository owner role cannot be changed.' : undefined}
                >
                  {(['owner', 'admin', 'write', 'read'] as MemberRole[]).map((role) => (
                    <option key={role} value={role}>
                      {ROLE_LABEL[role]}
                    </option>
                  ))}
                </select>
                {member.role === 'owner' ? (
                  <span className="ops-person__lock" title="The repository owner cannot be removed.">
                    <Shield />
                  </span>
                ) : (
                  <IconButton label={`Remove ${member.login}`} icon={X} danger onClick={() => setRemoveMember(member)} />
                )}
              </div>
            );
          })}
        </div>

        {invites.length > 0 && (
          <div className="ops-invites">
            <h3 className="ops-drawer-subtitle">Pending invitations</h3>
            {invites.map((invite) => (
              <div className="ops-invite-row" key={invite.id}>
                <span className="ops-invite-row__mail">{invite.email}</span>
                <Badge variant="warning">{ROLE_LABEL[invite.role]}</Badge>
                <span className="ops-muted">
                  invited <RelativeTime value={invite.invitedAt} />
                </span>
                <div className="spacer" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setInvites((previous) => previous.filter((item) => item.id !== invite.id));
                    pushToast({ title: 'Invitation cancelled', description: invite.email, variant: 'info' });
                  }}
                >
                  Cancel invite
                </Button>
              </div>
            ))}
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title="Deploy keys"
        description="SSH keys that grant machine access to this repository. Read-only keys are recommended for CI."
        aside={
          <Button size="sm" onClick={() => setKeyOpen(true)}>
            <Plus /> Add deploy key
          </Button>
        }
      >
        {keys.length === 0 ? (
          <div className="ops-inline-empty">
            <KeyRound />
            <div>
              <strong>No deploy keys</strong>
              <span>Add a key for runners and build hosts that need read access.</span>
            </div>
            <Button size="sm" onClick={() => setKeyOpen(true)}>
              Add deploy key
            </Button>
          </div>
        ) : (
          <div className="ops-keys">
            {keys.map((key) => (
              <div className="ops-key" key={key.id}>
                <div className="ops-key__head">
                  <KeyRound />
                  <div className="grow">
                    <div className="ops-key__title">{key.title}</div>
                    <code className="ops-key__fingerprint mono">{key.fingerprint}</code>
                  </div>
                  <Badge variant={key.readOnly ? 'muted' : 'warning'}>
                    {key.readOnly ? 'read-only' : 'read-write'}
                  </Badge>
                  <CopyButton value={key.key} label="Copy deploy key" />
                  <IconButton
                    label={`Remove deploy key ${key.title}`}
                    icon={Trash2}
                    danger
                    onClick={() => setRemoveKey(key)}
                  />
                </div>
                <div className="ops-key__foot">
                  <code className="ops-key__material mono">{key.key.slice(0, 46)}…</code>
                  <span className="ops-muted">
                    added <RelativeTime value={key.createdAt} />
                  </span>
                  <div className="spacer" />
                  <span className="ops-muted">Allow write access</span>
                  <Switch
                    checked={!key.readOnly}
                    label={`Toggle write access for ${key.title}`}
                    onChange={(write) => {
                      setKeys((previous) =>
                        previous.map((item) => (item.id === key.id ? { ...item, readOnly: !write } : item)),
                      );
                      pushToast({
                        title: `${key.title}: ${write ? 'read-write' : 'read-only'}`,
                        description: 'New permissions apply to the next SSH connection.',
                        variant: 'info',
                      });
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsCard>

      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite people"
        description={`Give a teammate access to ${repo.owner}/${repo.name}. They receive an email with a sign-in link.`}
        footer={
          <>
            <span className="modal-footer__hint">Seats remaining: 16 of 50</span>
            <Button onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={!loginValid} onClick={addInvite}>
              <Send /> Send invitation
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <label className="field">
            <span className="field-label">Username or email</span>
            <input
              className="input"
              value={inviteForm.login}
              placeholder="jules-b or jules-b@nimbus.dev"
              onChange={(event) => setInviteForm((previous) => ({ ...previous, login: event.target.value }))}
            />
            <span className="field-hint">
              {inviteForm.login.trim() && !loginValid
                ? 'This person already has direct access to the repository.'
                : 'They will join with access to this repository only.'}
            </span>
          </label>
          <label className="field">
            <span className="field-label">Role</span>
            <select
              className="select"
              value={inviteForm.role}
              onChange={(event) => setInviteForm((previous) => ({ ...previous, role: event.target.value as MemberRole }))}
            >
              <option value="write">Write — push and manage pull requests</option>
              <option value="read">Read — clone and view</option>
              <option value="admin">Admin — manage settings and access</option>
            </select>
          </label>
        </div>
      </Modal>

      <Modal
        open={keyOpen}
        onClose={() => setKeyOpen(false)}
        title="Add deploy key"
        description="Paste a public SSH key. The private key never leaves the machine that generated it."
        footer={
          <>
            <span className="modal-footer__hint">{keyValid ? 'Key format recognised' : 'Expected ssh-ed25519, ssh-rsa or ECDSA'}</span>
            <Button onClick={() => setKeyOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={!keyValid || !keyForm.title.trim()} onClick={addDeployKey}>
              <Plus /> Add key
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <label className="field">
            <span className="field-label">Title</span>
            <input
              className="input"
              value={keyForm.title}
              placeholder="ci-runner checkout"
              onChange={(event) => setKeyForm((previous) => ({ ...previous, title: event.target.value }))}
            />
          </label>
          <label className="field">
            <span className="field-label">Key</span>
            <textarea
              className={cn('textarea input--mono', keyForm.key && !keyValid && 'is-invalid')}
              rows={4}
              value={keyForm.key}
              placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI… user@host"
              onChange={(event) => setKeyForm((previous) => ({ ...previous, key: event.target.value }))}
              spellCheck={false}
            />
            <span className="field-hint">Copy the contents of the public key file, not the private key.</span>
          </label>
          <ToggleRow
            title="Allow write access"
            description="Read-write keys can push commits. Keep this off for runners that only need to clone."
            checked={!keyForm.readOnly}
            onChange={(write) => setKeyForm((previous) => ({ ...previous, readOnly: !write }))}
          />
        </div>
      </Modal>

      <Modal
        open={Boolean(removeMember)}
        onClose={() => setRemoveMember(null)}
        title={removeMember ? `Remove ${removeMember.login}?` : 'Remove member'}
        description="They lose direct access immediately. Existing clones on their machines are unaffected."
        footer={
          <>
            <Button onClick={() => setRemoveMember(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmRemoveMember}>
              Remove access
            </Button>
          </>
        }
      >
        <div className="ops-callout ops-callout--warning">
          <CircleAlert />
          <div>
            <strong>Check team access first.</strong>
            <span>{removeMember?.login} may still have access through a nimbus-labs team.</span>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(removeKey)}
        onClose={() => setRemoveKey(null)}
        title="Remove deploy key?"
        description={removeKey ? `${removeKey.title} will immediately lose SSH access to this repository.` : undefined}
        footer={
          <>
            <Button onClick={() => setRemoveKey(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmRemoveKey}>
              <Trash2 /> Remove key
            </Button>
          </>
        }
      >
        <code className="ops-key__fingerprint mono">{removeKey?.fingerprint}</code>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Integrations
 * ------------------------------------------------------------------ */

function IntegrationsSection({ repo, connectedCount }: { repo: Repo; connectedCount: number }) {
  const { pushToast } = useApp();
  const [integrations, setIntegrations] = useStoredState<IntegrationState[]>(
    `forgelite.repoIntegrations.${repo.id}`,
    INTEGRATION_CATALOG.map((item) => ({
      id: item.id,
      connected: Boolean(item.connectedBy),
      config: { channel: item.defaultChannel, events: item.events },
    })),
  );
  const [configureId, setConfigureId] = useState<string | null>(null);
  const [draftChannel, setDraftChannel] = useState('');
  const [draftEvents, setDraftEvents] = useState<string[]>([]);

  const configured = integrations.filter((item) => item.connected).length;

  function openConfigure(id: string) {
    const integration = integrations.find((item) => item.id === id);
    if (!integration) return;
    setConfigureId(id);
    setDraftChannel(integration.config.channel);
    setDraftEvents(integration.config.events);
  }

  function toggle(id: string, connected: boolean) {
    setIntegrations((previous) =>
      previous.map((item) =>
        item.id === id
          ? { ...item, connected, config: { ...item.config, events: connected ? item.config.events : [] } }
          : item,
      ),
    );
    const meta = INTEGRATION_CATALOG.find((item) => item.id === id);
    pushToast({
      title: connected ? `${meta?.name} connected` : `${meta?.name} disconnected`,
      description: connected
        ? `Events will be delivered to ${integrations.find((item) => item.id === id)?.config.channel}.`
        : 'The integration stops receiving repository events.',
      variant: connected ? 'success' : 'info',
    });
  }

  function saveConfigure() {
    if (!configureId) return;
    setIntegrations((previous) =>
      previous.map((item) =>
        item.id === configureId ? { ...item, config: { channel: draftChannel, events: draftEvents } } : item,
      ),
    );
    setConfigureId(null);
    pushToast({ title: 'Integration updated', description: `${draftEvents.length} events · ${draftChannel}`, variant: 'success' });
  }

  const activeMeta = INTEGRATION_CATALOG.find((item) => item.id === configureId);

  return (
    <div className="ops-settings-content">
      <header className="ops-settings-head">
        <div>
          <h1 className="ops-settings-head__title">Integrations</h1>
          <p className="ops-settings-head__desc">
            Connect the tools that already watch this repository. {configured} of {INTEGRATION_CATALOG.length}{' '}
            integrations connected for {repo.name}.
          </p>
        </div>
        <Badge variant={configured > 0 ? 'success' : 'muted'}>
          {configured} in {repo.owner}
        </Badge>
      </header>

      <div className="ops-integration-grid">
        {INTEGRATION_CATALOG.map((meta) => {
          const state = integrations.find((item) => item.id === meta.id);
          const connected = Boolean(state?.connected);
          const Icon = meta.icon;
          return (
            <section className={cn('card ops-integration', connected && 'is-connected')} key={meta.id}>
              <div className="ops-integration__head">
                <span className="ops-integration__icon">
                  <Icon />
                </span>
                <div className="grow">
                  <div className="ops-integration__name">{meta.name}</div>
                  <div className="ops-integration__sub">
                    {connected ? (
                      <span className="text-success">
                        <Check /> Connected to {state?.config.channel}
                      </span>
                    ) : (
                      <span className="ops-muted">Not connected</span>
                    )}
                  </div>
                </div>
                <Switch
                  checked={connected}
                  onChange={(next) => toggle(meta.id, next)}
                  label={`Connect ${meta.name}`}
                />
              </div>
              <p className="ops-integration__desc">{meta.description}</p>
              <div className="ops-integration__events">
                {meta.events.map((event) => (
                  <span className="ops-event-chip mono" key={event}>
                    {event}
                  </span>
                ))}
              </div>
              <div className="ops-integration__foot">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => openConfigure(meta.id)}
                  disabled={!connected}
                  title={!connected ? `Connect ${meta.name} first to configure its channel and events.` : undefined}
                >
                  <Pencil /> Configure
                </Button>
                {connected && meta.connectedBy && (
                  <span className="ops-muted">
                    connected by <UserLink login={meta.connectedBy} />
                  </span>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <div className="ops-callout ops-callout--info">
        <Workflow />
        <div>
          <strong>Instance-wide integrations</strong>
          <span>
            Slack and PagerDuty are also configured at the instance level. Repository connections override
            the default channel for deliveries that originate here.
          </span>
        </div>
      </div>

      <Modal
        open={Boolean(configureId)}
        onClose={() => setConfigureId(null)}
        title={activeMeta ? `Configure ${activeMeta.name}` : 'Configure integration'}
        description={activeMeta?.description}
        footer={
          <>
            <span className="modal-footer__hint">{draftEvents.length} events selected</span>
            <Button onClick={() => setConfigureId(null)}>Cancel</Button>
            <Button variant="primary" onClick={saveConfigure} disabled={!draftChannel.trim()}>
              Save integration
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <label className="field">
            <span className="field-label">{activeMeta?.channelLabel ?? 'Channel'}</span>
            <input
              className="input"
              value={draftChannel}
              onChange={(event) => setDraftChannel(event.target.value)}
              spellCheck={false}
            />
            <span className="field-hint">Where notifications for this repository are delivered.</span>
          </label>
          <div className="field">
            <span className="field-label">Events</span>
            <div className="ops-event-grid">
              {webhookEventCatalog.slice(0, 6).map((event) => (
                <label
                  className={cn('ops-event-option', draftEvents.includes(event.id) && 'is-selected')}
                  key={event.id}
                >
                  <input
                    type="checkbox"
                    checked={draftEvents.includes(event.id)}
                    onChange={() =>
                      setDraftEvents((previous) =>
                        previous.includes(event.id)
                          ? previous.filter((item) => item !== event.id)
                          : [...previous, event.id],
                      )
                    }
                  />
                  <span className="ops-event-option__copy">
                    <span className="mono">{event.label}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
