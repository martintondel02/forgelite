/** Language label detection for the file viewer (display-only metadata). */

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  json: 'JSON',
  jsonc: 'JSON',
  md: 'Markdown',
  mdx: 'MDX',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'Sass',
  less: 'Less',
  html: 'HTML',
  htm: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  yml: 'YAML',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  sql: 'SQL',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  fish: 'Shell',
  ps1: 'PowerShell',
  py: 'Python',
  rb: 'Ruby',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  scala: 'Scala',
  swift: 'Swift',
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  cs: 'C#',
  fs: 'F#',
  php: 'PHP',
  pl: 'Perl',
  lua: 'Lua',
  r: 'R',
  dart: 'Dart',
  ex: 'Elixir',
  exs: 'Elixir',
  erl: 'Erlang',
  hs: 'Haskell',
  clj: 'Clojure',
  cljs: 'ClojureScript',
  elm: 'Elm',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  proto: 'Protocol Buffers',
  tf: 'HCL',
  hcl: 'HCL',
  nix: 'Nix',
  zig: 'Zig',
  nim: 'Nim',
  v: 'V',
  jl: 'Julia',
  groovy: 'Groovy',
  gradle: 'Gradle',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  cmake: 'CMake',
  mk: 'Makefile',
  lock: 'Lockfile',
  diff: 'Diff',
  patch: 'Diff',
}

const LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  'cmakelists.txt': 'CMake',
  'go.mod': 'Go Module',
  'go.sum': 'Go Checksums',
  'cargo.toml': 'TOML',
  'cargo.lock': 'Lockfile',
  'package.json': 'JSON',
  'package-lock.json': 'Lockfile',
  'tsconfig.json': 'JSON',
  '.gitignore': 'Ignore list',
  '.dockerignore': 'Ignore list',
  '.env': 'Dotenv',
  '.env.example': 'Dotenv',
  'procfile': 'Procfile',
  'justfile': 'Justfile',
  'vagrantfile': 'Ruby',
  'requirements.txt': 'Python requirements',
}

export function detectLanguage(path: string): string | null {
  const name = path.split('/').pop()?.toLowerCase() ?? ''
  if (name.length === 0) return null
  const byName = LANGUAGE_BY_FILENAME[name]
  if (byName) return byName

  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return null
  const extension = name.slice(dot + 1)
  return LANGUAGE_BY_EXTENSION[extension] ?? null
}

/** Heuristic: NUL bytes or invalid UTF-8 mark a file as binary. */
export function looksBinary(buffer: Uint8Array): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.byteLength, 8192))
  for (const byte of sample) {
    if (byte === 0) return true
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return false
  } catch {
    return true
  }
}

export function decodeUtf8(buffer: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return null
  }
}
