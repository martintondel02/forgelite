import type { LineRange, Route } from '../types';

function parseLineRange(hash: string): LineRange | undefined {
  const match = /^#L(\d+)(?:-L?(\d+))?/.exec(hash);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export function parseRoute(
  pathname: string,
  search = '',
  hash = '',
): Route {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const segments = cleanPath
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  const query = new URLSearchParams(search);
  const lineRange = parseLineRange(hash);
  const base = {
    pathname: cleanPath,
    hash,
    query,
    segments,
    lineRange,
  };

  if (segments.length === 0) {
    return { ...base, view: 'home' };
  }

  if (segments[0] === 'new' && segments.length === 1) {
    return { ...base, view: 'new-repo' };
  }

  if (segments[0] === 'settings') {
    return {
      ...base,
      view: 'user-settings',
      settingsSection: segments[1] ?? 'profile',
    };
  }

  if (segments[0] === 'admin') {
    return { ...base, view: 'admin', settingsSection: segments[1] ?? 'overview' };
  }

  if (segments[0] === 'users' && segments[1]) {
    return { ...base, view: 'user-profile', userLogin: segments[1] };
  }

  if (segments[0] === 'repos' && segments.length >= 3) {
    const owner = segments[1];
    const repo = segments[2];
    const tail = segments.slice(3);
    const root = { ...base, owner, repo };

    if (tail.length === 0 || tail[0] === 'code') {
      return { ...root, view: 'repo-code', refName: 'main', filePath: '' };
    }

    if (tail[0] === 'tree' || tail[0] === 'blob') {
      return {
        ...root,
        view: 'repo-code',
        refName: tail[1] ?? 'main',
        filePath: tail.slice(2).join('/'),
      };
    }

    if (tail[0] === 'pulls') {
      return { ...root, view: 'repo-pulls' };
    }

    if (tail[0] === 'pull' && tail[1]) {
      const number = Number(tail[1]);
      const tab = tail[2] ?? query.get('tab') ?? 'conversation';
      return {
        ...root,
        view: 'repo-pull',
        prNumber: Number.isFinite(number) ? number : undefined,
        prTab:
          tab === 'commits' || tab === 'checks' || tab === 'files'
            ? tab
            : 'conversation',
      };
    }

    if (tail[0] === 'issues') {
      if (tail[1]) {
        const number = Number(tail[1]);
        return {
          ...root,
          view: 'repo-issue',
          issueNumber: Number.isFinite(number) ? number : undefined,
        };
      }
      return { ...root, view: 'repo-issues' };
    }

    if (tail[0] === 'commit' && tail[1]) {
      return { ...root, view: 'repo-commit', commitSha: tail[1] };
    }

    if (tail[0] === 'commits' && tail.length === 1) {
      return { ...root, view: 'repo-commits' };
    }

    if (tail[0] === 'compare' && tail.length === 1) {
      return { ...root, view: 'repo-compare' };
    }

    if (tail[0] === 'actions') {
      if (tail[1] === 'runs' && tail[2]) {
        return { ...root, view: 'repo-run', runId: tail[2] };
      }
      return { ...root, view: 'repo-actions' };
    }

    if (tail[0] === 'settings') {
      return {
        ...root,
        view: 'repo-settings',
        settingsSection: tail[1] ?? 'general',
      };
    }

    return { ...root, view: 'repo-code', refName: 'main', filePath: '' };
  }

  if (cleanPath === '/agents') {
    return { ...base, view: 'agents' };
  }

  return { ...base, view: 'not-found' };
}

export function routeKey(route: Route): string {
  return `${route.pathname}${route.hash}`;
}

export function repoBase(owner: string, repo: string): string {
  return `/repos/${owner}/${repo}`;
}

export function prPath(
  owner: string,
  repo: string,
  number: number,
  tab?: 'conversation' | 'commits' | 'checks' | 'files',
): string {
  return `${repoBase(owner, repo)}/pull/${number}${tab && tab !== 'conversation' ? `/${tab}` : ''}`;
}

export function filePath(
  owner: string,
  repo: string,
  refName: string,
  path: string,
  lines?: LineRange,
): string {
  const base = path
    ? `${repoBase(owner, repo)}/blob/${encodeURIComponent(refName)}/${path}`
    : `${repoBase(owner, repo)}/tree/${encodeURIComponent(refName)}`;
  return lines ? `${base}#L${lines.start}-L${lines.end}` : base;
}

export function dirPath(
  owner: string,
  repo: string,
  refName: string,
  path: string,
): string {
  return path
    ? `${repoBase(owner, repo)}/tree/${encodeURIComponent(refName)}/${path}`
    : `${repoBase(owner, repo)}/tree/${encodeURIComponent(refName)}`;
}
