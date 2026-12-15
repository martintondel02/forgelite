import type { Label } from '../types';

/**
 * Shared label palette. Colours are foreground-safe on both themes; the UI
 * renders them with a tinted background derived from the hex value.
 */
export const LABELS: Record<string, Label> = {
  bug: { name: 'bug', color: '#f85149', description: "Something isn't working" },
  'good first issue': {
    name: 'good first issue',
    color: '#3fb950',
    description: 'Good for newcomers',
  },
  enhancement: { name: 'enhancement', color: '#a371f7', description: 'New feature or request' },
  performance: { name: 'performance', color: '#e3b341', description: 'Speed or memory' },
  transport: { name: 'transport', color: '#58a6ff', description: 'Networking and transport layer' },
  'needs-review': { name: 'needs-review', color: '#db6d28', description: 'Ready for review' },
  'breaking-change': {
    name: 'breaking-change',
    color: '#f85149',
    description: 'Requires a major version',
  },
  security: { name: 'security', color: '#d29922', description: 'Security sensitive' },
  infra: { name: 'infra', color: '#56d4dd', description: 'Infrastructure and deployment' },
  'design-system': { name: 'design-system', color: '#c297ff', description: 'Orbit UI tokens and components' },
  a11y: { name: 'a11y', color: '#79c0ff', description: 'Accessibility' },
  docs: { name: 'docs', color: '#8b949e', description: 'Documentation only' },
  dependencies: { name: 'dependencies', color: '#0366d6', description: 'Dependency updates' },
  flaky: { name: 'flaky', color: '#e3b341', description: 'Intermittent failure' },
  duplicate: { name: 'duplicate', color: '#8b949e' },
  'help wanted': { name: 'help wanted', color: '#57a773', description: 'Extra attention needed' },
  observability: { name: 'observability', color: '#56d4dd', description: 'Metrics, traces and logs' },
  'release-blocker': { name: 'release-blocker', color: '#f85149', description: 'Blocks the next release' },
};

export function label(name: keyof typeof LABELS | string): Label {
  return (
    LABELS[name] ?? {
      name,
      color: '#8b949e',
    }
  );
}

export function labels(...names: string[]): Label[] {
  return names.map((name) => label(name));
}
