import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDot,
  CircleSlash,
  GitMerge,
  GitPullRequestClosed,
  Link2,
  MessageSquare,
  Milestone as MilestoneIcon,
  Pencil,
  ShieldCheck,
  Tag,
  UserPlus,
  X,
} from 'lucide-react';
import {
  Avatar,
  Button,
  CopyButton,
  Dropdown,
  IconButton,
  LabelPill,
  RelativeTime,
  UserLink,
} from '../ui';
import { useApp } from '../../app-context';
import { users } from '../../data/users';
import { LABELS, label } from '../../data/labels';
import { issues } from '../../data/issues';
import { cn, uid } from '../../lib/utils';
import { usePR } from './context';
import {
  checksSummary,
  checksSummaryIcon,
  mergeStrategyDescription,
  mergeStrategyLabel,
  prBlockers,
  reviewDecisionMeta,
  reviewerStateMeta,
  MERGE_STRATEGIES,
} from './meta';

const MILESTONES = ['v0.5.0', 'v0.4.3', 'v0.4.2', 'v2.4.0', 'v2.3.0', 'Release 2026.12'];

/* ------------------------------------------------------------------ */
/* Reviewers                                                           */
/* ------------------------------------------------------------------ */

function ReviewersCard() {
  const { pr, currentUser, updatePr, addTimeline, openReview, capabilities } = usePR();
  const { pushToast } = useApp();
  const decision = reviewDecisionMeta(pr.reviewDecision);
  const DecisionIcon = decision.icon;
  const myReview = pr.reviewers.find((entry) => entry.login === currentUser.login);
  const candidates = users.filter(
    (entry) =>
      !entry.isBot &&
      entry.login !== pr.author &&
      !pr.reviewers.some((reviewer) => reviewer.login === entry.login),
  );

  return (
    <section className="pr-side-card">
      <header className="pr-side-card__head">
        <span className="pr-side-card__title">Reviewers</span>
        {pr.reviewers.length > 0 && (
          <span className={cn('pr-side-card__decision', decision.tone)}>
            <DecisionIcon />
            {decision.label}
          </span>
        )}
      </header>
      <div className="pr-side-card__body">
        {pr.reviewers.length === 0 ? (
          <p className="pr-side__empty">No reviewers requested yet.</p>
        ) : (
          <ul className="pr-reviewers">
            {pr.reviewers.map((entry) => {
              const meta = reviewerStateMeta(entry.state);
              const StateIcon = meta.icon;
              return (
                <li className="pr-reviewers__row" key={entry.login}>
                  <Avatar login={entry.login} size="sm" />
                  <div className="pr-reviewers__text">
                    <UserLink login={entry.login} />
                    <span className={cn('pr-reviewers__state', meta.tone)}>
                      <StateIcon />
                      {meta.label}
                      {entry.submittedAt && (
                        <>
                          {' · '}
                          <RelativeTime value={entry.submittedAt} />
                        </>
                      )}
                      {entry.login === currentUser.login && ' (you)'}
                    </span>
                  </div>
                  {capabilities.editPullMetadata && entry.state === 'pending' && entry.login !== pr.author && (
                    <button
                      type="button"
                      className="pr-reviewers__remove"
                      aria-label={`Remove review request for ${entry.login}`}
                      title="Remove review request"
                      onClick={() => {
                        updatePr((pull) => ({
                          ...pull,
                          reviewers: pull.reviewers.filter(
                            (reviewer) => reviewer.login !== entry.login,
                          ),
                          updatedAt: new Date().toISOString(),
                        }));
                        addTimeline({
                          id: uid('tl'),
                          type: 'event',
                          author: currentUser.login,
                          meta: `removed the review request for @${entry.login}`,
                          createdAt: new Date().toISOString(),
                        });
                        pushToast({ title: 'Review request removed', variant: 'info' });
                      }}
                    >
                      <X />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <footer className="pr-side-card__foot">
        {capabilities.editPullMetadata && (
        <Dropdown
          align="start"
          width={250}
          trigger={({ toggle }) => (
            <button type="button" className="pr-side__link-btn" onClick={toggle}>
              <UserPlus /> Request review
            </button>
          )}
        >
          <div className="menu-label">Request a review from</div>
          {candidates.length === 0 ? (
            <div className="pr-menu-empty">Everyone on the team is already reviewing.</div>
          ) : (
            candidates.map((entry) => (
              <button
                type="button"
                className="menu-item"
                key={entry.login}
                onClick={() => {
                  updatePr((pull) => ({
                    ...pull,
                    reviewers: [
                      ...pull.reviewers,
                      { login: entry.login, state: 'pending' as const },
                    ],
                    updatedAt: new Date().toISOString(),
                  }));
                  addTimeline({
                    id: uid('tl'),
                    type: 'review_requested',
                    author: currentUser.login,
                    meta: entry.login,
                    createdAt: new Date().toISOString(),
                  });
                  pushToast({
                    title: `Review requested from ${entry.name}`,
                    variant: 'success',
                  });
                }}
              >
                <Avatar login={entry.login} size="xs" />
                <span className="grow truncate">{entry.name}</span>
              </button>
            ))
          )}
        </Dropdown>
        )}
        {pr.state === 'open' ? (
          <Button
            size="sm"
            variant={myReview && myReview.state !== 'pending' ? 'default' : 'primary'}
            onClick={openReview}
          >
            <ShieldCheck />
            {myReview && myReview.state !== 'pending' ? 'Update your review' : 'Submit review'}
          </Button>
        ) : (
          <span className="pr-side__closed-note">
            {pr.state === 'merged' ? 'Merged — reviews are closed.' : 'Closed — reviews are closed.'}
          </span>
        )}
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Metadata (assignees, labels, milestone, linked issues)              */
/* ------------------------------------------------------------------ */

function MetadataCard() {
  const { pr, repo, currentUser, updatePr, addTimeline, capabilities } = usePR();
  const { pushToast } = useApp();
  const canEdit = capabilities.editPullMetadata;
  const repoIssues = issues.filter((issue) => issue.repoId === repo.id);
  const availableIssues = repoIssues.filter(
    (issue) => !(pr.linkedIssues ?? []).includes(issue.number),
  );
  const candidateAssignees = users.filter((entry) => !entry.isBot);

  function toggleAssignee(login: string) {
    const assigned = pr.assignees.includes(login);
    updatePr((pull) => ({
      ...pull,
      assignees: assigned
        ? pull.assignees.filter((entry) => entry !== login)
        : [...pull.assignees, login],
      updatedAt: new Date().toISOString(),
    }));
    addTimeline({
      id: uid('tl'),
      type: assigned ? 'event' : 'assigned',
      author: currentUser.login,
      meta: assigned ? `unassigned @${login}` : login,
      createdAt: new Date().toISOString(),
    });
  }

  function toggleLabel(name: string) {
    const applied = pr.labels.some((entry) => entry.name === name);
    updatePr((pull) => ({
      ...pull,
      labels: applied
        ? pull.labels.filter((entry) => entry.name !== name)
        : [...pull.labels, label(name)],
      updatedAt: new Date().toISOString(),
    }));
    addTimeline({
      id: uid('tl'),
      type: applied ? 'event' : 'labeled',
      author: currentUser.login,
      meta: applied ? `removed the ${name} label` : name,
      createdAt: new Date().toISOString(),
    });
  }

  function chooseMilestone(next: string | null) {
    updatePr((pull) => ({
      ...pull,
      milestone: next ?? undefined,
      updatedAt: new Date().toISOString(),
    }));
    addTimeline({
      id: uid('tl'),
      type: 'event',
      author: currentUser.login,
      meta: next ? `set the milestone to ${next}` : 'removed the milestone',
      createdAt: new Date().toISOString(),
    });
    pushToast({
      title: next ? `Milestone set to ${next}` : 'Milestone removed',
      variant: 'info',
    });
  }

  function toggleLinkedIssue(issueNumber: number) {
    const linked = (pr.linkedIssues ?? []).includes(issueNumber);
    updatePr((pull) => ({
      ...pull,
      linkedIssues: linked
        ? (pull.linkedIssues ?? []).filter((entry) => entry !== issueNumber)
        : [...(pull.linkedIssues ?? []), issueNumber],
      updatedAt: new Date().toISOString(),
    }));
    addTimeline({
      id: uid('tl'),
      type: 'event',
      author: currentUser.login,
      meta: linked ? `unlinked issue #${issueNumber}` : `linked issue #${issueNumber}`,
      createdAt: new Date().toISOString(),
    });
    pushToast({
      title: linked ? `Issue #${issueNumber} unlinked` : `Issue #${issueNumber} linked`,
      variant: 'info',
    });
  }

  return (
    <section className="pr-side-card">
      <header className="pr-side-card__head">
        <span className="pr-side-card__title">Details</span>
      </header>
      <div className="pr-side-card__body pr-side__sections">
        <div className="pr-side__section">
          <div className="pr-side__section-head">
            <span className="pr-side__section-title">Assignees</span>
            {canEdit && (
            <Dropdown
              align="end"
              width={232}
              trigger={({ toggle }) => (
                <button
                  type="button"
                  className="pr-side__edit"
                  onClick={toggle}
                  aria-label="Edit assignees"
                >
                  <Pencil /> Edit
                </button>
              )}
            >
              <div className="menu-label">Assign people</div>
              {candidateAssignees.map((entry) => {
                const active = pr.assignees.includes(entry.login);
                return (
                  <button
                    type="button"
                    className="menu-item"
                    key={entry.login}
                    onClick={() => toggleAssignee(entry.login)}
                  >
                    <Avatar login={entry.login} size="xs" />
                    <span className="grow truncate">{entry.name}</span>
                    {active && <Check className="menu-check" />}
                  </button>
                );
              })}
            </Dropdown>
            )}
          </div>
          {pr.assignees.length === 0 ? (
            <p className="pr-side__empty">No one assigned</p>
          ) : (
            pr.assignees.map((login) => (
              <div className="pr-side__person" key={login}>
                <Avatar login={login} size="xs" />
                <UserLink login={login} />
                {canEdit && (
                  <button
                    type="button"
                    className="pr-side__person-remove"
                    aria-label={`Unassign ${login}`}
                    onClick={() => toggleAssignee(login)}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        <div className="pr-side__section">
          <div className="pr-side__section-head">
            <span className="pr-side__section-title">
              <Tag /> Labels
            </span>
            {canEdit && (
            <Dropdown
              align="end"
              width={248}
              trigger={({ toggle }) => (
                <button
                  type="button"
                  className="pr-side__edit"
                  onClick={toggle}
                  aria-label="Edit labels"
                >
                  <Pencil /> Edit
                </button>
              )}
            >
              <div className="menu-label">Apply labels</div>
              {Object.values(LABELS).map((entry) => {
                const active = pr.labels.some((appliedLabel) => appliedLabel.name === entry.name);
                return (
                  <button
                    type="button"
                    className="menu-item"
                    key={entry.name}
                    onClick={() => toggleLabel(entry.name)}
                  >
                    <span
                      className="pr-label-swatch"
                      style={{ background: entry.color }}
                      aria-hidden="true"
                    />
                    <span className="grow truncate">{entry.name}</span>
                    {active && <Check className="menu-check" />}
                  </button>
                );
              })}
            </Dropdown>
            )}
          </div>
          {pr.labels.length === 0 ? (
            <p className="pr-side__empty">None yet</p>
          ) : (
            <div className="pr-side__labels">
              {pr.labels.map((entry) => (
                <LabelPill key={entry.name} name={entry.name} color={entry.color} dot />
              ))}
            </div>
          )}
        </div>

        {canEdit && (
        <div className="pr-side__section">
          <div className="pr-side__section-head">
            <span className="pr-side__section-title">
              <MilestoneIcon /> Milestone
            </span>
            <Dropdown
              align="end"
              width={220}
              trigger={({ toggle }) => (
                <button
                  type="button"
                  className="pr-side__edit"
                  onClick={toggle}
                  aria-label="Edit milestone"
                >
                  <Pencil /> Edit
                </button>
              )}
            >
              <div className="menu-label">Set milestone</div>
              {MILESTONES.map((milestoneName) => (
                <button
                  type="button"
                  className="menu-item"
                  key={milestoneName}
                  onClick={() => chooseMilestone(milestoneName)}
                >
                  <MilestoneIcon />
                  <span className="grow truncate">{milestoneName}</span>
                  {pr.milestone === milestoneName && <Check className="menu-check" />}
                </button>
              ))}
              {pr.milestone && (
                <>
                  <div className="menu-separator" />
                  <button
                    type="button"
                    className="menu-item menu-item--danger"
                    onClick={() => chooseMilestone(null)}
                  >
                    <X /> Clear milestone
                  </button>
                </>
              )}
            </Dropdown>
          </div>
          <div className="pr-side__milestone">
            {pr.milestone ? (
              <>
                <MilestoneIcon />
                <span>{pr.milestone}</span>
              </>
            ) : (
              <span className="pr-side__empty">No milestone</span>
            )}
          </div>
        </div>

        )}
        {canEdit && (
        <div className="pr-side__section">
          <div className="pr-side__section-head">
            <span className="pr-side__section-title">
              <Link2 /> Linked issues
            </span>
            <Dropdown
              align="end"
              width={288}
              trigger={({ toggle }) => (
                <button
                  type="button"
                  className="pr-side__edit"
                  onClick={toggle}
                  aria-label="Link an issue"
                >
                  <Pencil /> Link
                </button>
              )}
            >
              <div className="menu-label">Link an issue</div>
              {(pr.linkedIssues ?? []).length > 0 && (
                <>
                  {repoIssues
                    .filter((issue) => (pr.linkedIssues ?? []).includes(issue.number))
                    .map((issue) => (
                      <button
                        type="button"
                        className="menu-item"
                        key={issue.number}
                        onClick={() => toggleLinkedIssue(issue.number)}
                      >
                        <Check className="menu-check" />
                        <span className="grow truncate">
                          #{issue.number} {issue.title}
                        </span>
                      </button>
                    ))}
                  <div className="menu-separator" />
                </>
              )}
              {availableIssues.length === 0 ? (
                <div className="pr-menu-empty">All open issues in {repo.name} are linked.</div>
              ) : (
                availableIssues.map((issue) => (
                  <button
                    type="button"
                    className="menu-item"
                    key={issue.number}
                    onClick={() => toggleLinkedIssue(issue.number)}
                  >
                    <CircleDot />
                    <span className="grow truncate">
                      #{issue.number} {issue.title}
                    </span>
                  </button>
                ))
              )}
            </Dropdown>
          </div>
          {(pr.linkedIssues ?? []).length === 0 ? (
            <p className="pr-side__empty">No issues linked</p>
          ) : (
            <ul className="pr-side__issues">
              {(pr.linkedIssues ?? []).map((issueNumber) => {
                const issue = issues.find(
                  (entry) => entry.repoId === repo.id && entry.number === issueNumber,
                );
                return (
                  <li key={issueNumber}>
                    <a
                      href={`/repos/${repo.owner}/${repo.name}/issues/${issueNumber}`}
                      data-internal
                      className="pr-side__issue"
                    >
                      {issue?.state === 'closed' ? (
                        <CircleCheck className="text-success" />
                      ) : (
                        <CircleDot className="text-success" />
                      )}
                      <span className="truncate">
                        #{issueNumber} {issue?.title ?? 'Linked issue'}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Merge box                                                           */
/* ------------------------------------------------------------------ */

function MergeBox() {
  const { pr, currentUser, openMerge, openClose, reopenPr, markReady, navigateTab, capabilities } =
    usePR();
  const { pushToast } = useApp();
  const [strategy, setStrategyState] = useState<'merge' | 'squash' | 'rebase'>(
    () => strategyByPr.get(pr.id) ?? 'merge',
  );

  function setStrategy(next: 'merge' | 'squash' | 'rebase') {
    setStrategyState(next);
    strategyByPr.set(pr.id, next);
  }

  const blockers = prBlockers(pr);
  const blocked = blockers.length > 0;

  if (pr.state === 'merged') {
    return (
      <section className="pr-merge-box pr-merge-box--merged">
        <div className="pr-merge-box__hero">
          <span className="pr-merge-box__hero-icon">
            <GitMerge />
          </span>
          <div>
            <div className="pr-merge-box__title">Pull request successfully merged</div>
            <div className="pr-merge-box__subtitle">
              {mergeStrategyLabel(pr.mergeStrategy)} by{' '}
              {pr.mergedBy ? <UserLink login={pr.mergedBy} /> : 'a maintainer'}
              {pr.mergedAt && (
                <>
                  {' · '}
                  <RelativeTime value={pr.mergedAt} />
                </>
              )}
            </div>
          </div>
        </div>
        <div className="pr-merge-box__actions">
          <Button size="sm" onClick={() => navigateTab('commits')}>
            View commits
          </Button>
          <Button size="sm" variant="ghost" onClick={() => navigateTab('files')}>
            View changes
          </Button>
        </div>
      </section>
    );
  }

  if (pr.state === 'closed') {
    return (
      <section className="pr-merge-box pr-merge-box--closed">
        <div className="pr-merge-box__hero">
          <span className="pr-merge-box__hero-icon">
            <GitPullRequestClosed />
          </span>
          <div>
            <div className="pr-merge-box__title">Closed with unmerged commits</div>
            <div className="pr-merge-box__subtitle">
              {pr.closedAt && (
                <>
                  Closed <RelativeTime value={pr.closedAt} /> ·{' '}
                </>
              )}
              the branch is kept.
            </div>
          </div>
        </div>
        <div className="pr-merge-box__actions">
          <Button
            size="sm"
            onClick={() => {
              reopenPr();
              pushToast({ title: 'Pull request reopened', variant: 'success' });
            }}
          >
            Reopen pull request
          </Button>
        </div>
      </section>
    );
  }

  const summary = checksSummary(pr.checks);
  const ChecksIcon = checksSummaryIcon(summary.tone);
  const checkTone =
    summary.tone === 'pending'
      ? 'spin text-info'
      : summary.tone === 'failure'
        ? 'text-danger'
        : summary.tone === 'success'
          ? 'text-success'
          : 'text-tertiary';
  const decision = reviewDecisionMeta(pr.reviewDecision);
  const DecisionIcon = decision.icon;
  const strategyLabel = MERGE_STRATEGIES.find((entry) => entry.value === strategy)?.label ?? 'Merge';
  const cliCommand = `forge pr merge ${pr.number}${strategy === 'merge' ? '' : ` --${strategy}`}`;

  return (
    <section className={cn('pr-merge-box', blocked ? 'pr-merge-box--blocked' : 'pr-merge-box--ready')}>
      <div className="pr-merge-box__status">
        <span className="pr-merge-box__status-icon">
          {blocked ? <AlertTriangle /> : <CircleCheck />}
        </span>
        <div>
          <div className="pr-merge-box__title">
            {blocked ? 'Merging is blocked' : 'Ready to merge'}
          </div>
          <div className="pr-merge-box__subtitle">
            {blocked
              ? 'Resolve the requirements below, then merge.'
              : `All requirements met for ${pr.headRef} → ${pr.baseRef}.`}
          </div>
        </div>
      </div>

      <div className="pr-merge-box__requirements">
        <button type="button" className="pr-merge-req" onClick={() => navigateTab('conversation')}>
          <DecisionIcon className={decision.tone} />
          <span className="grow">{decision.label}</span>
          <ChevronDown className="pr-merge-req__chevron" />
        </button>
        <button type="button" className="pr-merge-req" onClick={() => navigateTab('checks')}>
          <ChecksIcon className={checkTone} />
          <span className="grow">{summary.label}</span>
          <ChevronDown className="pr-merge-req__chevron" />
        </button>
      </div>

      {blockers.length > 0 && (
        <ul className="pr-merge-blockers">
          {blockers.map((blocker) => (
            <li key={blocker.id}>
              <AlertTriangle />
              <span className="grow">{blocker.text}</span>
              {blocker.tab && (
                <button
                  type="button"
                  className="pr-merge-blockers__action"
                  onClick={() => navigateTab(blocker.tab!)}
                >
                  {blocker.action ?? 'View'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {capabilities.markReady && pr.draft && pr.author === currentUser.login && (
        <Button
          size="sm"
          variant="default"
          block
          onClick={() => {
            markReady();
            pushToast({ title: 'Pull request marked ready for review', variant: 'success' });
          }}
        >
          Ready for review
        </Button>
      )}

      <div className="pr-merge-box__merge-row">
        <Dropdown
          align="start"
          width={260}
          trigger={({ toggle }) => (
            <button type="button" className="pr-merge-select" onClick={toggle}>
              <GitMerge />
              <span className="grow truncate">{strategyLabel}</span>
              <ChevronDown />
            </button>
          )}
        >
          <div className="menu-label">Merge strategy</div>
          {MERGE_STRATEGIES.map((option) => (
            <button
              type="button"
              className="menu-item"
              key={option.value}
              onClick={() => setStrategy(option.value)}
            >
              <GitMerge />
              <span className="grow">{option.label}</span>
              {option.value === strategy && <Check className="menu-check" />}
            </button>
          ))}
        </Dropdown>
        <Button
          variant="success"
          block
          disabled={blocked}
          title={blocked ? 'Resolve the merge blockers first' : undefined}
          onClick={() => openMerge(strategy)}
        >
          <GitMerge />
          {strategy === 'merge'
            ? 'Merge pull request'
            : strategy === 'squash'
              ? 'Squash and merge'
              : 'Rebase and merge'}
        </Button>
      </div>

      <p className="pr-merge-box__description">{mergeStrategyDescription(strategy)}</p>

      {capabilities.mergeCli && (
        <div className="pr-merge-box__cli">
          <code className="mono truncate">{cliCommand}</code>
          <CopyButton value={cliCommand} label="Copy merge command" />
        </div>
      )}

      <div className="pr-merge-box__foot">
        <Button size="sm" variant="ghost" onClick={openClose}>
          Close pull request
        </Button>
        <span className="text-xs text-tertiary">
          {currentUser.login === pr.author
            ? 'You opened this pull request.'
            : `${pr.author} opened this pull request.`}
        </span>
      </div>
    </section>
  );
}

/** Strategy is local UI state; a module map keeps it stable across sidebar remounts. */
const strategyByPr = new Map<string, 'merge' | 'squash' | 'rebase'>();

/* ------------------------------------------------------------------ */

export function PRSidebar() {
  return (
    <aside className="pr-side">
      <ReviewersCard />
      <MetadataCard />
      <MergeBox />
    </aside>
  );
}

