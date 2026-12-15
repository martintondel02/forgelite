import { useSyncExternalStore } from 'react';
import type { Branch } from '../../types';

/**
 * Branches created during this session.
 *
 * Repository metadata is shared/read-only for the code explorer, so session
 * branches live in a tiny external store. It survives navigation (the module
 * stays loaded) and every mounted RefSwitcher re-renders when a branch is
 * created.
 */

interface Registry {
  [repoId: string]: Branch[];
}

const registry: Registry = {};
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getSessionBranches(repoId: string): Branch[] {
  return registry[repoId] ?? EMPTY;
}

const EMPTY: Branch[] = [];

export function addSessionBranch(
  repoId: string,
  name: string,
  sha: string,
  author: string,
): Branch {
  const branch: Branch = {
    name,
    sha,
    updatedAt: new Date().toISOString(),
    author,
  };
  registry[repoId] = [branch, ...(registry[repoId] ?? [])];
  emit();
  return branch;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSessionBranches(repoId: string): Branch[] {
  return useSyncExternalStore(
    subscribe,
    () => getSessionBranches(repoId),
    () => getSessionBranches(repoId),
  );
}
