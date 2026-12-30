import { useLayoutEffect } from 'react';
import { sidecarCall } from '../hooks/useSidecar';

type FindControls = {
  hasQuery: boolean;
  onFocus: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onClear: () => void;
};

// Native calls are asynchronous. A quick navigation away and back must leave the
// final screen in charge of Find, even when the first call is still completing.
let nativeUpdate = Promise.resolve();

function routeNativeFind(active: boolean) {
  nativeUpdate = nativeUpdate
    .then(() => sidecarCall<void>('service.ui.purchasing-find', { active }))
    .catch(() => {
      // The browser preview still supports the search field and page shortcuts.
    });
}

export function usePurchasingFind(
  active: boolean,
  { hasQuery, onFocus, onNext, onPrevious, onClear }: FindControls,
) {
  useLayoutEffect(() => {
    if (!active) return;
    routeNativeFind(true);
    return () => routeNativeFind(false);
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const command = event.ctrlKey || event.metaKey;
      let action: (() => void) | undefined;
      if (event.key.toLowerCase() === 'f' && command && !event.shiftKey) {
        action = onFocus;
      } else if (event.key === 'F3' && !command) {
        action = !hasQuery ? onFocus : event.shiftKey ? onPrevious : onNext;
      } else if (event.key === 'Escape' && hasQuery && !command && !event.shiftKey) {
        action = onClear;
      }
      if (!action) return;
      if (
        Array.from(
          document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]'),
        ).some((dialog) => dialog.getClientRects().length > 0)
      ) {
        return;
      }
      event.preventDefault();
      action();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [active, hasQuery, onFocus, onNext, onPrevious, onClear]);
}
