import type { ReactNode } from 'react';

/**
 * A compact, dependency-free syntax highlighter.
 *
 * It works line-by-line (like a diff viewer does), so multi-line block
 * comments are approximated. The result is intentionally restrained: only
 * the token classes needed for a calm, readable code surface are produced.
 */

type TokenClass =
  | 'tok-comment'
  | 'tok-keyword'
  | 'tok-string'
  | 'tok-number'
  | 'tok-function'
  | 'tok-type'
  | 'tok-variable'
  | 'tok-operator'
  | 'tok-attribute'
  | 'tok-property'
  | 'tok-punctuation'
  | '';

interface Token {
  text: string;
  cls: TokenClass;
}

interface LangSpec {
  lineComments: string[];
  keywords: Set<string>;
  types?: Set<string>;
  literals?: Set<string>;
  hashComments?: boolean;
  strings?: string[];
  caseInsensitive?: boolean;
}

const jsKeywords = new Set(
  'abstract as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of package private protected public readonly return set static super switch this throw try type typeof var void while with yield satisfies'.split(
    ' ',
  ),
);
const jsTypes = new Set(
  'string number boolean object unknown never any void Array Record Promise Map Set React HTMLElement JSX Element Node Date JSON Math PromiseLike Partial Required Pick Omit'.split(
    ' ',
  ),
);
const rustKeywords = new Set(
  'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while yield Some None Ok Err Box Vec String Option Result Arc Rc Mutex RwLock'.split(
    ' ',
  ),
);
const rustTypes = new Set(
  'u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64 bool char str String Vec Box Option Result Arc Rc Mutex RwLock PathBuf SocketAddr Duration Instant HashMap BTreeMap'.split(
    ' ',
  ),
);
const goKeywords = new Set(
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false'.split(
    ' ',
  ),
);
const goTypes = new Set(
  'int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 string bool byte rune error any Context error'.split(
    ' ',
  ),
);
const bashKeywords = new Set(
  'if then else elif fi for while in do done case esac function return exit export local readonly set unset source echo cd cargo npm pnpm git make curl docker kubectl terraform go rustc printf cat grep sed awk'.split(
    ' ',
  ),
);
const yamlKeywords = new Set(
  'true false null yes no on off'.split(' '),
);
const hclKeywords = new Set(
  'resource data variable output module provider terraform locals dynamic for_each count depends_on lifecycle provisioner true false null'.split(
    ' ',
  ),
);

const specs: Record<string, LangSpec> = {
  rust: {
    lineComments: ['//'],
    keywords: rustKeywords,
    types: rustTypes,
    literals: new Set(['true', 'false']),
    strings: ['"', "'"],
  },
  typescript: {
    lineComments: ['//'],
    keywords: jsKeywords,
    types: jsTypes,
    literals: new Set(['true', 'false', 'null', 'undefined']),
    strings: ['"', "'", '`'],
  },
  javascript: {
    lineComments: ['//'],
    keywords: jsKeywords,
    types: jsTypes,
    literals: new Set(['true', 'false', 'null', 'undefined']),
    strings: ['"', "'", '`'],
  },
  go: {
    lineComments: ['//'],
    keywords: goKeywords,
    types: goTypes,
    literals: new Set(['true', 'false', 'nil']),
    strings: ['"', '`'],
  },
  yaml: {
    lineComments: ['#'],
    keywords: yamlKeywords,
    strings: ['"', "'"],
    hashComments: true,
  },
  json: {
    lineComments: [],
    keywords: new Set(),
    literals: new Set(['true', 'false', 'null']),
    strings: ['"'],
  },
  hcl: {
    lineComments: ['#', '//'],
    keywords: hclKeywords,
    types: new Set(),
    literals: new Set(['true', 'false', 'null']),
    strings: ['"'],
  },
  shell: {
    lineComments: ['#'],
    keywords: bashKeywords,
    strings: ['"', "'"],
    hashComments: true,
  },
  css: {
    lineComments: [],
    keywords: new Set(['important', 'media', 'supports', 'keyframes', 'import', 'from', 'to']),
    strings: ['"', "'"],
  },
  markdown: {
    lineComments: [],
    keywords: new Set(),
    strings: ['"', "'", '`'],
  },
  plain: {
    lineComments: [],
    keywords: new Set(),
  },
};

export function normalizeLanguage(language?: string): string {
  const value = (language ?? '').toLowerCase();
  if (value === 'ts' || value === 'tsx' || value === 'typescriptreact') return 'typescript';
  if (value === 'js' || value === 'jsx' || value === 'javascriptreact') return 'javascript';
  if (value === 'rs') return 'rust';
  if (value === 'yml') return 'yaml';
  if (value === 'sh' || value === 'bash' || value === 'zsh') return 'shell';
  if (value === 'tf' || value === 'terraform' || value === 'hcl') return 'hcl';
  if (value === 'md' || value === 'markdown' || value === 'mdx') return 'markdown';
  if (value === 'golang') return 'go';
  if (value === 'postcss' || value === 'scss' || value === 'css') return 'css';
  if (value === 'yml') return 'yaml';
  return specs[value] ? value : 'plain';
}

const identifierStart = /[A-Za-z_$]/;
const identifierPart = /[A-Za-z0-9_$]/;
const digit = /[0-9]/;

function push(tokens: Token[], text: string, cls: TokenClass = ''): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.cls === cls) last.text += text;
  else tokens.push({ text, cls });
}

function readString(line: string, start: number, quotes: string[]): number {
  const quote = line[start];
  if (!quotes.includes(quote)) return start;
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === quote) {
      return i + 1;
    }
    i += 1;
  }
  return line.length;
}

function tokenizePlain(line: string, spec: LangSpec, language: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const strings = spec.strings ?? ['"', "'"];
  while (i < line.length) {
    const ch = line[i];

    // line comments
    const comment = spec.lineComments.find((prefix) => line.startsWith(prefix, i));
    if (comment) {
      push(tokens, line.slice(i), 'tok-comment');
      break;
    }

    // block comments that start and end on this line
    if (line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2);
      const stop = end === -1 ? line.length : end + 2;
      push(tokens, line.slice(i, stop), 'tok-comment');
      i = stop;
      continue;
    }

    // strings (including raw-ish prefixes r" and b")
    if (strings.includes(ch) || ((ch === 'r' || ch === 'b') && strings.includes(line[i + 1]))) {
      const quoteIndex = strings.includes(ch) ? i : i + 1;
      const end = readString(line, quoteIndex, strings);
      if (quoteIndex !== i) push(tokens, line.slice(i, quoteIndex));
      push(tokens, line.slice(quoteIndex, end), 'tok-string');
      i = end;
      continue;
    }

    // template literal interpolation is left as a string for simplicity
    if (isSpace(ch)) {
      let n = i;
      while (n < line.length && isSpace(line[n])) n += 1;
      push(tokens, line.slice(i, n));
      i = n;
      continue;
    }

    // numbers
    if (digit.test(ch) || (ch === '.' && digit.test(line[i + 1] ?? ''))) {
      let n = i;
      if (line[n] === '0' && /[xXbBoO]/.test(line[n + 1] ?? '')) {
        n += 2;
        while (n < line.length && /[0-9a-fA-F_]/.test(line[n])) n += 1;
      } else {
        while (n < line.length && /[0-9_.]/.test(line[n])) n += 1;
      }
      if (/[a-zA-Z]/.test(line[n] ?? '')) {
        while (n < line.length && /[a-zA-Z0-9_]/.test(line[n])) n += 1;
      }
      push(tokens, line.slice(i, n), 'tok-number');
      i = n;
      continue;
    }

    // identifiers
    if (identifierStart.test(ch)) {
      let n = i + 1;
      while (n < line.length && identifierPart.test(line[n])) n += 1;
      const word = line.slice(i, n);
      const nextNonSpace = line.slice(n).match(/^\s*(\S)/)?.[1] ?? '';
      const prev = i > 0 ? line[i - 1] : '';
      const lower = word.toLowerCase();

      let cls: TokenClass = '';
      if (spec.keywords.has(word) || spec.keywords.has(lower)) cls = 'tok-keyword';
      else if (spec.literals?.has(word) || spec.literals?.has(lower)) cls = 'tok-number';
      else if (spec.types?.has(word)) cls = 'tok-type';
      else if (word === 'self' || word === 'this') cls = 'tok-keyword';
      else if (language === 'rust' && /^[A-Z][A-Za-z0-9_]*$/.test(word)) cls = 'tok-type';
      else if (language === 'typescript' && /^[A-Z][A-Za-z0-9_]*$/.test(word))
        cls = 'tok-type';
      else if (language === 'go' && /^[A-Z][A-Za-z0-9_]*$/.test(word))
        cls = 'tok-function';
      else if (prev === '.' && nextNonSpace === '(') cls = 'tok-function';
      else if (prev === '.' || prev === ':' || prev === '@') cls = 'tok-property';
      else if (nextNonSpace === '(') cls = 'tok-function';
      else if (language === 'css' && nextNonSpace === ':') cls = 'tok-property';
      else if (language === 'yaml' && nextNonSpace === ':') cls = 'tok-property';
      else if (language === 'json' && nextNonSpace === ':') cls = 'tok-property';
      push(tokens, word, cls);
      i = n;
      continue;
    }

    // rust attributes / decorators
    if ((ch === '#' || ch === '@') && identifierStart.test(line[i + 1] ?? '')) {
      let n = i + 1;
      while (n < line.length && /[A-Za-z0-9_]/.test(line[n])) n += 1;
      push(tokens, line.slice(i, n), 'tok-attribute');
      i = n;
      continue;
    }

    // shell variables
    if (ch === '$' && identifierStart.test(line[i + 1] ?? '')) {
      let n = i + 1;
      while (n < line.length && /[A-Za-z0-9_]/.test(line[n])) n += 1;
      push(tokens, line.slice(i, n), 'tok-variable');
      i = n;
      continue;
    }

    if ('+-*/%=<>!&|^~?'.includes(ch)) {
      push(tokens, ch, 'tok-operator');
      i += 1;
      continue;
    }

    if ('{}[]();,.:'.includes(ch)) {
      push(tokens, ch, 'tok-punctuation');
      i += 1;
      continue;
    }

    push(tokens, ch);
    i += 1;
  }
  return tokens;
}

function highlightMarkdownLine(line: string): Token[] {
  const tokens: Token[] = [];
  const heading = /^(#{1,6}\s)(.*)$/.exec(line);
  if (heading) {
    push(tokens, heading[1], 'tok-keyword');
    push(tokens, heading[2], 'tok-function');
    return tokens;
  }
  if (/^\s*```/.test(line)) {
    push(tokens, line, 'tok-comment');
    return tokens;
  }
  if (/^\s*([-*+]|\d+\.)\s/.test(line)) {
    const match = /^(\s*)([-*+]|\d+\.)(\s)(.*)$/.exec(line)!;
    push(tokens, match[1] + match[2], 'tok-keyword');
    push(tokens, match[3]);
    tokens.push(...inlineMarkdown(match[4]));
    return tokens;
  }
  if (/^\s*>/.test(line)) {
    push(tokens, line, 'tok-comment');
    return tokens;
  }
  push(tokens, line, '');
  return tokens;
}

function inlineMarkdown(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) push(tokens, text.slice(last, index));
    const value = match[0];
    if (value.startsWith('`')) push(tokens, value, 'tok-string');
    else if (value.startsWith('**')) push(tokens, value, 'tok-type');
    else push(tokens, value, 'tok-function');
    last = index + value.length;
  }
  if (last < text.length) push(tokens, text.slice(last));
  return tokens;
}

function tokenizeYamlKey(line: string, tokens: Token[]): boolean {
  const match = /^(\s*)((?:- )?)([A-Za-z0-9_.$/-]+)(\s*:)(.*)$/.exec(line);
  if (!match) return false;
  push(tokens, match[1] + match[2]);
  push(tokens, match[3], 'tok-property');
  push(tokens, match[4], 'tok-punctuation');
  const rest = match[5];
  // tokenize the value with the generic spec
  const spec = specs.yaml;
  const valueTokens = tokenizePlain(rest, spec, 'yaml');
  tokens.push(...valueTokens);
  return true;
}

function tokenizeJsonKey(line: string, tokens: Token[]): boolean {
  const match = /^(\s*)("(?:\\.|[^"\\])*")(\s*:)(.*)$/.exec(line);
  if (!match) return false;
  push(tokens, match[1]);
  push(tokens, match[2], 'tok-property');
  push(tokens, match[3], 'tok-punctuation');
  tokens.push(...tokenizePlain(match[4], specs.json, 'json'));
  return true;
}

export function tokenizeLine(line: string, language?: string): Token[] {
  const lang = normalizeLanguage(language);
  if (lang === 'markdown') return highlightMarkdownLine(line);
  const spec = specs[lang] ?? specs.plain;
  if (lang === 'yaml' || lang === 'hcl' || lang === 'shell') {
    const prefix: Token[] = [];
    if (lang === 'yaml' && tokenizeYamlKey(line, prefix)) return prefix;
    if (lang === 'hcl') {
      const match = /^(\s*)([A-Za-z_][\w-]*)(\s*=)/.exec(line);
      if (match) {
        push(prefix, match[1]);
        push(prefix, match[2], 'tok-property');
        push(prefix, match[3], 'tok-operator');
        tokenizePlain(line.slice(match[0].length), spec, lang).forEach((token) =>
          push(prefix, token.text, token.cls),
        );
        return prefix;
      }
    }
  }
  if (lang === 'json' && tokenizeJsonKey(line, [])) {
    const out: Token[] = [];
    tokenizeJsonKey(line, out);
    return out;
  }
  return tokenizePlain(line, spec, lang);
}

const cache = new Map<string, ReactNode[]>();

export function highlightLine(line: string, language?: string): ReactNode[] {
  const key = `${language ?? ''}\u0000${line}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const tokens = tokenizeLine(line, language);
  const nodes: ReactNode[] = tokens.map((token, index) =>
    token.cls ? (
      <span key={index} className={token.cls}>
        {token.text}
      </span>
    ) : (
      <span key={index}>{token.text}</span>
    ),
  );
  if (cache.size > 6000) cache.clear();
  cache.set(key, nodes);
  return nodes;
}

export function isSpace(char: string): boolean {
  return char === ' ' || char === '\t';
}
