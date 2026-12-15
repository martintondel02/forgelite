import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, GitPullRequest } from 'lucide-react';
import type { Commit, PullRequest, Repo } from '../../types';
import { Button, Modal } from '../ui';
import { useApp } from '../../app-context';
import { prPath } from '../../lib/router';
import { uid } from '../../lib/utils';

interface NewPullRequestModalProps {
  open: boolean;
  onClose: () => void;
  repo: Repo;
}

export function NewPullRequestModal({ open, onClose, repo }: NewPullRequestModalProps) {
  const { pulls, setPulls, currentUser, pushToast, navigate } = useApp();
  const branches = repo.branches.length > 0 ? repo.branches : [];
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState(repo.defaultBranch);
  const [head, setHead] = useState('');
  const [error, setError] = useState<string | null>(null);

  const repoPulls = useMemo(
    () => pulls.filter((pull) => pull.repoId === repo.id),
    [pulls, repo.id],
  );
  const headCandidates = branches.filter((branch) => branch.name !== base);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBody('');
    setError(null);
    setBase(repo.defaultBranch);
    const firstHead = branches.find((branch) => branch.name !== repo.defaultBranch);
    setHead(firstHead?.name ?? '');
  }, [open, repo.defaultBranch, branches]);

  function handleCreate() {
    if (!title.trim()) {
      setError('Give the pull request a title.');
      return;
    }
    if (!head || head === base) {
      setError('Pick a head branch that is different from the base branch.');
      return;
    }
    const baseBranch = branches.find((branch) => branch.name === base);
    const headBranch = branches.find((branch) => branch.name === head);
    if (!baseBranch || !headBranch) {
      setError('The selected branch is no longer available.');
      return;
    }
    const now = new Date().toISOString();
    const number = Math.max(0, ...repoPulls.map((pull) => pull.number)) + 1;
    const commits: Commit[] = [];
    const created: PullRequest = {
      id: `pr-${repo.id}-${number}`,
      number,
      repoId: repo.id,
      title: title.trim(),
      body: body.trim(),
      state: 'open',
      author: currentUser.login,
      createdAt: now,
      updatedAt: now,
      baseRef: base,
      headRef: head,
      baseSha: baseBranch.sha,
      headSha: headBranch.sha,
      labels: [],
      reviewers: [],
      assignees: [currentUser.login],
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      comments: [
        {
          id: uid('tl'),
          type: 'opened',
          author: currentUser.login,
          createdAt: now,
        },
      ],
      reviewThreads: [],
      checks: [],
      diff: [],
      commits,
      mergeable: false,
      mergeableState: 'blocked',
      reviewDecision: null,
    };
    setPulls((current) => [created, ...current]);
    const href = prPath(repo.owner, repo.name, number);
    pushToast({
      title: `Pull request #${number} opened`,
      description: `${head} → ${base}. Request a review when the branch has commits.`,
      variant: 'success',
      action: { label: 'Open pull request', href },
    });
    onClose();
    navigate(href);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Open a pull request in ${repo.name}`}
      description="Compare two branches and start a review. The pull request becomes part of this workspace immediately."
      footer={
        <>
          <span className="modal-footer__hint">
            {branches.length === 0
              ? 'This repository has no branches yet.'
              : 'Opening a pull request does not create a merge commit.'}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleCreate} disabled={branches.length === 0}>
            <GitPullRequest />
            Create pull request
          </Button>
        </>
      }
    >
      <div className="pr-new">
        <div className="pr-new__branches">
          <div className="field">
            <label className="field-label" htmlFor="pr-new-base">
              Base branch
            </label>
            <select
              id="pr-new-base"
              className="select"
              value={base}
              onChange={(event) => {
                setBase(event.target.value);
                if (event.target.value === head) {
                  const replacement = branches.find(
                    (branch) => branch.name !== event.target.value,
                  );
                  setHead(replacement?.name ?? '');
                }
              }}
            >
              {branches.map((branch) => (
                <option value={branch.name} key={branch.name}>
                  {branch.name}
                  {branch.protected ? ' · protected' : ''}
                </option>
              ))}
            </select>
          </div>
          <span className="pr-new__arrow" aria-hidden="true">
            <ArrowLeftRight />
          </span>
          <div className="field">
            <label className="field-label" htmlFor="pr-new-head">
              Compare branch
            </label>
            <select
              id="pr-new-head"
              className="select"
              value={head}
              onChange={(event) => setHead(event.target.value)}
              disabled={headCandidates.length === 0}
            >
              {headCandidates.length === 0 && <option value="">No other branches</option>}
              {headCandidates.map((branch) => (
                <option value={branch.name} key={branch.name}>
                  {branch.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="pr-new-title">
            Title
          </label>
          <input
            id="pr-new-title"
            className="input"
            placeholder="e.g. transport: harden path validation"
            value={title}
            autoFocus
            onChange={(event) => {
              setTitle(event.target.value);
              setError(null);
            }}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="pr-new-body">
            Description
          </label>
          <textarea
            id="pr-new-body"
            className="textarea"
            rows={6}
            placeholder={'## Summary\n\nWhat changed and why?\n\n## Test plan\n\n- [ ] cargo test'}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <span className="field-hint">Markdown is supported. You can edit the description later.</span>
        </div>

        {error && <div className="pr-new__error">{error}</div>}

        <div className="pr-new__note">
          <GitPullRequest />
          <span>
            New pull requests start against the selected branch head. The Files changed tab shows
            an empty state until commits are pushed to <span className="mono">{head || 'the branch'}</span>.
          </span>
        </div>
      </div>
    </Modal>
  );
}
