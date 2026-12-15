import { useEffect } from 'react';
import { isCommandPaletteShortcut } from './keyboard.ts';

export interface CommandPaletteShortcutOptions {
  /** Lets the shell disable the shortcut while another overlay owns the screen. */
  enabled?: boolean;
}

/**
 * Registers the global ⌘K / Ctrl+K shortcut for the command palette.
 *
 * The listener runs in the capture phase so it wins over page-level handlers,
 * but it never fires when another shortcut already consumed the event. The
 * palette itself owns Escape/arrow/Enter handling once open.
 */
export function useCommandPaletteShortcut(
  onOpen: () => void,
  options: CommandPaletteShortcutOptions = {},
): void {
  const { enabled = true } = options;

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (!isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      onOpen();
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, onOpen]);
}
