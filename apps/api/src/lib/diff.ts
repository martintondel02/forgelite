import type {
  PullDiffFile,
  PullDiffHunk,
  PullDiffLine,
  PullDiffLineType,
} from '@forgelite/shared'
import { detectLanguage } from './language.js'

/**
 * Robust parser for Forgejo/Git unified diffs (`GET /pulls/{index}.diff`).
 *
 * The BFF never forwards the raw diff to the browser: this module turns it
 * into the transport-safe `PullDiffFile[]` contract. It tolerates malformed
 * hunks, CRLF, quoted/renamed paths, binary sections and missing headers
 * without throwing — a bad diff degrades to whatever could be parsed.
 */

export interface ParsedUnifiedDiff {
  files: PullDiffFile[]
  additions: number
  deletions: number
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

interface DraftFile {
  path: string | null
  oldPath: string | null
  isNew: boolean
  isDeleted: boolean
  isRenamed: boolean
  binary: boolean
  hunks: PullDiffHunk[]
}

export function parseUnifiedDiff(input: string): ParsedUnifiedDiff {
  const text = typeof input === 'string' ? input : ''
  const lines = text.split(/\r?\n/)

  const files: PullDiffFile[] = []
  let current: DraftFile | null = null
  let hunk: { header: string; oldStart: number; newStart: number; lines: PullDiffLine[] } | null = null
  let oldLine = 0
  let newLine = 0

  const finishHunk = (): void => {
    if (current && hunk) {
      current.hunks.push({
        header: hunk.header,
        oldStart: hunk.oldStart,
        newStart: hunk.newStart,
        lines: hunk.lines,
      })
    }
    hunk = null
  }

  const finishFile = (): void => {
    if (current) {
      const file = toPullDiffFile(current)
      if (file) files.push(file)
    }
    current = null
  }

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      finishHunk()
      finishFile()
      current = createDraftFile(line)
      continue
    }
    if (!current) continue

    if (hunk) {
      if (line.startsWith('\\')) continue // "\ No newline at end of file"
      if (line.length === 0) {
        // Empty line inside a hunk is a context line whose single space was
        // stripped by some tooling; keep line numbering consistent.
        hunk.lines.push({ type: 'context', content: '', oldLine: oldLine++, newLine: newLine++ })
        continue
      }
      const marker = line.charAt(0)
      if (marker === '+') {
        hunk.lines.push({ type: 'add', content: line.slice(1), newLine: newLine++ })
        continue
      }
      if (marker === '-') {
        hunk.lines.push({ type: 'del', content: line.slice(1), oldLine: oldLine++ })
        continue
      }
      if (marker === ' ') {
        hunk.lines.push({
          type: 'context',
          content: line.slice(1),
          oldLine: oldLine++,
          newLine: newLine++,
        })
        continue
      }
      if (HUNK_HEADER.test(line)) {
        // Fall through to the hunk-header branch below.
      } else {
        // Malformed hunk line: close the hunk and ignore the junk rather than
        // failing the whole diff.
        finishHunk()
        continue
      }
    }

    if (line.startsWith('new file mode')) {
      current.isNew = true
      continue
    }
    if (line.startsWith('deleted file mode')) {
      current.isDeleted = true
      continue
    }
    if (line.startsWith('rename from ')) {
      current.oldPath = cleanGitPath(line.slice('rename from '.length))
      current.isRenamed = true
      continue
    }
    if (line.startsWith('rename to ')) {
      current.path = cleanGitPath(line.slice('rename to '.length))
      current.isRenamed = true
      continue
    }
    if (line.startsWith('copy from ')) {
      current.oldPath = cleanGitPath(line.slice('copy from '.length))
      current.isRenamed = true
      continue
    }
    if (line.startsWith('copy to ')) {
      current.path = cleanGitPath(line.slice('copy to '.length))
      current.isRenamed = true
      continue
    }
    if (line.startsWith('--- ')) {
      current.oldPath = readMarkerPath(line.slice(4))
      continue
    }
    if (line.startsWith('+++ ')) {
      current.path = readMarkerPath(line.slice(4))
      continue
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      current.binary = true
      continue
    }

    const headerMatch = HUNK_HEADER.exec(line)
    if (headerMatch) {
      finishHunk()
      const oldStart = Number(headerMatch[1])
      const newStart = Number(headerMatch[3])
      hunk = { header: line, oldStart: Number.isFinite(oldStart) ? oldStart : 0, newStart: Number.isFinite(newStart) ? newStart : 0, lines: [] }
      oldLine = hunk.oldStart
      newLine = hunk.newStart
      continue
    }

    // Unknown metadata (index, similarity index, mode lines, …): ignore.
  }

  finishHunk()
  finishFile()

  let additions = 0
  let deletions = 0
  for (const file of files) {
    additions += file.additions
    deletions += file.deletions
  }
  return { files, additions, deletions }
}

function createDraftFile(diffGitLine: string): DraftFile {
  const fallback = parseDiffGitPaths(diffGitLine)
  return {
    path: fallback?.newPath ?? null,
    oldPath: fallback?.oldPath ?? null,
    isNew: false,
    isDeleted: false,
    isRenamed: false,
    binary: false,
    hunks: [],
  }
}

function toPullDiffFile(draft: DraftFile): PullDiffFile | null {
  const path = draft.path ?? draft.oldPath
  if (!path) return null

  let status: PullDiffFile['status'] = 'modified'
  if (draft.isNew || !draft.oldPath) status = 'added'
  else if (draft.isDeleted || !draft.path) status = 'deleted'
  else if (draft.isRenamed || draft.oldPath !== draft.path) status = 'renamed'

  const additions = draft.hunks.reduce(
    (total, entry) => total + entry.lines.filter((line) => line.type === 'add').length,
    0,
  )
  const deletions = draft.hunks.reduce(
    (total, entry) => total + entry.lines.filter((line) => line.type === 'del').length,
    0,
  )

  const file: PullDiffFile = {
    path,
    status,
    additions,
    deletions,
    binary: draft.binary,
    hunks: draft.hunks,
  }
  if (status === 'renamed' && draft.oldPath) file.oldPath = draft.oldPath
  const language = detectLanguage(path)
  if (language) file.language = language
  return file
}

function readMarkerPath(value: string): string | null {
  const cleaned = cleanGitPath(value)
  if (!cleaned || cleaned === '/dev/null') return null
  if (cleaned.startsWith('a/') || cleaned.startsWith('b/')) return cleaned.slice(2)
  return cleaned
}

/** Decode git's C-style quoted paths and strip a leading quote pair. */
function cleanGitPath(value: string): string | null {
  let path = value.trim()
  if (path.length === 0) return null
  // Diff markers may append a trailing tab + timestamp; git itself doesn't.
  const tab = path.indexOf('\t')
  if (tab !== -1 && !path.startsWith('"')) path = path.slice(0, tab)

  if (path.startsWith('"') && path.endsWith('"') && path.length >= 2) {
    path = decodeGitQuoted(path.slice(1, -1))
  }
  return path.length > 0 ? path : null
}

function decodeGitQuoted(value: string): string {
  return value.replace(/\\([\\"tn]|[0-7]{1,3})/g, (_match, escape: string) => {
    switch (escape) {
      case '\\':
        return '\\'
      case '"':
        return '"'
      case 't':
        return '\t'
      case 'n':
        return '\n'
      default:
        return String.fromCharCode(Number.parseInt(escape, 8))
    }
  })
}

interface DiffGitPaths {
  oldPath: string
  newPath: string
}

/**
 * Parse `diff --git a/old b/new`, including git's quoted-path form. Used only
 * as a fallback when the section has no `---`/`+++` lines (e.g. pure renames).
 */
function parseDiffGitPaths(line: string): DiffGitPaths | null {
  const rest = line.slice('diff --git '.length)
  const tokens = tokenizeTwoPaths(rest)
  if (!tokens) return null
  let [left, right] = tokens
  if (left.startsWith('a/')) left = left.slice(2)
  if (right.startsWith('b/')) right = right.slice(2)
  return { oldPath: left, newPath: right }
}

function tokenizeTwoPaths(rest: string): [string, string] | null {
  const tokens: string[] = []
  let index = 0
  while (index < rest.length && tokens.length < 2) {
    if (rest.charAt(index) === '"') {
      let end = index + 1
      let escaped = false
      while (end < rest.length) {
        const char = rest.charAt(end)
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') break
        end += 1
      }
      if (end >= rest.length) return null
      tokens.push(decodeGitQuoted(rest.slice(index + 1, end)))
      index = end + 1
      while (rest.charAt(index) === ' ') index += 1
    } else {
      let end = rest.indexOf(' ', index)
      if (end === -1) end = rest.length
      tokens.push(rest.slice(index, end))
      index = end + 1
    }
  }
  if (tokens.length !== 2) return null
  const left = tokens[0]
  const right = tokens[1]
  if (left === undefined || right === undefined) return null
  return [left, right]
}

/** Exported for tests: line type helper used by the parser. */
export function isDiffLineType(value: string): value is PullDiffLineType {
  return value === 'context' || value === 'add' || value === 'del'
}
