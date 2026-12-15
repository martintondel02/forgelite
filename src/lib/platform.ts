/** Platform label helpers for keyboard hints. */
export const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/.test(navigator.platform);

export const modKey = isMac ? '⌘' : 'Ctrl';
export const modKeyShort = isMac ? '⌘' : 'Ctrl';
export const altKey = isMac ? '⌥' : 'Alt';
