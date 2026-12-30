import { useEffect } from 'react';

/**
 * Shared hook for listening to global shortcut custom events.
 * Attaches listeners for `shortcut-print` and `shortcut-focus-search`.
 *
 * @param onPrint - Called when Ctrl+P shortcut fires. Pass `undefined` to skip.
 * @param onFocusSearch - Called when Ctrl+F shortcut fires. Defaults to focusing `[data-search]`.
 */
export function useShortcutListeners(onPrint?: () => void, onFocusSearch?: () => void): void {
  useEffect(() => {
    if (!onPrint) return;
    const handler = () => {
      onPrint();
    };
    window.addEventListener('shortcut-print', handler);
    return () => window.removeEventListener('shortcut-print', handler);
  }, [onPrint]);

  useEffect(() => {
    const handler =
      onFocusSearch ??
      (() => {
        const el = document.querySelector<HTMLInputElement>('[data-search]');
        el?.focus();
      });
    window.addEventListener('shortcut-focus-search', handler);
    return () => window.removeEventListener('shortcut-focus-search', handler);
  }, [onFocusSearch]);
}
