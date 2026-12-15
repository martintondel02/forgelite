import { useMemo, useState } from 'react';
import {
  Check as CheckIcon,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  CircleSlash,
  ExternalLink,
  ListChecks,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';
import type { CheckRun } from '../../types';
import { Button, EmptyState, RelativeTime, Spinner } from '../ui';
import { cn, plural } from '../../lib/utils';
import { safeMarkdownHref } from '../../lib/markdown';
import { usePR } from './context';
import {
  checksSummary,
  checksSummaryIcon,
} from './meta';

function CheckRow({ check }: { check: CheckRun }) {
  const { rerunChecks, rerunning, capabilities } = usePR();
  const detailsHref = check.detailsUrl ? safeMarkdownHref(check.detailsUrl) : null;
  const [open, setOpen] = useState(false);
  const isRunning = rerunning.has(check.id) || check.status === 'in_progress';
  const failed =
    check.status === 'completed' &&
    (check.conclusion === 'failure' ||
      check.conclusion === 'cancelled' ||
      check.conclusion === 'action_required');

  const statusIcon = (() => {
    if (check.status !== 'completed' || isRunning) {
      if (check.status === 'queued') return <CircleMinus className="text-tertiary" />;
      return <LoaderCircle className="spin text-info" />;
    }
    switch (check.conclusion) {
      case 'success':
        return <CircleCheck className="text-success" />;
      case 'failure':
      case 'action_required':
        return <CircleSlash className="text-danger" />;
      case 'cancelled':
        return <CircleSlash className="text-warning" />;
      case 'skipped':
        return <CircleMinus className="text-tertiary" />;
      default:
        return <CircleCheck className="text-tertiary" />;
    }
  })();

  return (
    <div className={cn('pr-check', failed && 'pr-check--failed')}>
      <div className="pr-check__main">
        <button
          type="button"
          className="pr-check__expand"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          aria-label={open ? `Hide steps for ${check.name}` : `Show steps for ${check.name}`}
        >
          {open ? <ChevronDown /> : <ChevronRight />}
        </button>
        <span className="pr-check__icon">{statusIcon}</span>
        <button type="button" className="pr-check__name" onClick={() => setOpen((value) => !value)}>
          <span>{check.name}</span>
          {check.description && (
            <span className="pr-check__description">{check.description}</span>
          )}
        </button>
        <div className="pr-check__meta">
          {check.startedAt && <RelativeTime value={check.startedAt} className="pr-check__time" />}
          <span className="pr-check__duration mono">{isRunning ? 'running' : check.duration}</span>
          {detailsHref && (
            <a
              className="pr-check__details"
              href={detailsHref}
              target={detailsHref.startsWith('/') ? undefined : '_blank'}
              rel={detailsHref.startsWith('/') ? undefined : 'noreferrer noopener'}
              data-internal={detailsHref.startsWith('/') ? true : undefined}
              aria-label={`View the workflow run for ${check.name}`}
            >
              Details <ExternalLink />
            </a>
          )}
          {failed && capabilities.rerunChecks && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => rerunChecks([check.id])}
              disabled={isRunning}
            >
              <RefreshCw /> Re-run
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div className="pr-check__steps">
          {check.steps?.length ? (
            check.steps.map((step) => (
              <div className="pr-check__step" key={step.name}>
                {step.status === 'done' ? (
                  <CircleCheck className="text-success" />
                ) : step.status === 'running' ? (
                  <LoaderCircle className="spin text-info" />
                ) : (
                  <CircleMinus className="text-tertiary" />
                )}
                <span className="grow">{step.name}</span>
                <span className="mono text-xs text-tertiary">{step.duration ?? 'pending'}</span>
              </div>
            ))
          ) : (
            <p className="text-sm text-tertiary">
              This check has no step breakdown. Open the workflow run for the full log.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function ChecksTab() {
  const { pr, rerunChecks, rerunning, capabilities } = usePR();
  const summary = checksSummary(pr.checks);
  const SummaryIcon = checksSummaryIcon(summary.tone);

  const groups = useMemo(() => {
    const map = new Map<string, CheckRun[]>();
    for (const check of pr.checks) {
      const bucket = map.get(check.workflow);
      if (bucket) bucket.push(check);
      else map.set(check.workflow, [check]);
    }
    return Array.from(map.entries());
  }, [pr.checks]);

  if (pr.checks.length === 0) {
    return (
      <div className="pr-checks">
        <EmptyState
          icon={ListChecks}
          title="No checks have run yet"
          body="Checks from your CI workflows appear here once a commit is pushed to this branch. The workflow results are also available in the Actions tab."
        />
      </div>
    );
  }

  return (
    <div className="pr-checks">
      <div className={`pr-checks__summary pr-checks__summary--${summary.tone}`}>
        <span className="pr-checks__summary-icon">
          <SummaryIcon className={summary.tone === 'pending' ? 'spin' : undefined} />
        </span>
        <div className="grow">
          <div className="pr-checks__summary-title">
            {summary.tone === 'failure'
              ? `Some checks failed for ${pr.headSha.slice(0, 7)}`
              : summary.tone === 'pending'
                ? `Checks are still running for ${pr.headSha.slice(0, 7)}`
                : `All checks passed for ${pr.headSha.slice(0, 7)}`}
          </div>
          <div className="pr-checks__summary-meta">
            <span className="text-success">{summary.passed} successful</span>
            {summary.failed > 0 && <span className="text-danger">{summary.failed} failing</span>}
            {summary.pending > 0 && <span className="text-info">{summary.pending} in progress</span>}
            {summary.skipped > 0 && <span className="text-tertiary">{summary.skipped} skipped</span>}
          </div>
        </div>
        {capabilities.rerunChecks && summary.failed > 0 && (
          <Button
            onClick={() => rerunChecks()}
            disabled={rerunning.size > 0}
          >
            {rerunning.size > 0 ? <Spinner /> : <RefreshCw />}
            Re-run failed checks
          </Button>
        )}
      </div>

      {groups.map(([workflow, checks]) => (
        <section className="pr-checks__group" key={workflow}>
          <header className="pr-checks__group-head">
            <span className="pr-checks__workflow">{workflow}</span>
            <span className="text-xs text-tertiary">
              {checks.length} {plural(checks.length, 'check')}
            </span>
          </header>
          <div className="pr-checks__list">
            {checks.map((check) => (
              <CheckRow check={check} key={check.id} />
            ))}
          </div>
        </section>
      ))}

      <div className="pr-checks__footer">
        <CheckIcon className="text-tertiary" />
        <span className="text-xs text-tertiary">
          Checks run against <span className="hash">{pr.headSha.slice(0, 7)}</span> on{' '}
          <span className="mono">{pr.headRef}</span>.{' '}
          {capabilities.rerunChecks
            ? 'Re-running a check updates this list in place.'
            : 'Re-running checks from ForgeLite is not wired to the live API yet.'}
        </span>
      </div>
    </div>
  );
}
