import { useUiText } from '../interfaceLanguage';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import './draftTools.css';

export function DraftDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const t = useUiText();
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sop-draft-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        // Layout inputs share the editor's form. Enter must never save the procedure.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <div className="lean-heading">
        <h2 id={heading}>{title}</h2>
        <button type="button" onClick={close}>
          <X size={16} aria-hidden />
          {t('Close')}
        </button>
      </div>
      {children}
    </dialog>
  );
}
