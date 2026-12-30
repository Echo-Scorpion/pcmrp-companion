import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function ControlledDialog({
  title,
  wide,
  close,
  children,
}: {
  title: string;
  wide?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = panel.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={panel}
      aria-label={title}
      className="cd-dialog"
      data-wide={wide || undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="cd-heading">
        <h2>{title}</h2>
        <button
          type="button"
          className="workspace-button"
          onClick={close}
          aria-label={'Close ' + title}
        >
          <X size={17} />
          Close
        </button>
      </header>
      <div className="cd-dialog-content cd-stack">{children}</div>
    </dialog>
  );
}
