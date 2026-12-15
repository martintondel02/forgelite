/**
 * Pure keyboard rules for the command palette. Kept in a plain module so the
 * interaction contract is unit-tested without rendering React or a DOM.
 */

export interface PaletteKeyEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
}

export type PaletteKeyAction =
  | 'next'
  | 'previous'
  | 'first'
  | 'last'
  | 'activate'
  | 'close'
  | 'none';

export interface PaletteSelectionState {
  itemCount: number;
  selectedIndex: number;
}

/**
 * Maps a key event to a palette action. Modified keys are ignored here because
 * ⌘K/Ctrl+K is owned by `useCommandPaletteShortcut`, and any browser/other
 * handler that already consumed the event wins.
 */
export function resolvePaletteKey(
  event: PaletteKeyEvent,
  state: PaletteSelectionState,
): PaletteKeyAction {
  if (event.defaultPrevented) return 'none';
  /* Never hijack platform shortcuts or text-editing modifiers. */
  if (event.metaKey || event.ctrlKey || event.altKey) return 'none';

  switch (event.key) {
    case 'ArrowDown':
    case 'Down':
      return state.itemCount > 0 ? 'next' : 'none';
    case 'ArrowUp':
    case 'Up':
      return state.itemCount > 0 ? 'previous' : 'none';
    case 'Home':
      return state.itemCount > 0 ? 'first' : 'none';
    case 'End':
      return state.itemCount > 0 ? 'last' : 'none';
    case 'Enter':
      return state.itemCount > 0 ? 'activate' : 'none';
    case 'Escape':
      return 'close';
    default:
      return 'none';
  }
}

/**
 * Applies a navigation action to the highlighted index. Wrapping is
 * intentional: arrow keys move through first/last without a dead end.
 */
export function resolveSelection(action: PaletteKeyAction, state: PaletteSelectionState): number {
  const count = state.itemCount;
  if (count <= 0) return 0;
  const index = Math.min(Math.max(state.selectedIndex, 0), count - 1);
  switch (action) {
    case 'next':
      return (index + 1) % count;
    case 'previous':
      return (index - 1 + count) % count;
    case 'first':
      return 0;
    case 'last':
      return count - 1;
    default:
      return index;
  }
}

/** True for ⌘K on macOS and Ctrl+K elsewhere; ignores AltGr-style combos. */
export function isCommandPaletteShortcut(
  event: Pick<PaletteKeyEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented'>,
): boolean {
  if (event.defaultPrevented) return false;
  if (event.altKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key.toLowerCase() === 'k';
}
