import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  Copy,
  Cpu,
  Download,
  Gauge,
  HardDrive,
  History,
  LayoutDashboard,
  LoaderCircle,
  MemoryStick,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  ServerCog,
  Shield,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Users,
  Webhook,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useApp } from '../app-context';
import {
  activity30d,
  auditActionCatalog,
  auditEntries,
  buildQueue,
  incidents,
  instanceInfo,
  instanceTotals,
  runnerFleetTotals,
  runnerRegistrationToken,
  serviceHealth,
  storageUsage,
  type ActivityDay,
  type ServiceIncident,
  type StorageSegment,
} from '../data/admin';
import type { AuditEntry, Runner, ServiceHealth } from '../types';
import type { AdminViewProps } from './contracts';
import {
  Avatar,
  Badge,
  Button,
  CopyButton,
  Drawer,
  EmptyState,
  IconButton,
  Kbd,
  Modal,
  RelativeTime,
  SegmentedControl,
  Skeleton,
  Tabs,
  UserLink,
} from '../components/ui';
import {
  GaugeBar,
  HealthDot,
  PageHeader,
  StatTile,
  daysUntil,
  meterStyle,
  useDelayedReady,
  useStoredState,
} from '../components/ops/primitives';
import { cn, copyToClipboard, formatDate, formatDateTime, isTypingTarget, plural } from '../lib/utils';
import '../styles/ops.css';

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const ADMIN_SECTIONS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'runners', label: 'Runners', icon: ServerCog },
  { id: 'audit', label: 'Audit log', icon: ScrollText },
] as const;

type AdminSectionId = (typeof ADMIN_SECTIONS)[number]['id'];

type OverallStatus = 'operational' | 'degraded' | 'down';

function overallStatus(services: ServiceHealth[]): OverallStatus {
  if (services.some((service) => service.status === 'down')) return 'down';
  if (services.some((service) => service.status === 'degraded')) return 'degraded';
  return 'operational';
}

function overallLabel(status: OverallStatus): string {
  if (status === 'down') return 'Partial outage';
  if (status === 'degraded') return 'Degraded performance';
  return 'All systems operational';
}

function dayShort(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function actionTone(action: string): 'success' | 'danger' | 'warning' | 'info' | 'muted' | 'accent' {
  if (action.includes('failed') || action.includes('removed') || action.includes('revoked')) return 'danger';
  if (action.includes('restarted') || action.includes('exported')) return 'warning';
  if (action.includes('created') || action.includes('registered')) return 'success';
  if (action.includes('updated') || action.includes('visibility')) return 'info';
  return 'muted';
}

function hashFor(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function uptimeStrip(service: ServiceHealth): boolean[] {
  const hash = hashFor(service.name);
  const days = 30;
  return Array.from({ length: days }, (_, index) => {
    if (service.status === 'operational') return true;
    if (service.status === 'degraded') {
      return index > 23 - (hash % 3) && index < 27 - (hash % 2);
    }
    return index < 28;
  });
}

function triggerDownload(filename: string, body: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([body], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------ *
 * Root
 * ------------------------------------------------------------------ */

export function AdminView({ section }: AdminViewProps) {
  const sectionId: AdminSectionId = (ADMIN_SECTIONS.find((item) => item.id === section)?.id ?? 'overview') as AdminSectionId;
  const { pushToast, navigate } = useApp();
  const [lastChecked, setLastChecked] = useState(() => new Date().toISOString());
  const [checking, setChecking] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [upgradeScheduled, setUpgradeScheduled] = useStoredState('forgelite.admin.upgradeScheduled', false);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  const status = overallStatus(serviceHealth);
  const degraded = serviceHealth.filter((service) => service.status !== 'operational').length;

  function checkForUpdates() {
    if (checking) return;
    setChecking(true);
    const timer = window.setTimeout(() => {
      setChecking(false);
      setLastChecked(new Date().toISOString());
      if (instanceInfo.updateAvailable) {
        setUpdateOpen(true);
        pushToast({
          title: `ForgeLite ${instanceInfo.latestVersion} is available`,
          description: `You are running ${instanceInfo.version} on the ${instanceInfo.updateChannel} channel.`,
          variant: 'info',
        });
      } else {
        pushToast({ title: 'You are on the latest stable release', description: `ForgeLite ${instanceInfo.version}`, variant: 'success' });
      }
    }, 900);
    timers.current.push(timer);
  }

  function downloadDiagnostics() {
    const body = [
      `ForgeLite diagnostics bundle`,
      `instance: ${instanceInfo.name}`,
      `hostname: ${instanceInfo.hostname}`,
      `version: ${instanceInfo.version} (${instanceInfo.updateChannel})`,
      `generated: ${new Date().toISOString()}`,
      `uptime: ${instanceInfo.uptime} over ${instanceInfo.uptimeDays} days`,
      ``,
      `services:`,
      ...serviceHealth.map((service) => `  ${service.status.padEnd(12)} ${service.name} · ${service.latency} · ${service.uptime}`),
      ``,
      `incidents:`,
      ...incidents.map((incident) => `  [${incident.severity}] ${incident.title} (${incident.service}, ${incident.status})`),
      ``,
      `capacity:`,
      `  repositories: ${instanceTotals.repositories}`,
      `  users: ${instanceTotals.users}`,
      `  runners: ${instanceTotals.activeRunners}/${instanceTotals.totalRunners} active`,
      `  storage: ${storageUsage.usedGb} GB / ${storageUsage.totalGb} GB`,
    ].join('\n');
    triggerDownload(`forgelite-diagnostics-${instanceInfo.version}.txt`, body);
    pushToast({ title: 'Diagnostics bundle downloaded', description: 'Secrets and tokens are excluded from the bundle.', variant: 'success' });
  }

  return (
    <div className="page-wrap ops-page admin-page">
      <PageHeader
        eyebrow={
          <span className="ops-eyebrow">
            <Shield /> Self-hosted instance
          </span>
        }
        title="Instance administration"
        description={
          <>
            <span className="mono">{instanceInfo.name}</span> · {instanceInfo.hostname} · {instanceInfo.region}. You
            are an instance administrator on this ForgeLite deployment.
          </>
        }
        meta={
          <>
            <Badge variant="accent">ForgeLite {instanceInfo.version}</Badge>
            <Badge variant="muted">{instanceInfo.updateChannel} channel</Badge>
            <Badge variant="muted">{instanceInfo.edition}</Badge>
            {upgradeScheduled ? (
              <Badge variant="warning">
                <Clock3 /> upgrade scheduled
              </Badge>
            ) : instanceInfo.updateAvailable ? (
              <Badge variant="info">update available</Badge>
            ) : null}
            <span className="ops-muted">
              probes checked <RelativeTime value={lastChecked} />
            </span>
          </>
        }
        actions={
          <>
            <Button onClick={downloadDiagnostics}>
              <Download /> Diagnostics
            </Button>
            <Button variant="primary" onClick={checkForUpdates} loading={checking}>
              <RefreshCw /> Check for updates
            </Button>
          </>
        }
      />

      <div className="admin-layout">
        <aside className="admin-side">
          <div className="ops-settings-side__label">Instance admin</div>
          <nav className="ops-settings-nav" aria-label="Instance administration sections">
            {ADMIN_SECTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <a
                  key={item.id}
                  className={cn('ops-settings-nav__item', sectionId === item.id && 'is-active')}
                  href={`/admin/${item.id}`}
                  data-internal
                  aria-current={sectionId === item.id ? 'page' : undefined}
                >
                  <Icon />
                  <span>{item.label}</span>
                  {item.id === 'runners' && <span className="ops-settings-nav__count">{instanceTotals.totalRunners}</span>}
                  <ChevronRight className="ops-settings-nav__chev" />
                </a>
              );
            })}
          </nav>
          <div className="admin-side__status">
            <HealthDot status={status} />
            <div>
              <div className="admin-side__status-title">{overallLabel(status)}</div>
              <div className="admin-side__status-sub">
                {degraded === 0 ? 'All probes within SLO' : `${degraded} services need attention`}
              </div>
            </div>
          </div>
          <div className="ops-settings-side__note">
            <Server />
            <span>
              {instanceTotals.repositories} repositories · {instanceTotals.users} members · {instanceInfo.uptime} uptime
            </span>
          </div>
          <a className="ops-settings-nav__item" href="/" data-internal>
            <ArrowRight className="ops-flip" />
            <span>Back to dashboard</span>
          </a>
          <button
            type="button"
            className="ops-settings-nav__item ops-settings-nav__item--button"
            onClick={() => navigate('/settings/tokens')}
          >
            <ShieldCheck />
            <span>Account settings</span>
            <ChevronRight className="ops-settings-nav__chev" />
          </button>
        </aside>

        <main className="admin-main">
          {sectionId === 'overview' && (
            <Overview
              status={status}
              degraded={degraded}
              checking={checking}
              onCheck={() => {
                setChecking(true);
                const timer = window.setTimeout(() => {
                  setChecking(false);
                  setLastChecked(new Date().toISOString());
                  pushToast({ title: 'Health probes refreshed', description: `${serviceHealth.length} services checked in 780 ms.`, variant: 'success' });
                }, 800);
                timers.current.push(timer);
              }}
            />
          )}
          {sectionId === 'runners' && <RunnersPage />}
          {sectionId === 'audit' && <AuditPage />}
        </main>
      </div>

      <Modal
        open={updateOpen}
        onClose={() => setUpdateOpen(false)}
        size="lg"
        title={`Upgrade to ForgeLite ${instanceInfo.latestVersion}`}
        description={`A newer release is available on the ${instanceInfo.updateChannel} channel. Upgrades run inside the maintenance window and keep the instance online.`}
        footer={
          <>
            <span className="modal-footer__hint">Maintenance window · {instanceInfo.maintenanceWindow}</span>
            <Button onClick={() => setUpdateOpen(false)}>Later</Button>
            <Button
              variant="primary"
              disabled={upgradeScheduled}
              onClick={() => {
                setUpgradeScheduled(true);
                setUpdateOpen(false);
                pushToast({
                  title: 'Upgrade scheduled',
                  description: `${instanceInfo.latestVersion} will be applied during ${instanceInfo.maintenanceWindow}. A snapshot is taken first.`,
                  variant: 'success',
                });
              }}
            >
              {upgradeScheduled ? <Check /> : <Download />}
              {upgradeScheduled ? 'Already scheduled' : 'Schedule upgrade'}
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <div className="admin-release">
            <div>
              <span className="ops-muted">Current</span>
              <strong className="mono">{instanceInfo.version}</strong>
            </div>
            <ArrowRight className="ops-release-arrow" />
            <div>
              <span className="ops-muted">Target</span>
              <strong className="mono">{instanceInfo.latestVersion}</strong>
            </div>
            <div className="spacer" />
            <Badge variant="info">release candidate</Badge>
          </div>
          <div className="admin-release-notes">
            <h3 className="ops-drawer-subtitle">Highlights</h3>
            <ul className="ops-bullets">
              <li>Workflow log streaming now resumes after a runner reconnects instead of restarting the pane.</li>
              <li>Webhook deliveries expose a replay button and retain request bodies for 14 days.</li>
              <li>PostgreSQL connection pool metrics are exported to the instance Prometheus endpoint.</li>
              <li>Fixes a rare deadlock when two repositories share a deploy key fingerprint.</li>
            </ul>
            <div className="ops-callout ops-callout--warning">
              <TriangleAlert />
              <div>
                <strong>Pre-upgrade checklist</strong>
                <span>
                  Take a snapshot, confirm the external PostgreSQL version, and drain the runner queue. Rollback
                  keeps the previous image tagged on the host.
                </span>
              </div>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Overview
 * ------------------------------------------------------------------ */

function Overview({
  status,
  degraded,
  checking,
  onCheck,
}: {
  status: OverallStatus;
  degraded: number;
  checking: boolean;
  onCheck: () => void;
}) {
  const [serviceOpen, setServiceOpen] = useState<ServiceHealth | null>(null);
  const [range, setRange] = useState<'7' | '14' | '30'>('14');
  const storagePercent = (storageUsage.usedGb / storageUsage.totalGb) * 100;
  const activeIncidents = incidents;

  const days = Number(range);
  const series = useMemo(() => activity30d.slice(activity30d.length - days), [days]);
  const maxRuns = Math.max(...series.map((day) => day.runs), 1);
  const totals = useMemo(
    () =>
      series.reduce(
        (accumulator, day) => ({
          runs: accumulator.runs + day.runs,
          failures: accumulator.failures + day.failures,
          pushes: accumulator.pushes + day.pushes,
          merges: accumulator.merges + day.merges,
        }),
        { runs: 0, failures: 0, pushes: 0, merges: 0 },
      ),
    [series],
  );
  const successRate = totals.runs === 0 ? 100 : ((totals.runs - totals.failures) / totals.runs) * 100;
  const peakDay = series.reduce<ActivityDay>((best, day) => (day.runs > best.runs ? day : best), series[0]);

  return (
    <div className="admin-content">
      <section className={cn('admin-hero', `admin-hero--${status}`)}>
        <div className="admin-hero__main">
          <span className="admin-hero__signal" aria-hidden="true">
            {status === 'operational' ? <CircleCheck /> : <TriangleAlert />}
          </span>
          <div className="grow">
            <div className="admin-hero__state">{overallLabel(status)}</div>
            <p className="admin-hero__detail">
              {degraded > 0
                ? `${degraded} services are outside their SLO — object storage compaction and the search re-indexer. Repositories, Git and runners are unaffected.`
                : 'Every probe is within its SLO. The instance is serving Git, the web app and workflow runners normally.'}
            </p>
            <div className="admin-hero__facts">
              <span>
                <span className="admin-hero__fact-value">{instanceInfo.uptime}</span> availability
              </span>
              <span>
                <span className="admin-hero__fact-value">{instanceInfo.uptimeDays} days</span> since last restart
              </span>
              <span>
                <span className="admin-hero__fact-value">{instanceInfo.version}</span> self-hosted
              </span>
              <span>
                <span className="admin-hero__fact-value">{instanceInfo.seatsUsed}/{instanceInfo.seatsTotal}</span>{' '}
                seats in use
              </span>
            </div>
          </div>
          <div className="admin-hero__side">
            <div className="admin-hero__side-row">
              <span>Last backup</span>
              <strong>
                <RelativeTime value={instanceInfo.lastBackupAt} />
              </strong>
            </div>
            <div className="admin-hero__side-row">
              <span>Backup size</span>
              <strong>{storageUsage.backupSizeGb} GB</strong>
            </div>
            <div className="admin-hero__side-row">
              <span>Queue</span>
              <strong>
                {buildQueue.running} running · {buildQueue.pending} pending
              </strong>
            </div>
            <div className="admin-hero__side-row">
              <span>Update channel</span>
              <strong className="mono">{instanceInfo.updateChannel}</strong>
            </div>
          </div>
        </div>

        {activeIncidents.length > 0 && (
          <div className="admin-hero__incidents">
            {activeIncidents.map((incident) => (
              <div className="admin-incident-line" key={incident.id}>
                <Badge variant={incident.severity === 'major' ? 'danger' : 'warning'}>{incident.severity}</Badge>
                <span className="admin-incident-line__title">{incident.title}</span>
                <span className="ops-muted">
                  {incident.service} · opened <RelativeTime value={incident.startedAt} /> · {incident.owner}
                </span>
                <Badge variant="muted">{incident.status}</Badge>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="admin-stats">
        <StatTile
          label="Repositories"
          value={instanceTotals.repositories}
          icon={Boxes}
          trend={{ direction: 'up', label: '+3 this week', good: true }}
          hint={`${instanceTotals.privateRepositories} private`}
        />
        <StatTile
          label="Members"
          value={instanceTotals.users}
          icon={Users}
          trend={{ direction: 'up', label: '+2 pending invites', good: true }}
          hint={`${instanceInfo.seatsTotal - instanceInfo.seatsUsed} seats available`}
        />
        <StatTile
          label="Runs (24h)"
          value={instanceTotals.runsLast24h}
          icon={Workflow}
          tone="accent"
          hint={`${buildQueue.failureRate}% failure rate`}
        />
        <StatTile
          label="Active runners"
          value={`${instanceTotals.activeRunners}/${instanceTotals.totalRunners}`}
          icon={ServerCog}
          tone={instanceTotals.activeRunners < instanceTotals.totalRunners ? 'warning' : 'success'}
          hint={`${instanceTotals.totalRunners - instanceTotals.activeRunners} paused or offline`}
        />
        <StatTile
          label="Webhook deliveries"
          value={instanceTotals.webhookDeliveries24h.toLocaleString('en')}
          icon={Webhook}
          hint={`${instanceTotals.failedDeliveries24h} failed in 24h`}
          tone={instanceTotals.failedDeliveries24h > 50 ? 'warning' : 'default'}
        />
        <StatTile
          label="Storage used"
          value={`${Math.round(storagePercent)}%`}
          icon={HardDrive}
          hint={`${storageUsage.usedGb} of ${storageUsage.totalGb} GB`}
          tone={storagePercent > 80 ? 'danger' : storagePercent > 70 ? 'warning' : 'default'}
        />
      </div>

      <div className="admin-grid admin-grid--chart">
        <section className="card admin-chart-card">
          <div className="admin-card-head">
            <div>
              <h2 className="ops-section-title">Instance activity</h2>
              <p className="ops-section-sub">
                Successful and failed workflow runs per day across every repository.
              </p>
            </div>
            <SegmentedControl
              value={range}
              onChange={(next) => setRange(next)}
              ariaLabel="Activity range"
              options={[
                { value: '7', label: '7 days' },
                { value: '14', label: '14 days' },
                { value: '30', label: '30 days' },
              ]}
            />
          </div>

          <div className="admin-chart__summary">
            <span>
              <strong>{totals.runs.toLocaleString('en')}</strong> runs
            </span>
            <span>
              <strong>{successRate.toFixed(1)}%</strong> succeeded
            </span>
            <span>
              <strong>{totals.pushes.toLocaleString('en')}</strong> pushes
            </span>
            <span>
              <strong>{totals.merges.toLocaleString('en')}</strong> merges
            </span>
            <span className="admin-chart__peak">
              peak <strong>{dayShort(peakDay.date)}</strong> · {peakDay.runs} runs
            </span>
          </div>

          <ActivityChart series={series} maxRuns={maxRuns} />

          <div className="admin-chart__legend">
            <span>
              <span className="admin-chart__swatch admin-chart__swatch--success" /> successful
            </span>
            <span>
              <span className="admin-chart__swatch admin-chart__swatch--failure" /> failed
            </span>
            <span className="ops-muted">Hover or focus a bar for the full day breakdown.</span>
          </div>
        </section>

        <section className="card admin-capacity-card">
          <div className="admin-card-head">
            <div>
              <h2 className="ops-section-title">Capacity</h2>
              <p className="ops-section-sub">Storage, build queue and licensed seats.</p>
            </div>
          </div>

          <div className="admin-capacity">
            <div className="admin-capacity__block">
              <div className="admin-capacity__head">
                <span>
                  <HardDrive /> Storage
                </span>
                <span className="ops-muted">
                  {storageUsage.usedGb} / {storageUsage.totalGb} GB
                </span>
              </div>
              <GaugeBar
                ariaLabel={`Storage used: ${storageUsage.usedGb} of ${storageUsage.totalGb} gigabytes`}
                segments={storageUsage.segments.map((segment: StorageSegment) => ({
                  id: segment.id,
                  label: segment.label,
                  value: segment.gb,
                  tone: segment.tone,
                }))}
              />
              <div className="admin-capacity__legend">
                {storageUsage.segments.map((segment) => (
                  <span key={segment.id}>
                    <span className={`admin-chart__swatch admin-chart__swatch--${segment.tone}`} />
                    {segment.label} <span className="ops-muted">{segment.gb} GB</span>
                  </span>
                ))}
              </div>
              <div className="admin-capacity__note">
                <Check /> Last backup <RelativeTime value={storageUsage.lastBackupAt} /> · {storageUsage.backupSchedule}
              </div>
            </div>

            <div className="admin-capacity__block">
              <div className="admin-capacity__head">
                <span>
                  <Gauge /> Build queue
                </span>
                <span className="ops-muted">
                  {buildQueue.running + buildQueue.pending} / {buildQueue.capacity} slots
                </span>
              </div>
              <div className="admin-slots" aria-label={`${buildQueue.running} running and ${buildQueue.pending} pending jobs out of ${buildQueue.capacity} slots`}>
                {Array.from({ length: buildQueue.capacity }, (_, index) => (
                  <span
                    key={index}
                    className={cn(
                      'admin-slot',
                      index < buildQueue.running && 'admin-slot--running',
                      index >= buildQueue.running && index < buildQueue.running + buildQueue.pending && 'admin-slot--pending',
                    )}
                  />
                ))}
              </div>
              <div className="admin-capacity__metrics">
                <span>
                  <span className="ops-muted">Average wait</span> {buildQueue.avgWaitSeconds}s
                </span>
                <span>
                  <span className="ops-muted">p95 wait</span> {buildQueue.p95WaitSeconds}s
                </span>
                <span>
                  <span className="ops-muted">Runs last hour</span> {buildQueue.runsLastHour}
                </span>
              </div>
              <div className="admin-capacity__note">
                <Clock3 /> Longest wait: <span className="mono">{buildQueue.longestWaitLabel}</span>
              </div>
            </div>

            <div className="admin-capacity__block">
              <div className="admin-capacity__head">
                <span>
                  <ShieldCheck /> Licensed seats
                </span>
                <span className="ops-muted">
                  {instanceInfo.seatsUsed} / {instanceInfo.seatsTotal}
                </span>
              </div>
              <div className="admin-meter">
                <span style={meterStyle((instanceInfo.seatsUsed / instanceInfo.seatsTotal) * 100)} />
              </div>
              <div className="admin-capacity__note">
                {instanceInfo.seatsTotal - instanceInfo.seatsUsed} seats available · {instanceTotals.pendingInvites}{' '}
                pending invitations
              </div>
              <div className="admin-capacity__note">
                <Shield /> {instanceInfo.edition} · released {formatDate(instanceInfo.releasedAt)}
              </div>
            </div>
          </div>
        </section>
      </div>

      <section className="card admin-services">
        <div className="admin-card-head">
          <div>
            <h2 className="ops-section-title">Service health</h2>
            <p className="ops-section-sub">
              {serviceHealth.length} probes from the instance status monitor. Click a service for its incident
              history.
            </p>
          </div>
          <Button size="sm" onClick={onCheck} loading={checking}>
            <RefreshCw /> Refresh probes
          </Button>
        </div>
        <div className="admin-service-grid">
          {serviceHealth.map((service) => {
            const incident = incidents.find((item) => item.service === service.name);
            return (
              <button
                type="button"
                className={cn('admin-service', `admin-service--${service.status}`)}
                key={service.name}
                onClick={() => setServiceOpen(service)}
              >
                <div className="admin-service__head">
                  <HealthDot status={service.status} />
                  <span className="admin-service__name">{service.name}</span>
                  <ChevronRight className="admin-service__chev" />
                </div>
                <div className="admin-service__metrics">
                  <span className="admin-service__latency">{service.latency}</span>
                  <span className="ops-muted">{service.uptime} uptime</span>
                </div>
                <div className="admin-service__detail">{service.detail}</div>
                {incident && <span className="admin-service__incident">active incident</span>}
              </button>
            );
          })}
        </div>
      </section>

      <div className="admin-grid admin-grid--details">
        <section className="card admin-details">
          <div className="admin-card-head">
            <div>
              <h2 className="ops-section-title">Instance</h2>
              <p className="ops-section-sub">Deployment facts for this self-hosted node.</p>
            </div>
          </div>
          <dl className="admin-facts">
            <div>
              <dt>Instance</dt>
              <dd className="mono">{instanceInfo.name}</dd>
            </div>
            <div>
              <dt>Version</dt>
              <dd className="mono">
                {instanceInfo.version} <Badge variant="muted">{instanceInfo.updateChannel}</Badge>
              </dd>
            </div>
            <div>
              <dt>Host</dt>
              <dd className="mono">{instanceInfo.hostname}</dd>
            </div>
            <div>
              <dt>Region</dt>
              <dd>{instanceInfo.region}</dd>
            </div>
            <div>
              <dt>Edition</dt>
              <dd>{instanceInfo.edition}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>
                <RelativeTime value={instanceInfo.startedAt} /> ({instanceInfo.uptimeDays} days)
              </dd>
            </div>
            <div>
              <dt>Maintenance window</dt>
              <dd>{instanceInfo.maintenanceWindow}</dd>
            </div>
            <div>
              <dt>Backup</dt>
              <dd>
                {instanceInfo.backupSchedule} · {instanceInfo.backupRetention}
              </dd>
            </div>
            <div>
              <dt>Support bundle</dt>
              <dd>
                <span className="mono">{instanceInfo.supportBundle}</span>
                <CopyButton value={instanceInfo.supportBundle} label="Copy support bundle name" />
              </dd>
            </div>
          </dl>
        </section>

        <section className="card admin-recent">
          <div className="admin-card-head">
            <div>
              <h2 className="ops-section-title">Recent admin activity</h2>
              <p className="ops-section-sub">The five newest entries in the instance audit log.</p>
            </div>
            <a className="btn btn-sm" href="/admin/audit" data-internal>
              Open audit log <ArrowUpRight />
            </a>
          </div>
          <div className="admin-recent__list">
            {auditEntries.slice(0, 5).map((entry) => (
              <div className="admin-recent__row" key={entry.id}>
                <Avatar login={entry.actor} size="xs" />
                <span className="admin-recent__actor">
                  <UserLink login={entry.actor} />
                </span>
                <Badge variant={actionTone(entry.action)}>{entry.action}</Badge>
                <span className="admin-recent__target truncate">{entry.target}</span>
                <RelativeTime value={entry.createdAt} className="ops-muted" />
              </div>
            ))}
          </div>
        </section>
      </div>

      <ServiceDrawer
        service={serviceOpen}
        onClose={() => setServiceOpen(null)}
        onRefresh={onCheck}
        checking={checking}
      />
    </div>
  );
}

function ActivityChart({ series, maxRuns }: { series: ActivityDay[]; maxRuns: number }) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const active = series[activeIndex ?? series.length - 1];
  const success = active.runs - active.failures;

  return (
    <div className="admin-chart">
      <div className="admin-chart__readout" aria-live="polite">
        <span className="admin-chart__readout-day">{dayShort(active.date)}</span>
        <span>
          <strong>{active.runs}</strong> runs
        </span>
        <span className="text-success">
          <strong>{success}</strong> passed
        </span>
        <span className={active.failures > 0 ? 'text-danger' : undefined}>
          <strong>{active.failures}</strong> failed
        </span>
        <span>
          <strong>{active.pushes}</strong> pushes
        </span>
        <span>
          <strong>{active.merges}</strong> merges
        </span>
      </div>
      <div className="admin-chart__plot">
        <div className="admin-chart__grid" aria-hidden="true">
          {[0, 1, 2, 3].map((line) => (
            <span key={line} style={{ bottom: `${(line / 3) * 100}%` }} />
          ))}
        </div>
        {series.map((day, index) => {
          const height = (day.runs / maxRuns) * 100;
          const failureHeight = day.runs === 0 ? 0 : (day.failures / day.runs) * height;
          return (
            <button
              type="button"
              key={day.date}
              className={cn('admin-chart__col', index === activeIndex && 'is-active')}
              onMouseEnter={() => setActiveIndex(index)}
              onFocus={() => setActiveIndex(index)}
              onMouseLeave={() => setActiveIndex(null)}
              onBlur={() => setActiveIndex(null)}
              aria-label={`${dayShort(day.date)}: ${day.runs} runs, ${day.failures} failed, ${day.pushes} pushes`}
            >
              <span className="admin-chart__bar-wrap">
                <span
                  className="admin-chart__bar admin-chart__bar--success"
                  style={{ height: `${Math.max(1, height - failureHeight)}%` }}
                />
                <span
                  className="admin-chart__bar admin-chart__bar--failure"
                  style={{ height: `${failureHeight}%` }}
                />
              </span>
              <span className="admin-chart__tooltip" aria-hidden="true">
                {day.runs} runs · {day.failures} failed
              </span>
            </button>
          );
        })}
      </div>
      <div className="admin-chart__axis">
        <span>{dayShort(series[0].date)}</span>
        <span>{dayShort(series[Math.floor(series.length / 2)].date)}</span>
        <span>{dayShort(series[series.length - 1].date)}</span>
      </div>
    </div>
  );
}

function ServiceDrawer({
  service,
  onClose,
  onRefresh,
  checking,
}: {
  service: ServiceHealth | null;
  onClose: () => void;
  onRefresh: () => void;
  checking: boolean;
}) {
  const incident: ServiceIncident | undefined = service ? incidents.find((item) => item.service === service.name) : undefined;
  const strip = service ? uptimeStrip(service) : [];

  if (!service) return null;

  return (
    <Drawer
      open={Boolean(service)}
      onClose={onClose}
      wide
      title={service.name}
      headerExtra={<Badge variant={service.status === 'operational' ? 'success' : 'warning'}>{service.status}</Badge>}
      footer={
        <>
          <span className="modal-footer__hint">Probe target · forge.nimbus.dev/{service.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}</span>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={onRefresh} loading={checking}>
            <RefreshCw /> Re-run probe
          </Button>
        </>
      }
    >
      <div className="admin-drawer-metrics">
        <div>
          <span className="ops-muted">Latency</span>
          <strong>{service.latency}</strong>
        </div>
        <div>
          <span className="ops-muted">Uptime</span>
          <strong>{service.uptime}</strong>
        </div>
        <div>
          <span className="ops-muted">Status</span>
          <strong>{service.status}</strong>
        </div>
      </div>
      <p className="admin-drawer-detail">{service.detail}</p>

      <h3 className="ops-drawer-subtitle">30-day uptime</h3>
      <div className="admin-uptime-strip" aria-label="30-day uptime history">
        {strip.map((up, index) => (
          <span
            key={index}
            className={cn('admin-uptime-day', up ? 'is-up' : 'is-down')}
            title={`${30 - index} days ago · ${up ? 'operational' : 'degraded'}`}
          />
        ))}
      </div>
      <div className="admin-uptime-caption">
        <span>30 days ago</span>
        <span>today</span>
      </div>

      <h3 className="ops-drawer-subtitle">Active incident</h3>
      {incident ? (
        <div className="admin-incident">
          <div className="admin-incident__head">
            <Badge variant={incident.severity === 'major' ? 'danger' : 'warning'}>{incident.severity}</Badge>
            <Badge variant="muted">{incident.status}</Badge>
            <span className="ops-muted">
              owned by {incident.owner} · opened <RelativeTime value={incident.startedAt} />
            </span>
          </div>
          <div className="admin-incident__title">{incident.title}</div>
          <ol className="admin-incident__timeline">
            {incident.updates.map((update) => (
              <li key={update.at}>
                <span className="admin-incident__time">
                  <RelativeTime value={update.at} />
                </span>
                <span>{update.body}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="ops-inline-empty">
          <CircleCheck />
          <div>
            <strong>No active incidents</strong>
            <span>The synthetic probe has passed every check in the last 30 days.</span>
          </div>
        </div>
      )}

      <div className="ops-callout ops-callout--info">
        <Activity />
        <div>
          <strong>Probe configuration</strong>
          <span>
            HTTPS probe every 30 seconds from three availability zones. Failures must persist for two
            consecutive checks before paging on-call.
          </span>
        </div>
      </div>
    </Drawer>
  );
}

/* ------------------------------------------------------------------ *
 * Runners
 * ------------------------------------------------------------------ */

function RunnersPage() {
  const { runners, setRunners, pushToast } = useApp();
  const [statusFilter, setStatusFilter] = useState<'all' | Runner['status']>('all');
  const [search, setSearch] = useState('');
  const [labelFilter, setLabelFilter] = useState('all');
  const [refreshState, setRefreshState] = useState<'idle' | 'refreshing'>('idle');
  const [removeTarget, setRemoveTarget] = useState<Runner | null>(null);
  const [runnerSetupOpen, setRunnerSetupOpen] = useState(false);
  const [registrationToken, setRegistrationToken] = useStoredState(
    'forgelite.runnerRegistrationToken',
    runnerRegistrationToken.token,
  );
  const [tokenRevealed, setTokenRevealed] = useState(false);
  const ready = useDelayedReady('runners', 300);
  const searchRef = useRef<HTMLInputElement>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const counts = useMemo(
    () => ({
      all: runners.length,
      online: runners.filter((runner) => runner.status === 'online').length,
      busy: runners.filter((runner) => runner.status === 'busy').length,
      offline: runners.filter((runner) => runner.status === 'offline').length,
    }),
    [runners],
  );

  const labels = useMemo(() => {
    const set = new Set<string>();
    runners.forEach((runner) => runner.labels.forEach((label) => set.add(label)));
    return Array.from(set).sort();
  }, [runners]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return runners.filter((runner) => {
      if (statusFilter !== 'all' && runner.status !== statusFilter) return false;
      if (labelFilter !== 'all' && !runner.labels.includes(labelFilter)) return false;
      if (!needle) return true;
      return (
        runner.name.toLowerCase().includes(needle) ||
        runner.os.toLowerCase().includes(needle) ||
        runner.labels.some((label) => label.includes(needle))
      );
    });
  }, [runners, statusFilter, labelFilter, search]);

  function refreshFleet() {
    if (refreshState === 'refreshing') return;
    setRefreshState('refreshing');
    const timer = window.setTimeout(() => {
      setRefreshState('idle');
      setRunners((previous) =>
        previous.map((runner) =>
          runner.status === 'offline' ? runner : { ...runner, lastSeen: new Date().toISOString() },
        ),
      );
      pushToast({
        title: 'Fleet state refreshed',
        description: `${counts.online + counts.busy} connected runners reported in.`,
        variant: 'success',
      });
    }, 800);
    timers.current.push(timer);
  }

  function toggleRunner(runner: Runner) {
    const enabling = runner.status === 'offline';
    setRunners((previous) =>
      previous.map((item) =>
        item.id === runner.id
          ? {
              ...item,
              status: enabling ? 'online' : 'offline',
              lastSeen: enabling ? new Date().toISOString() : item.lastSeen,
              cpu: enabling ? item.cpu || 4 : 0,
              memory: enabling ? item.memory || 18 : 0,
            }
          : item,
      ),
    );
    pushToast({
      title: enabling ? `${runner.name} enabled` : `${runner.name} paused`,
      description: enabling
        ? 'The runner will pick up matching jobs on its next poll.'
        : 'Running jobs finish; no new jobs are assigned.',
      variant: enabling ? 'success' : 'info',
    });
  }

  function removeRunner() {
    if (!removeTarget) return;
    setRunners((previous) => previous.filter((runner) => runner.id !== removeTarget.id));
    pushToast({
      title: `${removeTarget.name} removed`,
      description: 'The registration token for this runner is now invalid.',
      variant: 'danger',
    });
    setRemoveTarget(null);
  }

  const tokenExpiry = daysUntil(runnerRegistrationToken.expiresAt);

  return (
    <div className="admin-content">
      <div className="ops-settings-head">
        <div>
          <h2 className="ops-settings-head__title">Runners</h2>
          <p className="ops-settings-head__desc">
            Self-hosted machines that execute workflows for this instance. Runners poll the controller over
            HTTPS and only accept jobs whose labels match.
          </p>
        </div>
        <div className="row gap-8">
          <Button onClick={refreshFleet} loading={refreshState === 'refreshing'}>
            <RefreshCw /> Refresh fleet
          </Button>
          <Button variant="primary" onClick={() => setRunnerSetupOpen(true)}>
            <Plus /> New runner
          </Button>
        </div>
      </div>

      <div className="admin-stats admin-stats--compact">
        <StatTile label="Registered" value={counts.all} icon={Server} hint="self-hosted fleet" />
        <StatTile label="Online" value={counts.online} icon={CircleCheck} tone="success" hint="ready for jobs" />
        <StatTile label="Busy" value={counts.busy} icon={LoaderCircle} tone="accent" hint="executing jobs" />
        <StatTile label="Offline" value={counts.offline} icon={TriangleAlert} tone={counts.offline > 0 ? 'warning' : 'success'} hint="paused or unreachable" />
        <StatTile label="Jobs (24h)" value={runnerFleetTotals.jobsLast24h} icon={Workflow} hint="across the fleet" />
      </div>

      <section className="card admin-regtoken">
        <div className="admin-regtoken__head">
          <div>
            <h3 className="ops-section-title">Registration token</h3>
            <p className="ops-section-sub">
              Use this token once per host with the forge-runner bootstrap script. Rotate it if it leaks.
            </p>
          </div>
          <Badge variant={tokenExpiry > 7 ? 'muted' : 'warning'}>
            expires in {Math.max(0, tokenExpiry)} days
          </Badge>
        </div>
        <div className="ops-inline-field">
          <code className="ops-regtoken__value mono">
            {tokenRevealed ? registrationToken : `${registrationToken.slice(0, 8)}${'•'.repeat(18)}`}
          </code>
          <button type="button" className="ops-link-button" onClick={() => setTokenRevealed((previous) => !previous)}>
            {tokenRevealed ? 'Hide' : 'Reveal'}
          </button>
          <CopyButton value={registrationToken} label="Copy registration token" />
          <Button
            size="sm"
            onClick={() => {
              const next = `GRT_${Math.random().toString(16).slice(2, 18)}`;
              setRegistrationToken(next);
              setTokenRevealed(true);
              pushToast({
                title: 'Registration token rotated',
                description: 'The previous token stops working immediately. Existing runner registrations are unaffected.',
                variant: 'info',
              });
            }}
          >
            <RefreshCw /> Rotate
          </Button>
        </div>
        <div className="ops-regtoken__hint mono">
          curl -fsSL https://forge.nimbus.dev/install/runner.sh | sh -s -- --token {tokenRevealed ? registrationToken : 'GRT_••••••••'}
        </div>
      </section>

      <div className="ops-toolbar card admin-runner-toolbar">
        <Tabs
          ariaLabel="Filter runners by status"
          value={statusFilter}
          onChange={(value) => setStatusFilter(value as 'all' | Runner['status'])}
          items={[
            { id: 'all', label: 'All runners', count: counts.all },
            { id: 'online', label: 'Online', count: counts.online },
            { id: 'busy', label: 'Busy', count: counts.busy },
            { id: 'offline', label: 'Offline', count: counts.offline },
          ]}
        />
        <div className="ops-toolbar__filters">
          <div className="search-shell ops-search">
            <Search />
            <input
              ref={searchRef}
              className="input"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search runners, OS or labels…"
              aria-label="Search runners"
            />
            <span className="ops-search__kbd">
              <Kbd>/</Kbd>
            </span>
          </div>
          <label className="ops-select">
            <select
              className="select"
              value={labelFilter}
              onChange={(event) => setLabelFilter(event.target.value)}
              aria-label="Filter runners by label"
            >
              <option value="all">All labels</option>
              {labels.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown className="ops-select__chev" />
          </label>
        </div>
      </div>

      {!ready ? (
        <div className="admin-runners" aria-busy="true">
          {[0, 1, 2].map((index) => (
            <div className="card admin-runner admin-runner--skeleton" key={index}>
              <Skeleton width={180} height={14} />
              <Skeleton width="60%" height={10} />
              <Skeleton width="100%" height={8} />
            </div>
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="card ops-empty-card">
          <EmptyState
            icon={ServerCog}
            title="No runners match these filters"
            body="Clear the search or label filter to see the whole fleet."
            actions={
              <Button
                onClick={() => {
                  setSearch('');
                  setLabelFilter('all');
                  setStatusFilter('all');
                }}
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : (
        <div className="admin-runners">
          {visible.map((runner) => (
            <section className={cn('card admin-runner', `admin-runner--${runner.status}`)} key={runner.id}>
              <div className="admin-runner__head">
                <HealthDot status={runner.status} />
                <div className="admin-runner__identity">
                  <div className="admin-runner__name">
                    {runner.name}
                    {runner.labels.includes('ephemeral') && <Badge variant="info">ephemeral</Badge>}
                  </div>
                  <div className="admin-runner__meta">
                    {runner.os} · {runner.arch} · <span className="mono">{runner.version}</span>
                  </div>
                </div>
                <Badge
                  variant={
                    runner.status === 'online' ? 'success' : runner.status === 'busy' ? 'warning' : 'muted'
                  }
                >
                  {runner.status}
                </Badge>
                <div className="spacer" />
                <span className="ops-muted">
                  last seen <RelativeTime value={runner.lastSeen} />
                </span>
              </div>

              <div className="admin-runner__labels">
                {runner.labels.map((label) => (
                  <span className="ops-event-chip mono" key={label}>
                    {label}
                  </span>
                ))}
              </div>

              <div className="admin-runner__meters">
                <div className="admin-runner__meter">
                  <span className="admin-runner__meter-label">
                    <Cpu /> CPU
                  </span>
                  <div className="admin-meter">
                    <span
                      className={cn(runner.cpu > 80 && 'is-hot')}
                      style={meterStyle(runner.cpu)}
                    />
                  </div>
                  <span className="admin-runner__meter-value">{runner.status === 'offline' ? '—' : `${runner.cpu}%`}</span>
                </div>
                <div className="admin-runner__meter">
                  <span className="admin-runner__meter-label">
                    <MemoryStick /> Memory
                  </span>
                  <div className="admin-meter">
                    <span
                      className={cn(runner.memory > 80 && 'is-hot')}
                      style={meterStyle(runner.memory)}
                    />
                  </div>
                  <span className="admin-runner__meter-value">{runner.status === 'offline' ? '—' : `${runner.memory}%`}</span>
                </div>
              </div>

              <div className="admin-runner__footer">
                <span>
                  <Workflow /> {runner.jobs.toLocaleString('en')} jobs completed
                </span>
                <span>
                  <Clock3 /> uptime {runner.uptime}
                </span>
                <div className="spacer" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => toggleRunner(runner)}
                >
                  {runner.status === 'offline' ? <Play /> : <Pause />}
                  {runner.status === 'offline' ? 'Enable' : 'Pause'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ops-danger-ghost"
                  onClick={() => setRemoveTarget(runner)}
                  disabled={runner.status === 'busy'}
                  title={runner.status === 'busy' ? 'Pause the runner before removing it, then remove after the current job finishes.' : undefined}
                >
                  <Trash2 /> Remove
                </Button>
              </div>
            </section>
          ))}
        </div>
      )}

      <div className="ops-callout ops-callout--info">
        <ServerCog />
        <div>
          <strong>Runner labels route jobs deterministically.</strong>
          <span>
            A job with <code className="mono">runs-on: [self-hosted, linux, x64, gpu]</code> only lands on
            runners carrying all four labels. The controller prefers the runner with the lowest queue age.
          </span>
        </div>
      </div>

      <Modal
        open={runnerSetupOpen}
        onClose={() => setRunnerSetupOpen(false)}
        size="lg"
        title="Register a new runner"
        description="Run this command on the target host. The runner polls the controller over HTTPS and appears on this page within 30 seconds."
        footer={
          <>
            <span className="modal-footer__hint">Token expires in {Math.max(0, tokenExpiry)} days</span>
            <CopyButton
              value={`curl -fsSL https://forge.nimbus.dev/install/runner.sh | sh -s -- --token ${registrationToken} --labels self-hosted,linux,x64`}
              label="Copy setup command"
              copiedLabel="Command copied"
              showLabel
            />
            <Button variant="primary" onClick={() => setRunnerSetupOpen(false)}>
              Done
            </Button>
          </>
        }
      >
        <div className="ops-form">
          <div className="ops-regtoken__hint mono">
            curl -fsSL https://forge.nimbus.dev/install/runner.sh | sh -s -- --token {registrationToken} --labels self-hosted,linux,x64
          </div>
          <div className="ops-callout ops-callout--info">
            <ServerCog />
            <div>
              <strong>Labels route work to the right machine.</strong>
              <span>
                Match the labels in your workflow's <code className="mono">runs-on</code> selector. macOS hosts
                should pass <code className="mono">--labels self-hosted,macos,arm64</code>.
              </span>
            </div>
          </div>
          <div className="admin-facts">
            <div>
              <dt>Registration token</dt>
              <dd>
                <span className="mono">{registrationToken.slice(0, 8)}…</span>
                <CopyButton value={registrationToken} label="Copy registration token" />
              </dd>
            </div>
            <div>
              <dt>Controller</dt>
              <dd className="mono">https://forge.nimbus.dev/api/runner</dd>
            </div>
            <div>
              <dt>Runner size</dt>
              <dd>Recommended 8 vCPU / 32 GB for the nimbus CI matrix</dd>
            </div>
            <div>
              <dt>Network</dt>
              <dd>Outbound HTTPS 443 only — no inbound ports required</dd>
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        title={removeTarget ? `Remove ${removeTarget.name}?` : 'Remove runner'}
        description="The runner is deregistered immediately and its registration token is invalidated. Workflow artifacts are retained."
        footer={
          <>
            <Button onClick={() => setRemoveTarget(null)}>Cancel</Button>
            <Button variant="danger" onClick={removeRunner}>
              <Trash2 /> Remove runner
            </Button>
          </>
        }
      >
        <div className="ops-callout ops-callout--warning">
          <TriangleAlert />
          <div>
            <strong>Check queued jobs first.</strong>
            <span>
              Jobs whose labels only match this runner stay queued until another runner picks them up.
            </span>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Audit
 * ------------------------------------------------------------------ */

function AuditPage() {
  const [search, setSearch] = useState('');
  const [actor, setActor] = useState('all');
  const [action, setAction] = useState('all');
  const [range, setRange] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const [copied, setCopied] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const actors = useMemo(
    () => Array.from(new Set(auditEntries.map((entry) => entry.actor))).sort(),
    [],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const now = Date.now();
    const windowMs =
      range === '24h' ? 86_400_000 : range === '7d' ? 7 * 86_400_000 : range === '30d' ? 30 * 86_400_000 : Infinity;
    return auditEntries
      .filter((entry) => {
        if (actor !== 'all' && entry.actor !== actor) return false;
        if (action !== 'all' && entry.action !== action) return false;
        if (windowMs !== Infinity && now - new Date(entry.createdAt).getTime() > windowMs) return false;
        if (!needle) return true;
        return (
          entry.actor.toLowerCase().includes(needle) ||
          entry.action.toLowerCase().includes(needle) ||
          entry.target.toLowerCase().includes(needle) ||
          entry.ip.includes(needle)
        );
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [search, actor, action, range]);

  function exportCsv() {
    const rows = [
      ['id', 'timestamp', 'actor', 'action', 'target', 'ip'],
      ...visible.map((entry) => [entry.id, entry.createdAt, entry.actor, entry.action, entry.target, entry.ip]),
    ];
    const csv = rows
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    triggerDownload(`forgelite-audit-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
  }

  return (
    <div className="admin-content">
      <div className="ops-settings-head">
        <div>
          <h2 className="ops-settings-head__title">Audit log</h2>
          <p className="ops-settings-head__desc">
            Security-relevant actions performed on this instance. Events are append-only and retained for 180
            days.
          </p>
        </div>
        <Button onClick={exportCsv} disabled={visible.length === 0}>
          <Download /> Export CSV
        </Button>
      </div>

      <div className="ops-toolbar card admin-audit-toolbar">
        <div className="ops-toolbar__filters">
          <div className="search-shell ops-search">
            <Search />
            <input
              ref={searchRef}
              className="input"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search actor, action, target or IP…"
              aria-label="Search audit events"
            />
            <span className="ops-search__kbd">
              <Kbd>/</Kbd>
            </span>
          </div>
          <label className="ops-select">
            <select className="select" value={actor} onChange={(event) => setActor(event.target.value)} aria-label="Filter by actor">
              <option value="all">All actors</option>
              {actors.map((login) => (
                <option key={login} value={login}>
                  {login}
                </option>
              ))}
            </select>
            <ChevronDown className="ops-select__chev" />
          </label>
          <label className="ops-select">
            <select className="select" value={action} onChange={(event) => setAction(event.target.value)} aria-label="Filter by action">
              <option value="all">All actions</option>
              {auditActionCatalog.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <ChevronDown className="ops-select__chev" />
          </label>
        </div>
        <SegmentedControl
          value={range}
          onChange={(next) => setRange(next)}
          ariaLabel="Audit time range"
          options={[
            { value: '24h', label: '24h' },
            { value: '7d', label: '7 days' },
            { value: '30d', label: '30 days' },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>

      <div className="ops-result-bar">
        <span>
          {visible.length} of {auditEntries.length} events
        </span>
        <span className="ops-result-bar__hint">
          <Shield /> Append-only · exported as CSV with the current filters
        </span>
      </div>

      {visible.length === 0 ? (
        <div className="card ops-empty-card">
          <EmptyState
            icon={History}
            title="No audit events match these filters"
            body="Try a wider time range or clear the actor and action filters."
            actions={
              <Button
                onClick={() => {
                  setSearch('');
                  setActor('all');
                  setAction('all');
                  setRange('all');
                }}
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : (
        <div className="card admin-audit">
          <div className="admin-audit__row admin-audit__row--head" aria-hidden="true">
            <span>When</span>
            <span>Actor</span>
            <span>Action</span>
            <span>Target</span>
            <span>IP address</span>
            <span />
          </div>
          {visible.map((entry) => (
            <button type="button" className="admin-audit__row" key={entry.id} onClick={() => setSelected(entry)}>
              <span className="admin-audit__when">
                <span>{formatDateTime(entry.createdAt)}</span>
                <span className="ops-muted">
                  <RelativeTime value={entry.createdAt} />
                </span>
              </span>
              <span className="admin-audit__actor">
                <Avatar login={entry.actor} size="xs" />
                <span>{entry.actor}</span>
              </span>
              <span>
                <Badge variant={actionTone(entry.action)}>{entry.action}</Badge>
              </span>
              <span className="admin-audit__target truncate">{entry.target}</span>
              <span className="admin-audit__ip mono">{entry.ip}</span>
              <ChevronRight className="admin-audit__chev" />
            </button>
          ))}
        </div>
      )}

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `Event ${selected.id}` : 'Audit event'}
        headerExtra={selected ? <Badge variant={actionTone(selected.action)}>{selected.action}</Badge> : null}
        footer={
          <>
            {copied ? <span className="modal-footer__hint">Event JSON copied</span> : <span className="modal-footer__hint">Immutable audit record</span>}
            <Button onClick={() => setSelected(null)}>Close</Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (!selected) return;
                const json = JSON.stringify(
                  {
                    id: selected.id,
                    timestamp: selected.createdAt,
                    actor: selected.actor,
                    action: selected.action,
                    target: selected.target,
                    ip: selected.ip,
                    instance: instanceInfo.name,
                    source: 'forgelite.audit',
                  },
                  null,
                  2,
                );
                const ok = await copyToClipboard(json);
                if (ok) {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1600);
                }
              }}
            >
              <Copy /> Copy JSON
            </Button>
          </>
        }
      >
        {selected && (
          <div className="admin-audit-detail">
            <dl className="admin-facts">
              <div>
                <dt>Event id</dt>
                <dd className="mono">{selected.id}</dd>
              </div>
              <div>
                <dt>Timestamp</dt>
                <dd>
                  {formatDateTime(selected.createdAt)} <span className="ops-muted">(<RelativeTime value={selected.createdAt} />)</span>
                </dd>
              </div>
              <div>
                <dt>Actor</dt>
                <dd>
                  <UserLink login={selected.actor} />
                </dd>
              </div>
              <div>
                <dt>Action</dt>
                <dd>
                  <Badge variant={actionTone(selected.action)}>{selected.action}</Badge>
                </dd>
              </div>
              <div>
                <dt>Target</dt>
                <dd>{selected.target}</dd>
              </div>
              <div>
                <dt>Source IP</dt>
                <dd className="mono">{selected.ip}</dd>
              </div>
              <div>
                <dt>Instance</dt>
                <dd className="mono">{instanceInfo.name}</dd>
              </div>
            </dl>
            <h3 className="ops-drawer-subtitle">Raw event</h3>
            <div className="ops-codeblock">
              <pre className="mono">{JSON.stringify(selected, null, 2)}</pre>
            </div>
            <div className="ops-callout ops-callout--info">
              <ShieldCheck />
              <div>
                <strong>Audit records are immutable.</strong>
                <span>Entries are signed and shipped to the instance log sink within 60 seconds.</span>
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
