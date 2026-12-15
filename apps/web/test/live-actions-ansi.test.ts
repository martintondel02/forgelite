import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ansiColorToCss,
  countLogLines,
  parseAnsi,
  stripAnsi,
  toPlainLogText,
  type AnsiSpan,
} from '../src/live/actions/ansi.ts';

/**
 * ANSI SGR parser tests: the log renderer turns untrusted runner output into
 * styled spans, so both the styling rules and the "never leak a control code"
 * guarantee are regression-tested here.
 */

function texts(spans: AnsiSpan[]): string[] {
  return spans.map((span) => span.text);
}

/* ------------------------------ Plain text ---------------------------- */

test('plain text becomes one unstyled span', () => {
  assert.deepEqual(parseAnsi('hello world'), [{ text: 'hello world', style: {} }]);
  assert.deepEqual(parseAnsi(''), []);
});

test('newlines and tabs stay inside the span text for a faithful <pre> render', () => {
  const spans = parseAnsi('line one\n\tline two\n');
  assert.equal(texts(spans).join(''), 'line one\n\tline two\n');
  assert.deepEqual(spans[0]!.style, {});
});

/* ------------------------------- Colours ------------------------------ */

test('basic foreground colours apply until reset', () => {
  const spans = parseAnsi('\u001b[31mred\u001b[0m plain');
  assert.deepEqual(spans, [
    { text: 'red', style: { fg: { kind: 'named', name: 'red' } } },
    { text: ' plain', style: {} },
  ]);
  assert.equal(ansiColorToCss({ kind: 'named', name: 'red' }), 'var(--danger)');
  assert.equal(ansiColorToCss({ kind: 'named', name: 'green' }), 'var(--success)');
});

test('combined codes (bold + colour) are both applied', () => {
  const [span] = parseAnsi('\u001b[1;31mFATAL\u001b[0m');
  assert.deepEqual(span, {
    text: 'FATAL',
    style: { bold: true, fg: { kind: 'named', name: 'red' } },
  });
});

test('background colours, bright colours and inverse are preserved', () => {
  const [span] = parseAnsi('\u001b[41;97;7mX');
  assert.deepEqual(span!.style, {
    inverse: true,
    fg: { kind: 'named', name: 'brightWhite' },
    bg: { kind: 'named', name: 'red' },
  });
});

test('off codes reset only their own attribute', () => {
  const spans = parseAnsi('\u001b[1;31mbold red\u001b[39m bold\u001b[22m plain');
  assert.deepEqual(spans[0]!.style, { bold: true, fg: { kind: 'named', name: 'red' } });
  assert.deepEqual(spans[1]!.style, { bold: true });
  assert.deepEqual(spans[2]!.style, {});
});

test('dim and italic/underline attributes are parsed', () => {
  const [span] = parseAnsi('\u001b[2;3;4mstyled');
  assert.deepEqual(span!.style, { dim: true, italic: true, underline: true });
});

/* --------------------------- Extended colours ------------------------- */

test('256-colour palette indices resolve to xterm RGB values', () => {
  const [span] = parseAnsi('\u001b[38;5;196mX');
  assert.deepEqual(span!.style.fg, { kind: 'palette', index: 196 });
  assert.equal(ansiColorToCss(span!.style.fg!), 'rgb(255, 0, 0)');
  assert.equal(
    ansiColorToCss({ kind: 'palette', index: 232 }),
    'rgb(8, 8, 8)',
  );
});

test('truecolour foreground and background codes are parsed', () => {
  const [span] = parseAnsi('\u001b[38;2;10;20;30;48;2;200;100;50mX');
  assert.deepEqual(span!.style, {
    fg: { kind: 'rgb', r: 10, g: 20, b: 30 },
    bg: { kind: 'rgb', r: 200, g: 100, b: 50 },
  });
  assert.equal(ansiColorToCss(span!.style.fg!), 'rgb(10, 20, 30)');
  assert.equal(ansiColorToCss(span!.style.bg!), 'rgb(200, 100, 50)');
});

test('colon-delimited extended colour forms are accepted', () => {
  const [palette] = parseAnsi('\u001b[38:5:196mX');
  assert.deepEqual(palette!.style.fg, { kind: 'palette', index: 196 });

  const [rgb] = parseAnsi('\u001b[38:2::255:0:0mX');
  assert.deepEqual(rgb!.style.fg, { kind: 'rgb', r: 255, g: 0, b: 0 });
});

/* ------------------------ Safety / control codes ---------------------- */

test('unknown SGR codes are ignored and never rendered', () => {
  const spans = parseAnsi('\u001b[99mvisible\u001b[123m text');
  assert.equal(spans.map((span) => span.text).join(''), 'visible text');
  assert.deepEqual(spans[0]!.style, {});
});

test('non-SGR CSI, OSC titles and lone control bytes are stripped', () => {
  const polluted = '\u001b[2K\u001b]0;runner title\u0007build ok\u001b[1G\n\u0007done';
  assert.equal(stripAnsi(polluted), 'build ok\ndone');
  assert.equal(parseAnsi(polluted).map((span) => span.text).join(''), 'build ok\ndone');
});

test('lone carriage returns keep the final progress redraw, CRLF stays a newline', () => {
  assert.equal(stripAnsi('10%\r50%\r100%'), '100%');
  assert.equal(stripAnsi('line\r\nnext'), 'line\nnext');
  const spans = parseAnsi('\u001b[31mold\r\u001b[32mnew');
  assert.deepEqual(spans, [
    { text: 'new', style: { fg: { kind: 'named', name: 'green' } } },
  ]);
});

/* ------------------------------- Merging ------------------------------ */

test('adjacent chunks with identical style are merged into one span', () => {
  const spans = parseAnsi('\u001b[32ma\u001b[32mb');
  assert.deepEqual(spans, [
    {
      text: 'ab',
      style: { fg: { kind: 'named', name: 'green' } },
    },
  ]);
});

/* ------------------------------ Utilities ----------------------------- */

test('stripAnsi matches the concatenated span text', () => {
  const text = '\u001b[31mred\u001b[0m \u001b[1;34mblue\u001b[0m';
  assert.equal(stripAnsi(text), 'red blue');
  assert.equal(
    parseAnsi(text)
      .map((span) => span.text)
      .join(''),
    'red blue',
  );
});

test('countLogLines counts rendered lines without the trailing newline', () => {
  assert.equal(countLogLines(''), 0);
  assert.equal(countLogLines('one'), 1);
  assert.equal(countLogLines('one\ntwo'), 2);
  assert.equal(countLogLines('one\ntwo\n'), 2);
  assert.equal(countLogLines('\u001b[31mone\u001b[0m\n'), 1);
  assert.equal(countLogLines('\u001b[0m'), 0);
});

test('toPlainLogText strips ANSI, appends a trailing newline and optional title', () => {
  assert.equal(toPlainLogText('\u001b[32mok\u001b[0m'), 'ok\n');
  assert.equal(toPlainLogText('ok\n'), 'ok\n');
  assert.equal(toPlainLogText('ok', 'build'), '# build\nok\n');
});
