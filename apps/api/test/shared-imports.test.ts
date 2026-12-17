import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * `@opengit/shared` is a TypeScript-only source package. Compiled API code must
 * never contain a runtime import of it (only erased `import type` references),
 * otherwise Node would try to resolve a package with no runtime entry point.
 */

function collectFiles(root: string, extension: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectFiles(full, extension))
      continue
    }
    if (entry.isFile() && entry.name.endsWith(extension)) files.push(full)
  }
  return files
}

function stripComments(source: string): string {
  // Comments can contain prose such as "export surface" and would otherwise
  // be mistaken for an import declaration by the regexes below.
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function runtimeSharedImports(source: string): string[] {
  const code = stripComments(source)
  const matches: string[] = []
  const importPattern = /\bimport\s+(?!type\b)[^'"]*?from\s+['"]@opengit\/shared['"]/g
  const exportPattern = /\bexport\s+(?!type\b)[^'"]*?from\s+['"]@opengit\/shared['"]/g
  const requirePattern = /\brequire\(\s*['"]@opengit\/shared['"]\s*\)/g
  for (const pattern of [importPattern, exportPattern, requirePattern]) {
    for (const match of code.matchAll(pattern)) matches.push(match[0])
  }
  return matches
}

describe('@opengit/shared packaging boundary', () => {
  it('only type-imports @opengit/shared in API source', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url))
    const offenders: string[] = []
    for (const file of collectFiles(root, '.ts')) {
      const matches = runtimeSharedImports(readFileSync(file, 'utf8'))
      if (matches.length > 0) offenders.push(`${file}: ${matches.join(' | ')}`)
    }
    expect(offenders).toEqual([])
  })

  it('emits no runtime @opengit/shared reference in compiled output when present', () => {
    const dist = fileURLToPath(new URL('../dist', import.meta.url))
    if (!existsSync(dist)) return
    const offenders: string[] = []
    for (const file of collectFiles(dist, '.js')) {
      if (readFileSync(file, 'utf8').includes('@opengit/shared')) {
        offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })
})
