import { describe, expect, it } from 'vitest'
import { ApiError } from '../src/errors.js'
import {
  buildCloneUrls,
  originOf,
  safeReturnTo,
  splitRepoFullName,
  stripTrailingSlash,
  toAppRelativePath,
} from '../src/lib/url.js'
import { detectLanguage, looksBinary } from '../src/lib/language.js'
import {
  RAW_DOWNLOAD_CSP,
  attachmentDisposition,
  sanitizeRawContentType,
} from '../src/lib/content.js'
import {
  assertGitRef,
  assertOwnerName,
  assertRepoName,
  encodePathSegment,
  encodeRepoPath,
  normalizeRepoPath,
  readQueryString,
  safeFilename,
} from '../src/lib/validation.js'

describe('clone URLs', () => {
  it('builds HTTPS and SSH clone URLs from configuration', () => {
    expect(
      buildCloneUrls({ publicGitUrl: 'https://git.example.com/', publicSshPort: 2222 }, 'acme', 'proj'),
    ).toEqual({
      cloneUrl: 'https://git.example.com/acme/proj.git',
      sshUrl: 'ssh://git@git.example.com:2222/acme/proj.git',
    })
  })

  it('omits the port when SSH runs on 22', () => {
    expect(
      buildCloneUrls({ publicGitUrl: 'https://git.example.com', publicSshPort: 22 }, 'acme', 'proj')
        .sshUrl,
    ).toBe('ssh://git@git.example.com/acme/proj.git')
  })
})

describe('safeReturnTo', () => {
  it('allows same-origin relative paths', () => {
    expect(safeReturnTo('/repos/acme/proj')).toBe('/repos/acme/proj')
    expect(safeReturnTo('/dashboard?tab=recent')).toBe('/dashboard?tab=recent')
  })

  it('rejects absolute, protocol-relative, auth and control-character targets', () => {
    expect(safeReturnTo('https://evil.example/phish')).toBe('/')
    expect(safeReturnTo('//evil.example/phish')).toBe('/')
    expect(safeReturnTo('/auth/login')).toBe('/')
    expect(safeReturnTo('/api/session')).toBe('/')
    expect(safeReturnTo('/ok\\evil')).toBe('/')
    expect(safeReturnTo('/ok\ninjected')).toBe('/')
    expect(safeReturnTo(42)).toBe('/')
    expect(safeReturnTo(undefined)).toBe('/')
  })
})

describe('url helpers', () => {
  it('strips trailing slashes and normalizes origins', () => {
    expect(stripTrailingSlash('https://git.example.com///')).toBe('https://git.example.com')
    expect(originOf('https://app.example.com/auth/callback')).toBe('https://app.example.com')
  })

  it('converts Forgejo notification API URLs to app-relative paths', () => {
    expect(toAppRelativePath('https://git.example.com/acme/proj/issues/3')).toBe('/acme/proj/issues/3')
    expect(
      toAppRelativePath('https://git.example.com/api/v1/repos/acme/proj/issues/3'),
    ).toBe('/acme/proj/issues/3')
    expect(toAppRelativePath('javascript:alert(1)')).toBeNull()
    expect(toAppRelativePath(null)).toBeNull()
  })

  it('splits repo full names', () => {
    expect(splitRepoFullName('acme/proj')).toEqual({ owner: 'acme', repo: 'proj' })
    expect(splitRepoFullName('acme')).toBeNull()
  })
})

describe('upstream input validation', () => {
  it('accepts valid owner/repo names and rejects injection shapes', () => {
    expect(assertOwnerName('acme-labs')).toBe('acme-labs')
    expect(assertRepoName('proj.js_2')).toBe('proj.js_2')
    expect(() => assertOwnerName('acme/../admin')).toThrow(ApiError)
    expect(() => assertRepoName('a b')).toThrow(ApiError)
    expect(() => assertOwnerName(undefined)).toThrow(ApiError)
  })

  it('validates refs used in upstream URLs', () => {
    expect(assertGitRef('main')).toBe('main')
    expect(assertGitRef('release/v1.2')).toBe('release/v1.2')
    expect(assertGitRef('a'.repeat(40))).toBe('a'.repeat(40))
    expect(() => assertGitRef('main..evil')).toThrow(ApiError)
    expect(() => assertGitRef('-upload-pack')).toThrow(ApiError)
    expect(() => assertGitRef('main\nevil')).toThrow(ApiError)
    expect(() => assertGitRef('')).toThrow(ApiError)
  })

  it('normalizes repository paths and blocks traversal', () => {
    expect(normalizeRepoPath(undefined)).toBe('')
    expect(normalizeRepoPath('/')).toBe('')
    expect(normalizeRepoPath('src/index.ts')).toBe('src/index.ts')
    expect(normalizeRepoPath('/src//nested/')).toBe('src/nested')
    expect(normalizeRepoPath('./src/./index.ts')).toBe('src/index.ts')
    expect(() => normalizeRepoPath('src/../../etc/passwd')).toThrow(ApiError)
    expect(() => normalizeRepoPath('src\\..\\evil')).toThrow(ApiError)
    expect(encodeRepoPath('src/a b.ts')).toBe('src/a%20b.ts')
    expect(encodePathSegment('a b')).toBe('a%20b')
  })

  it('sanitizes download filenames', () => {
    expect(safeFilename('src/README.md')).toBe('README.md')
    expect(safeFilename('a"b\nc.txt')).toBe('a_b_c.txt')
  })

  it('reads scalars from untyped query objects', () => {
    expect(readQueryString({ ref: 'main' }, 'ref')).toBe('main')
    expect(readQueryString({ ref: ['main', 'dev'] }, 'ref')).toBe('main')
    expect(readQueryString({ ref: 42 }, 'ref')).toBeUndefined()
    expect(readQueryString(undefined, 'ref')).toBeUndefined()
  })
})

describe('language and binary detection', () => {
  it('detects languages by extension and filename', () => {
    expect(detectLanguage('src/app.tsx')).toBe('TSX')
    expect(detectLanguage('README.md')).toBe('Markdown')
    expect(detectLanguage('Dockerfile')).toBe('Dockerfile')
    expect(detectLanguage('unknown.zzz')).toBeNull()
  })

  it('detects binary buffers', () => {
    expect(looksBinary(Buffer.from('hello world\n'))).toBe(false)
    expect(looksBinary(Buffer.from([0x68, 0x00, 0x69]))).toBe(true)
    expect(looksBinary(Buffer.from([0xff, 0xfe, 0xfd]))).toBe(true)
  })
})

describe('raw download content policy', () => {
  it('coerces active content types to application/octet-stream', () => {
    expect(sanitizeRawContentType('text/html; charset=utf-8')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('application/xhtml+xml')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('image/svg+xml')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('application/xml')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('text/xml')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('application/rss+xml')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('text/javascript')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('application/javascript')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('text/css')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('application/pdf')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('text/markdown')).toBe('application/octet-stream')
    expect(sanitizeRawContentType('not a mime')).toBe('application/octet-stream')
    expect(sanitizeRawContentType(null)).toBe('application/octet-stream')
    expect(sanitizeRawContentType('')).toBe('application/octet-stream')
  })

  it('preserves inert types for downloads and inert raster previews', () => {
    expect(sanitizeRawContentType('text/plain; charset=utf-8')).toBe('text/plain; charset=utf-8')
    expect(sanitizeRawContentType('image/png')).toBe('image/png')
    expect(sanitizeRawContentType('IMAGE/JPEG')).toBe('IMAGE/JPEG')
    expect(sanitizeRawContentType('image/webp')).toBe('image/webp')
  })

  it('always produces an attachment disposition with a safe filename', () => {
    expect(attachmentDisposition('evil.html')).toBe('attachment; filename="evil.html"')
    expect(attachmentDisposition('image.png')).toBe('attachment; filename="image.png"')
  })

  it('ships a sandbox CSP for untrusted content', () => {
    expect(RAW_DOWNLOAD_CSP).toContain('sandbox')
    expect(RAW_DOWNLOAD_CSP).toContain("default-src 'none'")
    expect(RAW_DOWNLOAD_CSP).toContain("frame-ancestors 'none'")
  })
})
