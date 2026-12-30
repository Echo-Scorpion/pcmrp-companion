import { useEffect, type RefObject } from 'react';

/**
 * Calls `onClickOutside` when a mousedown occurs outside the given ref element.
 * Commonly used to close dropdowns, popovers, and modals.
 *
 * @param ref - React ref attached to the container element
 * @param onClickOutside - Callback fired on outside click
 * @param active - Whether the listener is active (default: true). Pass `false` to disable.
 */
export function useClickOutside(
  ref: RefObject<HTMLElement | null>,
  onClickOutside: () => void,
  active = true,
): void {
  useEffect(() => {
    if (!active) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClickOutside();
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [ref, onClickOutside, active]);
}
