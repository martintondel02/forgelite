import { useCallback, useEffect, useState } from 'react';

export type LiveTheme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'forgelite-theme';

function readInitialTheme(): LiveTheme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    /* storage is optional */
  }
  return 'dark';
}

/**
 * Reuses the prototype's theme key and `data-theme` mechanism so switching
 * between demo and live builds feels like the same product.
 */
export function useLiveTheme(): { theme: LiveTheme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<LiveTheme>(readInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0a0b0d' : '#f7f5f1');
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((value) => (value === 'dark' ? 'light' : 'dark'));
  }, []);

  /* Shift+D mirrors the demo shell's keyboard model. */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'd') return;
      const element = document.activeElement;
      if (element instanceof HTMLElement) {
        const tag = element.tagName.toLowerCase();
        if (
          tag === 'input' ||
          tag === 'textarea' ||
          tag === 'select' ||
          element.isContentEditable
        ) {
          return;
        }
      }
      event.preventDefault();
      toggleTheme();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [toggleTheme]);

  return { theme, toggleTheme };
}
