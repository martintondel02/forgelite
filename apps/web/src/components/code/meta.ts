import type { Commit, FileNode, FileOverride, RepoCode, RepoFile } from '../../types';
import { dirPath, filePath as blobPath } from '../../lib/router';
import { ago } from '../../lib/utils';

/* ------------------------------------------------------------------ */
/* Runtime metadata                                                    */
/* ------------------------------------------------------------------ */

interface CodeExtras {
  /** sha of the last commit that touched each path (attached by data/code.ts). */
  fileCommits?: Record<string, string>;
}

export function fileCommitsOf(code: RepoCode | undefined): Record<string, string> {
  return (code as (RepoCode & CodeExtras) | undefined)?.fileCommits ?? {};
}

/* ------------------------------------------------------------------ */
/* Languages                                                           */
/* ------------------------------------------------------------------ */

export interface LanguageMeta {
  label: string;
  color: string;
}

const LANGUAGE_META: Record<string, LanguageMeta> = {
  rust: { label: 'Rust', color: '#dea584' },
  typescript: { label: 'TypeScript', color: '#3178c6' },
  javascript: { label: 'JavaScript', color: '#f1e05a' },
  go: { label: 'Go', color: '#00add8' },
  hcl: { label: 'HCL', color: '#844fba' },
  markdown: { label: 'Markdown', color: '#8b949e' },
  shell: { label: 'Shell', color: '#89e051' },
  yaml: { label: 'YAML', color: '#cb171e' },
  json: { label: 'JSON', color: '#cbcb41' },
  css: { label: 'CSS', color: '#563d7c' },
  toml: { label: 'TOML', color: '#9c4221' },
  rego: { label: 'Rego', color: '#7d9199' },
  plain: { label: 'Text', color: '#8b949e' },
};

export function languageMeta(language?: string): LanguageMeta {
  const key = (language ?? '').toLowerCase();
  return LANGUAGE_META[key] ?? { label: language || 'Text', color: '#8b949e' };
}

const EXTENSION_LANGUAGE: Record<string, string> = {
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  go: 'go',
  tf: 'hcl',
  hcl: 'hcl',
  rego: 'rego',
  md: 'markdown',
  mdx: 'markdown',
  sh: 'shell',
  bash: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  css: 'css',
  toml: 'toml',
  lock: 'plain',
  gitignore: 'plain',
  tfvars: 'hcl',
};

export function languageFromPath(path: string): string {
  const name = path.split('/').pop() ?? path;
  if (name === 'Dockerfile' || name === 'Makefile' || name === 'CODEOWNERS') return 'plain';
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : name.toLowerCase();
  return EXTENSION_LANGUAGE[extension] ?? 'plain';
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ */
/* Paths and URLs                                                      */
/* ------------------------------------------------------------------ */

export function repoHref(
  owner: string,
  name: string,
  refName: string,
  mode: 'tree' | 'blob',
  path = '',
): string {
  return mode === 'blob' ? blobPath(owner, name, refName, path) : dirPath(owner, name, refName, path);
}

export function parentPaths(path: string): string[] {
  if (!path) return [];
  const segments = path.split('/');
  return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join('/'));
}

export function ancestorsOf(path: string): string[] {
  const segments = path.split('/').filter(Boolean);
  const result: string[] = [];
  for (let index = 0; index < segments.length - 1; index += 1) {
    result.push(segments.slice(0, index + 1).join('/'));
  }
  return result;
}

export function fileName(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * READMEs use repository-relative links (`docs/architecture.md`). The shared
 * Markdown renderer only intercepts absolute internal links, so rewrite
 * relative file links into blob routes for the current ref. Anchors and
 * external links are left untouched.
 */
export function resolveRelativeLinks(
  content: string,
  owner: string,
  repoName: string,
  refName: string,
): string {
  const base = `/repos/${owner}/${repoName}/blob/${encodeURIComponent(refName)}/`;
  return content.replace(/\]\((?!https?:|mailto:|#|\/)([^)\s]+)\)/g, (_match, target: string) => {
    return `](${base}${target.replace(/^\.\//, '')})`;
  });
}

/* ------------------------------------------------------------------ */
/* Snapshot: repository code + session file overrides                  */
/* ------------------------------------------------------------------ */

export interface Snapshot {
  base: RepoCode | undefined;
  files: Record<string, RepoFile>;
  tree: FileNode[];
  commits: Commit[];
  fileCommits: Record<string, string>;
  readme?: string;
  readmePath: string;
  fileCount: number;
}

export function buildTree(entries: Array<{ path: string; size?: number }>): FileNode[] {
  const root: FileNode[] = [];
  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean);
    let level = root;
    let prefix = '';
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const isLeaf = index === segments.length - 1;
      if (isLeaf) {
        level.push({ name: segment, path: prefix, type: 'file', size: entry.size });
        break;
      }
      let next = level.find((node) => node.type === 'dir' && node.name === segment);
      if (!next) {
        next = { name: segment, path: prefix, type: 'dir', children: [] };
        level.push(next);
      }
      level = next.children!;
    }
  }
  const sortLevel = (nodes: FileNode[]) => {
    nodes.sort((left, right) => {
      if (left.type !== right.type) return left.type === 'dir' ? -1 : 1;
      return left.name.localeCompare(right.name, 'en', { numeric: true });
    });
    nodes.forEach((node) => node.children && sortLevel(node.children));
  };
  sortLevel(root);
  return root;
}

export function makeSnapshot(
  repoId: string,
  base: RepoCode | undefined,
  overrides: FileOverride[],
): Snapshot {
  const scoped = overrides.filter((override) => override.repoId === repoId);
  const baseFiles = base?.files ?? {};
  const files: Record<string, RepoFile> = { ...baseFiles };
  const fileCommits: Record<string, string> = { ...fileCommitsOf(base) };
  const overrideCommits: Commit[] = [];

  for (const override of scoped) {
    files[override.path] = {
      path: override.path,
      language: languageFromPath(override.path),
      content: override.content,
      size: new TextEncoder().encode(override.content).length,
    };
    fileCommits[override.path] = override.commit.sha;
    overrideCommits.push(override.commit);
  }

  const commits = [...overrideCommits, ...(base?.commits ?? [])]
    .filter((commit, index, all) => all.findIndex((entry) => entry.sha === commit.sha) === index)
    .sort((left, right) => Date.parse(right.date) - Date.parse(left.date));

  const rootOverrides = scoped.filter((override) => override.path.toLowerCase() === 'readme.md');
  const latestRootReadme = rootOverrides[rootOverrides.length - 1];
  const readmePath = latestRootReadme?.path ?? base?.readmePath ?? 'README.md';
  const readme = latestRootReadme?.content.trimEnd() ?? base?.readme;

  return {
    base,
    files,
    tree: buildTree(Object.values(files).map((file) => ({ path: file.path, size: file.size }))),
    commits,
    fileCommits,
    readme: readme || undefined,
    readmePath,
    fileCount: Object.keys(files).length,
  };
}

export function isSnapshotEmpty(snapshot: Snapshot): boolean {
  return snapshot.fileCount === 0;
}

/* ------------------------------------------------------------------ */
/* Tree lookups                                                        */
/* ------------------------------------------------------------------ */

export function findNode(tree: FileNode[], path: string): FileNode | undefined {
  if (!path) return undefined;
  const segments = path.split('/');
  let level = tree;
  for (let index = 0; index < segments.length; index += 1) {
    const node = level.find((entry) => entry.name === segments[index]);
    if (!node) return undefined;
    if (index === segments.length - 1) return node;
    if (!node.children) return undefined;
    level = node.children;
  }
  return undefined;
}

export function collectFileNodes(tree: FileNode[]): FileNode[] {
  const files: FileNode[] = [];
  const walk = (nodes: FileNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') walk(node.children ?? []);
      else files.push(node);
    }
  };
  walk(tree);
  return files;
}

export function collectFilesUnder(tree: FileNode[], path: string): FileNode[] {
  const node = findNode(tree, path);
  if (!node) return [];
  if (node.type === 'file') return [node];
  return collectFileNodes(node.children ?? []);
}

/* ------------------------------------------------------------------ */
/* Commits                                                             */
/* ------------------------------------------------------------------ */

/** Newest commit that touched a file or anything below a directory. */
export function latestCommitForPath(
  path: string,
  snapshot: Snapshot,
  commitBySha: Map<string, Commit>,
): Commit | undefined {
  if (!path) return snapshot.commits[0];
  const node = findNode(snapshot.tree, path);
  const paths =
    node?.type === 'dir'
      ? collectFileNodes(node.children ?? []).map((file) => file.path)
      : [path];
  for (const commit of snapshot.commits) {
    const touched = paths.some((filePath) => snapshot.fileCommits[filePath] === commit.sha);
    if (touched) return commitBySha.get(commit.sha);
  }
  return undefined;
}

export function filesChangedByCommit(snapshot: Snapshot, sha: string): string[] {
  return Object.keys(snapshot.fileCommits)
    .filter((path) => snapshot.fileCommits[path] === sha)
    .sort();
}

/* ------------------------------------------------------------------ */
/* Blame                                                               */
/* ------------------------------------------------------------------ */

export interface BlameBlock {
  start: number;
  end: number;
  commit: Commit;
}

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic blame attribution: contiguous blocks are assigned to the
 * recent commits, weighted so most lines belong to the last few changes. The
 * mock data has no per-line history, but the shape of the result is exactly
 * what a blame gutter communicates.
 */
export function blameBlocks(path: string, lineCount: number, commits: Commit[]): BlameBlock[] {
  if (lineCount <= 0 || commits.length === 0) return [];
  const random = mulberry32(hashString(path));
  const candidates = commits.slice(0, Math.min(commits.length, 9));
  const blocks: BlameBlock[] = [];
  let line = 1;
  while (line <= lineCount) {
    const weighted = Math.floor(Math.pow(random(), 1.8) * candidates.length);
    const commit = candidates[Math.min(weighted, candidates.length - 1)];
    const size = 2 + Math.floor(random() * 9);
    const end = Math.min(lineCount, line + size - 1);
    blocks.push({ start: line, end, commit });
    line = end + 1;
  }
  return blocks;
}

/* ------------------------------------------------------------------ */
/* Commits for the create/edit flow                                    */
/* ------------------------------------------------------------------ */

const HEX = '0123456789abcdef';

/**
 * Same shape of hash as the repository fixtures: digest every input byte first,
 * then generate characters from a PRNG keyed by the digest, so short SHAs never
 * collide because of a shared prefix.
 */
function hashHex(seed: string): string {
  let digest = hashString(seed);
  digest ^= digest >>> 16;
  digest = Math.imul(digest, 0x85ebca6b) >>> 0;
  digest ^= digest >>> 13;
  digest = Math.imul(digest, 0xc2b2ae35) >>> 0;
  digest ^= digest >>> 16;
  const random = mulberry32(digest >>> 0);
  let out = '';
  for (let index = 0; index < 40; index += 1) {
    out += HEX[Math.floor(random() * 16)];
  }
  return out;
}

let overrideCommitCounter = 0;

export function createCommit(message: string, author: string, content: string, path: string): Commit {
  overrideCommitCounter += 1;
  const sha = hashHex(
    `${path}:${message}:${content.length}:${Date.now()}:${overrideCommitCounter}`,
  );
  const lines = content.split('\n');
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    body: `Authored in the ForgeLite file editor by ${author}.`,
    author,
    date: ago({ seconds: 1 }),
    additions: lines.length,
    deletions: 0,
    filesChanged: 1,
    verified: true,
    parents: [],
  };
}

export function suggestedCommitMessage(path: string, created: boolean): string {
  return `${created ? 'Create' : 'Update'} ${path}`;
}
