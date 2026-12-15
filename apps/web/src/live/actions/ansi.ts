/**
 * ANSI SGR parser for the Actions log terminal.
 *
 * Runner logs are untrusted text: the BFF preserves their ANSI SGR escape
 * sequences so the browser can render colour the way the terminal did. This
 * module turns that text into plain data (`AnsiSpan[]`) — no HTML, no
 * `dangerouslySetInnerHTML` — and the view paints it inside a `<pre>`.
 *
 * Supported SGR subset:
 * - reset / bold / dim / italic / underline / inverse (0, 1, 2, 3, 4, 7)
 * - the matching "off" codes (22, 23, 24, 27), default fg/bg (39, 49)
 * - 8/16-colour foregrounds and backgrounds (30–37, 90–97, 40–47, 100–107)
 * - 256-colour (`38;5;n`, `48;5;n`) and truecolour (`38;2;r;g;b`) forms,
 *   including the colon-delimited variants used by some modern tools
 * - everything unknown (cursor movement, OSC titles, bells, …) is stripped
 *   rather than leaked into the DOM as control characters.
 */

export type AnsiColorName =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite';

export type AnsiColor =
  | { kind: 'named'; name: AnsiColorName }
  | { kind: 'palette'; index: number }
  | { kind: 'rgb'; r: number; g: number; b: number };

/** Text attributes accumulated from SGR codes. Undefined means "default". */
export interface AnsiTextStyle {
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  fg?: AnsiColor;
  bg?: AnsiColor;
}

export interface AnsiSpan {
  text: string;
  style: AnsiTextStyle;
}

/* ------------------------------------------------------------------ */
/* Escape-sequence scanning                                            */
/* ------------------------------------------------------------------ */

/**
 * One pass over every escape sequence we care about. Alternative 1 is the
 * SGR sequence (the only one that produces style); the others are consumed and
 * discarded so control characters never reach the DOM.
 */
const ESCAPE_SEQUENCE =
  /\u001b\[([0-9;:]*)m|\u001b\[[0-9;:?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** Strip NUL/bell/backspace and similar single-byte control characters. */
function sanitizeChunk(chunk: string): string {
  return chunk.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function parseSgrParameters(raw: string): number[] {
  if (raw.trim().length === 0) return [0];
  const codes: number[] = [];
  for (const group of raw.split(';')) {
    if (group.length === 0) {
      codes.push(0);
      continue;
    }
    for (const piece of group.split(':')) {
      if (piece.length === 0) continue;
      const value = Number.parseInt(piece, 10);
      if (Number.isFinite(value)) codes.push(value);
    }
  }
  return codes;
}

/* ------------------------------------------------------------------ */
/* Colour tables                                                       */
/* ------------------------------------------------------------------ */

const FOREGROUND_NAMES: Readonly<Record<number, AnsiColorName>> = {
  30: 'black',
  31: 'red',
  32: 'green',
  33: 'yellow',
  34: 'blue',
  35: 'magenta',
  36: 'cyan',
  37: 'white',
  90: 'brightBlack',
  91: 'brightRed',
  92: 'brightGreen',
  93: 'brightYellow',
  94: 'brightBlue',
  95: 'brightMagenta',
  96: 'brightCyan',
  97: 'brightWhite',
};

const BACKGROUND_NAMES: Readonly<Record<number, AnsiColorName>> = {
  40: 'black',
  41: 'red',
  42: 'green',
  43: 'yellow',
  44: 'blue',
  45: 'magenta',
  46: 'cyan',
  47: 'white',
  100: 'brightBlack',
  101: 'brightRed',
  102: 'brightGreen',
  103: 'brightYellow',
  104: 'brightBlue',
  105: 'brightMagenta',
  106: 'brightCyan',
  107: 'brightWhite',
};

/**
 * Basic ANSI colours map onto the ForgeLite design tokens so logs stay
 * readable in both themes (the demo terminal renderer does the same).
 */
const NAMED_CSS_COLORS: Readonly<Record<AnsiColorName, string>> = {
  black: 'var(--code-comment)',
  red: 'var(--danger)',
  green: 'var(--success)',
  yellow: 'var(--warning)',
  blue: 'var(--info)',
  magenta: 'var(--purple)',
  cyan: 'var(--accent)',
  white: 'var(--code-text)',
  brightBlack: 'var(--text-tertiary)',
  brightRed: 'var(--danger)',
  brightGreen: 'var(--success)',
  brightYellow: 'var(--warning)',
  brightBlue: 'var(--info)',
  brightMagenta: 'var(--purple)',
  brightCyan: 'var(--accent)',
  brightWhite: 'var(--code-text)',
};

/** Standard xterm 16-colour palette (used by 256-colour indices 0–15). */
const PALETTE_BASE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];

/** CSS colour for an ANSI colour, resolving palette indices to concrete RGB. */
export function ansiColorToCss(color: AnsiColor): string {
  switch (color.kind) {
    case 'named':
      return NAMED_CSS_COLORS[color.name];
    case 'rgb':
      return `rgb(${color.r}, ${color.g}, ${color.b})`;
    case 'palette': {
      const index = color.index;
      if (index < 0 || index > 255) return 'var(--code-text)';
      if (index < 16) {
        const [r, g, b] = PALETTE_BASE[index]!;
        return `rgb(${r}, ${g}, ${b})`;
      }
      if (index < 232) {
        const cube = index - 16;
        const levels = [0, 95, 135, 175, 215, 255] as const;
        const r = levels[Math.floor(cube / 36)]!;
        const g = levels[Math.floor((cube % 36) / 6)]!;
        const b = levels[cube % 6]!;
        return `rgb(${r}, ${g}, ${b})`;
      }
      const grey = 8 + (index - 232) * 10;
      return `rgb(${grey}, ${grey}, ${grey})`;
    }
    default:
      return 'var(--code-text)';
  }
}

/* ------------------------------------------------------------------ */
/* Parser                                                              */
/* ------------------------------------------------------------------ */

function styleKey(style: AnsiTextStyle): string {
  return [
    style.bold ? '1' : '0',
    style.dim ? '1' : '0',
    style.italic ? '1' : '0',
    style.underline ? '1' : '0',
    style.inverse ? '1' : '0',
    style.fg ? colorKey(style.fg) : '-',
    style.bg ? colorKey(style.bg) : '-',
  ].join('|');
}

function colorKey(color: AnsiColor): string {
  switch (color.kind) {
    case 'named':
      return `n:${color.name}`;
    case 'palette':
      return `p:${color.index}`;
    case 'rgb':
      return `r:${color.r},${color.g},${color.b}`;
    default:
      return '-';
  }
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

interface ExtendedColorResult {
  color?: AnsiColor;
  next: number;
}

/** Reads `5;n` / `2;r;g;b` after a 38/48 introducer. */
function readExtendedColor(codes: ReadonlyArray<number>, start: number): ExtendedColorResult {
  const mode = codes[start];
  if (mode === 5) {
    const index = codes[start + 1];
    if (index === undefined || !Number.isFinite(index)) return { next: start + 1 };
    return { color: { kind: 'palette', index: clampByte(index) }, next: start + 2 };
  }
  if (mode === 2) {
    const r = codes[start + 1];
    const g = codes[start + 2];
    const b = codes[start + 3];
    if (r === undefined || g === undefined || b === undefined) {
      return { next: start + 1 };
    }
    return {
      color: { kind: 'rgb', r: clampByte(r), g: clampByte(g), b: clampByte(b) },
      next: start + 4,
    };
  }
  return { next: start + 1 };
}

function applySgrCodes(codes: ReadonlyArray<number>, state: AnsiTextStyle): void {
  let index = 0;
  while (index < codes.length) {
    const code = codes[index]!;
    if (code === 0) {
      clearAnsiStyle(state);
      index += 1;
      continue;
    }
    if (code === 1) {
      state.bold = true;
      index += 1;
      continue;
    }
    if (code === 2) {
      state.dim = true;
      index += 1;
      continue;
    }
    if (code === 3) {
      state.italic = true;
      index += 1;
      continue;
    }
    if (code === 4) {
      state.underline = true;
      index += 1;
      continue;
    }
    if (code === 7) {
      state.inverse = true;
      index += 1;
      continue;
    }
    if (code === 22) {
      state.bold = undefined;
      state.dim = undefined;
      index += 1;
      continue;
    }
    if (code === 23) {
      state.italic = undefined;
      index += 1;
      continue;
    }
    if (code === 24) {
      state.underline = undefined;
      index += 1;
      continue;
    }
    if (code === 27) {
      state.inverse = undefined;
      index += 1;
      continue;
    }
    if (code === 39) {
      state.fg = undefined;
      index += 1;
      continue;
    }
    if (code === 49) {
      state.bg = undefined;
      index += 1;
      continue;
    }
    if (code === 38 || code === 48) {
      const { color, next } = readExtendedColor(codes, index + 1);
      if (color) {
        if (code === 38) state.fg = color;
        else state.bg = color;
      }
      index = next;
      continue;
    }
    const fgName = FOREGROUND_NAMES[code];
    if (fgName) {
      state.fg = { kind: 'named', name: fgName };
      index += 1;
      continue;
    }
    const bgName = BACKGROUND_NAMES[code];
    if (bgName) {
      state.bg = { kind: 'named', name: bgName };
      index += 1;
      continue;
    }
    /* Unknown SGR code: ignore it, never emit it as text. */
    index += 1;
  }
}

function clearAnsiStyle(state: AnsiTextStyle): void {
  state.bold = undefined;
  state.dim = undefined;
  state.italic = undefined;
  state.underline = undefined;
  state.inverse = undefined;
  state.fg = undefined;
  state.bg = undefined;
}

/**
 * Parses a whole log blob into styled spans. Newlines stay inside the span
 * text so the caller can render everything in one `<pre>` without splitting
 * lines and losing blank-line fidelity.
 *
 * A lone carriage return rewinds to column 0 — that is how progress bars
 * redraw themselves. Because HTML cannot emulate per-character overwrites, the
 * parser keeps the last segment written to that line (the final “100%” state)
 * and discards the earlier redraws. CRLF pairs are treated as plain newlines.
 */
export function parseAnsi(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  const state: AnsiTextStyle = {};
  const pushSpan = (chunk: string): void => {
    if (chunk.length === 0) return;
    const previous = spans[spans.length - 1];
    const style = snapshotStyle(state);
    if (previous && styleKey(previous.style) === styleKey(style)) {
      previous.text += chunk;
      return;
    }
    spans.push({ text: chunk, style });
  };

  /** Discard everything since the last newline (terminal carriage return). */
  const rewindLine = (): void => {
    while (spans.length > 0) {
      const last = spans[spans.length - 1]!;
      const newlineIndex = last.text.lastIndexOf('\n');
      if (newlineIndex >= 0) {
        last.text = last.text.slice(0, newlineIndex + 1);
        if (last.text.length === 0) spans.pop();
        return;
      }
      spans.pop();
    }
  };

  /** Push visible text, honouring CRLF as a newline and lone CR as a rewind. */
  const pushVisibleText = (chunk: string): void => {
    const cleaned = sanitizeChunk(chunk).replace(/\r\n/g, '\n');
    let start = 0;
    let carriageReturn = cleaned.indexOf('\r');
    while (carriageReturn !== -1) {
      pushSpan(cleaned.slice(start, carriageReturn));
      rewindLine();
      start = carriageReturn + 1;
      carriageReturn = cleaned.indexOf('\r', start);
    }
    pushSpan(cleaned.slice(start));
  };

  ESCAPE_SEQUENCE.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null = ESCAPE_SEQUENCE.exec(text);
  while (match) {
    if (match.index > cursor) {
      pushVisibleText(text.slice(cursor, match.index));
    }
    if (typeof match[1] === 'string') {
      applySgrCodes(parseSgrParameters(match[1]), state);
    }
    cursor = match.index + match[0].length;
    match = ESCAPE_SEQUENCE.exec(text);
  }
  if (cursor < text.length) pushVisibleText(text.slice(cursor));

  /* A style at end of input must not leak into the next line via the shared
   * mutable object; each span already holds its own snapshot. */
  return spans;
}

function snapshotStyle(state: AnsiTextStyle): AnsiTextStyle {
  const snapshot: AnsiTextStyle = {};
  if (state.bold) snapshot.bold = true;
  if (state.dim) snapshot.dim = true;
  if (state.italic) snapshot.italic = true;
  if (state.underline) snapshot.underline = true;
  if (state.inverse) snapshot.inverse = true;
  if (state.fg) snapshot.fg = state.fg;
  if (state.bg) snapshot.bg = state.bg;
  return snapshot;
}

/** The log text with every escape sequence removed — used for copy/download. */
export function stripAnsi(text: string): string {
  return parseAnsi(text)
    .map((span) => span.text)
    .join('');
}

/** Number of rendered lines in a log blob (a trailing newline does not count). */
export function countLogLines(text: string): number {
  if (text.length === 0) return 0;
  const plain = stripAnsi(text);
  if (plain.length === 0) return 0;
  const trimmed = plain.endsWith('\n') ? plain.slice(0, -1) : plain;
  return trimmed.split('\n').length;
}

/** Plain-text copy of a log with a stable trailing newline for downloads. */
export function toPlainLogText(text: string, title?: string): string {
  const body = stripAnsi(text);
  const normalized = body.endsWith('\n') ? body : `${body}\n`;
  return title ? `# ${title}\n${normalized}` : normalized;
}
