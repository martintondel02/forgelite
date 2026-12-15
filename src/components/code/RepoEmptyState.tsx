import { useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Rocket,
  Settings,
  SquareTerminal,
} from 'lucide-react';
import type { Repo } from '../../types';
import { Button, CopyButton, SegmentedControl } from '../ui';

const CLONE_HOST = 'forge.nimbus.dev';

export function RepoEmptyState({
  repo,
  onCreateFile,
  onInitializeReadme,
}: {
  repo: Repo;
  onCreateFile: () => void;
  onInitializeReadme: () => void;
}) {
  const [protocol, setProtocol] = useState<'https' | 'ssh'>('https');
  const httpsUrl = `https://${CLONE_HOST}/${repo.owner}/${repo.name}.git`;
  const sshUrl = `git@${CLONE_HOST}:${repo.owner}/${repo.name}.git`;
  const cloneUrl = protocol === 'https' ? httpsUrl : sshUrl;

  const steps = [
    { label: 'Initialise a repository here', command: 'git init' },
    { label: 'Stage and commit everything', command: 'git add . && git commit -m "Initial commit"' },
    { label: 'Name the default branch', command: 'git branch -M main' },
    { label: 'Add this repository as the remote', command: `git remote add origin ${cloneUrl}` },
    { label: 'Push and start collaborating', command: 'git push -u origin main' },
  ];
  const allCommands = steps.map((step) => step.command).join('\n');

  return (
    <div className="code-empty">
      <section className="code-empty__hero card">
        <div className="code-empty__icon" aria-hidden="true">
          <Rocket />
        </div>
        <span className="eyebrow">Empty repository</span>
        <h2 className="code-empty__title">Get started with {repo.name}</h2>
        <p className="code-empty__lead">
          This repository has no commits yet. Create your first file in the browser, add a README
          so people know what this is, or push an existing project from your terminal.
        </p>
        <div className="code-empty__actions">
          <Button variant="primary" onClick={onCreateFile}>
            <GitCommitHorizontal />
            Create a new file
          </Button>
          <Button onClick={onInitializeReadme}>
            <BookOpen />
            Initialise with a README
          </Button>
        </div>

        <div className="code-empty__clone">
          <div className="code-empty__clone-head">
            <span className="code-empty__clone-label">
              <GitBranch aria-hidden="true" />
              Clone this repository
            </span>
            <SegmentedControl
              size="sm"
              ariaLabel="Clone protocol"
              value={protocol}
              onChange={(value) => setProtocol(value)}
              options={[
                { value: 'https', label: 'HTTPS' },
                { value: 'ssh', label: 'SSH' },
              ]}
            />
          </div>
          <div className="code-empty__clone-row">
            <input
              className="input input--mono"
              value={cloneUrl}
              readOnly
              aria-label="Clone URL"
              onFocus={(event) => event.currentTarget.select()}
            />
            <CopyButton value={cloneUrl} label="Copy clone URL" copiedLabel="Copied" showLabel />
          </div>
          <p className="code-empty__clone-hint">
            {protocol === 'https'
              ? 'Use a personal access token when Git asks for a password.'
              : 'Add your SSH key under Settings → SSH and GPG keys.'}
          </p>
        </div>
      </section>

      <div className="code-empty__grid">
        <section className="card">
          <div className="card-head">
            <div className="card-title row gap-8">
              <SquareTerminal aria-hidden="true" />
              Quick setup — push an existing repository
            </div>
            <CopyButton value={allCommands} label="Copy all commands" copiedLabel="Commands copied" showLabel />
          </div>
          <div className="card-body code-empty__steps">
            {steps.map((step, index) => (
              <div className="code-empty__step" key={step.command}>
                <div className="code-empty__step-label">
                  <span className="code-empty__step-num mono" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{step.label}</span>
                </div>
                <pre className="code-empty__snippet code-surface">{step.command}</pre>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div className="card-title row gap-8">
              <BookOpen aria-hidden="true" />
              Learn more
            </div>
          </div>
          <div className="card-body code-empty__docs">
            {[
              {
                title: 'Quickstart guide',
                detail: 'Push your first project in five minutes.',
                href: 'https://docs.forgelite.dev/quickstart',
              },
              {
                title: 'Import a repository',
                detail: 'Bring an existing Git history over without a fork.',
                href: 'https://docs.forgelite.dev/importing',
              },
              {
                title: 'Licensing a repository',
                detail: 'Make the terms of reuse explicit from day one.',
                href: 'https://docs.forgelite.dev/licensing',
              },
            ].map((doc) => (
              <a
                key={doc.href}
                className="code-empty__doc"
                href={doc.href}
                target="_blank"
                rel="noreferrer noopener"
              >
                <span className="grow">
                  <span className="code-empty__doc-title">{doc.title}</span>
                  <span className="code-empty__doc-detail">{doc.detail}</span>
                </span>
                <ExternalLink aria-hidden="true" />
              </a>
            ))}
            <a
              className="code-empty__doc"
              href={`/repos/${repo.owner}/${repo.name}/settings/general`}
              data-internal
            >
              <span className="grow">
                <span className="code-empty__doc-title">Repository settings</span>
                <span className="code-empty__doc-detail">
                  Visibility, default branch, collaborators and webhooks.
                </span>
              </span>
              <Settings aria-hidden="true" />
            </a>
            <div className="code-empty__note">
              <ArrowLeft aria-hidden="true" />
              Nothing here is permanent — create a file and the code browser takes over.
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
