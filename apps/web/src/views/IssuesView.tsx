import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  CircleSlash,
  Clock3,
  Copy,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Tag,
  Users,
} from 'lucide-react';
import { useApp } from '../app-context';
import type { Issue } from '../types';
import {
  Avatar,
  AvatarStack,
  Badge,
  Button,
  CopyButton,
  EmptyState,
  LabelPill,
  Markdown,
  Modal,
  RelativeTime,
  Tabs,
} from '../components/ui';
import { cn, uid } from '../lib/utils';
import { user } from '../data/users';
import '../styles/issues.css';

export function IssuesView({ repoId }: { repoId: string }) {
  const { repos, issues, currentUser, openNewIssue, navigate } = useApp();
  const repo = repos.find((entry) => entry.id === repoId);
  const repoIssues = issues.filter((issue) => issue.repoId === repoId);

  const [stateFilter, setStateFilter] = useState<'open' | 'closed'>('open');
  const [query, setQuery] = useState('');
  const [labelFilter, setLabelFilter] = useState('all');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'comments'>('newest');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const allLabels = useMemo(() => {
    const map = new Map<string, string>();
    repoIssues.forEach((issue) =>
      issue.labels.forEach((label) => map.set(label.name, label.color)),
    );
    return [...map.entries()];
  }, [repoIssues]);

  const visible = useMemo(() => {
    let list = repoIssues.filter((issue) => issue.state === stateFilter);
    if (query.trim()) {
      const normalized = query.toLowerCase();
      list = list.filter(
        (issue) =>
          issue.title.toLowerCase().includes(normalized) ||
          String(issue.number).includes(normalized) ||
          issue.body.toLowerCase().includes(normalized),
      );
    }
    if (labelFilter !== 'all') {
      list = list.filter((issue) => issue.labels.some((label) => label.name === labelFilter));
    }
    list = [...list].sort((a, b) => {
      if (sort === 'comments') return b.comments.length - a.comments.length;
      const aTime = new Date(a.createdAt).getTime();
      const bTime = new Date(b.createdAt).getTime();
      return sort === 'newest' ? bTime - aTime : aTime - bTime;
    });
    return list;
  }, [labelFilter, query, repoIssues, sort, stateFilter]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [stateFilter, query, labelFilter, sort, repoId]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = document.activeElement;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (event.key === 'j') {
        event.preventDefault();
        setSelectedIndex((value) => Math.min(visible.length - 1, value + 1));
      } else if (event.key === 'k') {
        event.preventDefault();
        setSelectedIndex((value) => Math.max(0, value - 1));
      } else if (event.key === 'Enter' && visible[selectedIndex] && repo) {
        event.preventDefault();
        navigate(
          `/repos/${repo.owner}/${repo.name}/issues/${visible[selectedIndex].number}`,
        );
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, repo, selectedIndex, visible]);

  if (!repo) return null;

  const openCount = repoIssues.filter((issue) => issue.state === 'open').length;
  const closedCount = repoIssues.filter((issue) => issue.state === 'closed').length;
  const hasFilters = Boolean(query.trim()) || labelFilter !== 'all';

  function clearFilters() {
    setQuery('');
    setLabelFilter('all');
    setSort('newest');
  }

  return (
    <div className="page-wrap issues-page route-enter">
      <header className="issues-head">
        <div>
          <h1 className="page-title">Issues</h1>
          <p className="page-subtitle">
            Track bugs, work items and decisions across {repo.owner}/{repo.name}.
          </p>
        </div>
        <div className="issues-head__actions">
          <button
            type="button"
            className="issues-shortcuts"
            onClick={() => searchRef.current?.focus()}
          >
            <Search />
            <span>Filter issues</span>
          </button>
          <Button variant="primary" onClick={() => openNewIssue(repoId)}>
            <Plus />
            New issue
          </Button>
        </div>
      </header>

      <div className="issues-panel panel">
        <div className="issues-toolbar">
          <Tabs
            value={stateFilter}
            onChange={(value) => setStateFilter(value as 'open' | 'closed')}
            items={[
              { id: 'open', label: 'Open', icon: CircleDot, count: openCount },
              { id: 'closed', label: 'Closed', icon: CheckCircle2, count: closedCount },
            ]}
            ariaLabel="Filter issues by state"
            className="issues-state-tabs"
          />
          <div className="issues-toolbar__right">
            <div className="search-shell issues-search">
              <Search />
              <input
                ref={searchRef}
                className="input input--sm"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search issues…"
                aria-label="Search issues"
              />
            </div>
            <div className="issues-filters">
              <label className="issues-filter">
                <span>Label</span>
                <select
                  value={labelFilter}
                  onChange={(event) => setLabelFilter(event.target.value)}
                  aria-label="Filter by label"
                >
                  <option value="all">All labels</option>
                  {allLabels.map(([name]) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </label>
              <label className="issues-filter">
                <span>Sort</span>
                <select
                  value={sort}
                  onChange={(event) => setSort(event.target.value as typeof sort)}
                  aria-label="Sort issues"
                >
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                  <option value="comments">Most commented</option>
                </select>
                <ChevronDown />
              </label>
            </div>
          </div>
        </div>

        <div className="issues-summary">
          <span>
            <CircleDot />
            {visible.length} {stateFilter === 'open' ? 'open' : 'closed'}{' '}
            {visible.length === 1 ? 'issue' : 'issues'}
          </span>
          {hasFilters && (
            <button type="button" onClick={clearFilters}>
              <SlidersHorizontal />
              Clear filters
            </button>
          )}
          <span className="spacer" />
          <span className="issues-summary__hint">
            <kbd className="kbd">J</kbd>
            <kbd className="kbd">K</kbd> navigate
            <span>·</span>
            <kbd className="kbd">↵</kbd> open
          </span>
        </div>

        {visible.length > 0 ? (
          <div className="issue-rows" role="list">
            {visible.map((issue, index) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                selected={index === selectedIndex}
                onSelect={() => setSelectedIndex(index)}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={stateFilter === 'open' ? CircleDot : CheckCircle2}
            title={
              hasFilters
                ? 'No issues match these filters'
                : stateFilter === 'open'
                  ? 'No open issues'
                  : 'No closed issues yet'
            }
            body={
              hasFilters
                ? 'Try a different search term or clear the label filter to see more.'
                : stateFilter === 'open'
                  ? 'A clean slate. Open an issue to start tracking work for this repository.'
                  : 'Issues will appear here once they’ve been resolved or closed.'
            }
            actions={
              hasFilters ? (
                <Button size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={() => openNewIssue(repoId)}>
                  <Plus />
                  New issue
                </Button>
              )
            }
          />
        )}
      </div>

      <div className="issues-footer-note">
        <CircleDot />
        <span>
          Issues are local to this ForgeLite instance. The current signed-in account is{' '}
          <span className="mono">@{currentUser.login}</span>.
        </span>
      </div>
    </div>
  );
}

function IssueRow({
  issue,
  selected,
  onSelect,
}: {
  issue: Issue;
  selected: boolean;
  onSelect: () => void;
}) {
  const { repos, navigate } = useApp();
  const repo = repos.find((entry) => entry.id === issue.repoId);
  const author = user(issue.author);
  const href = `/repos/${repo?.owner}/${repo?.name}/issues/${issue.number}`;

  return (
    <a
      href={href}
      className={cn('issue-row', selected && 'issue-row--selected')}
      onMouseEnter={onSelect}
    >
      <span className={cn('issue-row__state', issue.state === 'open' ? 'issue-row__state--open' : 'issue-row__state--closed')}>
        {issue.state === 'open' ? <CircleDot /> : <CheckCircle2 />}
      </span>
      <span className="issue-row__main">
        <span className="issue-row__title-line">
          <span className="issue-row__title">{issue.title}</span>
          {issue.labels.map((label) => (
            <LabelPill key={label.name} name={label.name} color={label.color} />
          ))}
        </span>
        <span className="issue-row__meta">
          <span>#{issue.number}</span>
          <span>opened by</span>
          <span className="issue-row__author">
            <Avatar login={author.login} size="xs" />
            {author.login}
          </span>
          <span>
            <RelativeTime value={issue.createdAt} />
          </span>
          {issue.milestone && (
            <>
              <span>·</span>
              <span className="issue-row__milestone">
                <Tag />
                {issue.milestone}
              </span>
            </>
          )}
        </span>
      </span>
      <span className="issue-row__side">
        {issue.comments.length > 0 && (
          <span className="issue-row__comments">
            <MessageSquare />
            {issue.comments.length}
          </span>
        )}
        {issue.assignees.length > 0 && <AvatarStack logins={issue.assignees} max={2} size="xs" />}
      </span>
    </a>
  );
}

export function IssueDetailView({ repoId, number }: { repoId: string; number: number }) {
  const { repos, issues, setIssues, pulls, currentUser, pushToast, navigate } = useApp();
  const repo = repos.find((entry) => entry.id === repoId);
  const issue = issues.find((entry) => entry.repoId === repoId && entry.number === number);
  const [comment, setComment] = useState('');
  const [commentTab, setCommentTab] = useState<'write' | 'preview'>('write');
  const [closeOpen, setCloseOpen] = useState(false);
  const [subscribed, setSubscribed] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  if (!repo) return null;
  if (!issue) {
    return (
      <div className="page-wrap issues-page">
        <EmptyState
          icon={CircleSlash}
          title={`Issue #${number} not found`}
          body="This issue may have been transferred, deleted, or was never opened in this repository."
          actions={
            <Button onClick={() => navigate(`/repos/${repo.owner}/${repo.name}/issues`)}>
              <ArrowLeft />
              Back to issues
            </Button>
          }
        />
      </div>
    );
  }

  const author = user(issue.author);
  const participants = [...new Set([issue.author, ...issue.comments.map((entry) => entry.author ?? '')])].filter(Boolean);
  const linkedPr = pulls.find(
    (pr) => pr.repoId === repoId && pr.linkedIssues?.includes(issue.number),
  );
  const base = `/repos/${repo.owner}/${repo.name}`;

  function toggleState() {
    if (!issue) return;
    const nextState = issue.state === 'open' ? 'closed' : 'open';
    setIssues((current) =>
      current.map((entry) =>
        entry.id === issue.id
          ? {
              ...entry,
              state: nextState,
              stateReason: nextState === 'closed' ? 'completed' : undefined,
              closedAt: nextState === 'closed' ? new Date().toISOString() : undefined,
              updatedAt: new Date().toISOString(),
            }
          : entry,
      ),
    );
    setCloseOpen(false);
    pushToast({
      title: `Issue #${issue.number} ${nextState === 'closed' ? 'closed' : 'reopened'}`,
      description: issue.title,
      variant: nextState === 'closed' ? 'success' : 'info',
    });
  }

  function addComment() {
    if (!comment.trim() || !issue) return;
    setSubmitting(true);
    window.setTimeout(() => {
      const now = new Date().toISOString();
      setIssues((current) =>
        current.map((entry) =>
          entry.id === issue.id
            ? {
                ...entry,
                updatedAt: now,
                comments: [
                  ...entry.comments,
                  {
                    id: uid('issue-comment'),
                    type: 'comment' as const,
                    author: currentUser.login,
                    body: comment.trim(),
                    createdAt: now,
                  },
                ],
              }
            : entry,
        ),
      );
      setComment('');
      setCommentTab('write');
      setSubmitting(false);
      pushToast({ title: 'Comment added', description: `Issue #${issue.number}`, variant: 'success' });
    }, 380);
  }

  return (
    <div className="page-wrap issue-detail-page route-enter">
      <a className="issue-back" href={`${base}/issues`}>
        <ArrowLeft />
        Back to issues
      </a>

      <header className="issue-detail-head">
        <div className="issue-detail-head__main">
          <h1 className="issue-detail-title">{issue.title}</h1>
          <div className="issue-detail-meta">
            <span
              className={cn(
                'issue-state-pill',
                issue.state === 'open'
                  ? 'issue-state-pill--open'
                  : 'issue-state-pill--closed',
              )}
            >
              {issue.state === 'open' ? <CircleDot /> : <CheckCircle2 />}
              {issue.state === 'open' ? 'Open' : 'Closed'}
            </span>
            <span className="issue-detail-number">#{issue.number}</span>
            <span>·</span>
            <span>
              {author.login} opened this issue <RelativeTime value={issue.createdAt} />
            </span>
            <span>·</span>
            <span>
              {issue.comments.length} {issue.comments.length === 1 ? 'comment' : 'comments'}
            </span>
          </div>
        </div>
        <div className="issue-detail-head__actions">
          <Button size="sm" onClick={() => setSubscribed((value) => !value)}>
            {subscribed ? <CheckCircle2 /> : <Users />}
            {subscribed ? 'Subscribed' : 'Subscribe'}
          </Button>
          <Button
            size="sm"
            variant={issue.state === 'open' ? 'danger' : 'success'}
            onClick={() => (issue.state === 'open' ? setCloseOpen(true) : toggleState())}
          >
            {issue.state === 'open' ? <CircleSlash /> : <RotateCcw />}
            {issue.state === 'open' ? 'Close issue' : 'Reopen issue'}
          </Button>
        </div>
      </header>

      <div className="issue-detail-grid">
        <div className="issue-detail-main">
          <article className="issue-comment-card">
            <header className="issue-comment-card__head">
              <Avatar login={author.login} size="sm" />
              <span className="issue-comment-card__author">{author.name}</span>
              <span className="issue-comment-card__time">
                commented <RelativeTime value={issue.createdAt} />
              </span>
              <span className="spacer" />
              <CopyButton value={`${window.location.origin}${base}/issues/${issue.number}`} label="Copy issue link" />
            </header>
            <div className="issue-comment-card__body">
              {issue.body ? (
                <Markdown content={issue.body} />
              ) : (
                <p className="text-tertiary">No description provided.</p>
              )}
            </div>
            <footer className="issue-comment-card__foot">
                <span className="issue-comment-card__edited">Author · {author.role ?? 'Team member'}</span>
              <span className="spacer" />
            </footer>
          </article>

          {issue.comments.length > 0 && (
            <div className="issue-timeline">
              <div className="issue-timeline__label">
                <span>Activity</span>
              </div>
              {issue.comments.map((entry) => {
                const entryAuthor = user(entry.author ?? 'martin-tondel');
                return (
                  <article className="issue-comment-card" key={entry.id}>
                    <header className="issue-comment-card__head">
                      <Avatar login={entryAuthor.login} size="sm" />
                      <span className="issue-comment-card__author">{entryAuthor.name}</span>
                      <span className="issue-comment-card__time">
                        commented <RelativeTime value={entry.createdAt} />
                      </span>
                    </header>
                    <div className="issue-comment-card__body">
                      <Markdown content={entry.body ?? ''} />
                    </div>
                    {entry.reactions && entry.reactions.length > 0 && (
                      <footer className="issue-comment-card__foot">
                        {entry.reactions.map((reaction) => (
                          <span className="issue-reaction" key={reaction.emoji}>
                            {reaction.emoji} {reaction.count}
                          </span>
                        ))}
                      </footer>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          <section className="issue-composer">
            <div className="issue-composer__head">
              <Avatar login={currentUser.login} size="sm" />
              <span>Comment as <strong>{currentUser.login}</strong></span>
              <span className="spacer" />
              <div className="issue-composer__tabs">
                <button
                  type="button"
                  className={cn(commentTab === 'write' && 'active')}
                  onClick={() => setCommentTab('write')}
                >
                  Write
                </button>
                <button
                  type="button"
                  className={cn(commentTab === 'preview' && 'active')}
                  onClick={() => setCommentTab('preview')}
                >
                  Preview
                </button>
              </div>
            </div>
            {commentTab === 'write' ? (
              <textarea
                ref={commentRef}
                className="textarea issue-composer__body"
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    addComment();
                  }
                }}
                placeholder="Leave a comment. Markdown, @mentions and checklists are supported."
                rows={5}
              />
            ) : (
              <div className="issue-composer__preview">
                {comment.trim() ? (
                  <Markdown content={comment} />
                ) : (
                  <span className="text-quaternary">Nothing to preview yet.</span>
                )}
              </div>
            )}
            <div className="issue-composer__foot">
              <span className="issue-composer__hint">
                <kbd className="kbd">⌘</kbd>
                <kbd className="kbd">↵</kbd> to submit
              </span>
              <span className="spacer" />
              <Button size="sm" onClick={() => setComment('')} disabled={!comment}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={addComment}
                disabled={!comment.trim()}
                loading={submitting}
              >
                <Send />
                Comment
              </Button>
            </div>
          </section>
        </div>

        <aside className="issue-side">
          <section className="issue-side__card">
            <div className="issue-side__title">
              <Tag /> Labels
            </div>
            <div className="issue-side__labels">
              {issue.labels.length > 0 ? (
                issue.labels.map((label) => (
                  <LabelPill key={label.name} name={label.name} color={label.color} dot />
                ))
              ) : (
                <span className="text-quaternary">No labels</span>
              )}
            </div>
          </section>
          <section className="issue-side__card">
            <div className="issue-side__title">
              <Users /> Assignees
            </div>
            {issue.assignees.length > 0 ? (
              <div className="issue-side__people">
                {issue.assignees.map((login) => (
                  <a href={`/users/${login}`} className="issue-side__person" key={login}>
                    <Avatar login={login} size="xs" />
                    <span>{user(login).name}</span>
                  </a>
                ))}
              </div>
            ) : (
              <span className="text-quaternary">No one assigned</span>
            )}
          </section>
          <section className="issue-side__card">
            <div className="issue-side__title">
              <Clock3 /> Milestone
            </div>
            {issue.milestone ? (
              <span className="issue-milestone">
                <CheckCircle2 />
                {issue.milestone}
              </span>
            ) : (
              <span className="text-quaternary">No milestone</span>
            )}
          </section>
          <section className="issue-side__card">
            <div className="issue-side__title">
              <CircleDot /> Projects
            </div>
            <span className="text-quaternary">Not in any project yet</span>
          </section>
          <section className="issue-side__card">
            <div className="issue-side__title">
              <Users /> Participants
            </div>
            <AvatarStack logins={participants} max={5} size="sm" />
          </section>
          {linkedPr && (
            <a className="issue-linked-pr" href={`${base}/pull/${linkedPr.number}`}>
              <CircleDot />
              <span>
                <span className="issue-linked-pr__eyebrow">Linked pull request</span>
                <span className="issue-linked-pr__title">
                  #{linkedPr.number} {linkedPr.title}
                </span>
              </span>
            </a>
          )}
          <div className="issue-side__copy">
            <Copy />
            <span>Reference in a comment</span>
            <CopyButton value={`#${issue.number}`} label="Copy reference" />
          </div>
        </aside>
      </div>

      <Modal
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title={`Close issue #${issue.number}?`}
        description="You can reopen this issue at any time. Closing marks it as completed but keeps the conversation."
        size="sm"
        footer={
          <>
            <Button onClick={() => setCloseOpen(false)}>Cancel</Button>
            <Button variant="danger" onClick={toggleState}>
              <CircleSlash />
              Close issue
            </Button>
          </>
        }
      >
        <div className="issue-close-summary">
          <CircleDot />
          <div>
            <div>{issue.title}</div>
            <p>
              Opened by {author.login} · {issue.comments.length} comments
            </p>
          </div>
        </div>
      </Modal>
    </div>
  );
}
