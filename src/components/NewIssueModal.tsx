import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleDot, Plus } from 'lucide-react';
import { useApp } from '../app-context';
import type { Issue } from '../types';
import { Button, Modal } from './ui';
import { uid } from '../lib/utils';

export function NewIssueModal() {
  const {
    newIssueOpen,
    setNewIssueOpen,
    newIssueRepoId,
    repos,
    issues,
    setIssues,
    currentUser,
    navigate,
    pushToast,
    route,
  } = useApp();

  const defaultRepoId = useMemo(() => {
    if (newIssueRepoId) return newIssueRepoId;
    const current = repos.find(
      (repo) => repo.owner === route.owner && repo.name === route.repo,
    );
    if (current) return current.id;
    return repos.find((repo) => !repo.empty)?.id ?? repos[0]?.id ?? '';
  }, [newIssueRepoId, repos, route.owner, route.repo]);

  const [repoId, setRepoId] = useState(defaultRepoId);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!newIssueOpen) return;
    setRepoId(defaultRepoId);
    setTitle('');
    setBody('');
    setSubmitted(false);
  }, [newIssueOpen, defaultRepoId]);

  const selectedRepo = repos.find((repo) => repo.id === repoId);
  const nextNumber = useMemo(() => {
    const numbers = issues
      .filter((issue) => issue.repoId === repoId)
      .map((issue) => issue.number);
    return Math.max(0, ...numbers) + 1;
  }, [issues, repoId]);

  const titleError = submitted && !title.trim() ? 'An issue title is required.' : '';

  function submit() {
    setSubmitted(true);
    if (!selectedRepo || !title.trim()) {
      titleRef.current?.focus();
      return;
    }
    const createdAt = new Date().toISOString();
    const issue: Issue = {
      id: uid(`issue-${selectedRepo.id}`),
      number: nextNumber,
      repoId: selectedRepo.id,
      title: title.trim(),
      body: body.trim(),
      state: 'open',
      author: currentUser.login,
      assignees: [],
      labels: [],
      comments: [],
      createdAt,
      updatedAt: createdAt,
    };
    setIssues((current) => [issue, ...current]);
    setNewIssueOpen(false);
    navigate(`/repos/${selectedRepo.owner}/${selectedRepo.name}/issues/${issue.number}`);
    pushToast({
      title: `Issue #${issue.number} opened`,
      description: title.trim(),
      variant: 'success',
      action: {
        label: 'View issue',
        href: `/repos/${selectedRepo.owner}/${selectedRepo.name}/issues/${issue.number}`,
      },
    });
  }

  return (
    <Modal
      open={newIssueOpen}
      onClose={() => setNewIssueOpen(false)}
      title={
        <span className="new-issue-title">
          <CircleDot />
          New issue
        </span>
      }
      description="Good issues are small, specific, and easy for someone else to pick up."
      size="lg"
      initialFocusRef={titleRef}
      footer={
        <>
          <span className="modal-footer__hint">
            You can add labels and assignees once it’s created.
          </span>
          <Button onClick={() => setNewIssueOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!title.trim() || !repoId}>
            <Plus />
            Create issue
          </Button>
        </>
      }
    >
      <div className="new-issue">
        <label className="field">
          <span className="field-label">Repository</span>
          <div className="new-issue__repo-row">
            <select
              className="select new-issue__select"
              value={repoId}
              onChange={(event) => setRepoId(event.target.value)}
            >
              {repos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {repo.owner}/{repo.name}
                </option>
              ))}
            </select>
            {selectedRepo && (
              <span className="new-issue__number mono">#{nextNumber}</span>
            )}
          </div>
        </label>

        <label className="field">
          <span className="field-label">
            Title <span className="create-repo__required">*</span>
          </span>
          <input
            ref={titleRef}
            className={`input ${titleError ? 'input--error' : ''}`}
            placeholder="e.g. Ack latency spikes when a peer rejoins after a network partition"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={140}
            aria-invalid={Boolean(titleError)}
          />
          {titleError ? (
            <span className="create-repo__error">{titleError}</span>
          ) : (
            <span className="field-hint">Keep it specific enough to be searchable later.</span>
          )}
        </label>

        <label className="field">
          <span className="field-label">Description</span>
          <textarea
            className="textarea new-issue__body"
            placeholder={
              'Add context, reproduction steps, and expected behaviour.\n\nMarkdown is supported — code fences, checklists, and @mentions all work.'
            }
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={7}
          />
        </label>

        <div className="new-issue__tip">
          <CircleDot />
          <span>
            Tip: link related pull requests with <span className="mono">#</span> and mention
            teammates with <span className="mono">@</span>. They’ll receive an inbox notification.
          </span>
        </div>
      </div>
    </Modal>
  );
}
