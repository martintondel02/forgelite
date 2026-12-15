import test from 'node:test';
import assert from 'node:assert/strict';
import { safeMarkdownHref } from '../src/lib/markdown.ts';

test('safeMarkdownHref allows app paths, fragments and ordinary web links', () => {
  assert.equal(safeMarkdownHref('/repos/o/r/issues/1'), '/repos/o/r/issues/1');
  assert.equal(safeMarkdownHref('#discussion'), '#discussion');
  assert.equal(safeMarkdownHref('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeMarkdownHref('http://example.com'), 'http://example.com');
  assert.equal(safeMarkdownHref('mailto:security@example.com'), 'mailto:security@example.com');
});

test('safeMarkdownHref rejects executable and ambiguous schemes', () => {
  for (const href of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example',
    '/\\evil.example',
    '/api/session',
    '/auth/logout',
    '/%61uth/logout',
    '/x/../auth/logout',
    '/api/%2e%2e/auth/logout',
    '/%2f%2fevil.example',
    ' \tjavascript:alert(1)',
    'https://example.com/\nheader',
    '',
    null,
    undefined,
    42,
  ]) {
    assert.equal(safeMarkdownHref(href), null, String(href));
  }
});

test('safeMarkdownHref rejects malformed and overlong targets', () => {
  assert.equal(safeMarkdownHref('not a url'), null);
  assert.equal(safeMarkdownHref('https://'), null);
  assert.equal(safeMarkdownHref(`https://example.com/${'a'.repeat(5000)}`), null);
});
