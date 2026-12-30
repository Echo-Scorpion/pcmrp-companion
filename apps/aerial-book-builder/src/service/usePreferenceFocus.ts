import { useLayoutEffect, useRef } from 'react';

// A pending save disables the picker or replaces its button. Restore focus to
// this copy of the control only if the employee hasn't already moved on.
export function usePreferenceFocus(owner: string | undefined, busy: boolean) {
  const group = useRef<HTMLDivElement>(null);
  const origin = useRef<string | undefined>(undefined);
  function remember() {
    if (group.current?.contains(document.activeElement)) origin.current = owner;
  }
  useLayoutEffect(() => {
    if (!origin.current) return;
    if (origin.current !== owner) {
      origin.current = undefined;
      return;
    }
    const lostFocus = document.activeElement === document.body;
    if (busy && (lostFocus || group.current?.contains(document.activeElement))) return;
    origin.current = undefined;
    if (!lostFocus) return;
    group.current?.querySelector<HTMLElement>('select:enabled, button:enabled')?.focus({
      preventScroll: true,
    });
  });
  return { group, remember };
}
