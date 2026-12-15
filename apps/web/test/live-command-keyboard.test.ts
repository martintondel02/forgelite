import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCommandPaletteShortcut,
  resolvePaletteKey,
  resolveSelection,
} from '../src/live/command/keyboard.ts';

/**
 * Command-palette keyboard contract: arrow keys move the selection with
 * wrapping, Enter activates, Escape closes, and ⌘K/Ctrl+K is recognised
 * without hijacking text editing or AltGr combinations.
 */

const state = (itemCount: number, selectedIndex: number) => ({ itemCount, selectedIndex });

test('resolvePaletteKey maps navigation, activation and close keys', () => {
  assert.equal(resolvePaletteKey({ key: 'ArrowDown' }, state(5, 0)), 'next');
  assert.equal(resolvePaletteKey({ key: 'ArrowUp' }, state(5, 0)), 'previous');
  assert.equal(resolvePaletteKey({ key: 'Home' }, state(5, 2)), 'first');
  assert.equal(resolvePaletteKey({ key: 'End' }, state(5, 2)), 'last');
  assert.equal(resolvePaletteKey({ key: 'Enter' }, state(5, 2)), 'activate');
  assert.equal(resolvePaletteKey({ key: 'Escape' }, state(5, 2)), 'close');
  assert.equal(resolvePaletteKey({ key: 'Tab' }, state(5, 2)), 'none');
  assert.equal(resolvePaletteKey({ key: 'a' }, state(5, 2)), 'none');
});

test('resolvePaletteKey ignores navigation when there is nothing to select', () => {
  assert.equal(resolvePaletteKey({ key: 'ArrowDown' }, state(0, 0)), 'none');
  assert.equal(resolvePaletteKey({ key: 'ArrowUp' }, state(0, 0)), 'none');
  assert.equal(resolvePaletteKey({ key: 'Enter' }, state(0, 0)), 'none');
  assert.equal(resolvePaletteKey({ key: 'Escape' }, state(0, 0)), 'close');
});

test('resolvePaletteKey never steals modified or already-handled keys', () => {
  assert.equal(resolvePaletteKey({ key: 'ArrowDown', metaKey: true }, state(5, 0)), 'none');
  assert.equal(resolvePaletteKey({ key: 'Enter', ctrlKey: true }, state(5, 0)), 'none');
  assert.equal(resolvePaletteKey({ key: 'ArrowUp', altKey: true }, state(5, 0)), 'none');
  assert.equal(
    resolvePaletteKey({ key: 'ArrowDown', defaultPrevented: true }, state(5, 0)),
    'none',
  );
});

test('resolveSelection wraps around the flattened result list', () => {
  assert.equal(resolveSelection('next', state(5, 0)), 1);
  assert.equal(resolveSelection('next', state(5, 4)), 0);
  assert.equal(resolveSelection('previous', state(5, 0)), 4);
  assert.equal(resolveSelection('previous', state(5, 4)), 3);
  assert.equal(resolveSelection('first', state(5, 3)), 0);
  assert.equal(resolveSelection('last', state(5, 3)), 4);
  assert.equal(resolveSelection('activate', state(5, 3)), 3);
  assert.equal(resolveSelection('close', state(5, 3)), 3);
  assert.equal(resolveSelection('next', state(0, 0)), 0);
});

test('resolveSelection clamps out-of-range indices', () => {
  assert.equal(resolveSelection('next', state(3, 99)), 0);
  assert.equal(resolveSelection('previous', state(3, -4)), 2);
});

test('isCommandPaletteShortcut recognises ⌘K / Ctrl+K only', () => {
  assert.equal(isCommandPaletteShortcut({ key: 'k', metaKey: true }), true);
  assert.equal(isCommandPaletteShortcut({ key: 'K', metaKey: true }), true);
  assert.equal(isCommandPaletteShortcut({ key: 'k', ctrlKey: true }), true);
  assert.equal(isCommandPaletteShortcut({ key: 'k' }), false);
  assert.equal(isCommandPaletteShortcut({ key: 'j', metaKey: true }), false);
  assert.equal(isCommandPaletteShortcut({ key: 'k', metaKey: true, altKey: true }), false);
  assert.equal(
    isCommandPaletteShortcut({ key: 'k', metaKey: true, defaultPrevented: true }),
    false,
  );
});
