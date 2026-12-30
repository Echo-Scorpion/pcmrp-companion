import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import './inventoryLookup.css';

export function LookupDialog({
  title,
  active = true,
  closeLabel = 'Close search',
  children,
  onClose,
}: {
  title: string;
  active?: boolean;
  closeLabel?: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!active) return;
    const dialog = ref.current!;
    dialog.showModal();
    dialog
      .querySelector<HTMLInputElement>(
        'input[type="search"], input[type="text"], input:not([type])',
      )
      ?.focus();
    return () => dialog.close();
  }, [active]);
  return createPortal(
    <dialog
      className="lookup-dialog"
      ref={ref}
      aria-labelledby={id}
      onKeyDown={(event) => {
        // Chromium clears a focused search input before it dispatches the dialog's cancel event.
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.target instanceof HTMLInputElement &&
          event.target.type === 'search'
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" aria-label={closeLabel} onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  );
}
